package main

import (
	"context"
	"encoding/binary"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/pion/stun/v4"
	"github.com/pion/webrtc/v4"
)

func TestTCPOnlyPublicationExcludesUnreachableAndReverseCandidates(t *testing.T) {
	tr := &transport{maps: map[string]mapping{"natmap-tcp:tcp": {Source: "natmap-tcp", State: "mapped", Protocol: "tcp", PublicIP: "198.51.100.1", PublicPort: 443}}}
	for _, entry := range []struct {
		address  string
		port     uint16
		protocol webrtc.ICEProtocol
		kind     string
		expected bool
	}{
		{"2001:db8::1", 40000, webrtc.ICEProtocolTCP, "passive", true},
		{"fd00::1", 40000, webrtc.ICEProtocolTCP, "passive", false},
		{"fe80::1", 40000, webrtc.ICEProtocolTCP, "passive", false},
		{"198.51.100.1", 443, webrtc.ICEProtocolTCP, "passive", true},
		{"198.51.100.1", 444, webrtc.ICEProtocolTCP, "passive", false},
		{"192.168.1.20", 443, webrtc.ICEProtocolTCP, "passive", false},
		{"2001:db8::1", 9, webrtc.ICEProtocolTCP, "active", false},
		{"2001:db8::1", 40000, webrtc.ICEProtocolUDP, "", false},
	} {
		c := &webrtc.ICECandidate{Address: entry.address, Port: entry.port, Protocol: entry.protocol, TCPType: entry.kind, Typ: webrtc.ICECandidateTypeHost}
		if actual := tr.publishTCP(c); actual != entry.expected {
			t.Fatalf("candidate %s/%s/%s: got %v", entry.address, entry.protocol, entry.kind, actual)
		}
	}
}

func TestTCPOnlyHostPreservesActiveSDPCandidatesAndDropsUDP(t *testing.T) {
	active := "a=candidate:1 1 tcp 100 192.168.1.2 9 typ host tcptype active"
	udp := "a=candidate:2 1 udp 100 192.168.1.2 30000 typ host"
	passive := "a=candidate:3 1 tcp 100 192.168.1.2 40000 typ host tcptype passive"
	sdp := "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:0\r\n" + active + "\r\n" + udp + "\r\n" + passive + "\r\n"
	filtered := activeTCPDescription(sdp)
	if !strings.Contains(filtered, active) || strings.Contains(filtered, udp) || strings.Contains(filtered, passive) {
		t.Fatal("unexpected active TCP description")
	}
	if strings.Contains(withoutICECandidates(sdp), "a=candidate:") {
		t.Fatal("inline candidate leaked")
	}
}

func TestIPv6TCPMuxReceivesActiveClientWithoutUDP(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	tr, err := newTCPBoundTransport(ctx, nil, net.IPv6loopback)
	if err != nil {
		t.Skipf("IPv6 loopback unavailable: %v", err)
	}
	defer tr.Close()
	if tr.udp != nil || tr.udp6 != nil || tr.udpMux != nil {
		t.Fatal("TCP transport created UDP sockets")
	}
	packet, err := tr.tcpMux.GetConnByUfrag("fixture", true, net.IPv6loopback)
	if err != nil {
		t.Fatal(err)
	}
	defer packet.Close()
	client, err := net.DialTimeout("tcp6", tr.tcp.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	_ = client.SetDeadline(time.Now().Add(time.Second))
	_ = packet.SetDeadline(time.Now().Add(time.Second))
	request, err := stun.Build(stun.TransactionID, stun.BindingRequest, stun.NewUsername("fixture:client"))
	if err != nil {
		t.Fatal(err)
	}
	frame := make([]byte, len(request.Raw)+2)
	binary.BigEndian.PutUint16(frame, uint16(len(request.Raw)))
	copy(frame[2:], request.Raw)
	if _, err = client.Write(frame); err != nil {
		t.Fatal(err)
	}
	buffer := make([]byte, 4096)
	n, address, err := packet.ReadFrom(buffer)
	if err != nil || n != len(request.Raw) {
		t.Fatalf("IPv6 TCP mux did not receive frame: %v", err)
	}
	if _, err = packet.WriteTo(buffer[:n], address); err != nil {
		t.Fatal(err)
	}
	response := make([]byte, len(frame))
	if _, err = io.ReadFull(client, response); err != nil {
		t.Fatal(err)
	}
	if string(response) != string(frame) {
		t.Fatal("IPv6 RFC4571 frame changed")
	}
}

func TestIPv6TCPActiveClientReachesPassiveHostWithoutUDP(t *testing.T) {
	// Pion intentionally excludes ::1 from ICE candidates. Use a real global
	// IPv6 interface when present; the separate mux test covers IPv6 loopback.
	var bindIP net.IP
	interfaces, _ := net.Interfaces()
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 {
			continue
		}
		addresses, _ := iface.Addrs()
		for _, raw := range addresses {
			ip, _, err := net.ParseCIDR(raw.String())
			if err == nil && publicIPv6(ip) {
				bindIP = ip
				break
			}
		}
		if bindIP != nil {
			break
		}
	}
	if bindIP == nil {
		t.Skip("host has no global IPv6 interface; no IPv6 ICE reachability claim")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	tr, err := newTCPBoundTransport(ctx, nil, bindIP)
	if err != nil {
		t.Skipf("IPv6 loopback unavailable: %v", err)
	}
	defer tr.Close()
	if tr.udp != nil || tr.udp6 != nil || tr.udpMux != nil {
		t.Fatal("TCP transport created UDP media sockets")
	}
	api, err := tr.api()
	if err != nil {
		t.Fatal(err)
	}
	host, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer host.Close()
	se := webrtc.SettingEngine{}
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeTCP6})
	se.SetIncludeLoopbackCandidate(true)
	se.SetIPFilter(func(ip net.IP) bool { return ip.Equal(bindIP) })
	client, err := webrtc.NewAPI(webrtc.WithSettingEngine(se)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	received := make(chan string, 1)
	host.OnDataChannel(func(dc *webrtc.DataChannel) {
		dc.OnMessage(func(m webrtc.DataChannelMessage) { _ = dc.SendText("ipv6:" + string(m.Data)) })
	})
	dc, err := client.CreateDataChannel("control", nil)
	if err != nil {
		t.Fatal(err)
	}
	dc.OnOpen(func() { _ = dc.SendText("direct") })
	dc.OnMessage(func(m webrtc.DataChannelMessage) { received <- string(m.Data) })
	done := webrtc.GatheringCompletePromise(client)
	offer, err := client.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = client.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("client gather timed out")
	}
	if err = host.SetRemoteDescription(*client.LocalDescription()); err != nil {
		t.Fatal(err)
	}
	done = webrtc.GatheringCompletePromise(host)
	answer, err := host.CreateAnswer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = host.SetLocalDescription(answer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("host gather timed out")
	}
	if err = client.SetRemoteDescription(*host.LocalDescription()); err != nil {
		t.Fatal(err)
	}
	select {
	case value := <-received:
		if value != "ipv6:direct" {
			t.Fatal("wrong reply")
		}
	case <-ctx.Done():
		t.Fatalf("IPv6 TCP data channel failed: host=%s client=%s", host.ICEConnectionState(), client.ICEConnectionState())
	}
	pair, err := client.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil || pair == nil {
		t.Fatal("no selected pair")
	}
	if pair.Remote.Protocol != webrtc.ICEProtocolTCP || net.ParseIP(pair.Remote.Address).To4() != nil {
		t.Fatal("test did not select IPv6 TCP")
	}
}
