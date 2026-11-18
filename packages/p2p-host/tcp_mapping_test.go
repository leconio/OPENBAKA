package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

func TestTCPMappingCarriesWebRTCDataChannelWithoutUDP(t *testing.T) {
	testMappedTCPDataChannel(t, false)
}

func TestTCPOnlyMappingCarriesWebRTCDataChannel(t *testing.T) {
	testMappedTCPDataChannel(t, true)
}

func TestTCPMappingDetectsPortChangesWhileAnchorIsHeld(t *testing.T) {
	o := tcpMappingObservation{}
	a := &net.UDPAddr{IP: net.ParseIP("198.51.100.1"), Port: 41000}
	if !o.stable(a) || !o.stable(a) {
		t.Fatal("stable mapping rejected")
	}
	a.Port++
	if o.stable(a) {
		t.Fatal("changed mapping was advertised as stable")
	}
	if !o.stable(a) {
		t.Fatal("stable replacement could not recover")
	}
	a.IP = net.ParseIP("198.51.100.2")
	if o.stable(a) {
		t.Fatal("changed public address was advertised as stable")
	}
}

func TestTCPMappingRebuildsAnUnconfirmedChangedTuple(t *testing.T) {
	var anchors, probes atomic.Int32
	var firstPort atomic.Int32
	anchor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if anchors.Add(1) == 1 {
			_, raw, _ := net.SplitHostPort(r.RemoteAddr)
			port, _ := strconv.Atoi(raw)
			firstPort.Store(int32(port))
		}
		w.WriteHeader(200)
	}))
	defer anchor.Close()
	stun := stunFixture(t, nil, func(response []byte) []byte {
		if probes.Add(1) == 2 {
			response[27] ^= 1
		}
		return response
	})
	target := tcpFixture(t, func(connection net.Conn) { _, _ = io.Copy(io.Discard, connection) })
	tr, changes := observedTransport(target)
	options := mappingOptions(strings.TrimPrefix(anchor.URL, "http://"), stun.Addr().String())
	options.keepInterval = time.Hour
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { tr.keepTCPMapping(ctx, options); close(done) }()
	defer func() { cancel(); <-done }()
	mapped := awaitTCPMapping(t, changes, "mapped")
	if anchors.Load() < 2 || mapped.BindPort == int(firstPort.Load()) {
		t.Fatal("a changed, unconfirmed tuple was published without rebuilding its anchor")
	}
}

func TestTCPMappingChangeRebuildsWithoutInterruptingAcceptedStream(t *testing.T) {
	var anchors, probes atomic.Int32
	var change atomic.Bool
	anchor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		anchors.Add(1)
		w.WriteHeader(200)
	}))
	defer anchor.Close()
	stun := stunFixture(t, nil, func(response []byte) []byte {
		probes.Add(1)
		if change.Load() {
			response[27] ^= 1
		}
		return response
	})
	target := tcpFixture(t, func(connection net.Conn) { _, _ = io.Copy(connection, connection) })
	tr, changes := observedTransport(target)
	options := mappingOptions(strings.TrimPrefix(anchor.URL, "http://"), stun.Addr().String())
	options.keepInterval = time.Hour
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { tr.keepTCPMapping(ctx, options); close(done) }()
	defer func() { cancel(); <-done }()
	mapped := awaitTCPMapping(t, changes, "mapped")
	peer, err := net.DialTimeout("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(mapped.BindPort)), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	_ = peer.SetDeadline(time.Now().Add(2 * time.Second))
	roundtrip := func() {
		t.Helper()
		if _, err := peer.Write([]byte("active")); err != nil {
			t.Fatal(err)
		}
		b := make([]byte, 6)
		if _, err := io.ReadFull(peer, b); err != nil || string(b) != "active" {
			t.Fatalf("accepted stream was interrupted: %q, %v", b, err)
		}
	}
	roundtrip()
	change.Store(true)
	awaitTCPMapping(t, changes, "unstable")
	roundtrip()
	awaitTCPMapping(t, changes, "mapped")
	if anchors.Load() < 2 {
		t.Fatal("the unstable anchor did not rebuild while its accepted stream stayed open")
	}
	roundtrip()
}

