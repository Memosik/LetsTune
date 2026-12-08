package main

import (
	"fmt"
	"net"
)

func main() {
	u, err := net.ListenUDP("udp", nil)
	if err != nil {
		panic(err)
	}
	defer u.Close()
	fmt.Println("before:", mustGet(u))
	if err := u.SetReadBuffer(8 << 20); err != nil {
		fmt.Println("SetReadBuffer error:", err)
	}
	fmt.Println("after 8MB request:", mustGet(u))
}

func mustGet(u *net.UDPConn) int {
	rc, err := u.SyscallConn()
	if err != nil {
		panic(err)
	}
	value := 0
	rc.Control(func(fd uintptr) { value = getsockopt(fd) })
	return value
}
