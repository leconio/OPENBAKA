package main

import (
	"context"
	"encoding/binary"
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
	"io"
	"net"
	"testing"
	"time"
)

func TestVideoClockUsesCaptureCadenceWithoutCarryingDelayAcrossRecovery(t *testing.T) {
	var clock videoClock
	base := time.Now()
	if at := clock.stamp(base, 3*time.Second); !at.Equal(base) {
		t.Fatalf("first capture must anchor to arrival, got %v", at.Sub(base))
	}
	if at := clock.stamp(base.Add(3*time.Millisecond), 3033*time.Millisecond); at.Sub(base) != 33*time.Millisecond {
		t.Fatalf("arrival burst lost capture cadence: %v", at.Sub(base))
	}
	resumed := base.Add(7 * time.Second)
	if at := clock.stamp(resumed, time.Second); !at.Equal(resumed) {
		t.Fatalf("encoder reset inherited delay: %v", at.Sub(resumed))
	}
	if at := clock.stamp(resumed, time.Second); !at.After(resumed) {
		t.Fatal("equal capture timestamps must still advance RTP time")
	}
}

func TestUDPConnectionThroughEachTransportLayer(t *testing.T) {
	for _, layer := range []string{"raw", "managed", "multiplexed", "rewritten"} {
		t.Run(layer, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var hostAPI *webrtc.API
			if layer == "raw" || layer == "managed" {
				conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
				if err != nil {
					t.Fatal(err)
				}
				var packet net.PacketConn = conn
				if layer == "managed" {
					packet = newManagedUDP(conn)
				}
				mux := ice.NewUDPMuxDefault(ice.UDPMuxParams{UDPConn: packet})
				defer mux.Close()
				se := webrtc.SettingEngine{}
				se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
				se.SetIncludeLoopbackCandidate(true)
				se.SetICEUDPMux(mux)
				hostAPI = webrtc.NewAPI(webrtc.WithSettingEngine(se))
			} else {
				tr, err := newBoundTransport(ctx, []string{"127.0.0.1:9"}, nil, net.IPv4(127, 0, 0, 1))
				if err != nil {
					t.Fatal(err)
				}
				defer tr.Close()
				if layer == "rewritten" {
					port := tr.udp.LocalAddr().(*net.UDPAddr).Port
					tr.update(mapping{Source: "natmap-udp", Protocol: "udp", LocalPort: port, PublicIP: "203.0.113.10", PublicPort: 43210, State: "mapped"})
					tr.update(mapping{Source: "upnp", Protocol: "udp", LocalPort: port, PublicIP: "203.0.113.10", PublicPort: port, State: "mapped"})
				}
				hostAPI, err = tr.api()
				if err != nil {
					t.Fatal(err)
				}
			}
			host, err := hostAPI.NewPeerConnection(webrtc.Configuration{})
			if err != nil {
				t.Fatal(err)
			}
			defer host.Close()
			se := webrtc.SettingEngine{}
			se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
			se.SetIncludeLoopbackCandidate(true)
			se.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
			client, err := webrtc.NewAPI(webrtc.WithSettingEngine(se)).NewPeerConnection(webrtc.Configuration{})
			if err != nil {
				t.Fatal(err)
			}
			defer client.Close()
			done := make(chan struct{}, 1)
			dc, err := client.CreateDataChannel("control", nil)
			if err != nil {
				t.Fatal(err)
			}
			dc.OnMessage(func(m webrtc.DataChannelMessage) {
				if string(m.Data) == "udp-proof" {
					done <- struct{}{}
				}
			})
			host.OnDataChannel(func(d *webrtc.DataChannel) { d.OnOpen(func() { _ = d.SendText("udp-proof") }) })
			complete := webrtc.GatheringCompletePromise(client)
			offer, err := client.CreateOffer(nil)
			if err != nil {
				t.Fatal(err)
			}
			if err = client.SetLocalDescription(offer); err != nil {
				t.Fatal(err)
			}
			<-complete
			if err = host.SetRemoteDescription(*client.LocalDescription()); err != nil {
				t.Fatal(err)
			}
			complete = webrtc.GatheringCompletePromise(host)
			answer, err := host.CreateAnswer(nil)
			if err != nil {
				t.Fatal(err)
			}
			if err = host.SetLocalDescription(answer); err != nil {
				t.Fatal(err)
			}
			<-complete
			if err = client.SetRemoteDescription(*host.LocalDescription()); err != nil {
				t.Fatal(err)
			}
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Fatalf("UDP layer %s failed: host=%s client=%s", layer, host.ICEConnectionState(), client.ICEConnectionState())
			}
		})
	}
}