func testMappedTCPDataChannel(t *testing.T, tcpOnly bool) {
	anchor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer anchor.Close()
	stun := stunFixture(t, nil, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	mappedReady := make(chan struct{}, 1)
	onChange := func() {
		select {
		case mappedReady <- struct{}{}:
		default:
		}
	}
	var tr *transport
	var err error
	if tcpOnly {
		tr, err = newTCPBoundTransport(ctx, onChange, nil)
	} else {
		tr, err = newBoundTransport(ctx, []string{"127.0.0.1:9"}, onChange, net.IPv4(127, 0, 0, 1))
	}
	if err != nil {
		t.Fatal(err)
	}
	defer tr.Close()
	options := mappingOptions(strings.TrimPrefix(anchor.URL, "http://"), stun.Addr().String())
	doneMapping := make(chan error, 1)
	go func() { doneMapping <- runTCPMappingOnce(tr, ctx, options) }()
	defer func() { cancel(); <-doneMapping }()
	select {
	case <-mappedReady:
	case <-time.After(3 * time.Second):
		t.Fatal("native mapping did not become ready")
	}
	var mapped mapping
	for _, m := range tr.snapshot() {
		if m.Source == "natmap-tcp" {
			mapped = m
		}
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
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeTCP4})
	se.SetIncludeLoopbackCandidate(true)
	se.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	client, err := webrtc.NewAPI(webrtc.WithSettingEngine(se)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	received := make(chan string, 2)
	host.OnDataChannel(func(channel *webrtc.DataChannel) {
		channel.OnMessage(func(message webrtc.DataChannelMessage) { _ = channel.SendText("native-tcp:" + string(message.Data)) })
	})
	channel, err := client.CreateDataChannel("tcp-proof", nil)
	if err != nil {
		t.Fatal(err)
	}
	channel.OnOpen(func() { _ = channel.SendText("control-payload") })
	channel.OnMessage(func(message webrtc.DataChannelMessage) { received <- string(message.Data) })
	gathered := webrtc.GatheringCompletePromise(client)
	offer, err := client.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = client.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gathered:
	case <-time.After(3 * time.Second):
		t.Fatal("client gather timed out")
	}
	if err = host.SetRemoteDescription(*client.LocalDescription()); err != nil {
		t.Fatal(err)
	}
	gathered = webrtc.GatheringCompletePromise(host)
	answer, err := host.CreateAnswer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = host.SetLocalDescription(answer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gathered:
	case <-time.After(3 * time.Second):
		t.Fatal("host gather timed out")
	}
	// Expose only the native mapped port. Neither direct Pion TCP nor UDP can
	// satisfy this test, even though the production API also supports them.
	filtered := *host.LocalDescription()
	lines := []string{}
	count := 0
	for _, line := range strings.Split(filtered.SDP, "\r\n") {
		if strings.HasPrefix(line, "a=candidate:") {
			fields := strings.Fields(line)
			if len(fields) < 6 || !strings.EqualFold(fields[2], "tcp") || fields[5] != strconv.Itoa(mapped.PublicPort) {
				continue
			}
			count++
		}
		lines = append(lines, line)
	}
	if count == 0 {
		t.Fatal("the real API did not publish the native mapped TCP port")
	}
	filtered.SDP = strings.Join(lines, "\r\n")
	if err = client.SetRemoteDescription(filtered); err != nil {
		t.Fatal(err)
	}
	select {
	case message := <-received:
		if message != "native-tcp:control-payload" {
			t.Fatalf("wrong WebRTC reply: %s", message)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("mapped TCP DataChannel failed: host=%s client=%s", host.ICEConnectionState(), client.ICEConnectionState())
	}
}

func tcpFixture(t *testing.T, serve func(net.Conn)) net.Listener {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	var workers sync.WaitGroup
	workers.Add(1)
	go func() {
		defer workers.Done()
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			workers.Add(1)
			go func() {
				defer workers.Done()
				defer connection.Close()
				stop := context.AfterFunc(ctx, func() { _ = connection.Close() })
				defer stop()
				serve(connection)
			}()
		}
	}()
	t.Cleanup(func() { cancel(); _ = listener.Close(); workers.Wait() })
	return listener
}

