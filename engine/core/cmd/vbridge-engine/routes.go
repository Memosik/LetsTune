// SPDX-License-Identifier: GPL-3.0-only
// Windows routing for the Wintun adapter. Uses the same approach as WireGuard
// for Windows: two half-default routes (0.0.0.0/1 and 128.0.0.0/1) through the
// adapter interface index, plus host routes that pin the transport peer to the
// physical gateway so TURN/DION sockets never loop into the tunnel.

package main

import (
	"fmt"
	"log"
	"net"
	"os/exec"
	"strings"
	"syscall"
)

func ps(script string) string {
	cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	out, _ := cmd.CombinedOutput()
	return strings.TrimSpace(string(out))
}

func (i *interfaceState) ifIndex() string {
	i.mu.Lock()
	defer i.mu.Unlock()
	name := strings.ReplaceAll(i.name, "'", "''")
	out := ps(fmt.Sprintf(`(Get-NetAdapter -Name '%s' -ErrorAction SilentlyContinue).ifIndex`, name))
	var idx int
	fmt.Sscanf(out, "%d", &idx)
	if idx > 0 {
		return fmt.Sprint(idx)
	}
	return ""
}

func (i *interfaceState) pinPhysical(hosts ...string) {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.physical.gateway == "" || i.physical.ifIndex <= 0 {
		return
	}
	pin := func(ip string) {
		ip = strings.Trim(strings.TrimSpace(ip), "[]")
		if ip == "" || net.ParseIP(ip) == nil || i.pinned[ip] {
			return
		}
		i.pinned[ip] = true
		// route.exe is a native tool (no PowerShell spawn).
		cmd := exec.Command("route", "add", ip, "mask", "255.255.255.255", i.physical.gateway, "metric", "1", "if", fmt.Sprint(i.physical.ifIndex))
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
		_ = cmd.Run()
		log.Printf("route: %s → %s if %d", ip, i.physical.gateway, i.physical.ifIndex)
	}
	seen := map[string]bool{}
	for _, h := range i.exceptions {
		seen[h] = true
	}
	for _, h := range hosts {
		h = strings.TrimSpace(h)
		if h == "" {
			continue
		}
		if net.ParseIP(h) != nil {
			pin(h)
			continue
		}
		if seen[h] {
			continue
		}
		seen[h] = true
		addrs, err := net.LookupIP(h)
		if err != nil {
			log.Printf("route: не удалось разрешить %s: %v", h, err)
			continue
		}
		for _, a := range addrs {
			if a4 := a.To4(); a4 != nil {
				pin(a4.String())
			}
		}
	}
	i.exceptions = i.exceptions[:0]
	for ip := range seen {
		i.exceptions = append(i.exceptions, ip)
	}
}

// pinDestination is the DialHook: it is called with the RESOLVED ip:port right
// before every proxy dial. Pinning here (not periodically) means a newly
// rotated TURN relay is bound to the physical gateway before its first packet
// can fall into our own tunnel — matching how iOS Network Extension sockets are
// exempt by construction.
func (i *interfaceState) pinDestination(address string) {
	// The pathstats probe dials 1.1.1.1:53 only to read the OS default source
	// IP. Pinning it would leak system DNS outside the tunnel and always
	// report the physical address, so leave it on the normal route.
	if strings.HasPrefix(address, "1.1.1.1:") {
		return
	}
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		host = address
	}
	i.pinPhysical(host)
}

// configure assigns the tunnel address + DNS and pins the transport peer.
// It does NOT take over the default route yet (bootstrap must use physical).
func (i *interfaceState) configure(tunnelIP, dns, peerIP string) {
	i.mu.Lock()
	name := strings.ReplaceAll(i.name, "'", "''")

	ip, prefix := splitCIDR(tunnelIP)
	if ip != "" {
		script := fmt.Sprintf(`$ErrorActionPreference='SilentlyContinue';
Get-NetIPAddress -InterfaceAlias '%s' -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '%s' -and $_.IPAddress -notlike '169.254.*' } | Remove-NetIPAddress -Confirm:$false;
New-NetIPAddress -InterfaceAlias '%s' -IPAddress '%s' -PrefixLength %d -ErrorAction SilentlyContinue | Out-Null;`, name, ip, name, ip, prefix)
		if dns != "" {
			var addrs []string
			for _, d := range strings.Split(dns, ",") {
				if d = strings.TrimSpace(d); d != "" {
					addrs = append(addrs, "'"+d+"'")
				}
			}
			script += fmt.Sprintf(`Set-DnsClientServerAddress -InterfaceAlias '%s' -ServerAddresses @(%s) -ErrorAction SilentlyContinue;`, name, strings.Join(addrs, ","))
		}
		out := ps(script)
		if out != "" {
			log.Printf("configure %s: %s", i.name, out)
		}
	}
	i.mu.Unlock()

	// Remember the physical default route and pin the peer to it.
	i.mu.Lock()
	i.physical = i.physicalDefaultLocked()
	phys := i.physical
	i.mu.Unlock()
	if peerIP != "" && phys.gateway != "" && phys.ifIndex > 0 {
		ps(fmt.Sprintf(`route add %s mask 255.255.255.255 %s metric 1 if %d`, peerIP, phys.gateway, phys.ifIndex))
		i.mu.Lock()
		i.exceptions = append(i.exceptions, peerIP)
		i.mu.Unlock()
		log.Printf("route: peer %s → %s if %d", peerIP, phys.gateway, phys.ifIndex)
	}
}

