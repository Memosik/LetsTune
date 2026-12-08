package main

import (
	"encoding/base64"
	"fmt"
	"os"
	"strings"

	"golang.org/x/crypto/curve25519"
)

// Reads a base64 WireGuard private key from stdin, prints the public key.
func main() {
	var in string
	if len(os.Args) > 1 {
		in = os.Args[1]
	} else {
		b := make([]byte, 64)
		n, _ := os.Stdin.Read(b)
		in = string(b[:n])
	}
	priv, err := base64.StdEncoding.DecodeString(strings.TrimSpace(in))
	if err != nil || len(priv) != 32 {
		fmt.Println("invalid key")
		os.Exit(1)
	}
	pub, err := curve25519.X25519(priv, curve25519.Basepoint)
	if err != nil {
		fmt.Println("error:", err)
		os.Exit(1)
	}
	fmt.Println(base64.StdEncoding.EncodeToString(pub))
}