func tcpSTUNResponse(request []byte, address *net.TCPAddr) []byte {
	response := make([]byte, 32)
	binary.BigEndian.PutUint16(response[:2], 0x101)
	binary.BigEndian.PutUint16(response[2:4], 12)
	copy(response[4:20], request[4:20])
	binary.BigEndian.PutUint16(response[20:22], 0x20)
	binary.BigEndian.PutUint16(response[22:24], 8)
	response[25] = 1
	binary.BigEndian.PutUint16(response[26:28], uint16(address.Port)^0x2112)
	binary.BigEndian.PutUint32(response[28:32], binary.BigEndian.Uint32(address.IP.To4())^0x2112a442)
	return response
}

func stunFixture(t *testing.T, observed chan<- string, change func([]byte) []byte) net.Listener {
	return tcpFixture(t, func(connection net.Conn) {
		request := make([]byte, 20)
		if _, err := io.ReadFull(connection, request); err != nil {
			return
		}
		if observed != nil {
			select {
			case observed <- connection.RemoteAddr().String():
			default:
			}
		}
		response := tcpSTUNResponse(request, connection.RemoteAddr().(*net.TCPAddr))
		if change != nil {
			response = change(response)
		}
		// Fragmented TCP reads must be assembled as a single STUN message.
		for _, part := range [][]byte{response[:5], response[5:]} {
			_, _ = connection.Write(part)
		}
	})
}

func mappingOptions(anchor, stun string) tcpMappingOptions {
	return tcpMappingOptions{servers: []string{stun}, keepalive: anchor, probeInterval: 25 * time.Millisecond, keepInterval: 25 * time.Millisecond, retryInterval: 10 * time.Millisecond, operationTimeout: time.Second}
}

func runTCPMappingOnce(tr *transport, ctx context.Context, options tcpMappingOptions) error {
	streams := newTCPForwarding(ctx)
	defer streams.close()
	return tr.runTCPMapping(ctx, options, streams)
}

func awaitTCPMapping(t *testing.T, changes <-chan mapping, state string) mapping {
	t.Helper()
	deadline := time.NewTimer(3 * time.Second)
	defer deadline.Stop()
	for {
		select {
		case current := <-changes:
			if current.State == state {
				return current
			}
		case <-deadline.C:
			t.Fatalf("TCP mapping never reached %s", state)
		}
	}
}

func observedTransport(target net.Listener) (*transport, <-chan mapping) {
	changes := make(chan mapping, 50)
	tr := &transport{tcp: target, maps: map[string]mapping{}}
	tr.onChange = func() {
		for _, current := range tr.snapshot() {
			if current.Source == "natmap-tcp" {
				select {
				case changes <- current:
				default:
				}
			}
		}
	}
	return tr, changes
}

