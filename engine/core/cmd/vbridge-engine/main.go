// SPDX-License-Identifier: GPL-3.0-only
// VBridge Windows bridge. Uses the same Go protocol engine as the iOS app
// (pkg/proxy, pkg/csqtt25, pkg/turnbind) but exposes JSON-RPC on stdio
// instead of the Darwin c-archive ABI.

package main

import (
	"bufio"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/amnezia-vpn/amneziawg-apple/pkg/csqtt25"
	"github.com/amnezia-vpn/amneziawg-apple/pkg/proxy"
	"github.com/amnezia-vpn/amneziawg-apple/pkg/turnbind"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun"
)

type Config struct {
	// Same keys as the Apple ProxyConfig, so iOS profile JSON can be reused.
	VKLink                  string            `json:"vk_link"`
	PeerAddr                string            `json:"peer_addr"`
	ListenAddr              string            `json:"listen_addr,omitempty"`
	TurnServer              string            `json:"turn_server,omitempty"`
	TurnPort                string            `json:"turn_port,omitempty"`
	UseDTLS                 bool              `json:"use_dtls"`
	UseUDP                  bool              `json:"use_udp"`
	UseWrap                 bool              `json:"use_wrap"`
	WrapKeyHex              string            `json:"wrap_key_hex,omitempty"`
	UseSrtp                 bool              `json:"use_srtp,omitempty"`
	UseWrapA                bool              `json:"use_wrap_a,omitempty"`
	WrapAPassword           string            `json:"wrap_a_password,omitempty"`
	DeviceID                string            `json:"device_id,omitempty"`
	UseCSQTT                bool              `json:"use_csqtt,omitempty"`
	CSQTTPassword           string            `json:"csqtt_password,omitempty"`
	CSQTTClientTag          string            `json:"csqtt_client_tag,omitempty"`
	CSQTTWebPort            int               `json:"csqtt_web_port,omitempty"`
	CSQTTExtraThreads       int               `json:"csqtt_extra_threads,omitempty"`
	NumConns                int               `json:"num_conns,omitempty"`
	CredPoolCooldownSeconds int               `json:"cred_pool_cooldown_seconds,omitempty"`
	BrowserFingerprint      string            `json:"browser_fingerprint,omitempty"`
	ClientIDOnly            string            `json:"client_id_only,omitempty"`
	CredentialCacheMode     string            `json:"credential_cache_mode,omitempty"`
	VKHostIPs               map[string][]string `json:"vk_host_ips,omitempty"`
	ForceLegacyCaptcha      bool              `json:"force_legacy_captcha,omitempty"`
	UseDION                 bool              `json:"use_dion,omitempty"`
	VKCookie                string            `json:"vk_cookie,omitempty"`
	Calls                   []string          `json:"calls,omitempty"`
	DIONAuthorization       json.RawMessage   `json:"dion_authorization,omitempty"`
	WGConfig                string            `json:"wg_config,omitempty"`
	// Windows-only: routed interface settings.
	MTU    int  `json:"mtu,omitempty"`
	Bypass bool `json:"bypass,omitempty"`
}

type Session struct {
	mu        sync.Mutex
	ctx       context.Context
	cancel    context.CancelFunc
	cfg       Config
	peer      *net.UDPAddr
	pool      *credentialPool
	dion      *proxy.DIONSession
	engine    *csqtt25.Client
	transport *proxy.Proxy
	bind      *turnbind.TURNBind
	dev       *device.Device
	devTun    tun.Device
	down      chan []byte
	failure   string
	startedAt time.Time
	done      chan struct{}
	stopOnce  sync.Once
	state     int32 // 0 idle, 1 connecting, 2 connected, 3 failed
	iface     *interfaceState
}

func (s *Session) setState(v int32) { atomic.StoreInt32(&s.state, v) }
func (s *Session) stateValue() int32 { return atomic.LoadInt32(&s.state) }

var current struct {
	sync.Mutex
	session *Session
}

