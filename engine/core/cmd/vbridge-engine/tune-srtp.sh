#!/usr/bin/env bash
# LetsTune: tuning for the VBridge SRTP server.
#
# The SRTP server itself is installed by the VBridge app ("SRTP deploy").
# That installer does not configure the OS, and its systemd unit lacks the
# options that keep the tunnel stable on Windows/Linux clients:
#
#   -uplink-reseq 150ms        restore packet order before WireGuard. The
#                              client stripes one flow over N connections with
#                              different latency, so 70-90% of packets arrive
#                              out of order; the inner TCP reads that as loss
#                              and stalls. 150ms is the server's own measured
#                              optimum (0% residual disorder).
#   -downlink-small-conns 4    send ACK-sized downlink packets over 4
#                              connections instead of all N. TCP is ACK-clocked
#                              and the ACK stream is 71-75% out of order.
#   -keepalive-every 0         stop repeating keepalives forever: without this
#                              dead sessions are never reaped (the server
#                              accumulated 200+ zombie connections). Live
#                              sessions are kept warm by WireGuard's own
#                              PersistentKeepalive (25s).
#
# It also raises the kernel UDP buffers: the server binary does not call
# SO_RCVBUF and the Linux default (208 KiB) overflows with many SRTP
# connections (measured 2.5M dropped datagrams).
#
# Re-run after every SRTP (re)install. Idempotent.

set -euo pipefail

UNIT=/etc/systemd/system/vbridge-srtp.service
BIN=/usr/local/bin/vbridge-srtp-server

if [[ ! -f "$UNIT" ]]; then
  echo "РЅРµС‚ $UNIT вЂ” СЃРЅР°С‡Р°Р»Р° СѓСЃС‚Р°РЅРѕРІРё SRTP С‡РµСЂРµР· РїСЂРёР»РѕР¶РµРЅРёРµ (Deploy в†’ SRTP)" >&2
  exit 1
fi
if [[ ! -x "$BIN" ]]; then
  echo "РЅРµС‚ $BIN вЂ” СЃРЅР°С‡Р°Р»Р° СѓСЃС‚Р°РЅРѕРІРё SRTP С‡РµСЂРµР· РїСЂРёР»РѕР¶РµРЅРёРµ" >&2
  exit 1
fi

echo "== 1/3 UDP-Р±СѓС„РµСЂС‹ =="
cat > /etc/sysctl.d/99-vbridge.conf <<'EOF'
# LetsTune SRTP relay: the server binary does not set SO_RCVBUF.
net.core.rmem_max = 16777216
net.core.wmem_max = 16777216
net.core.rmem_default = 2097152
net.core.wmem_default = 2097152
net.core.netdev_max_backlog = 16384
EOF
sysctl --system >/dev/null 2>&1 || true
sysctl -n net.core.rmem_max net.core.rmem_default net.core.netdev_max_backlog

echo "== 2/3 С„Р»Р°РіРё СЃРµСЂРІРёСЃР° =="
changed=0
for flag in "-uplink-reseq 150ms" "-downlink-small-conns 4" "-keepalive-every 0"; do
  key="${flag%% *}"
  if ! grep -q -- "$key" "$UNIT"; then
    sed -i -E "/^ExecStart=/ s|\$| $flag|" "$UNIT"
    changed=1
    echo "РґРѕР±Р°РІР»РµРЅРѕ: $flag"
  fi
done
if [[ $changed -eq 1 ]]; then
  systemctl daemon-reload
fi
grep '^ExecStart=' "$UNIT"

echo "== 3/3 Р»РѕРі Рё РїРµСЂРµР·Р°РїСѓСЃРє =="
cat > /etc/logrotate.d/vbridge-srtp <<'EOF'
/var/log/srtp.server.log {
    size 20M
    rotate 3
    compress
    missingok
    notifempty
    copytruncate
}
EOF
if [[ $changed -eq 1 ]]; then
  systemctl restart vbridge-srtp
  sleep 2
fi
systemctl is-active vbridge-srtp
ss -u -a -m -p 2>/dev/null | grep -A1 'vbridge-srtp' | grep skmem | head -1 || true
echo "РіРѕС‚РѕРІРѕ"