func TestTCPMappingForwardsOnAnchorPortAndRepeatsSTUN(t *testing.T) {
	var keepalives atomic.Int32
	anchorPeers := make(chan string, 20)
	anchor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		keepalives.Add(1)
		select {
		case anchorPeers <- r.RemoteAddr:
		default:
		}
		w.Header().Set("Keep-Alive", "timeout=60")
		w.WriteHeader(200)
	}))
	defer anchor.Close()
	probes := make(chan string, 20)
	stun := stunFixture(t, probes, nil)
	badSTUN := stunFixture(t, nil, func(response []byte) []byte { response[4] ^= 1; return response })
	target := tcpFixture(t, func(connection net.Conn) {
		data, _ := io.ReadAll(connection)
		_, _ = connection.Write(append([]byte("reply:"), data...))
	})
	tr, changes := observedTransport(target)
	options := mappingOptions(strings.TrimPrefix(anchor.URL, "http://"), stun.Addr().String())
	options.servers = append([]string{badSTUN.Addr().String()}, options.servers...)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- runTCPMappingOnce(tr, ctx, options) }()
	mapped := awaitTCPMapping(t, changes, "mapped")
	if mapped.Server != stun.Addr().String() || mapped.LocalPort != target.Addr().(*net.TCPAddr).Port {
		t.Fatalf("fallback/core port mismatch: %+v", mapped)
	}
	anchorPort := <-anchorPeers
	for i := 0; i < 3; i++ {
		select {
		case probePort := <-probes:
			if probePort != anchorPort {
				t.Fatalf("STUN changed source port: %s vs %s", probePort, anchorPort)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("same-port STUN could not repeat")
		}
	}
	peer, err := net.DialTimeout("tcp4", anchorPort, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	_ = peer.SetDeadline(time.Now().Add(time.Second))
	_, _ = peer.Write([]byte("half-close-payload"))
	_ = peer.(*net.TCPConn).CloseWrite()
	data, err := io.ReadAll(peer)
	if err != nil || string(data) != "reply:half-close-payload" {
		t.Fatalf("bidirectional forwarding/half-close failed: %q %v", data, err)
	}
	if keepalives.Load() < 2 {
		t.Fatal("HTTP anchor was not kept alive")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("mapping did not stop on cancellation")
	}
	if connection, err := net.DialTimeout("tcp4", anchorPort, 200*time.Millisecond); err == nil {
		connection.Close()
		t.Fatal("mapped listener survived cancellation")
	}
}

func TestTCPMappingRebuildsAfterHTTPAnchorFailure(t *testing.T) {
	var failed atomic.Bool
	var mu sync.Mutex
	requests := map[string]int{}
	anchor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		requests[r.RemoteAddr]++
		closeConnection := requests[r.RemoteAddr] == 2 && failed.CompareAndSwap(false, true)
		mu.Unlock()
		if closeConnection {
			w.Header().Set("Connection", "close")
		}
		w.WriteHeader(200)
	}))
	defer anchor.Close()
	stun := stunFixture(t, nil, nil)
	target := tcpFixture(t, func(connection net.Conn) { _, _ = io.Copy(io.Discard, connection) })
	tr, changes := observedTransport(target)
	options := mappingOptions(strings.TrimPrefix(anchor.URL, "http://"), stun.Addr().String())
	// Confirm the mapping before the first keepalive deliberately closes it.
	options.keepInterval = 100 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { tr.keepTCPMapping(ctx, options); close(done) }()
	awaitTCPMapping(t, changes, "mapped")
	lost := awaitTCPMapping(t, changes, "unavailable")
	if !strings.Contains(lost.Error, "HTTP anchor") {
		t.Fatalf("anchor failure was hidden: %+v", lost)
	}
	awaitTCPMapping(t, changes, "mapped")
	mu.Lock()
	connections := len(requests)
	mu.Unlock()
	if connections < 2 {
		t.Fatal("failed anchor was reused instead of being rebuilt")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("mapping retry loop did not stop")
	}
}

func TestTCPMappingCancellationReusesFixedAnchorPort(t *testing.T) {
	anchor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
	defer anchor.Close()
	stun := stunFixture(t, nil, nil)
	target := tcpFixture(t, func(connection net.Conn) { _, _ = io.Copy(io.Discard, connection) })
	options := mappingOptions(strings.TrimPrefix(anchor.URL, "http://"), stun.Addr().String())
	for attempt := 0; attempt < 2; attempt++ {
		tr, changes := observedTransport(target)
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- runTCPMappingOnce(tr, ctx, options) }()
		var mapped mapping
		select {
		case mapped = <-changes:
		case err := <-done:
			cancel()
			t.Fatalf("fixed source port could not be reused on attempt %d: %v", attempt, err)
		case <-time.After(2 * time.Second):
			cancel()
			<-done
			t.Fatal("fixed source port mapping was not confirmed")
		}
		options.bindPort = mapped.BindPort
		cancel()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatal("mapping did not stop before reopening the fixed port")
		}
	}
}

func TestTCPMappingRejectsClosedHTTPAnchorBeforePublishing(t *testing.T) {
	anchor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Connection", "close")
		w.WriteHeader(200)
	}))
	defer anchor.Close()
	stun := stunFixture(t, nil, nil)
	target := tcpFixture(t, func(net.Conn) {})
	tr, _ := observedTransport(target)
	err := runTCPMappingOnce(tr, context.Background(), mappingOptions(strings.TrimPrefix(anchor.URL, "http://"), stun.Addr().String()))
	if err == nil || !strings.Contains(err.Error(), "HTTP anchor") {
		t.Fatalf("closed anchor accepted: %v", err)
	}
	if len(tr.snapshot()) != 0 {
		t.Fatal("unusable HTTP anchor published a TCP mapping")
	}
}