func main() {
	log.SetFlags(log.LstdFlags | log.Lmicroseconds)
	log.SetOutput(os.Stderr)
	// Reserve the real stdout for JSON-RPC only; anything else (WireGuard,
	// proxy, HTTP logs) goes to stderr so it cannot corrupt the protocol.
	rpcOut := os.Stdout
	os.Stdout = os.Stderr
	var outMu sync.Mutex
	rpc := func(body []byte) {
		outMu.Lock()
		defer outMu.Unlock()
		_, _ = rpcOut.Write(append(body, '\n'))
	}

	emit = func(event string, data any) {
		body, _ := json.Marshal(map[string]any{"event": event, "data": data})
		rpc(body)
	}
	replyFn = func(id int, result any, err error) {
		var body []byte
		if err != nil {
			body, _ = json.Marshal(map[string]any{"id": id, "error": err.Error()})
		} else {
			body, _ = json.Marshal(map[string]any{"id": id, "result": result})
		}
		rpc(body)
	}
	emit("ready", map[string]any{"version": "1.0.0"})

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1024*1024), 4*1024*1024)
	var wg sync.WaitGroup
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var req struct {
			ID     int             `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			reply(0, nil, err)
			continue
		}
		wg.Add(1)
		go func(req struct {
			ID     int             `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}) {
			defer wg.Done()
			// Session operations are ordered; anything else (SSH admin, link
			// import) runs concurrently so a slow deploy never freezes the UI.
			if sessionMethod(req.Method) {
				sessionMu.Lock()
				defer sessionMu.Unlock()
			}
			result, err := func() (res any, e error) {
				defer func() {
					if r := recover(); r != nil {
						log.Printf("panic in %s: %v", req.Method, r)
						e = fmt.Errorf("внутренняя ошибка движка: %v", r)
					}
				}()
				return dispatch(req.Method, req.Params)
			}()
			reply(req.ID, result, err)
		}(req)
	}
	if err := scanner.Err(); err != nil {
		log.Printf("stdin: %v", err)
	}
	wg.Wait()
	sessionMu.Lock()
	stopCurrent()
	sessionMu.Unlock()
}

// sessionMu serializes requests that touch the single VPN session.
var sessionMu sync.Mutex

func sessionMethod(method string) bool {
	switch method {
	case "connect", "disconnect", "status", "bypass", "path.change":
		return true
	}
	return false
}

var emit = func(event string, data any) {}
var replyFn = func(id int, result any, err error) {}

func reply(id int, result any, err error) { replyFn(id, result, err) }

func emitEvent(event string, data any) { emit(event, data) }

func dispatch(method string, raw json.RawMessage) (any, error) {
	switch method {
	case "ping":
		return map[string]any{"pong": true}, nil
	case "import.csqtt":
		var p struct{ Link string `json:"link"` }
		_ = json.Unmarshal(raw, &p)
		l, err := csqtt25.DecodeLink(p.Link)
		if err != nil {
			return nil, err
		}
		var name string
		if _, after, found := strings.Cut(p.Link, "#"); found {
			name, _ = url.PathUnescape(after)
		}
		return map[string]any{
			"host": l.Host, "port": l.Port, "password": l.Password,
			"hashes": l.Hashes, "token": l.Token, "name": name,
		}, nil
	case "connect":
		var cfg Config
		if err := json.Unmarshal(raw, &cfg); err != nil {
			return nil, err
		}
		return connect(cfg)
	case "disconnect":
		stopCurrentReason("user")
		return map[string]any{"ok": true}, nil
	case "status":
		return status(), nil
	case "bypass":
		var p struct{ Enabled bool `json:"enabled"` }
		_ = json.Unmarshal(raw, &p)
		current.Lock()
		s := current.session
		current.Unlock()
		if s != nil {
			if err := s.setBypass(p.Enabled); err != nil {
				return nil, err
			}
		}
		return map[string]any{"enabled": p.Enabled}, nil
	case "srtp.admin":
		var req srtpAdminRequest
		if err := json.Unmarshal(raw, &req); err != nil {
			return nil, err
		}
		return runSRTPAdmin(req)
	case "path.change":		current.Lock()
		s := current.session
		current.Unlock()
		if s != nil {
			s.pathChange()
		}
		return map[string]any{"ok": true}, nil
	case "auth.vk.set":
		var p struct {
			Cookie bool     `json:"enabled"`
			Header string   `json:"header"`
			Links  []string `json:"links"`
		}
		_ = json.Unmarshal(raw, &p)
		proxy.SetVKCookieAuth(p.Cookie, p.Header, p.Links)
		return map[string]any{"ok": true}, nil
	case "auth.dion.set":
		var p struct {
			Authorization json.RawMessage `json:"authorization"`
		}
		_ = json.Unmarshal(raw, &p)
		var record proxy.DIONAuthorization
		if err := json.Unmarshal(p.Authorization, &record); err != nil {
			return nil, err
		}
		if err := proxy.SetDIONAuthorization(record, func(a proxy.DIONAuthorization) error {
			data, _ := json.Marshal(a)
			emit("dion.updated", json.RawMessage(data))
			return nil
		}); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	default:
		return nil, fmt.Errorf("неизвестная команда %s", method)
	}
}

