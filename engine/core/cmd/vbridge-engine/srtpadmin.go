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
	return fmt.Sprintf(`set -e
printf 'DPkg::Lock::Timeout "180";\n' > /tmp/lt-apt.conf
export APT_CONFIG=/tmp/lt-apt.conf
export DEBIAN_FRONTEND=noninteractive
# A previous interrupted apt run leaves dpkg half-configured (exit 100).
dpkg --configure -a >/dev/null 2>&1 || true
apt-get -f install -y -qq >/dev/null 2>&1 || true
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
SRTP_PUBLIC_HOST=%s bash /tmp/srtp-deploy.sh %s
systemctl is-active --quiet vbridge-srtp || { echo 'ERROR: vbridge-srtp не запустился после установки'; systemctl status vbridge-srtp --no-pager -l | tail -15; exit 1; }
`, srtpReleaseArm64, srtpSHA256Arm64, srtpReleaseAmd64, srtpSHA256Amd64,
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
dpkg --configure -a >/dev/null 2>&1 || true
apt-get -f install -y -qq >/dev/null 2>&1 || true
cat > /tmp/csqtt
chmod 700 /tmp/csqtt
printf '%%s' '%s' | base64 -d > /tmp/vbridge-csqtt-config.json
printf '%%s' '%s' | base64 -d > /tmp/csqtt-deploy.sh
%s
CSQTT_BINARY_SHA256=%s bash /tmp/csqtt-deploy.sh install
systemctl is-active --quiet vbridge-csqtt || { echo 'ERROR: vbridge-csqtt не запустился после установки'; systemctl status vbridge-csqtt --no-pager -l | tail -15; exit 1; }
`, cfgB64, scriptB64, pre, wantSHA)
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
		// One SSH round-trip for everything the server card shows: clients,
		// listening ports and service states.
		command = `python3 - <<'PY'
import json, subprocess
def run(cmd):
    try:
        return subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=15).stdout
    except Exception:
        return ''
raw = run('/usr/local/sbin/vbridge-srtp-client list')
try:
    clients = (json.loads(raw) or {}).get('clients', [])
except Exception:
    clients = []
def port(pattern):
    out = run("ss -lunp 2>/dev/null | grep -iE '%s' | grep -oE ':[0-9]+' | head -1" % pattern).strip()
    return int(out[1:]) if out.startswith(':') and out[1:].isdigit() else 0
srtp = port('vbridge-srtp')
csqtt = port('vbridge-csqtt|csqtt')
srtp_state = run('systemctl is-active vbridge-srtp 2>/dev/null').strip()
csqtt_state = run('systemctl is-active vbridge-csqtt 2>/dev/null').strip()
print(json.dumps({'ok': True, 'message': 'OK', 'srtp_port': srtp, 'csqtt_port': csqtt,
                  'srtp_state': srtp_state, 'csqtt_state': csqtt_state, 'clients': clients}))
PY`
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