func TestTCPBindingRejectsInvalidResponses(t *testing.T) {
	for name, change := range map[string]func([]byte) []byte{
		"cookie":          func(b []byte) []byte { b[4] ^= 1; return b },
		"transaction":     func(b []byte) []byte { b[8] ^= 1; return b },
		"oversized":       func(b []byte) []byte { binary.BigEndian.PutUint16(b[2:4], 8192); return b },
		"unaligned":       func(b []byte) []byte { binary.BigEndian.PutUint16(b[2:4], 11); return b },
		"truncated":       func(b []byte) []byte { return b[:28] },
		"missing-address": func(b []byte) []byte { b[21] = 2; return b },
		"zero-port":       func(b []byte) []byte { binary.BigEndian.PutUint16(b[26:28], 0x2112); return b },
	} {
		t.Run(name, func(t *testing.T) {
			server := stunFixture(t, nil, change)
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			if _, err := tcpBinding(ctx, server.Addr().String(), nil, time.Second); err == nil {
				t.Fatal("invalid STUN response accepted")
			}
		})
	}
}

func TestTCPBindingCancellationInterruptsRead(t *testing.T) {
	received := make(chan struct{}, 1)
	server := tcpFixture(t, func(connection net.Conn) {
		request := make([]byte, 20)
		_, _ = io.ReadFull(connection, request)
		received <- struct{}{}
		_, _ = io.Copy(io.Discard, connection)
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := tcpBinding(ctx, server.Addr().String(), nil, 5*time.Second); done <- err }()
	select {
	case <-received:
	case <-time.After(time.Second):
		t.Fatal("probe never connected")
	}
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("cancelled probe succeeded")
		}
	case <-time.After(time.Second):
		t.Fatal("cancelled probe waited for its I/O timeout")
	}
}

func TestTCPBindingCancelledRequestReusesFixedSourcePort(t *testing.T) {
	var calls atomic.Int32
	firstRead, firstClosed := make(chan struct{}), make(chan struct{})
	server := tcpFixture(t, func(connection net.Conn) {
		request := make([]byte, 20)
		if _, err := io.ReadFull(connection, request); err != nil {
			return
		}
		if calls.Add(1) == 1 {
			close(firstRead)
			_, _ = io.Copy(io.Discard, connection)
			_ = connection.Close()
			close(firstClosed)
			return
		}
		_, _ = connection.Write(tcpSTUNResponse(request, connection.RemoteAddr().(*net.TCPAddr)))
	})
	spare, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	local := spare.Addr().(*net.TCPAddr)
	_ = spare.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := tcpBinding(ctx, server.Addr().String(), local, time.Second); done <- err }()
	select {
	case <-firstRead:
	case <-time.After(time.Second):
		t.Fatal("STUN request was not received")
	}
	cancel()
	<-done
	select {
	case <-firstClosed:
	case <-time.After(time.Second):
		t.Fatal("cancelled STUN socket did not close")
	}
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := tcpBinding(ctx, server.Addr().String(), local, time.Second); err != nil {
		t.Fatalf("cancelled STUN source port could not be reused: %v", err)
	}
}

func TestTCPMappingAnchorFailurePreservesStreamUntilShareCancellation(t *testing.T) {
	var requests atomic.Int32
	anchor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if requests.Add(1) == 2 {
			w.Header().Set("Connection", "close")
		}
		w.WriteHeader(200)
	}))
	defer anchor.Close()
	stun := stunFixture(t, nil, nil)
	target := tcpFixture(t, func(connection net.Conn) { _, _ = io.Copy(connection, connection) })
	tr, changes := observedTransport(target)
	options := mappingOptions(strings.TrimPrefix(anchor.URL, "http://"), stun.Addr().String())
	options.keepInterval = 200 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { tr.keepTCPMapping(ctx, options); close(done) }()
	defer func() { cancel(); <-done }()
	mapped := awaitTCPMapping(t, changes, "mapped")
	peer, err := net.DialTimeout("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(mapped.BindPort)), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	roundtrip := func() {
		t.Helper()
		_ = peer.SetDeadline(time.Now().Add(time.Second))
		if _, err := peer.Write([]byte("ok")); err != nil {
			t.Fatal(err)
		}
		b := make([]byte, 2)
		if _, err := io.ReadFull(peer, b); err != nil || string(b) != "ok" {
			t.Fatalf("accepted stream interrupted: %q %v", b, err)
		}
	}
	roundtrip()
	awaitTCPMapping(t, changes, "unavailable")
	awaitTCPMapping(t, changes, "mapped")
	roundtrip()
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("share cancellation did not release forwarding workers")
	}
	_ = peer.SetReadDeadline(time.Now().Add(time.Second))
	_, err = peer.Read(make([]byte, 1))
	if err == nil {
		t.Fatal("accepted stream survived share cancellation")
	}
	if timeout, ok := err.(net.Error); ok && timeout.Timeout() {
		t.Fatal("share cancellation left the stream open")
	}
}