func connect(cfg Config) (any, error) {
	stopCurrentReason("reconnect")
	if cfg.NumConns < 1 {
		cfg.NumConns = 16
	}
	if cfg.CredPoolCooldownSeconds <= 0 {
		cfg.CredPoolCooldownSeconds = 120
	}

	links := append([]string{}, cfg.Calls...)
	for i, l := range links {
		if strings.HasPrefix(l, "https://") {
			if hash := callHash(l); hash != "" {
				links[i] = hash
			}
		}
	}
	if cfg.UseDION {
		links = []string{proxy.DIONAutoLink}
	}
	if len(links) == 0 && cfg.VKLink != "" {
		links = []string{cfg.VKLink}
	}
	if len(links) == 0 {
		return nil, errors.New("У клиента нет звонка VK. Добавьте ссылку на звонок в настройках клиента")
	}
	cfg.Calls = links

	if len(cfg.VKHostIPs) > 0 {
		proxy.SetVKHostIPs(cfg.VKHostIPs)
	}
	proxy.SetForceLegacyCaptcha(cfg.ForceLegacyCaptcha)
	proxy.SetRuntimeFingerprint(cfg.BrowserFingerprint)
	proxy.SetRuntimeClientIDOnly(cfg.ClientIDOnly)
	proxy.SetVKCookieAuth(!cfg.UseDION && cfg.VKCookie != "", cfg.VKCookie, links)
	if len(cfg.DIONAuthorization) > 0 && string(cfg.DIONAuthorization) != "null" {
		var record proxy.DIONAuthorization
		if err := json.Unmarshal(cfg.DIONAuthorization, &record); err == nil {
			if err := proxy.SetDIONAuthorization(record, func(a proxy.DIONAuthorization) error {
				data, _ := json.Marshal(a)
				emit("dion.updated", json.RawMessage(data))
				return nil
			}); err != nil {
				return nil, err
			}
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	s := &Session{ctx: ctx, cancel: cancel, cfg: cfg, down: make(chan []byte, 256), done: make(chan struct{}), startedAt: time.Now()}
	s.setState(1)

	peer, err := net.ResolveUDPAddr("udp", hostPort(cfg.PeerAddr))
	if err != nil {
		cancel()
		return nil, errors.New("Не удалось определить адрес сервера")
	}
	s.peer = peer

	if cfg.UseDION && cfg.UseCSQTT {
		s.dion = proxy.NewDIONSession(ctx, proxy.DIONAutoLink, func() {
			if s.pool != nil {
				s.pool.invalidate()
			}
			s.pathChange()
		}, s.fail)
	}

	s.pool = &credentialPool{fetch: func(ctx context.Context, worker int) (*proxy.TURNCreds, error) {
		if cfg.UseDION {
			if s.dion == nil {
				return nil, errors.New("DION не инициализирован")
			}
			return s.dion.Credentials(ctx)
		}
		if cfg.VKCookie != "" {
			return proxy.VKCookieCredForSlot(ctx, 0, "", "", s.pool.held())
		}
		type answer struct {
			cred *proxy.TURNCreds
			err  error
		}
		result := make(chan answer, 1)
		go func() {
			c, e := proxy.GetVKCreds(links[(worker-1)%len(links)], nil, "", "", 0, 0, "", "")
			result <- answer{c, e}
		}()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case a := <-result:
			return a.cred, a.err
		}
	}}

	current.Lock()
	current.session = s
	current.Unlock()

	go s.run(links)
	return map[string]any{"ok": true, "state": "connecting"}, nil
}

func (s *Session) run(links []string) {
	defer close(s.done)
	defer func() {
		current.Lock()
		if current.session == s {
			current.session = nil
		}
		current.Unlock()
	}()
	defer s.cancel()

	if s.cfg.UseCSQTT {
		s.runCSQTT()
		return
	}
	s.runProxy()
}

func (s *Session) runCSQTT() {
	boot, cancel := context.WithTimeout(s.ctx, 90*time.Second)
	defer cancel()
	cfg := s.cfg
	workers := cfg.NumConns
	if !cfg.UseDION && cfg.VKCookie != "" {
		workers = proxy.VKAccountWorkerLimit(workers)
	}
	engine, err := csqtt25.Dial(boot, csqtt25.ClientConfig{
		Password: cfg.CSQTTPassword, Workers: workers, Mode: csqtt25.ModeUnified,
		Keys: csqtt25.KeysAuto, Dial: s.dialRelay,
		Deliver: func(pkt []byte) {
			select {
			case s.down <- pkt:
			default:
			}
		},
		WriteBound: csqtt25.DefaultWriteBound, WakeWindow: 10 * time.Second,
		Logf: func(format string, args ...any) {
			msg := fmt.Sprintf(format, args...)
			if strings.Contains(msg, "configuration:") || strings.Contains(msg, "agrees to") {
				s.log(msg)
			}
		},
	})
	if err != nil {
		if strings.Contains(err.Error(), "no configuration from the server") {
			err = fmt.Errorf("%w — проверьте пароль CSQTT и что клиент создан в панели сервера", err)
		}
		s.fail(err)
		return
	}
	s.mu.Lock()
	s.engine = engine
	conf := engine.Config()
	s.mu.Unlock()

	// Periodic diagnostics: shows exactly whether streams are live, whether
	// the server asks for repairs, and whether auth fails.
	go func() {
		t := time.NewTicker(10 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-t.C:
				st := engine.Stats()
				s.log(fmt.Sprintf("csqtt: workers=%d target=%d ready=%d live=%d sessions=%d restarts=%d authFail=%d noStream=%d repairs=%d probes=%d txPkt=%d rxPkt=%d",
					st.Workers, st.Target, st.Ready, st.Live, st.Sessions, st.Restarts, st.AuthFailures, st.NoStream, st.Repairs, st.Probes, st.TxPackets, st.RxPackets))
			}
		}
	}()

	mtu := cfg.MTU
	if mtu < 576 || mtu > 9000 {
		mtu = 1400
	}
	if err := s.openTUN(mtu, conf.TunnelIP, conf.DNS); err != nil {
		s.fail(err)
		engine.Close()
		return
	}
	if s.iface != nil {
		// Pin every TURN relay the pool already dialed to the physical
		// gateway BEFORE taking over the default route. Otherwise the TURN
		// sockets loop back into our own tunnel (runaway TX, no RX).
		if s.pool != nil {
			var hosts []string
			s.pool.mu.Lock()
			for _, slot := range s.pool.slots {
				if h, _, err := net.SplitHostPort(slot.cred.Address); err == nil && h != "" {
					hosts = append(hosts, h)
				}
			}
			s.pool.mu.Unlock()
			s.iface.pinPhysical(hosts...)
		}
		s.iface.installDefault()
	}
	s.setState(2)
	s.log(fmt.Sprintf("CSQTT готов: %s, DNS %s, MTU %d", conf.TunnelIP, conf.DNS, mtu))

	go func() {
		buffers := [][]byte{make([]byte, 65535)}
		sizes := []int{0}
		for {
			n, err := s.devTun.Read(buffers, sizes, 0)
			if err != nil {
				if s.ctx.Err() == nil {
					s.fail(errors.New("Не удалось прочитать VPN-интерфейс"))
				}
				return
			}
			for i := 0; i < n; i++ {
				if sizes[i] > 0 {
					_ = engine.Send(buffers[i][:sizes[i]])
				}
			}
		}
	}()
	go func() {
		logged := 0
		for {
			select {
			case <-s.ctx.Done():
				return
			case pkt := <-s.down:
				if logged < 30 && len(pkt) >= 20 {
					logged++
					src := net.IP(pkt[12:16])
					dst := net.IP(pkt[16:20])
					proto := pkt[9]
					sport, dport := 0, 0
					if (proto == 6 || proto == 17) && len(pkt) >= 24 {
						sport = int(pkt[20])<<8 | int(pkt[21])
						dport = int(pkt[22])<<8 | int(pkt[23])
					}
					s.log(fmt.Sprintf("down#%d %d B %s:%d -> %s:%d proto %d", logged, len(pkt), src, sport, dst, dport, proto))
				}
				if _, err := s.devTun.Write([][]byte{pkt}, 0); err != nil {
					if s.ctx.Err() == nil {
						s.fail(errors.New("Не удалось записать VPN-пакет"))
					}
					return
				}
			}
		}
	}()

	select {
	case <-s.ctx.Done():
	case <-engine.Done():
		if err := engine.Err(); err != nil {
			s.fail(err)
		}
	}
}

