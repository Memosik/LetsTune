// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strings"
)

func base64ToHexKey(s string) (string, error) {
	s = strings.TrimSpace(s)
	raw, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		// already hex?
		if len(s) == 64 {
			if _, e := hex.DecodeString(s); e == nil {
				return s, nil
			}
		}
		return "", err
	}
	if len(raw) != 32 {
		return "", fmt.Errorf("ключ %d байт, нужно 32", len(raw))
	}
	return hex.EncodeToString(raw), nil
}

// wgQuickToUAPI converts a wg-quick/AMNEZIA [Interface]/[Peer] file into the
// WireGuard UAPI used by wireguard-go, rewriting the peer endpoint to
// 127.0.0.1 because turnbind routes everything through TURN. Returns
// (uapi, interfaceAddress, dns, mtu).
func wgQuickToUAPI(text string) (string, string, string, int) {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	section := ""
	var u strings.Builder
	var address, dns string
	mtu := 1280

	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			section = strings.ToLower(strings.Trim(line, "[]"))
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		lkey := strings.ToLower(key)

		switch section {
		case "interface":
			switch lkey {
			case "privatekey":
				if h, err := base64ToHexKey(val); err == nil {
					fmt.Fprintf(&u, "private_key=%s\n", h)
				}
			case "address":
				address = strings.Split(val, ",")[0]
			case "dns":
				dns = strings.Split(val, ",")[0]
			case "mtu":
				var n int
				fmt.Sscanf(val, "%d", &n)
				if n > 0 {
					mtu = n
				}
			default:
				// AMNEZIA obfuscation (Jc/Jmin/Jmax/S1-S4/H1-H4/I1-I5) is passed
				// through verbatim; amneziawg-go understands these keys.
				if isAmneziaKey(lkey) {
					fmt.Fprintf(&u, "%s=%s\n", lkey, val)
				}
			}
		case "peer":
			switch lkey {
			case "publickey":
				if h, err := base64ToHexKey(val); err == nil {
					fmt.Fprintf(&u, "public_key=%s\n", h)
				}
			case "presharedkey":
				if h, err := base64ToHexKey(val); err == nil {
					fmt.Fprintf(&u, "preshared_key=%s\n", h)
				}
			case "allowedips":
				for _, ip := range strings.Split(val, ",") {
					ip = strings.TrimSpace(ip)
					if ip != "" {
						fmt.Fprintf(&u, "allowed_ip=%s\n", ip)
					}
				}
			case "persistentkeepalive":
				fmt.Fprintf(&u, "persistent_keepalive_interval=%s\n", val)
			}
		}
	}
	// TURN bridge ignores endpoint; use a loopback placeholder.
	u.WriteString("endpoint=127.0.0.1:9000\n")
	if !strings.Contains(u.String(), "allowed_ip=") {
		u.WriteString("allowed_ip=0.0.0.0/0\nallowed_ip=::/0\n")
	}
	return u.String(), address, dns, mtu
}

func isAmneziaKey(lkey string) bool {
	switch lkey {
	case "jc", "jmin", "jmax", "s1", "s2", "s3", "s4",
		"h1", "h2", "h3", "h4", "i1", "i2", "i3", "i4", "i5",
		"amnezia_jc", "amnezia_jmin", "amnezia_jmax":
		return true
	}
	return false
}

