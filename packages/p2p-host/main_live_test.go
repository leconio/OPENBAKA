package main

import (
	"context"
	"net"
	"os"
	"testing"
)

func TestMain(tests *testing.M) {
	if os.Getenv("KAKA_P2P_LOOPBACK_LIVE") != "1" {
		os.Exit(tests.Run())
	}
	createShareTransport = func(ctx context.Context, servers []string, changed func()) (*transport, error) {
		return newTCPBoundTransport(ctx, changed, net.IPv4(127, 0, 0, 1))
	}
	main()
}