func (s *Session) runProxy() {
	cfg := s.cfg
	wrapKey, err := decodeWrapKey(cfg.UseWrap, cfg.WrapKeyHex)
	if err != nil {
		s.fail(err)
		return
	}
	p := proxy.NewProxy(proxy.Config{
		PeerAddr: cfg.PeerAddr, TurnServer: cfg.TurnServer, TurnPort: cfg.TurnPort,
		VKLink: linksText(s.cfg.Calls), UseDTLS: cfg.UseDTLS, UseUDP: cfg.UseUDP,
		UseWrap: cfg.UseWrap, WrapKey: wrapKey, UseSrtp: cfg.UseSrtp,
		UseWrapA: cfg.UseWrapA, WrapAPassword: cfg.WrapAPassword, DeviceID: cfg.DeviceID,
		NumConns: cfg.NumConns, CredPoolCooldown: time.Duration(cfg.CredPoolCooldownSeconds) * time.Second,
		CredCacheMode: cfg.CredentialCacheMode,
	})
	bind := turnbind.NewTURNBind(p)
	mtu := cfg.MTU
	if mtu < 576 || mtu > 9000 {
		mtu = 1280
	}

	settings := cfg.WGConfig
	tunnelIP, tunnelDNS := "", ""
	// Accept wg-quick/AMNEZIA .conf text, not just raw UAPI.
	if strings.Contains(strings.ToLower(cfg.WGConfig), "[interface]") {
		var cfgMTU int
		settings, tunnelIP, tunnelDNS, cfgMTU = wgQuickToUAPI(cfg.WGConfig)
		if cfgMTU > 0 {
			mtu = cfgMTU
		}
	}

	// WDTT (WRAP-A): start the proxy, then read the server-minted WireGuard
	// provision before bringing the interface up. No user keys are required.
	if cfg.UseWrapA {
		if err := p.Start(); err != nil {
			s.fail(fmt.Errorf("WDTT start: %w", err))
			return
		}
		prov, err := p.WaitWrapAProvision(30 * time.Second)
		if err != nil {
			s.fail(fmt.Errorf("WDTT provision: %w", err))
			p.StopWithTimeout(2 * time.Second)
			return
		}
		if settings == "" {
			settings = prov.UAPIConfig()
		}
		tunnelIP = prov.Address
		tunnelDNS = prov.DNS
		if prov.MTU > 0 {
			mtu = prov.MTU
		}
	}

	if err := s.openTUN(mtu, tunnelIP, tunnelDNS); err != nil {
		s.fail(err)
		p.StopWithTimeout(2 * time.Second)
		return
	}
	dev := device.NewDevice(s.devTun, bind, &device.Logger{
		Verbosef: func(string, ...any) {},
		Errorf:   func(format string, args ...any) { log.Printf("wg ERROR: "+format, args...) },
	})
	if settings == "" {
		s.fail(errors.New("Нет WireGuard-конфигурации для этого профиля"))
		dev.Close()
		return
	}
	if err := dev.IpcSet(settings); err != nil {
		s.fail(fmt.Errorf("WireGuard config: %w", err))
		dev.Close()
		return
	}
	if err := dev.Up(); err != nil {
		s.fail(fmt.Errorf("WireGuard up: %w", err))
		dev.Close()
		return
	}
	s.mu.Lock()
	s.transport = p
	s.bind = bind
	s.dev = dev
	s.mu.Unlock()
	// Bootstrap is done (dev.Up succeeded); now take over the default route.
	if s.iface != nil {
		// Pin every transport endpoint we know about — peer, TURN server, and
		// DION API/relay hosts — to the physical gateway. Otherwise their
		// sockets loop back into the Wintun adapter.
		extra := []string{
			"dion.vc", "api.dion.vc", "api-clients.dion.vc",
			"vk.ru", "vk.com", "api.vk.ru", "api.vk.com", "login.vk.ru",
		}
		if p != nil {
			if ip := p.TURNServerIP(); ip != "" {
				extra = append(extra, ip)
			}
		}
		s.iface.pinPhysical(extra...)
		s.iface.installDefault()
	}
	s.setState(2)
	s.log("Туннель установлен")
	<-s.ctx.Done()
}