func TestOfferDoesNotDiscardRemoteICEThatArrivedEarly(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	tr, err := newBoundTransport(ctx, []string{"127.0.0.1:9"}, nil, net.IPv4(127, 0, 0, 1))
	if err != nil {
		t.Fatal(err)
	}
	defer tr.Close()
	client, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if _, err = client.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatal(err)
	}
	if _, err = client.CreateDataChannel("control", nil); err != nil {
		t.Fatal(err)
	}
	offer, err := client.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	index := uint16(0)
	s := &share{ctx: ctx, app: &app{}, transport: tr, videoEpoch: time.Now(), pending: []signaledICE{{"current-generation", webrtc.ICECandidateInit{Candidate: "candidate:early 1 udp 2130706431 127.0.0.1 59999 typ host", SDPMLineIndex: &index}}, {"previous-generation", webrtc.ICECandidateInit{Candidate: "candidate:old 1 udp 2130706431 127.0.0.1 59998 typ host", SDPMLineIndex: &index}}}}
	if err = s.answer(offer.SDP, "current-generation", ""); err != nil {
		t.Fatal(err)
	}
	defer s.pc.Close()
	// The ICE agent queues AddRemoteCandidate asynchronously.
	timeout, stop := context.WithTimeout(ctx, time.Second)
	defer stop()
	for {
		found := false
		for _, stat := range s.pc.GetStats() {
			if c, ok := stat.(webrtc.ICECandidateStats); ok && c.Type == webrtc.StatsTypeRemoteCandidate {
				if c.Port == 59998 {
					t.Fatal("stale negotiation candidate was added")
				}
				if c.Port == 59999 {
					found = true
				}
			}
		}
		if found {
			return
		}
		if !waitMapping(timeout, 10*time.Millisecond) {
			t.Fatal("candidate received before offer never reached the ICE agent")
		}
	}
}

// Supply two publication addresses over one real loopback media socket. The
// second address represents the LAN slot used by the gateway rewrite; only
// candidate publication is tested here, with no public-interface listener.
type publicationFixtureMux struct {
	ice.UDPMux
	port int
}

func (m publicationFixtureMux) GetListenAddresses() []net.Addr {
	return []net.Addr{&net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: m.port}, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 2), Port: m.port}}
}
func (m publicationFixtureMux) GetConn(ufrag string, _ net.Addr) (net.PacketConn, error) {
	return m.UDPMux.GetConn(ufrag, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: m.port})
}

func TestNATMapAndGatewayMappingAreBothPublishedFromTheMediaSocket(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	tr, err := newBoundTransport(ctx, []string{"127.0.0.1:9"}, nil, net.IPv4(127, 0, 0, 1))
	if err != nil {
		t.Fatal(err)
	}
	defer tr.Close()
	port := tr.udp.LocalAddr().(*net.UDPAddr).Port
	tr.udpMux = ice.NewMultiUDPMuxDefault(publicationFixtureMux{UDPMux: tr.udpMux, port: port})
	tr.update(mapping{Source: "natmap-udp", Protocol: "udp", LocalPort: port, PublicIP: "203.0.113.10", PublicPort: 43210, State: "mapped"})
	tr.update(mapping{Source: "upnp", Protocol: "udp", LocalPort: port, PublicIP: "203.0.113.10", PublicPort: port, State: "mapped"})
	api, err := tr.api()
	if err != nil {
		t.Fatal(err)
	}
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	if _, err = pc.CreateDataChannel("test", nil); err != nil {
		t.Fatal(err)
	}
	seen := make(chan int, 20)
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil && c.Protocol == webrtc.ICEProtocolUDP && c.Address == "203.0.113.10" {
			seen <- int(c.Port)
		}
	})
	done := webrtc.GatheringCompletePromise(pc)
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("gather timed out")
	}
	close(seen)
	found := map[int]bool{}
	for p := range seen {
		found[p] = true
	}
	if !found[port] || !found[43210] {
		t.Fatalf("gateway and NATMap must coexist, got %v", found)
	}
}

func TestVirtualDisplayOffDoesNotProvePhysicalScreenOff(t *testing.T) {
	if physicalScreenOff("Display 123\n    powerMode=ON\nVirtual Display 456\n    powerMode=OFF\n") {
		t.Fatal("virtual display hid an active physical panel")
	}
	if !physicalScreenOff("Display 123\n    powerMode=OFF\nVirtual Display 456\n    powerMode=ON\n") {
		t.Fatal("physical off state was not recognized")
	}
	if physicalScreenOff("Virtual Display 456\n    powerMode=OFF\n") {
		t.Fatal("missing physical display was treated as off")
	}
}