func TestTCPForwarderListenerClosePreservesPeersUntilShareEnds(t *testing.T) {
	accepted := make(chan struct{}, 1)
	target := tcpFixture(t, func(connection net.Conn) {
		accepted <- struct{}{}
		_, _ = io.Copy(connection, connection)
	})
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	streams := newTCPForwarding(ctx)
	done := make(chan error, 1)
	acceptStopped := make(chan struct{})
	go func() {
		defer close(acceptStopped)
		done <- forwardMappedTCP(listener, target.Addr().String(), streams)
	}()
	defer func() { cancel(); _ = listener.Close(); <-acceptStopped; streams.close() }()
	peer, err := net.DialTimeout("tcp4", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	select {
	case <-accepted:
	case <-time.After(time.Second):
		t.Fatal("forwarding never started")
	}
	_ = listener.Close()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("listener close did not stop accepting peers")
	}
	_ = peer.SetDeadline(time.Now().Add(time.Second))
	if _, err := peer.Write([]byte("live")); err != nil {
		t.Fatal(err)
	}
	buffer := make([]byte, 4)
	if _, err := io.ReadFull(peer, buffer); err != nil || string(buffer) != "live" {
		t.Fatalf("listener close interrupted an accepted stream: %q %v", buffer, err)
	}
	cancel()
	_ = peer.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := peer.Read(make([]byte, 1)); err == nil {
		t.Fatal("peer survived share cancellation")
	}
}

func TestTCPAnchorHonorsServerKeepaliveTimeout(t *testing.T) {
	server := tcpFixture(t, func(connection net.Conn) {
		_, _ = http.ReadRequest(bufio.NewReader(connection))
		_, _ = io.WriteString(connection, "HTTP/1.1 200 OK\r\nKeep-Alive: timeout=2, max=100\r\nContent-Length: 0\r\n\r\n")
	})
	connection, err := net.DialTimeout("tcp4", server.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	options := tcpMappingConfiguration(config{HTTPKeepalive: server.Addr().String()})
	interval, err := probeTCPAnchor(connection, options)
	if err != nil || interval != time.Second {
		t.Fatalf("server's short timeout was ignored: %s %v", interval, err)
	}
}

func TestTCPMappingPortReuse(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	remote, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer remote.Close()
	go func() {
		for {
			connection, err := remote.Accept()
			if err != nil {
				return
			}
			go func() { defer connection.Close(); _, _ = io.Copy(io.Discard, connection) }()
		}
	}()
	dialer := net.Dialer{Control: mappingSocketControl, LocalAddr: &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)}}
	anchor, err := dialer.DialContext(ctx, "tcp4", remote.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer anchor.Close()
	local := anchor.LocalAddr().(*net.TCPAddr)
	listenerConfig := net.ListenConfig{Control: mappingSocketControl}
	listener, err := listenerConfig.Listen(ctx, "tcp4", local.String())
	if err != nil {
		t.Fatalf("mapping listener cannot share the live anchor port: %v", err)
	}
	defer listener.Close()
	stun, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer stun.Close()
	dialer.LocalAddr = local
	probe, err := dialer.DialContext(ctx, "tcp4", stun.Addr().String())
	if err != nil {
		t.Fatalf("STUN connection cannot share the live anchor port: %v", err)
	}
	defer probe.Close()
	if probe.LocalAddr().String() != anchor.LocalAddr().String() {
		t.Fatal("the mapping probe used a different source port")
	}
	go func() {
		connection, err := listener.Accept()
		if err == nil {
			defer connection.Close()
			_, _ = connection.Write([]byte("incoming-mapping"))
		}
	}()
	peer, err := (&net.Dialer{}).DialContext(ctx, "tcp4", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	_ = peer.SetReadDeadline(time.Now().Add(time.Second))
	data, err := io.ReadAll(peer)
	if err != nil || string(data) != "incoming-mapping" {
		t.Fatalf("mapping listener did not receive the separate incoming peer: %q %v", data, err)
	}
}
