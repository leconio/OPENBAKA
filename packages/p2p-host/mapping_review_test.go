package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

func TestPrivateTCPMappingIsPublishedForLANPeers(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	tr, err := newBoundTransport(ctx, []string{"127.0.0.1:9"}, nil, net.IPv4(127, 0, 0, 1))
	if err != nil {
		t.Fatal(err)
	}
	defer tr.Close()
	tr.update(mapping{Source: "natmap-tcp", Protocol: "tcp", LocalPort: tr.tcp.Addr().(*net.TCPAddr).Port, PublicIP: "203.0.113.7", PublicPort: 43210, State: "mapped"})
	api, err := tr.api()
	if err != nil {
		t.Fatal(err)
	}
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	var found atomic.Bool
	pc.OnICECandidate(func(candidate *webrtc.ICECandidate) {
		if candidate != nil && candidate.Protocol == webrtc.ICEProtocolTCP && candidate.Address == "203.0.113.7" && candidate.Port == 43210 {
			found.Store(true)
		}
	})
	if _, err = pc.CreateDataChannel("private-mapping", nil); err != nil {
		t.Fatal(err)
	}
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
	case <-time.After(time.Second):
		t.Fatal("candidate gather did not finish")
	}
	if !found.Load() {
		t.Fatal("private mapped TCP endpoint was discarded; LAN/double-NAT peers cannot try it")
	}
}

func TestTCPForwarderReleasesSlotsAfterUpstreamCloses(t *testing.T) {
	var accepted atomic.Int32
	target := tcpFixture(t, func(net.Conn) { accepted.Add(1) })
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	streams := newTCPForwarding(ctx)
	done := make(chan error, 1)
	go func() { done <- forwardMappedTCP(listener, target.Addr().String(), streams) }()
	var peers []net.Conn
	defer func() {
		cancel()
		_ = listener.Close()
		for _, peer := range peers {
			_ = peer.Close()
		}
		<-done
		streams.close()
	}()
	for i := 0; i < 40; i++ {
		peer, err := net.DialTimeout("tcp4", listener.Addr().String(), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		peers = append(peers, peer)
		_ = peer.SetReadDeadline(time.Now().Add(time.Second))
		if _, err := peer.Read(make([]byte, 1)); err != io.EOF {
			t.Fatalf("closed upstream did not end its peer: %v", err)
		}
		// Keep the peer's write half open, as a scanner or interrupted viewer can.
	}
	if accepted.Load() != 40 {
		t.Fatalf("closed upstreams exhausted forwarding slots: accepted %d of 40", accepted.Load())
	}
}

func TestTCPAnchorConsumesInterimResponses(t *testing.T) {
	server := tcpFixture(t, func(connection net.Conn) {
		_, _ = http.ReadRequest(bufio.NewReader(connection))
		_, _ = io.WriteString(connection, "HTTP/1.1 103 Early Hints\r\nLink: </asset>; rel=preload\r\n\r\nHTTP/1.1 200 OK\r\nKeep-Alive: timeout=2\r\nContent-Length: 0\r\n\r\n")
	})
	connection, err := net.DialTimeout("tcp4", server.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	interval, err := probeTCPAnchor(connection, tcpMappingConfiguration(config{HTTPKeepalive: server.Addr().String()}))
	if err != nil || interval != time.Second {
		t.Fatalf("interim response hid the final keepalive response: %s %v", interval, err)
	}
}

func TestUDPBindingCancellationIncludesDNS(t *testing.T) {
	connection, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	media := newManagedUDP(connection)
	defer media.Close()
	media.resolver = &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := media.Binding(ctx, "stalled-dns.example.test:3478"); err == nil {
		t.Fatal("stalled DNS lookup succeeded")
	}
	if time.Since(start) > 500*time.Millisecond {
		t.Fatal("DNS lookup ignored mapping cancellation")
	}
	cancelled, stop := context.WithCancel(context.Background())
	stop()
	if _, err := media.Binding(cancelled, "127.0.0.1:3478"); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled probe still started: %v", err)
	}
}

func TestPhysicalScreenOffAcceptsAndroidNamedEnumsWithoutAcceptingUnknownState(t *testing.T) {
	for name, example := range map[string]struct {
		dump string
		off  bool
	}{
		"samsung-uppercase":          {"Display 1\n powerMode=OFF\n", true},
		"mumu-title-case":            {"Display 4619827820427265280\n connectionType=Internal\n powerMode=Off\n", true},
		"lowercase":                  {"Display 1\n powerMode=off\n", true},
		"active":                     {"Display 1\n powerMode=On\n", false},
		"unknown":                    {"Display 1\n powerMode=UNKNOWN\n", false},
		"prefix-is-not-off":          {"Display 1\n powerMode=OFFLOAD\n", false},
		"virtual-only":               {"Virtual Display 2\n powerMode=Off\n", false},
		"virtual-cannot-hide-active": {"Display 1\n powerMode=On\nVirtual Display 2\n powerMode=Off\n", false},
	} {
		t.Run(name, func(t *testing.T) {
			if actual := physicalScreenOff(example.dump); actual != example.off {
				t.Fatalf("physical screen-off classification %v, want %v", actual, example.off)
			}
		})
	}
}

func TestScreenOffConfirmationSurvivesAsynchronousWakeAndFailsClosed(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	states := []bool{true, false, true, true}
	requests, reads := 0, 0
	err := confirmPhysicalScreenOff(ctx, func() error { requests++; return nil }, func(context.Context) (bool, error) { value := states[reads]; reads++; return value, nil })
	if err != nil || requests != 4 || reads != 4 {
		t.Fatalf("wake transition was not observed: requests=%d reads=%d err=%v", requests, reads, err)
	}
	blocked, stop := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer stop()
	if err := confirmPhysicalScreenOff(blocked, func() error { return nil }, func(context.Context) (bool, error) { return false, nil }); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("unconfirmed physical panel was accepted: %v", err)
	}
}

