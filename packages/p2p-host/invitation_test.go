package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

func TestFirstVideoTransmissionConsumesOnlyTheConnectedGuest(t *testing.T) {
	const guest = "abcdefghijklmnopqrstuvwx"
	consumed := make(chan string, 1)
	broker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var claim struct{ GuestNonce string }
		if r.Method != http.MethodPost || r.URL.Path != "/api/rooms/fixture/consume" ||
			r.Header.Get("Authorization") != "Bearer fixture-host" || json.NewDecoder(r.Body).Decode(&claim) != nil {
			http.Error(w, "unexpected room request", http.StatusBadRequest)
			return
		}
		consumed <- claim.GuestNonce
		_, _ = w.Write([]byte(`{"consumed":true}`))
	}))
	defer broker.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	mux, err := newBoundTransport(ctx, []string{"127.0.0.1:9"}, nil, net.IPv4(127, 0, 0, 1))
	if err != nil {
		t.Fatal(err)
	}
	defer mux.Close()
	s := &share{
		ctx: ctx, transport: mux, app: &app{cfg: config{Broker: broker.URL}},
		grant:      roomGrant{ID: "fixture", HostTicket: "fixture-host", OneTime: true},
		videoEpoch: time.Now(),
	}
	setting := webrtc.SettingEngine{}
	setting.SetIncludeLoopbackCandidate(true)
	setting.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
	client, err := webrtc.NewAPI(webrtc.WithSettingEngine(setting)).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if _, err = client.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo,
		webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatal(err)
	}
	frameArrived := make(chan struct{}, 1)
	client.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		if packet, _, err := track.ReadRTP(); err == nil && len(packet.Payload) != 0 {
			frameArrived <- struct{}{}
		}
	})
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
	case <-ctx.Done():
		t.Fatal("client gather timed out")
	}
	if err = s.answer(client.LocalDescription().SDP, "fixture-generation", guest); err != nil {
		t.Fatal(err)
	}
	defer s.disconnectPeer()
	s.mu.Lock()
	peer := s.pc
	s.mu.Unlock()
	deadline := time.NewTicker(5 * time.Millisecond)
	defer deadline.Stop()
	for peer.ICEGatheringState() != webrtc.ICEGatheringStateComplete {
		select {
		case <-deadline.C:
		case <-ctx.Done():
			t.Fatal("host gather timed out")
		}
	}
	if err = client.SetRemoteDescription(*peer.LocalDescription()); err != nil {
		t.Fatal(err)
	}
	for !s.connected.Load() {
		select {
		case <-deadline.C:
		case <-ctx.Done():
			t.Fatalf("direct connection timed out: host=%s client=%s", peer.ConnectionState(), client.ConnectionState())
		}
	}
	select {
	case <-consumed:
		t.Fatal("signaling or connecting consumed the invitation before any video was sent")
	case <-time.After(50 * time.Millisecond):
	}
	s.frame(phoneFrame{Data: []byte{0, 0, 0, 1, 0x65, 1, 2, 3}, Key: true})
	select {
	case nonce := <-consumed:
		if nonce != guest {
			t.Fatal("the host reported a different guest")
		}
	case <-ctx.Done():
		t.Fatal("successfully sent video did not consume the invitation")
	}
	select {
	case <-frameArrived:
	case <-ctx.Done():
		t.Fatal("the viewer did not receive video")
	}
	if err = s.answer(offer.SDP, "unrelated-generation", strings.Repeat("z", 24)); !errors.Is(err, errInvitationConsumption) {
		t.Fatalf("a different viewer could replace the connected one: %v", err)
	}
}
