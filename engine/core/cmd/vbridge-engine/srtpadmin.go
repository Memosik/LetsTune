// SPDX-License-Identifier: GPL-3.0-only
// Server administration over SSH: SRTP clients/tuning/deploy and the CSQTT
// 2.5 deploy, using the official scripts from the reference app.
package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

//go:embed tune-srtp.sh
var tuneScript string

//go:embed srtp-deploy.sh
var deployScript string

//go:embed csqtt-deploy.sh
var csqttDeployScript string

//go:embed subserver.py
var subServerScript string

type srtpAdminRequest struct {
	Action    string `json:"action"` // list | create | delete | tune | deploy | detect
	Kind      string `json:"kind"`   // deploy: srtp | csqtt
	Host      string `json:"host"`
	User      string `json:"user"`
	Password  string `json:"password"`
	Port      int    `json:"port"`
	Label     string `json:"label"`
	ClientID  string `json:"clientId"`
	Reinstall bool   `json:"reinstall"`

	// Deploy parameters (the server's own ports/credentials).
	PeerPort     int    `json:"peerPort"`
	WebPort      int    `json:"webPort"`
	WebUser      string `json:"webUser"`
	WebPassword  string `json:"webPassword"`
	MainPassword string `json:"mainPassword"`
	DNS          string `json:"dns"`

	// Subscription (multilink) parameters.
	Token   string `json:"token"`
	SubPort int    `json:"subPort"`
	Payload string `json:"payload"`
}

const (
	srtpReleaseAmd64 = "https://github.com/anton48/vk-turn-proxy/releases/download/srtp-build440/server-linux-amd64"
	srtpReleaseArm64 = "https://github.com/anton48/vk-turn-proxy/releases/download/srtp-build440/server-linux-arm64"
	srtpSHA256Amd64  = "52aecde3b7b161789c6275abbba775a98600b786305ddb02c1880db10dae734c"
	srtpSHA256Arm64  = "a69262b6e2a7019bbff19be74309adfd0a8de0e4014b25f4ecd90132afdadde8"

	csqttSHA256Amd64 = "e6f5b785feda10991060f6ac024a8faf5e740b168a991ab2a0e065505b215e8c"
	csqttSHA256Arm64 = "d8930e19d628dec7715def67c6cc7a9a2d66120bbb7559b2db403763fa6fc73e"
)

// deployScriptCommand builds the remote shell that fetches the pinned SRTP
// server binary (verified by sha256) and runs the official deploy script.
func deployScriptCommand(req srtpAdminRequest) string {
	action := "install"
	pre := ""
	if req.Reinstall {
		pre = "bash /tmp/srtp-deploy.sh uninstall >/dev/null 2>&1 || true\n"
	}
	payload := base64.StdEncoding.EncodeToString([]byte(deployScript))
	port := req.PeerPort
	if port == 0 {
		port = 57000
	}
	return fmt.Sprintf(`set -e
printf 'DPkg::Lock::Timeout "180";\n' > /tmp/lt-apt.conf
export APT_CONFIG=/tmp/lt-apt.conf
export DEBIAN_FRONTEND=noninteractive
# A previous interrupted apt run leaves dpkg half-configured (exit 100).
systemctl stop unattended-upgrades >/dev/null 2>&1 || true
for _ in $(seq 1 90); do fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 || break; sleep 5; done
dpkg --configure -a >/dev/null 2>&1 || true
apt-get -f install -y -qq >/dev/null 2>&1 || true
# Pick a free SRTP port pair instead of failing when the requested one is busy.
PORT=%d
WGPORT=$((PORT + 1))
if ! systemctl is-active --quiet vbridge-srtp; then
  while ss -lunp 2>/dev/null | grep -q ":$PORT "; do echo "Порт UDP $PORT занят, беру следующий свободный"; PORT=$((PORT + 1)); done
  WGPORT=$((PORT + 1))
  while ss -lunp 2>/dev/null | grep -q ":$WGPORT "; do WGPORT=$((WGPORT + 1)); done
fi
echo "SRTP: DTLS UDP $PORT, WG loopback $WGPORT"
ARCH=$(uname -m)
if [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ]; then
  URL='%s'; SHA='%s'
else
  URL='%s'; SHA='%s'
fi
command -v curl >/dev/null 2>&1 || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl; }
curl -fsSL -o /tmp/srtp-server "$URL"
echo "$SHA  /tmp/srtp-server" | sha256sum -c -
printf '%%s' '%s' | base64 -d > /tmp/srtp-deploy.sh
chmod +x /tmp/srtp-deploy.sh
%s
SRTP_PUBLIC_HOST=%s SRTP_DTLS_PORT=$PORT SRTP_WG_PORT=$WGPORT bash /tmp/srtp-deploy.sh %s
systemctl is-active --quiet vbridge-srtp || { echo 'ERROR: vbridge-srtp не запустился после установки'; systemctl status vbridge-srtp --no-pager -l | tail -15; exit 1; }
systemctl start unattended-upgrades >/dev/null 2>&1 || true
`, port, srtpReleaseArm64, srtpSHA256Arm64, srtpReleaseAmd64, srtpSHA256Amd64,
		payload, pre, shellQuote(req.Host), action)
}

