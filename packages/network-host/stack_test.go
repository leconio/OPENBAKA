package main

import (
	"context"
	"io"
	"net"
	"strconv"
	"testing"
	"time"

	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
)

// Exercise the actual IP -> TCP forwarder -> host socket -> framed IP path.
// This catches request-lifetime errors that a socket dialer test cannot see.
func TestRawTunnelTCP(t *testing.T) {
	listener, err := net.Listen("tcp4", "0.0.0.0:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	var ip net.IP
	addresses, _ := net.InterfaceAddrs()
	for _, address := range addresses {
		candidate, _, _ := net.ParseCIDR(address.String())
		if candidate.To4() != nil && candidate.IsGlobalUnicast() && !candidate.IsLoopback() {
			ip = candidate.To4()
			break
		}
	}
	if ip == nil {
		t.Skip("A non-loopback IPv4 interface is required for the raw tunnel test")
	}
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	pn, _ := strconv.Atoi(port)
	go func() {
		conn, err := listener.Accept()
		if err == nil {
			defer conn.Close()
			_, _ = io.Copy(conn, conn)
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	server, client := net.Pipe()
	defer server.Close()
	defer client.Close()
	relayDone := make(chan error, 1)
	go func() { relayDone <- serveTunnel(ctx, server, testRouter(t, nil), &counters{}, &events{}) }()
	link := channel.New(128, 1500, "")
	s := stack.New(stack.Options{NetworkProtocols: []stack.NetworkProtocolFactory{ipv4.NewProtocol}, TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol}})
	defer s.Close()
	if err := s.CreateNIC(1, link); err != nil {
		t.Fatal(err)
	}
	if err := s.AddProtocolAddress(1, tcpip.ProtocolAddress{Protocol: ipv4.ProtocolNumber, AddressWithPrefix: tcpip.AddrFrom4([4]byte{10, 203, 0, 2}).WithPrefix()}, stack.AddressProperties{}); err != nil {
		t.Fatal(err)
	}
	s.SetRouteTable([]tcpip.Route{{Destination: header.IPv4EmptySubnet, NIC: 1}})
	go func() {
		for {
			pkt := link.ReadContext(ctx)
			if pkt == nil {
				return
			}
			view := pkt.ToView()
			err := writeFrame(client, view.AsSlice())
			view.Release()
			pkt.DecRef()
			if err != nil {
				return
			}
		}
	}()
	go func() {
		for {
			data, err := readFrame(client)
			if err != nil {
				return
			}
			pkt := stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: buffer.MakeWithData(data)})
			link.InjectInbound(ipv4.ProtocolNumber, pkt)
			pkt.DecRef()
		}
	}()
	conn, err := gonet.DialContextTCP(ctx, s, tcpip.FullAddress{NIC: 1, Addr: tcpip.AddrFrom4([4]byte{ip[0], ip[1], ip[2], ip[3]}), Port: uint16(pn)}, ipv4.ProtocolNumber)
	if err != nil {
		t.Fatal(err)
	}
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	if _, err = conn.Write([]byte("framed-packet")); err != nil {
		t.Fatal(err)
	}
	reply := make([]byte, 13)
	if _, err = io.ReadFull(conn, reply); err != nil || string(reply) != "framed-packet" {
		t.Fatal("raw TCP round trip failed", err)
	}
	_ = conn.Close()
	closed, err := net.Listen("tcp4", "0.0.0.0:0")
	if err != nil {
		t.Fatal(err)
	}
	closedPort := closed.Addr().(*net.TCPAddr).Port
	_ = closed.Close()
	rejected, dialErr := gonet.DialContextTCP(ctx, s, tcpip.FullAddress{NIC: 1, Addr: tcpip.AddrFrom4([4]byte{ip[0], ip[1], ip[2], ip[3]}), Port: uint16(closedPort)}, ipv4.ProtocolNumber)
	if dialErr == nil {
		_ = rejected.Close()
		t.Fatal("phone TCP connect succeeded before the exit rejected it")
	}
	cancel()
	_ = client.Close()
	select {
	case <-relayDone:
	case <-time.After(2 * time.Second):
		t.Fatal("relay did not close active flows")
	}
}
