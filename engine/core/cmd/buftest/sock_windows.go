//go:build windows

package main

import "golang.org/x/sys/windows"

func getsockopt(fd uintptr) int {
	v, err := windows.GetsockoptInt(windows.Handle(fd), windows.SOL_SOCKET, windows.SO_RCVBUF)
	if err != nil {
		return -1
	}
	return v
}