// installDefault takes over IPv4 traffic after bootstrap succeeded.
func (i *interfaceState) installDefault() bool {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.bypass {
		return true
	}
	idx := i.ifIndexLocked()
	if idx == "" {
		log.Printf("installDefault: не найден ifIndex адаптера %s", i.name)
		return false
	}
	ok := true
	for _, p := range []string{"0.0.0.0", "128.0.0.0"} {
		ps(fmt.Sprintf(`route add %s mask 128.0.0.0 0.0.0.0 metric 1 if %s`, p, idx))
	}
	// Verify the half-defaults exist on our adapter.
	out := ps(fmt.Sprintf(`(Get-NetRoute -InterfaceIndex %s -DestinationPrefix '0.0.0.0/1','128.0.0.0/1' -ErrorAction SilentlyContinue | Measure-Object).Count`, idx))
	if strings.TrimSpace(out) == "2" {
		log.Printf("route: default через %s (ifIndex %s) установлен", i.name, idx)
	} else {
		log.Printf("route: default через %s не подтверждён (count=%q)", i.name, strings.TrimSpace(out))
		ok = false
	}
	return ok
}

func (i *interfaceState) ifIndexLocked() string {
	name := strings.ReplaceAll(i.name, "'", "''")
	out := ps(fmt.Sprintf(`(Get-NetAdapter -Name '%s' -ErrorAction SilentlyContinue).ifIndex`, name))
	var idx int
	fmt.Sscanf(out, "%d", &idx)
	if idx > 0 {
		return fmt.Sprint(idx)
	}
	return ""
}

func (i *interfaceState) physicalDefaultLocked() physicalRoute {
	name := strings.ReplaceAll(i.name, "'", "''")
	script := fmt.Sprintf(`$r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceAlias -ne '%s' } | Sort-Object RouteMetric | Select-Object -First 1; if ($r) { "$($r.NextHop)|$($r.InterfaceIndex)" }`, name)
	out := ps(script)
	parts := strings.SplitN(strings.TrimSpace(out), "|", 2)
	if len(parts) != 2 {
		return physicalRoute{}
	}
	var idx int
	fmt.Sscanf(parts[1], "%d", &idx)
	return physicalRoute{gateway: strings.TrimSpace(parts[0]), ifIndex: idx}
}

func (i *interfaceState) setBypass(enabled bool) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.bypass == enabled {
		return nil
	}
	i.bypass = enabled
	idx := i.ifIndexLocked()
	if idx == "" {
		return fmt.Errorf("нет индекса адаптера")
	}
	if enabled {
		ps(fmt.Sprintf(`Remove-NetRoute -InterfaceIndex %s -Confirm:$false -ErrorAction SilentlyContinue | Out-Null`, idx))
		return nil
	}
	for _, p := range []string{"0.0.0.0", "128.0.0.0"} {
		ps(fmt.Sprintf(`route add %s mask 128.0.0.0 0.0.0.0 metric 1 if %s`, p, idx))
	}
	return nil
}

func (i *interfaceState) cleanup() {
	i.mu.Lock()
	defer i.mu.Unlock()
	idx := i.ifIndexLocked()
	if idx != "" {
		ps(fmt.Sprintf(`Remove-NetRoute -InterfaceIndex %s -Confirm:$false -ErrorAction SilentlyContinue | Out-Null`, idx))
	}
	for _, ip := range i.exceptions {
		ps(fmt.Sprintf(`route delete %s -ErrorAction SilentlyContinue`, ip))
	}
}

type physicalRoute struct {
	gateway string
	ifIndex int
}

func splitCIDR(s string) (string, int) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", 0
	}
	if !strings.Contains(s, "/") {
		return s, 32
	}
	ip, p, err := net.ParseCIDR(s)
	if err != nil {
		return strings.Split(s, "/")[0], 32
	}
	ones, _ := p.Mask.Size()
	return ip.String(), ones
}