func decodeWrapKey(useWrap bool, hexStr string) ([]byte, error) {
	if !useWrap {
		return nil, nil
	}
	hexStr = strings.Map(func(r rune) rune {
		switch r {
		case ' ', '\t', '\n', '\r':
			return -1
		}
		return r
	}, hexStr)
	key, err := hex.DecodeString(hexStr)
	if err != nil || len(key) != 32 {
		return nil, errors.New("Неверный WRAP-ключ: нужен 32 байта в hex")
	}
	return key, nil
}

func callHash(link string) string {
	const prefix = "/call/join/"
	idx := strings.Index(link, prefix)
	if idx < 0 {
		return ""
	}
	return strings.Trim(link[idx+len(prefix):], "/")
}

func linksText(links []string) string { return strings.Join(links, ",") }

func hostPort(addr string) string {
	if addr == "" {
		return "127.0.0.1:9000"
	}
	if _, _, err := net.SplitHostPort(addr); err == nil {
		return addr
	}
	return net.JoinHostPort(addr, "9000")
}

func (s *Session) log(message string) {
	emit("log", map[string]any{"level": "info", "tag": "engine", "message": message})
}

func (s *Session) fail(err error) {
	if s.ctx.Err() != nil {
		return
	}
	message := err.Error()
	var captcha *proxy.CaptchaRequiredError
	var unavailable *proxy.CallUnavailableError
	if errors.As(err, &captcha) {
		message = "VK запросил капчу. Войдите в VK в настройках и повторите подключение"
	}
	if errors.As(err, &unavailable) {
		message = fmt.Sprintf("VK отклонил звонок (код %d). Обновите ссылку клиента", unavailable.Code)
	}
	s.mu.Lock()
	s.failure = message
	s.mu.Unlock()
	s.setState(3)
	emit("event", map[string]any{"type": "error", "message": message})
	s.cancel()
}