func assetsDir() string {
	exe, err := os.Executable()
	if err != nil {
		exe = os.Args[0]
	}
	return filepath.Join(filepath.Dir(exe), "..", "assets")
}

// csqttDeployCommand returns the remote shell and the binary to stream on its
// stdin. The CSQTT server binary is shipped with the app (the upstream release
// only publishes Android APKs), and its sha256 is re-checked on the server.
func csqttDeployCommand(client *ssh.Client, req srtpAdminRequest) (string, []byte, error) {
	archSession, err := client.NewSession()
	if err != nil {
		return "", nil, err
	}
	archOut, _ := archSession.Output("uname -m")
	archSession.Close()
	arch := strings.TrimSpace(string(archOut))
	asset, wantSHA := "csqtt-linux-amd64", csqttSHA256Amd64
	if strings.Contains(arch, "aarch64") || strings.Contains(arch, "arm64") {
		asset, wantSHA = "csqtt-linux-arm64", csqttSHA256Arm64
	}
	binary, err := os.ReadFile(filepath.Join(assetsDir(), asset))
	if err != nil {
		return "", nil, fmt.Errorf("сервер CSQTT не найден в ресурсах приложения (%s): %w", asset, err)
	}
	sum := sha256.Sum256(binary)
	if hex.EncodeToString(sum[:]) != wantSHA {
		return "", nil, fmt.Errorf("контрольная сумма %s не совпадает", asset)
	}

	peer, web := req.PeerPort, req.WebPort
	if peer == 0 {
		peer = 46000
	}
	if web == 0 {
		web = 46002
	}
	// Pick free ports when the requested ones are busy (unless CSQTT already runs).
	if probeSess, perr := client.NewSession(); perr == nil {
		if pout, oerr := probeSess.Output("systemctl is-active vbridge-csqtt 2>/dev/null; echo ---UDP---; ss -lunp 2>/dev/null; echo ---TCP---; ss -ltnp 2>/dev/null"); oerr == nil {
			lines := strings.Split(string(pout), "\n")
			if len(lines) > 0 && strings.TrimSpace(lines[0]) != "active" {
				occupied := map[int]bool{}
				for _, ln := range lines[1:] {
					for _, m := range regexp.MustCompile(`:(\d+)\b`).FindAllStringSubmatch(ln, -1) {
						if n, aerr := strconv.Atoi(m[1]); aerr == nil {
							occupied[n] = true
						}
					}
				}
				freePort := func(start int) int {
					p := start
					for occupied[p] || p == req.Port {
						p++
					}
					return p
				}
				peer = freePort(peer)
				web = freePort(web)
				if web == peer {
					web = freePort(web + 1)
				}
			}
		}
		probeSess.Close()
	}
	if peer == web || peer == req.Port || web == req.Port {
		return "", nil, fmt.Errorf("порты туннеля, панели и SSH должны различаться (SSH %d)", req.Port)
	}
	main := req.MainPassword
	if main == "" {
		main = req.WebPassword
	}
	if main == "" {
		main = randomHex(12)
	}
	webUser := req.WebUser
	if webUser == "" {
		webUser = "admin"
	}
	webPass := req.WebPassword
	if webPass == "" {
		webPass = main
	}
	dns := req.DNS
	if dns == "" {
		dns = "1.1.1.1"
	}
	cfgJSON, _ := json.Marshal(map[string]any{
		"peer_port": peer, "web_port": web, "ssh_port": req.Port,
		"main_password": main, "web_user": webUser, "web_password": webPass, "dns": dns,
	})
	cfgB64 := base64.StdEncoding.EncodeToString(cfgJSON)
	scriptB64 := base64.StdEncoding.EncodeToString([]byte(csqttDeployScript))

	pre := ""
	if req.Reinstall {
		pre = "bash /tmp/csqtt-deploy.sh uninstall >/dev/null 2>&1 || true\n"
	}
	command := fmt.Sprintf(`set -e
printf 'DPkg::Lock::Timeout "180";\n' > /tmp/lt-apt.conf
export APT_CONFIG=/tmp/lt-apt.conf
export DEBIAN_FRONTEND=noninteractive
systemctl stop unattended-upgrades >/dev/null 2>&1 || true
for _ in $(seq 1 90); do fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 || break; sleep 5; done
dpkg --configure -a >/dev/null 2>&1 || true
apt-get -f install -y -qq >/dev/null 2>&1 || true
echo "CSQTT: peer UDP %d, web TCP %d (свободные выбраны при деплое)"
cat > /tmp/csqtt
chmod 700 /tmp/csqtt
printf '%%s' '%s' | base64 -d > /tmp/vbridge-csqtt-config.json
printf '%%s' '%s' | base64 -d > /tmp/csqtt-deploy.sh
%s
CSQTT_BINARY_SHA256=%s bash /tmp/csqtt-deploy.sh install
systemctl is-active --quiet vbridge-csqtt || { echo 'ERROR: vbridge-csqtt не запустился после установки'; systemctl status vbridge-csqtt --no-pager -l | tail -15; exit 1; }
systemctl start unattended-upgrades >/dev/null 2>&1 || true
`, peer, web, cfgB64, scriptB64, pre, wantSHA)
	return command, binary, nil
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("pw%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func runSRTPAdmin(req srtpAdminRequest) (json.RawMessage, error) {
	req.Action = strings.ToLower(strings.TrimSpace(req.Action))
	req.Kind = strings.ToLower(strings.TrimSpace(req.Kind))
	req.Host = strings.TrimSpace(req.Host)
	req.User = strings.TrimSpace(req.User)
	req.Label = strings.TrimSpace(req.Label)
	req.ClientID = strings.TrimSpace(req.ClientID)
	if req.User == "" {
		req.User = "root"
	}
	if req.Port == 0 {
		req.Port = 22
	}
	if req.Host == "" || req.Password == "" {
		return nil, fmt.Errorf("укажите IP сервера и пароль SSH")
	}

	cfg := &ssh.ClientConfig{
		User:            req.User,
		Auth:            []ssh.AuthMethod{ssh.Password(req.Password)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         15 * time.Second,
	}
	client, err := ssh.Dial("tcp", net.JoinHostPort(req.Host, fmt.Sprint(req.Port)), cfg)
	if err != nil {
		return nil, fmt.Errorf("SSH: %w", err)
	}
	defer client.Close()

	command := ""
	var stdin io.Reader = strings.NewReader("")
	const clientTool = "/usr/local/sbin/vbridge-srtp-client"
	requireTool := fmt.Sprintf(`[ -x %s ] || { printf '{"ok":false,"message":"SRTP не установлен на сервере"}\n'; exit 0; }; `, clientTool)
	switch req.Action {
	case "list":
		command = requireTool + clientTool + " list"
	case "create":
		if req.Label == "" {
			return nil, fmt.Errorf("укажите имя клиента")
		}
		label := base64.StdEncoding.EncodeToString([]byte(req.Label))
		command = requireTool + fmt.Sprintf("%s create %s", clientTool, shellQuote(label))
	case "delete":
		if req.ClientID == "" {
			return nil, fmt.Errorf("не выбран клиент")
		}
		command = requireTool + fmt.Sprintf("%s delete %s", clientTool, shellQuote(req.ClientID))
	case "info":
		// One SSH round-trip for everything the server card shows. Presence is
		// decided by the installed files/services, ports are read from the
		// server's own configuration (they exist even when a service is down).
		command = `python3 - <<'PY'
import json, os, re, subprocess
def run(cmd):
    try:
        return subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=15).stdout
    except Exception:
        return ''
def ss_port(pattern, tcp=False):
    flag = '-ltnp' if tcp else '-lunp'
    out = run("ss %s 2>/dev/null | grep -iE '%s' | grep -oE ':[0-9]+' | head -1" % (flag, pattern)).strip()
    return int(out[1:]) if out.startswith(':') and out[1:].isdigit() else 0

# --- SRTP ---
srtp_installed = os.path.exists('/usr/local/bin/vbridge-srtp-server') or os.path.exists('/etc/systemd/system/vbridge-srtp.service')
srtp_port = 0
try:
    unit = open('/etc/systemd/system/vbridge-srtp.service').read()
    m = re.search(r'-listen\s+\S*:(\d+)', unit)
    if m:
        srtp_port = int(m.group(1))
except Exception:
    pass
if not srtp_port:
    srtp_port = ss_port('vbridge-srtp')
srtp_state = run('systemctl is-active vbridge-srtp 2>/dev/null').strip()

# --- CSQTT ---
csqtt_installed = os.path.exists('/opt/vbridge-csqtt/csqtt')
csqtt_port = 0
web_port = 0
web_user = ''
web_password = ''
try:
    d = json.load(open('/opt/vbridge-csqtt/config/deploy.json'))
    csqtt_port = int(d.get('peer_port') or 0)
    web_port = int(d.get('web_port') or 0)
    web_user = d.get('web_user') or ''
    web_password = d.get('web_password') or ''
except Exception:
    pass
if not csqtt_port:
    csqtt_port = ss_port('vbridge-csqtt|csqtt')
if not web_port:
    web_port = ss_port('vbridge-csqtt|csqtt', tcp=True)
csqtt_state = run('systemctl is-active vbridge-csqtt 2>/dev/null').strip()

# --- clients of the SRTP server tool ---
raw = run('/usr/local/sbin/vbridge-srtp-client list')
try:
    clients = (json.loads(raw) or {}).get('clients', [])
except Exception:
    clients = []

print(json.dumps({'ok': True, 'message': 'OK',
                  'srtp_installed': srtp_installed, 'srtp_port': srtp_port, 'srtp_state': srtp_state,
                  'csqtt_installed': csqtt_installed, 'csqtt_port': csqtt_port, 'csqtt_state': csqtt_state,
                  'web_port': web_port, 'web_user': web_user, 'web_password': web_password,
                  'clients': clients}))
PY`
	case "panel.clients":
		// Read all CSQTT panel accounts (name, IP, traffic, csqtt:// link) so
		// they can be copied or imported without opening the web panel.
		command = fmt.Sprintf(`python3 - <<'PY'
import base64, http.cookiejar, json, ssl, urllib.request
cfg = {}
try:
    cfg = json.load(open('/opt/vbridge-csqtt/config/deploy.json'))
except Exception:
    pass
user = base64.b64decode('%s').decode() or cfg.get('web_user', 'admin')
pw = base64.b64decode('%s').decode() or cfg.get('web_password', '')
port = int(cfg.get('web_port') or 46002)
ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE
opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx),
                                     urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
enc = 'c1:' + base64.b64encode(bytes(b + 47 for b in user.encode())).decode()
body = json.dumps({'user': enc, 'pass': pw}).encode()
base = 'https://127.0.0.1:%%d' %% port
opener.open(urllib.request.Request(base + '/api/login', data=body,
                                   headers={'Content-Type': 'application/json'}))
accounts = json.loads(opener.open(base + '/api/clients').read())
rows = [{'name': a.get('name') or '', 'ip': a.get('ip') or '', 'link': a.get('link') or '',
         'up': a.get('up') or 0, 'down': a.get('down') or 0, 'active': bool(a.get('active'))}
        for a in accounts]
print(json.dumps({'ok': True, 'message': 'OK', 'accounts': rows}))
PY`, base64.StdEncoding.EncodeToString([]byte(req.WebUser)), base64.StdEncoding.EncodeToString([]byte(req.WebPassword)))
	case "detect":
		// Read the real listening ports from the server instead of trusting a
		// port typed in the UI (CSQTT and SRTP listen on different ones).
		command = `SRTP=$(ss -lunp 2>/dev/null | grep -i 'vbridge-srtp' | grep -oE ':[0-9]+' | head -1 | tr -d ':'); ` +
			`CSQTT=$(ss -lunp 2>/dev/null | grep -iE 'vbridge-csqtt|csqtt' | grep -oE ':[0-9]+' | head -1 | tr -d ':'); ` +
			`SRTP_ST=$(systemctl is-active vbridge-srtp 2>/dev/null || true); ` +
			`CSQTT_ST=$(systemctl is-active vbridge-csqtt 2>/dev/null || true); ` +
			`printf '{"ok":true,"message":"OK","srtp_port":%s,"csqtt_port":%s,"srtp_state":"%s","csqtt_state":"%s"}\n' "${SRTP:-0}" "${CSQTT:-0}" "$SRTP_ST" "$CSQTT_ST"`
	case "tune":
		// Apply the SRTP server tuning script (buffers, service flags, log rotation).
		command = "bash -s"
		stdin = strings.NewReader(tuneScript)
	case "panel":
		// Change the CSQTT web-panel credentials on the server, not just locally.
		if req.WebUser == "" || req.WebPassword == "" {
			return nil, fmt.Errorf("укажите логин и пароль панели")
		}
		ub := base64.StdEncoding.EncodeToString([]byte(req.WebUser))
		pb := base64.StdEncoding.EncodeToString([]byte(req.WebPassword))
		command = fmt.Sprintf(`set -e
[ -f /opt/vbridge-csqtt/config/csqtt.env ] || { echo 'CSQTT не установлен на сервере' >&2; exit 1; }
U=%s P=%s python3 - <<'PY'
import base64, json, os
u = base64.b64decode(os.environ['U']).decode()
p = base64.b64decode(os.environ['P']).decode()
path = '/opt/vbridge-csqtt/config/csqtt.env'
lines = []
for line in open(path):
    if line.startswith('CSQTT_WEB_USER='):
        line = 'CSQTT_WEB_USER=' + json.dumps(u) + '\n'
    elif line.startswith('CSQTT_WEB_PASS='):
        line = 'CSQTT_WEB_PASS=' + json.dumps(p) + '\n'
    lines.append(line)
open(path, 'w').writelines(lines)
try:
    cfg = '/opt/vbridge-csqtt/config/deploy.json'
    d = json.load(open(cfg))
    d['web_user'], d['web_password'] = u, p
    json.dump(d, open(cfg, 'w'))
except Exception:
    pass
PY
systemctl restart vbridge-csqtt
printf '{"ok":true,"message":"Доступ к панели обновлён"}\n'
`, ub, pb)
	case "sub.list":
		// List multilinks stored on this VPS (central API store + legacy files),
		// so another PC with this server added can load them on demand.
		command = `python3 - <<'PY'
import json, os
d = '/opt/letstune-sub'
store = {}
try:
    data = json.load(open(os.path.join(d, 'subscriptions.json'), encoding='utf-8'))
    if isinstance(data, dict):
        store = data
except Exception:
    pass
try:
    for name in os.listdir(d):
        if name.endswith('.json') and name != 'subscriptions.json':
            tok = name[:-5]
            if tok and tok not in store:
                try:
                    payload = json.load(open(os.path.join(d, name), encoding='utf-8'))
                    store[tok] = {'name': payload.get('name', ''), 'updatedAt': payload.get('updatedAt', 0), 'expiresAt': payload.get('expiresAt'), 'servers': payload.get('servers', [])}
                except Exception:
                    pass
except Exception:
    pass
rows = []
for tok, e in store.items():
    if not isinstance(e, dict):
        continue
    servers = e.get('servers') or []
    rows.append({'token': tok, 'name': e.get('name', ''), 'updatedAt': e.get('updatedAt', 0), 'expiresAt': e.get('expiresAt'), 'entryIds': [s.get('id') for s in servers if isinstance(s, dict) and s.get('id')], 'serversCount': len(servers)})
print(json.dumps({'ok': True, 'message': 'OK', 'subscriptions': rows}, ensure_ascii=False))
PY`
	case "sub.publish":
		// Publish a multilink into the central store on this VPS; the
		// letstune-sub API server serves it dynamically at /sub/<token>
		// (legacy /<token>.json URLs keep working from the same store).
		// The token is the capability (128-bit unguessable), like Happ URLs.
		if !validSubToken(req.Token) {
			return nil, fmt.Errorf("неверный токен подписки")
		}
		if req.Payload == "" {
			return nil, fmt.Errorf("пустая подписка")
		}
		subPort := req.SubPort
		if subPort == 0 {
			subPort = 18080
		}
		payloadB64 := base64.StdEncoding.EncodeToString([]byte(req.Payload))
		serverB64 := base64.StdEncoding.EncodeToString([]byte(subServerScript))
		command = fmt.Sprintf(`set -e
printf 'DPkg::Lock::Timeout "180";\n' > /tmp/lt-apt.conf
export APT_CONFIG=/tmp/lt-apt.conf
export DEBIAN_FRONTEND=noninteractive
dpkg --configure -a >/dev/null 2>&1 || true
apt-get -f install -y -qq >/dev/null 2>&1 || true
command -v python3 >/dev/null 2>&1 || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3; }
PORT=%d
if ss -ltnp 2>/dev/null | grep -q ":$PORT " && ! systemctl is-active --quiet letstune-sub; then
  echo "ОШИБКА: TCP-порт $PORT уже занят другим сервисом:"; ss -ltnp | grep ":$PORT "; exit 1
fi
mkdir -p /opt/letstune-sub
printf '%%s' '%s' | base64 -d > /opt/letstune-sub/server.py
chmod 755 /opt/letstune-sub/server.py
TOKEN=%s PAYLOAD_B64=%s python3 - <<'PY'
import base64, json, os
d = '/opt/letstune-sub'
os.makedirs(d, exist_ok=True)
p = os.path.join(d, 'subscriptions.json')
store = {}
try:
    data = json.load(open(p, encoding='utf-8'))
    if isinstance(data, dict):
        store = data
except Exception:
    pass
payload = json.loads(base64.b64decode(os.environ['PAYLOAD_B64']))
tok = os.environ['TOKEN']
store[tok] = {'name': payload.get('name', ''), 'updatedAt': payload.get('updatedAt', 0), 'expiresAt': payload.get('expiresAt'), 'servers': payload.get('servers', [])}
tmp = p + '.tmp'
with open(tmp, 'w', encoding='utf-8') as f:
    json.dump(store, f, ensure_ascii=False)
os.replace(tmp, p)
PY
cat > /etc/systemd/system/letstune-sub.service <<'UNIT'
[Unit]
Description=LetsTune subscription (multilink) API server
After=network.target

[Service]
ExecStart=/usr/bin/python3 /opt/letstune-sub/server.py %d
Restart=always
RestartSec=3
Environment=PYTHONUNBUFFERED=1

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable letstune-sub >/dev/null 2>&1 || true
systemctl restart letstune-sub
sleep 1
systemctl is-active --quiet letstune-sub || { echo 'ERROR: letstune-sub не запустился'; systemctl status letstune-sub --no-pager -l | tail -10; exit 1; }
curl -fsS http://127.0.0.1:%d/health >/dev/null || { echo 'ERROR: API не отвечает на /health'; journalctl -u letstune-sub -n 20 --no-pager; exit 1; }
printf '{"ok":true,"message":"OK"}'
`, subPort, serverB64, shellQuote(req.Token), payloadB64, subPort, subPort)
	case "sub.delete":
		if !validSubToken(req.Token) {
			return nil, fmt.Errorf("неверный токен подписки")
		}
		command = fmt.Sprintf(`TOKEN=%s python3 - <<'PY'
import json, os
p = '/opt/letstune-sub/subscriptions.json'
store = {}
try:
    data = json.load(open(p, encoding='utf-8'))
    if isinstance(data, dict):
        store = data
except Exception:
    pass
store.pop(os.environ['TOKEN'], None)
tmp = p + '.tmp'
with open(tmp, 'w', encoding='utf-8') as f:
    json.dump(store, f, ensure_ascii=False)
os.replace(tmp, p)
PY
rm -f %s
printf '{"ok":true,"message":"OK"}'
`, shellQuote(req.Token), shellQuote("/opt/letstune-sub/"+req.Token+".json"))
	case "restart":
		if req.Kind != "srtp" && req.Kind != "csqtt" {
			return nil, fmt.Errorf("укажите протокол: srtp или csqtt")
		}
		svc := "vbridge-srtp"
		if req.Kind == "csqtt" {
			svc = "vbridge-csqtt"
		}
		command = "systemctl cat " + shellQuote(svc) + " >/dev/null 2>&1 || { printf '{\"ok\":false,\"message\":\"Сервис не установлен на сервере\"}'; exit 0; }; " +
			"systemctl restart " + shellQuote(svc) + " 2>&1; sleep 1; ST=$(systemctl is-active " + shellQuote(svc) + " 2>/dev/null || true); " +
			"printf '{\"ok\":true,\"message\":\"OK\",\"state\":\"%s\"}' \"$ST\""
	case "deploy":
		if req.Kind == "csqtt" {
			cmd, binary, err := csqttDeployCommand(client, req)
			if err != nil {
				return nil, err
			}
			command = cmd
			stdin = bytes.NewReader(binary)
		} else {
			command = deployScriptCommand(req)
		}
	default:
		return nil, fmt.Errorf("неизвестное действие %q", req.Action)
	}

	session, err := client.NewSession()
	if err != nil {
		return nil, fmt.Errorf("SSH session: %w", err)
	}
	defer session.Close()
	if req.Action == "deploy" {
		return streamDeploy(session, command, stdin, req)
	}
	session.Stdin = stdin
	// Deploy streams apt/install output; use CombinedOutput and redact secrets.
	out, err := session.CombinedOutput(command)
	if err != nil {
		detail := strings.TrimSpace(string(out))
		if len(detail) > 900 {
			detail = detail[len(detail)-900:]
		}
		if detail != "" {
			return nil, fmt.Errorf("команда на сервере («%s»): %s", err, detail)
		}
		return nil, fmt.Errorf("команда на сервере: %w", err)
	}
	text := strings.TrimSpace(string(out))
	if req.Action == "deploy" {
		var kept []string
		for _, line := range strings.Split(text, "\n") {
			if strings.Contains(line, "PrivateKey") {
				line = "PrivateKey = <hidden>"
			}
			kept = append(kept, line)
		}
		if len(kept) > 40 {
			kept = kept[len(kept)-40:]
		}
		title := "SRTP установлен"
		if req.Kind == "csqtt" {
			title = "CSQTT установлен"
		}
		res, _ := json.Marshal(map[string]any{"ok": true, "message": title, "output": strings.Join(kept, "\n")})
		return res, nil
	}
	out = []byte(text)
	if req.Action == "tune" {
		res, _ := json.Marshal(map[string]any{"ok": true, "message": "тюнинг применён", "output": string(out)})
		return res, nil
	}
	if !json.Valid(out) {
		return nil, fmt.Errorf("сервер вернул неожиданный ответ: %.200s", string(out))
	}
	return json.RawMessage(out), nil
}

func validSubToken(s string) bool {
	if len(s) < 8 || len(s) > 128 {
		return false
	}
	for _, r := range s {
		if (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') && r != '-' && r != '_' {
			return false
		}
	}
	return true
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// streamDeploy runs the install command, forwarding every output line to the
// UI as a "deploy" log event so the console shows progress (and the real error
// when something fails), then returns the tail as the RPC result.
func streamDeploy(session *ssh.Session, command string, stdin io.Reader, req srtpAdminRequest) (json.RawMessage, error) {
	session.Stdin = stdin
	out, err := session.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := session.Start(command + " 2>&1"); err != nil {
		return nil, err
	}
	var buf strings.Builder
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		buf.WriteString(line)
		buf.WriteByte('\n')
		emit("log", map[string]any{"level": "info", "tag": "deploy", "message": line})
	}
	waitErr := session.Wait()
	text := strings.TrimSpace(buf.String())

	var kept []string
	for _, line := range strings.Split(text, "\n") {
		if strings.Contains(line, "PrivateKey") {
			line = "PrivateKey = <hidden>"
		}
		kept = append(kept, line)
	}
	if len(kept) > 40 {
		kept = kept[len(kept)-40:]
	}
	title := "SRTP установлен"
	if req.Kind == "csqtt" {
		title = "CSQTT установлен"
	}
	if waitErr != nil {
		detail := strings.Join(kept, "\n")
		if len(detail) > 900 {
			detail = detail[len(detail)-900:]
		}
		return nil, fmt.Errorf("команда на сервере («%s»): %s", waitErr, detail)
	}
	res, _ := json.Marshal(map[string]any{"ok": true, "message": title, "output": strings.Join(kept, "\n")})
	return res, nil
}