func TestMappingProbeUsesMediaSocketAndDemuxesOnlyItsTransaction(t *testing.T) {
	server, e := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if e != nil {
		t.Fatal(e)
	}
	defer server.Close()
	media, e := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if e != nil {
		t.Fatal(e)
	}
	m := newManagedUDP(media)
	defer m.Close()
	observed := make(chan int, 1)
	go func() {
		query := make([]byte, 1000)
		n, peer, err := server.ReadFromUDP(query)
		if err != nil || n < 20 {
			return
		}
		observed <- peer.Port
		response := make([]byte, 32)
		binary.BigEndian.PutUint16(response[:2], 0x101)
		binary.BigEndian.PutUint16(response[2:4], 12)
		copy(response[4:20], query[4:20])
		binary.BigEndian.PutUint16(response[20:22], 0x20)
		binary.BigEndian.PutUint16(response[22:24], 8)
		response[25] = 1
		binary.BigEndian.PutUint16(response[26:28], uint16(43210)^0x2112)
		binary.BigEndian.PutUint32(response[28:32], 0xcb00710a^0x2112a442)
		_, _ = server.WriteToUDP(response, peer)
		_, _ = server.WriteToUDP([]byte("peer-media-packet"), peer)
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	mapped, e := m.Binding(ctx, server.LocalAddr().String())
	if e != nil {
		t.Fatal(e)
	}
	if mapped.String() != "203.0.113.10:43210" {
		t.Fatalf("wrong mapped endpoint: %s", mapped)
	}
	if port := <-observed; port != media.LocalAddr().(*net.UDPAddr).Port {
		t.Fatal("STUN used a different socket")
	}
	_ = m.SetReadDeadline(time.Now().Add(time.Second))
	b := make([]byte, 100)
	n, _, e := m.ReadFrom(b)
	if e != nil || string(b[:n]) != "peer-media-packet" {
		t.Fatalf("media demux failed: %q %v", b[:n], e)
	}
}
func TestMalformedSTUNAttributesAreRejected(t *testing.T) {
	query := make([]byte, 12)
	b := make([]byte, 24)
	binary.BigEndian.PutUint16(b[:2], 0x101)
	binary.BigEndian.PutUint16(b[2:4], 4)
	binary.BigEndian.PutUint32(b[4:8], 0x2112a442)
	binary.BigEndian.PutUint16(b[22:24], 65535)
	if _, e := parseBinding(b, query); e == nil {
		t.Fatal("truncated attribute accepted")
	}
}
func TestPhoneControlRejectsArbitraryOperations(t *testing.T) {
	p := &Phone{}
	for _, value := range []string{`{"type":"shell","text":"anything"}`, `{"type":"key","key":"power"}`, `{"type":"touch","action":"down","x":2,"y":0.5}`, `{"type":"touch","action":"unknown","x":0.5,"y":0.5}`} {
		if e := p.Control([]byte(value)); e == nil {
			t.Fatalf("invalid operation accepted: %s", value)
		}
	}
}
func TestReleasePreservesLastTouchPosition(t *testing.T) {
	left, right := net.Pipe()
	defer left.Close()
	defer right.Close()
	p := &Phone{control: left}
	p.width.Store(590)
	p.height.Store(1280)
	received := make(chan []byte, 2)
	go func() {
		for i := 0; i < 2; i++ {
			b := make([]byte, 32)
			if _, e := io.ReadFull(right, b); e != nil {
				return
			}
			received <- b
		}
	}()
	if e := p.Control([]byte(`{"type":"touch","action":"down","x":0.4,"y":0.7}`)); e != nil {
		t.Fatal(e)
	}
	p.Release()
	down, up := <-received, <-received
	if down[1] != 0 || up[1] != 1 {
		t.Fatal("wrong touch lifecycle")
	}
	if string(down[10:22]) != string(up[10:22]) {
		t.Fatal("disconnect moved touch to a different position")
	}
	if p.touchDown {
		t.Fatal("touch remains pressed")
	}
}
func TestUnicodeUsesLengthDelimitedClipboardProtocol(t *testing.T) {
	left, right := net.Pipe()
	defer left.Close()
	defer right.Close()
	p := &Phone{control: left}
	received := make(chan []byte, 1)
	text := "你好，手机"
	go func() {
		b := make([]byte, 14+len(text))
		if _, e := io.ReadFull(right, b); e == nil {
			received <- b
		}
	}()
	if e := p.Control([]byte(`{"type":"text","text":"你好，手机"}`)); e != nil {
		t.Fatal(e)
	}
	b := <-received
	if b[0] != 9 || b[9] != 1 || int(binary.BigEndian.Uint32(b[10:14])) != len(text) || string(b[14:]) != text {
		t.Fatal("invalid Unicode clipboard encoding")
	}
}