func (s *Session) pathChange() {
	s.mu.Lock()
	e, dion, transport := s.engine, s.dion, s.transport
	s.mu.Unlock()
	if dion != nil {
		dion.CheckDeadline()
	}
	if transport != nil {
		transport.OnPathChange()
	}
	if e != nil {
		e.OnPathChange()
	}
}

func (s *Session) setBypass(enabled bool) error {
	if s.iface == nil {
		return errors.New("Нет активного интерфейса")
	}
	return s.iface.setBypass(enabled)
}

func status() map[string]any {
	current.Lock()
	s := current.session
	current.Unlock()
	result := map[string]any{"state": "disconnected", "workers": 0, "up": 0, "down": 0}
	if s == nil {
		return result
	}
	switch s.stateValue() {
	case 1:
		result["state"] = "connecting"
	case 2:
		result["state"] = "connected"
	case 3:
		result["state"] = "error"
	}
	result["started_at"] = s.startedAt.UnixMilli()
	s.mu.Lock()
	failure, bypass := s.failure, false
	if s.iface != nil {
		bypass = s.iface.bypass
	}
	engine, transport, dion := s.engine, s.transport, s.dion
	s.mu.Unlock()
	if failure != "" {
		result["error"] = failure
	}
	result["bypass"] = bypass
	if engine != nil {
		st := engine.Stats()
		result["up"], result["down"] = st.TxBytes, st.RxBytes
		result["workers"] = st.Live
		result["target"] = st.Target
	}
	if transport != nil {
		st := transport.GetStats()
		result["up"], result["down"], result["workers"] = st.TxBytes, st.RxBytes, st.ActiveConns
		result["call_url"] = st.CallURL
		result["relay_ip"] = s.peer.IP.String()
	} else if dion != nil {
		result["call_url"] = dion.CallURL()
	}
	return result
}