func TestGatewayMappingsAreRemovedBeforeTransportCloseReturns(t *testing.T) {
	for _, scenario := range []string{"pcp", "nat-pmp", "pcp-lost-reply", "nat-pmp-lost-reply"} {
		t.Run(scenario, func(t *testing.T) {
			protocol := strings.TrimSuffix(scenario, "-lost-reply")
			lostReply := strings.HasSuffix(scenario, "-lost-reply")
			gateway, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 5351})
			if err != nil {
				t.Fatal(err)
			}
			defer gateway.Close()
			deleted := make(chan []byte, 1)
			created := make(chan struct{}, 1)
			serverDone := make(chan struct{})
			go func() {
				defer close(serverDone)
				buffer := make([]byte, 1100)
				for {
					n, peer, err := gateway.ReadFromUDP(buffer)
					if err != nil {
						return
					}
					request := append([]byte(nil), buffer[:n]...)
					var response []byte
					isDelete := false
					if protocol == "pcp" && n == 60 {
						response = append([]byte(nil), request...)
						response[1] = 0x81
						copy(response[44:60], net.IPv4(203, 0, 113, 10).To16())
						isDelete = binary.BigEndian.Uint32(request[4:8]) == 0
					} else if protocol == "nat-pmp" && n >= 2 {
						if request[1] == 0 {
							response = make([]byte, 12)
							response[1] = 0x80
							copy(response[8:12], net.IPv4(203, 0, 113, 10).To4())
						} else if n == 12 {
							response = make([]byte, 16)
							response[1] = request[1] | 0x80
							copy(response[8:10], request[4:6])
							copy(response[10:12], request[6:8])
							copy(response[12:16], request[8:12])
							isDelete = binary.BigEndian.Uint32(request[8:12]) == 0
						}
					}
					if len(response) == 0 {
						continue
					}
					if (protocol == "pcp" || n == 12) && !isDelete {
						select {
						case created <- struct{}{}:
						default:
						}
						if lostReply {
							continue
						}
					}
					if isDelete {
						deleted <- request
					}
					_, _ = gateway.WriteToUDP(response, peer)
				}
			}()
			defer func() { _ = gateway.Close(); <-serverDone }()
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			tr, err := newBoundTransport(ctx, []string{"127.0.0.1:9"}, nil, net.IPv4(127, 0, 0, 1))
			if err != nil {
				t.Fatal(err)
			}
			defer tr.Close()
			port := tr.udp.LocalAddr().(*net.UDPAddr).Port
			tr.startBackground(func(ctx context.Context) {
				if protocol == "pcp" {
					tr.pcpLease(ctx, net.IPv4(127, 0, 0, 1), net.IPv4(127, 0, 0, 1), "udp", port)
				} else {
					tr.pmpLease(ctx, net.IPv4(127, 0, 0, 1), net.IPv4(127, 0, 0, 1), "udp", port)
				}
			})
			ready := false
			if lostReply {
				select {
				case <-created:
					ready = true
				case <-time.After(time.Second):
					t.Fatal("gateway never received mapping creation")
				}
			}
			for deadline := time.Now().Add(time.Second); time.Now().Before(deadline) && !ready; {
				for _, m := range tr.snapshot() {
					if m.Source == protocol && m.State == "mapped" {
						ready = true
					}
				}
				if !ready {
					time.Sleep(time.Millisecond)
				}
			}
			if !ready {
				t.Fatal("gateway fixture never mapped")
			}
			tr.Close()
			select {
			case request := <-deleted:
				if protocol == "nat-pmp" && binary.BigEndian.Uint16(request[6:8]) != 0 {
					t.Fatal("NAT-PMP deletion must send suggested external port zero (RFC 6886 section 3.4)")
				}
			case <-time.After(100 * time.Millisecond):
				t.Fatal("transport close returned before its gateway mapping was removed")
			}
			if tr.startBackground(func(context.Context) { t.Error("worker started after close") }) {
				t.Fatal("closed transport accepted a new mapping worker")
			}
		})
	}
}
