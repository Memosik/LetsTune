// SPDX-License-Identifier: GPL-3.0-only
package proxy

import (
	"log"
	"net"
	"runtime"
)

// TuneUDPBuffer raises the kernel receive buffer of a UDP socket. Windows
// defaults to 64 KiB, which overflows with many SRTP connections (measured
// 178k dropped datagrams on a 30-conn client), silently losing downlink
// packets before the application can read them. Harmless elsewhere: the
// kernel caps the request to its own maximum.
func TuneUDPBuffer(pc net.PacketConn) {
	if pc == nil {
		return
	}
	u, ok := pc.(*net.UDPConn)
	if !ok {
		return
	}
	if err := u.SetReadBuffer(8 << 20); err != nil {
		log.Printf("proxy: SetReadBuffer: %v", err)
	}
	if runtime.GOOS == "windows" {
		_ = u.SetWriteBuffer(1 << 20)
	}
}