func stopCurrent() {
	stopCurrentReason("shutdown")
}

func stopCurrentReason(reason string) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("stopCurrent: recovered %v", r)
		}
	}()
	proxy.SetDialHook(nil)
	current.Lock()
	s := current.session
	current.session = nil
	current.Unlock()
	if s == nil {
		return
	}
	log.Printf("stopCurrent reason=%s", reason)
	start := time.Now()
	if s.transport != nil {
		s.transport.StopWithTimeout(2 * time.Second)
	}
	if s.engine != nil {
		s.engine.Close()
	}
	if s.dev != nil {
		s.dev.Close()
	}
	// CSQTT has no WireGuard device owning the TUN: close Wintun explicitly,
	// otherwise the adapter session leaks and the next connection is dead.
	if s.devTun != nil && s.dev == nil {
		_ = s.devTun.Close()
		s.devTun = nil
	}
	if s.iface != nil {
		s.iface.cleanup()
	}
	s.cancel()
	select {
	case <-s.done:
	case <-time.After(4 * time.Second):
		log.Printf("предупреждение: сессия не завершилась за 4с")
	}
	log.Printf("сессия остановлена за %s", time.Since(start).Round(time.Millisecond))
}

// interfaceState holds the Wintun adapter and its routing journal.
type interfaceState struct {
	name       string
	address    string
	bypass     bool
	physical   physicalRoute
	exceptions []string
	pinned     map[string]bool
	mu         sync.Mutex
}

func (s *Session) openTUN(mtu int, tunnelIP, dns string) error {
	const name = "VBridge"
	dev, err := tun.CreateTUN(name, mtu)
	if err != nil {
		return fmt.Errorf("не удалось создать TUN-адаптер (нужен WireGuard for Windows / wintun.dll, права администратора): %w", err)
	}
	adapterName, err := dev.Name()
	if err != nil {
		dev.Close()
		return fmt.Errorf("не удалось получить имя адаптера: %w", err)
	}
	iface := &interfaceState{name: adapterName, address: tunnelIP, pinned: map[string]bool{}}
	peerIP := ""
	if s.peer != nil {
		peerIP = s.peer.IP.String()
	}
	iface.configure(tunnelIP, dns, peerIP)
	s.mu.Lock()
	s.devTun = dev
	s.iface = iface
	s.mu.Unlock()
	// Route every proxy dial's destination through the physical gateway before
	// its first packet. This is the platform equivalent of iOS NE sockets being
	// exempt from their own tunnel; it also covers DION's TURN rotation.
	proxy.SetDialHook(func(_ string, address string) error {
		iface.pinDestination(address)
		return nil
	})
	return nil
}

