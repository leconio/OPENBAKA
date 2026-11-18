package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"github.com/gorilla/websocket"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

var buildID = "development"

const protocolVersion = 2

// In-package acceptance can constrain media sockets to loopback while exercising
// the real owner service, phone and browser. Shipping binaries use newTransport.
var createShareTransport = newTransport

type config struct {
	Broker         string   `json:"broker"`
	APIKey         string   `json:"apiKey"`
	TemporaryRooms bool     `json:"temporaryRooms"`
	TCPSTUN        string   `json:"tcpSTUN"`
	HTTPKeepalive  string   `json:"httpKeepalive"`
	UDPSTUN        []string `json:"udpSTUN"`
	TCPFallbacks   []string `json:"tcpFallbacks"`
	TCPBindPort    int      `json:"tcpBindPort,omitempty"`
}
type roomGrant struct {
	ID         string `json:"id"`
	URL        string `json:"url"`
	Password   string `json:"password"`
	ExpiresAt  int64  `json:"expiresAt"`
	HostTicket string `json:"hostTicket"`
	DeviceName string `json:"deviceName"`
	Control    bool   `json:"control"`
	OneTime    bool   `json:"oneTime"`
}
type signaledICE struct {
	generation string
	candidate  webrtc.ICECandidateInit
}
type app struct {
	cfg                             config
	adb, server, adminToken, listen string
	mu                              sync.Mutex
	session                         *share
	starting                        bool
	managed                         bool
	lastError                       string
	runtimePath                     string
	ctx                             context.Context
	stop                            context.CancelFunc
	unlocks                         *unlockStore
}
type share struct {
	app             *app
	grant           roomGrant
	control         managedControl
	phone           *Phone
	transport       *transport
	ctx             context.Context
	cancel          context.CancelFunc
	once            sync.Once
	mu              sync.Mutex
	pc              *webrtc.PeerConnection
	peerCtx         context.Context
	peerCancel      context.CancelFunc
	unlocking       atomic.Bool
	unlockStatus    map[string]any
	viewerUnlock    bool
	unlockAttempts  int
	nextWake        time.Time
	viewerStatus    json.RawMessage
	networkEvents   []map[string]any
	track           *videoTrack
	packetizer      rtp.Packetizer
	videoEpoch      time.Time
	dc              *webrtc.DataChannel
	pending         []signaledICE
	peerGeneration  string
	peerGuest       string
	state           string
	ws              *websocket.Conn
	signalMu        sync.Mutex
	connected       atomic.Bool
	controls        atomic.Uint64
	lastControl     time.Time
	controlCount    int
	frameMu         sync.Mutex
	bootstrap       *phoneFrame
	videoNeedsKey   bool
	clock           videoClock
	invitationGuest string
}

func randomString(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}
func apiRequest(ctx context.Context, method, address, token string, body any, out any) error {
	var data []byte
	var err error
	if body != nil {
		data, err = json.Marshal(body)
		if err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, address, bytes.NewReader(data))
	if err != nil {
		return err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Content-Type", "application/json")
	response, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	b, err := io.ReadAll(io.LimitReader(response.Body, 128<<10))
	if err != nil {
		return err
	}
	if response.StatusCode >= 300 {
		if response.StatusCode == http.StatusUpgradeRequired {
			return errInvitationHostUpdate
		}
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(b, &e)
		if e.Error == "" {
			e.Error = response.Status
		}
		return errors.New(e.Error)
	}
	if out != nil {
		return json.Unmarshal(b, out)
	}
	return nil
}
func (a *app) startShare(serial, name string, minutes int, control, viewerUnlock bool) (*share, error) {
	a.mu.Lock()
	if a.session != nil || a.starting {
		a.mu.Unlock()
		return nil, errors.New("已有分享，请先结束当前分享")
	}
	a.starting = true
	a.lastError = ""
	a.mu.Unlock()
	defer func() { a.mu.Lock(); a.starting = false; a.mu.Unlock() }()
	if serial == "" || strings.ContainsAny(serial, "\r\n \t") {
		return nil, errors.New("请选择已连接的手机")
	}
	ctx, cancel := context.WithCancel(a.ctx)
	s := &share{app: a, ctx: ctx, cancel: cancel, state: "正在连接手机", videoEpoch: time.Now(), viewerUnlock: control && viewerUnlock}
	var err error
	s.transport, err = createShareTransport(ctx, a.cfg.UDPSTUN, func() { s.sendSignal(map[string]any{"type": "restart"}) })
	if err != nil {
		cancel()
		return nil, err
	}
	fail := func(e error) (*share, error) { s.Close(); return nil, e }
	s.phone, err = startPhone(ctx, a.adb, serial, a.server, s.frame, s.videoFormatChanged, a.managed)
	if err != nil {
		return fail(err)
	}
	if e := s.phone.EnsureScreenOff(ctx); e != nil {
		return fail(errors.New("手机物理息屏未确认，分享未创建"))
	}
	endpoint := "/api/rooms"
	if a.cfg.TemporaryRooms {
		endpoint = "/api/temporary-rooms"
	}
	err = apiRequest(ctx, "POST", strings.TrimRight(a.cfg.Broker, "/")+endpoint, a.cfg.APIKey, map[string]any{
		"deviceName": name, "minutes": minutes, "control": control, "oneTimeLinks": true,
	}, &s.grant)
	if err != nil {
		return fail(err)
	}
	if !s.grant.OneTime {
		return fail(errInvitationBrokerUpdate)
	}
	select {
	case <-s.phone.videoDone:
		return fail(errors.New("手机视频连接已中断，分享未创建"))
	default:
	}
	a.mu.Lock()
	a.session = s
	a.mu.Unlock()
	go func() {
		select {
		case <-s.ctx.Done():
			return
		case <-s.phone.videoDone:
			if s.ctx.Err() == nil {
				a.mu.Lock()
				if a.session == s {
					a.lastError = "手机视频连接已中断，请重新分享"
				}
				a.mu.Unlock()
				s.Close()
			}
		}
	}()
	if !s.transport.tcpOnly {
		s.transport.startGateways()
	}
	s.transport.startTCPMapping(a.cfg)
	s.setState("等待访客连接")
	time.AfterFunc(time.Until(time.UnixMilli(s.grant.ExpiresAt)), func() { s.Close() })
	go s.signalLoop()
	return s, nil
}
func (s *share) setState(value string) { s.mu.Lock(); s.state = value; s.mu.Unlock() }
func (s *share) frame(frame phoneFrame) {
	s.frameMu.Lock()
	defer s.frameMu.Unlock()
	if s.unlocking.Load() {
		return
	}
	s.bootstrap = nil
	if frame.Key && len(frame.Data) <= 4<<20 {
		s.bootstrap = &frame
	}
	s.mu.Lock()
	track := s.track
	packetizer := s.packetizer
	s.mu.Unlock()
	if track != nil && s.connected.Load() && (!s.videoNeedsKey || frame.Key) {
		s.videoNeedsKey = !s.writeVideo(track, packetizer, frame, time.Now())
	}
}
func (s *share) writeVideo(track *videoTrack, packetizer rtp.Packetizer, frame phoneFrame, at time.Time) bool {
	if packetizer == nil {
		return false
	}
	elapsed := s.clock.stamp(at, frame.PTS).Sub(s.videoEpoch)
	timestamp := uint32(elapsed/time.Second)*90000 + uint32((elapsed%time.Second)*90000/time.Second)
	for _, packet := range packetizer.Packetize(frame.Data, 0) {
		packet.Timestamp = timestamp
		_ = track.WriteRTP(packet)
	}
	if !track.ready.Load() {
		return false
	}
	s.mu.Lock()
	nonce := s.peerGuest
	if s.grant.OneTime && s.track == track && s.invitationGuest == "" && nonce != "" {
		s.invitationGuest = nonce
		go s.consumeInvitation(nonce)
	}
	s.mu.Unlock()
	return true
}
func (s *share) primePeer() {
	s.frameMu.Lock()
	defer s.frameMu.Unlock()
	if s.unlocking.Load() {
		return
	}
	s.mu.Lock()
	track := s.track
	packetizer := s.packetizer
	s.mu.Unlock()
	if track == nil || !s.connected.Load() || s.bootstrap == nil || !s.videoNeedsKey {
		return
	}
	// A static screen can reuse its newest keyframe. Moving screens wait for the
	// new keyframe requested on connection, avoiding a burst of old frames.
	s.videoNeedsKey = !s.writeVideo(track, packetizer, *s.bootstrap, time.Now())
}
func (s *share) videoFormatChanged(w, h int) {
	s.frameMu.Lock()
	s.bootstrap = nil
	s.videoNeedsKey = true
	s.frameMu.Unlock()
	s.screenSize(w, h)
}
func (s *share) screenSize(w, h int) {
	s.mu.Lock()
	dc := s.dc
	s.mu.Unlock()
	if dc != nil && dc.ReadyState() == webrtc.DataChannelStateOpen {
		b, _ := json.Marshal(map[string]any{"type": "screen", "width": w, "height": h})
		_ = dc.SendText(string(b))
	}
}
func (s *share) sendSignal(value any) {
	s.signalMu.Lock()
	defer s.signalMu.Unlock()
	s.mu.Lock()
	ws := s.ws
	s.mu.Unlock()
	if ws != nil {
		ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
		_ = ws.WriteJSON(value)
	}
}
func (s *share) signalLoop() {
	for {
		select {
		case <-s.ctx.Done():
			return
		default:
		}
		address := strings.Replace(strings.Replace(s.app.cfg.Broker, "https://", "wss://", 1), "http://", "ws://", 1) + "/api/rooms/" + s.grant.ID + "/signal"
		dialer := websocket.Dialer{HandshakeTimeout: 10 * time.Second, Subprotocols: []string{"kaka-p2p"}}
		ws, _, err := dialer.DialContext(s.ctx, address, http.Header{"Authorization": []string{"Bearer " + s.grant.HostTicket}})
		if err != nil {
			s.noteNetwork("signal-connect-failed", nil)
			select {
			case <-s.ctx.Done():
				return
			case <-time.After(2 * time.Second):
				continue
			}
		}
		ws.SetReadLimit(75000)
		s.mu.Lock()
		s.ws = ws
		s.mu.Unlock()
		s.noteNetwork("signal-open", nil)
		done := make(chan struct{})
		go func() {
			ticker := time.NewTicker(20 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-done:
					return
				case <-s.ctx.Done():
					return
				case <-ticker.C:
					s.sendSignal(map[string]any{"type": "ping"})
				}
			}
		}()
		for {
			_ = ws.SetReadDeadline(time.Now().Add(65 * time.Second))
			var msg struct {
				Type       string                  `json:"type"`
				Generation string                  `json:"generation"`
				GuestNonce string                  `json:"guestNonce"`
				SDP        string                  `json:"sdp"`
				Candidate  webrtc.ICECandidateInit `json:"candidate"`
				Status     json.RawMessage         `json:"status"`
			}
			err = ws.ReadJSON(&msg)
			if err != nil {
				code := 0
				if closed, ok := err.(*websocket.CloseError); ok {
					code = closed.Code
				}
				s.noteNetwork("signal-close", map[string]any{"code": code})
				break
			}
			switch msg.Type {
			case "viewer-status":
				if len(msg.Status) <= 6000 {
					s.mu.Lock()
					s.viewerStatus = append(json.RawMessage(nil), msg.Status...)
					s.mu.Unlock()
				}
			case "offer":
				if err := s.answer(msg.SDP, msg.Generation, msg.GuestNonce); err != nil &&
					!errors.Is(err, errInvitationConsumption) {
					s.setState("连接协商失败：" + err.Error())
				}
			case "ice":
				if strings.Contains(msg.Candidate.Candidate, " typ relay ") {
					continue
				}
				if s.transport.tcpOnly && !activeTCPCandidate(msg.Candidate.Candidate) {
					continue
				}
				s.mu.Lock()
				pc := s.pc
				if pc == nil || pc.RemoteDescription() == nil || msg.Generation != s.peerGeneration {
					if len(s.pending) >= 96 {
						s.pending = s.pending[1:]
					}
					s.pending = append(s.pending, signaledICE{msg.Generation, msg.Candidate})
					s.mu.Unlock()
				} else {
					s.mu.Unlock()
					_ = pc.AddICECandidate(msg.Candidate)
				}
			case "peer-left", "bye":
				s.disconnectPeer()
				s.setState("等待访客连接")
			case "ended":
				close(done)
				s.Close()
				return
			}
		}
		close(done)
		s.mu.Lock()
		if s.ws == ws {
			s.ws = nil
		}
		s.mu.Unlock()
		ws.Close()
		select {
		case <-s.ctx.Done():
			return
		case <-time.After(1500 * time.Millisecond):
		}
	}
}
func (s *share) disconnectPeer() {
	s.frameMu.Lock()
	defer s.frameMu.Unlock()
	s.disconnectVideoPeer()
}
func (s *share) disconnectVideoPeer() {
	s.revokeControl()
	s.connected.Store(false)
	s.mu.Lock()
	old := s.pc
	cancel := s.peerCancel
	s.peerCancel = nil
	s.peerCtx = nil
	s.pc = nil
	s.peerGeneration = ""
	s.peerGuest = ""
	s.dc = nil
	s.track = nil
	s.pending = nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if old != nil {
		old.Close()
	}
	if s.phone != nil {
		s.phone.Release()
	}
}
func (s *share) answer(sdp, generation, guestNonce string) error {
	if len(sdp) > 70000 || strings.Contains(sdp, " typ relay ") {
		return errors.New("不允许中转候选")
	}
	// Trickle ICE can arrive before the offer. Replacing the previous peer
	// must not erase the new offer's already received remote candidates.
	s.frameMu.Lock()
	s.mu.Lock()
	wrongViewer := s.grant.OneTime && (!guestNoncePattern.MatchString(guestNonce) ||
		(s.invitationGuest != "" && s.invitationGuest != guestNonce))
	if wrongViewer {
		s.mu.Unlock()
		s.frameMu.Unlock()
		return errInvitationConsumption
	}
	earlyCandidates := make([]webrtc.ICECandidateInit, 0, len(s.pending))
	for _, item := range s.pending {
		if item.generation == generation {
			earlyCandidates = append(earlyCandidates, item.candidate)
		}
	}
	s.mu.Unlock()
	s.disconnectVideoPeer()
	s.videoNeedsKey = true
	s.frameMu.Unlock()
	api, err := s.transport.api()
	if err != nil {
		return err
	}
	pc, err := api.NewPeerConnection(webrtc.Configuration{ICEServers: []webrtc.ICEServer{}, ICETransportPolicy: webrtc.ICETransportPolicyAll, BundlePolicy: webrtc.BundlePolicyMaxBundle})
	if err != nil {
		return err
	}
	rtpTrack, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"}, "screen", "kakabaka")
	if err != nil {
		pc.Close()
		return err
	}
	track := &videoTrack{TrackLocalStaticRTP: rtpTrack}
	sender, err := pc.AddTrack(track)
	if err != nil {
		pc.Close()
		return err
	}
	go func() {
		for {
			packets, _, e := sender.ReadRTCP()
			if e != nil {
				return
			}
			for _, packet := range packets {
				switch packet.(type) {
				case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
					if s.phone != nil {
						s.phone.ResetVideo()
					}
				}
			}
		}
	}()
	s.mu.Lock()
	s.pc = pc
	s.peerGeneration = generation
	s.peerGuest = guestNonce
	s.peerCtx, s.peerCancel = context.WithCancel(s.ctx)
	s.track = track
	s.packetizer = rtp.NewPacketizer(1180, 96, 0, &codecs.H264Payloader{}, rtp.NewRandomSequencer(), 90000)
	s.mu.Unlock()
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		s.mu.Lock()
		current := s.pc == pc
		s.mu.Unlock()
		if !current {
			return
		}
		if c == nil {
			if s.transport.tcpOnly {
				s.sendSignal(map[string]any{"type": "ice", "generation": generation, "candidate": webrtc.ICECandidateInit{Candidate: ""}})
			}
			return
		}
		if c.Typ == webrtc.ICECandidateTypeRelay {
			return
		}
		if s.transport.tcpOnly && !s.transport.publishTCP(c) {
			return
		}
		if !s.transport.tcpOnly && net.ParseIP(c.Address).IsLoopback() && !s.transport.udp.LocalAddr().(*net.UDPAddr).IP.IsLoopback() {
			return
		}
		s.sendSignal(map[string]any{"type": "ice", "generation": generation, "candidate": c.ToJSON()})
	})
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		s.mu.Lock()
		current := s.pc == pc
		s.mu.Unlock()
		if !current {
			return
		}
		details := map[string]any{"pc": state.String(), "ice": pc.ICEConnectionState().String()}
		if state == webrtc.PeerConnectionStateConnected {
			selected := []any{}
			for _, raw := range pc.GetStats() {
				switch v := raw.(type) {
				case webrtc.ICECandidateStats:
					selected = append(selected, v)
				case webrtc.ICECandidatePairStats:
					if v.Nominated {
						selected = append(selected, v)
					}
				}
			}
			details["selected"] = selected
		}
		s.noteNetwork("peer-state", details)
		s.mu.Lock()
		current = s.pc == pc
		if current {
			s.connected.Store(state == webrtc.PeerConnectionStateConnected)
		}
		s.mu.Unlock()
		if !current {
			return
		}
		switch state {
		case webrtc.PeerConnectionStateConnected:
			s.setState("访客已连接")
			s.primePeer()
			if s.phone != nil {
				s.phone.ResetVideo()
			}
		case webrtc.PeerConnectionStateDisconnected, webrtc.PeerConnectionStateFailed:
			s.setState("连接中断，正在恢复")
			if s.phone != nil {
				s.phone.Release()
			}
		}
	})
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		if dc.Label() != "control" {
			dc.Close()
			return
		}
		s.mu.Lock()
		if s.pc != pc || s.dc != nil {
			s.mu.Unlock()
			dc.Close()
			return
		}
		s.dc = dc
		s.mu.Unlock()
		dc.OnOpen(func() {
			if s.transport.tcpOnly {
				b, _ := json.Marshal(map[string]any{"type": "transport-route", "protocol": "tcp", "path": s.selectedTCPPath()})
				_ = dc.SendText(string(b))
			}
			if s.app.managed {
				s.revokeControl()
			}
			if s.phone != nil {
				s.screenSize(int(s.phone.width.Load()), int(s.phone.height.Load()))
			}
			go s.prepareViewer(pc, dc)
		})
		dc.OnClose(func() {
			s.mu.Lock()
			cancel := s.peerCancel
			current := s.pc == pc && s.dc == dc
			s.mu.Unlock()
			if !current {
				return
			}
			s.revokeControl()
			if cancel != nil {
				cancel()
			}
			if s.phone != nil {
				s.phone.Release()
			}
		})
		dc.OnMessage(func(message webrtc.DataChannelMessage) {
			s.mu.Lock()
			current := s.pc == pc && s.dc == dc
			s.mu.Unlock()
			if !current || !s.connected.Load() || !message.IsString || s.phone == nil || len(message.Data) > 12000 {
				return
			}
			var envelope struct{ Type string }
			if json.Unmarshal(message.Data, &envelope) != nil {
				return
			}
			if envelope.Type == "request-keyframe" {
				s.phone.ResetVideo()
				return
			}
			if s.app.managed && envelope.Type == "control-request" {
				s.requestControl(message.Data)
				return
			}
			if envelope.Type == "device-unlock" {
				if s.app.managed {
					return
				}
				s.startViewerUnlock(pc, dc, message.Data)
				return
			}
			if !s.grant.Control || s.unlocking.Load() {
				return
			}
			s.mu.Lock()
			if time.Since(s.lastControl) > time.Second {
				s.lastControl = time.Now()
				s.controlCount = 0
			}
			s.controlCount++
			allowed := s.controlCount <= 150
			s.mu.Unlock()
			if allowed {
				if s.controlPhone(message.Data) {
					s.controls.Add(1)
				}
			}
		})
	})
	if s.transport.tcpOnly {
		sdp = activeTCPDescription(sdp)
	}
	if err = pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: sdp}); err != nil {
		return err
	}
	s.setState("正在建立设备间直连")
	s.mu.Lock()
	pending := earlyCandidates
	for _, item := range s.pending {
		if item.generation == generation {
			pending = append(pending, item.candidate)
		}
	}
	s.pending = nil
	s.mu.Unlock()
	for _, candidate := range pending {
		if s.transport.tcpOnly && !activeTCPCandidate(candidate.Candidate) {
			continue
		}
		_ = pc.AddICECandidate(candidate)
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		return err
	}
	for _, line := range strings.Split(answer.SDP, "\n") {
		if ufrag, ok := strings.CutPrefix(strings.TrimSpace(line), "a=ice-ufrag:"); ok {
			s.transport.setICERecipient(ufrag)
			break
		}
	}
	if err = pc.SetLocalDescription(answer); err != nil {
		return err
	}
	response := map[string]any{"type": "answer", "generation": generation, "sdp": answer.SDP}
	if s.transport.tcpOnly {
		response["sdp"] = withoutICECandidates(answer.SDP)
		response["tcpPlan"] = s.transport.tcpPlan()
	}
	s.sendSignal(response)
	return nil
}
func (s *share) Close() {
	s.once.Do(func() {
		s.revokeControl()
		s.cancel()
		s.sendSignal(map[string]any{"type": "bye"})
		s.mu.Lock()
		ws := s.ws
		s.ws = nil
		s.mu.Unlock()
		if ws != nil {
			ws.Close()
		}
		s.disconnectPeer()
		if s.phone != nil {
			s.phone.Close()
		}
		if s.transport != nil {
			s.transport.Close()
		}
		if s.grant.ID != "" {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			_ = apiRequest(ctx, "POST", s.app.cfg.Broker+"/api/rooms/"+s.grant.ID+"/revoke", s.grant.HostTicket, nil, nil)
			cancel()
		}
		s.app.mu.Lock()
		if s.app.session == s {
			s.app.session = nil
		}
		s.app.mu.Unlock()
	})
}
func (a *app) state(includeUnlock bool) any {
	a.mu.Lock()
	s := a.session
	starting := a.starting
	lastError := a.lastError
	a.mu.Unlock()
	out := map[string]any{"broker": a.cfg.Broker, "starting": starting, "error": lastError, "directOnly": true, "unlockAvailable": localUnlockStorageAvailable()}
	devices := []map[string]any{}
	out["devices"] = devices
	if s != nil {
		s.mu.Lock()
		state := s.state
		pc := s.pc
		invitationStarted := s.invitationGuest != ""
		unlock := s.unlockStatus
		viewer := append(json.RawMessage(nil), s.viewerStatus...)
		events := append([]map[string]any(nil), s.networkEvents...)
		s.mu.Unlock()
		shareState := map[string]any{"url": s.grant.URL, "password": s.grant.Password, "expiresAt": s.grant.ExpiresAt, "deviceName": s.grant.DeviceName, "control": s.grant.Control, "state": state, "mappings": s.transport.snapshot(), "controls": s.controls.Load()}
		if s.grant.OneTime {
			shareState["oneTime"] = true
			shareState["invitationStarted"] = invitationStarted
		}
		if s.transport.tcpOnly {
			shareState["transportPolicy"] = s.transport.tcpPlan()
			shareState["selectedPath"] = s.selectedTCPPath()
		}
		shareState["unlock"] = unlock
		shareState["viewerUnlock"] = s.viewerUnlock
		shareState["networkEvents"] = events
		if len(viewer) > 0 {
			shareState["viewerStatus"] = viewer
		}
		if s.phone != nil {
			shareState["frames"] = s.phone.frames.Load()
			shareState["serial"] = s.phone.serial
			shareState["width"] = s.phone.width.Load()
			shareState["height"] = s.phone.height.Load()
		}
		if pc != nil {
			shareState["connectionState"] = pc.ConnectionState().String()
			shareState["iceConnectionState"] = pc.ICEConnectionState().String()
		}
		out["share"] = shareState
		if !includeUnlock {
			return out
		}
	}
	ctx, cancel := context.WithTimeout(a.ctx, 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, a.adb, "devices", "-l")
	hideProcess(cmd)
	data, err := cmd.Output()
	if err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			fields := strings.Fields(line)
			if len(fields) >= 2 && fields[1] == "device" {
				name := fields[0]
				for _, f := range fields[2:] {
					if strings.HasPrefix(f, "model:") {
						name = strings.ReplaceAll(strings.TrimPrefix(f, "model:"), "_", " ")
					}
				}
				device := map[string]any{"serial": fields[0], "name": name}
				if includeUnlock && a.unlocks != nil {
					if id, e := phoneIdentity(ctx, a.adb, fields[0]); e == nil {
						device["unlock"] = a.unlocks.snapshot(id)
					}
				}
				devices = append(devices, device)
			}
		}
	}
	out["devices"] = devices
	return out
}
func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func (a *app) handler(w http.ResponseWriter, r *http.Request) {
	if r.Host != a.listen {
		http.Error(w, "invalid local host", 403)
		return
	}
	if serveOwnerUI(w, r) {
		return
	}
	if origin := r.Header.Get("Origin"); origin != "" && origin != "http://"+a.listen {
		http.Error(w, "origin not allowed", 403)
		return
	}
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Kaka-Admin")), []byte(a.adminToken)) != 1 {
		http.Error(w, "local authorization required", 401)
		return
	}
	switch {
	case r.URL.Path == "/api/control":
		a.mu.Lock()
		s := a.session
		a.mu.Unlock()
		if !a.managed || s == nil {
			writeJSON(w, 410, map[string]string{"error": "远程会话已结束"})
			return
		}
		if r.Method == "GET" {
			writeJSON(w, 200, s.controlState())
			return
		}
		var input struct {
			ID      string
			Grant   bool
			Message string
		}
		if r.Method != "POST" || json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&input) != nil || len(input.Message) > 1000 {
			writeJSON(w, 400, map[string]string{"error": "请求无效"})
			return
		}
		if err := s.updateControl(input.ID, input.Grant, input.Message); err != nil {
			writeJSON(w, 409, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, s.controlState())
	case r.URL.Path == "/api/device-unlock/test" && r.Method == "POST":
		var input struct{ Serial string }
		if a.unlocks == nil || json.NewDecoder(io.LimitReader(r.Body, 1024)).Decode(&input) != nil {
			writeJSON(w, 400, map[string]string{"error": "请求无效"})
			return
		}
		result, err := a.testSavedUnlock(r.Context(), input.Serial)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, result.public())
	case r.URL.Path == "/api/device-unlock" && r.Method == "POST":
		var input struct{ Serial, Mode, Kind, Password string }
		if a.unlocks == nil || json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&input) != nil || input.Serial == "" {
			writeJSON(w, 400, map[string]string{"error": "解锁设置无效"})
			return
		}
		secret := []byte(input.Password)
		input.Password = ""
		defer clear(secret)
		id, e := phoneIdentity(r.Context(), a.adb, input.Serial)
		if e == nil {
			e = a.unlocks.save(id, input.Mode, input.Kind, secret)
		}
		if e != nil {
			writeJSON(w, 400, map[string]string{"error": e.Error()})
			return
		}
		a.mu.Lock()
		session := a.session
		a.mu.Unlock()
		if session != nil && session.phone != nil && session.phone.serial == input.Serial {
			session.mu.Lock()
			pc, dc := session.pc, session.dc
			session.mu.Unlock()
			if pc != nil && dc != nil {
				go session.prepareViewer(pc, dc)
			}
		}
		writeJSON(w, 200, map[string]any{"unlock": a.unlocks.snapshot(id)})
	case r.URL.Path == "/api/ice-debug" && r.Method == "GET":
		a.mu.Lock()
		session := a.session
		a.mu.Unlock()
		if session == nil {
			writeJSON(w, 200, map[string]any{"active": false})
			return
		}
		session.mu.Lock()
		pc := session.pc
		session.mu.Unlock()
		stats := []any{}
		if pc != nil {
			for _, v := range pc.GetStats() {
				switch v.(type) {
				case webrtc.ICECandidateStats, webrtc.ICECandidatePairStats, webrtc.TransportStats, webrtc.DataChannelStats, webrtc.OutboundRTPStreamStats:
					stats = append(stats, v)
				}
			}
		}
		ingress := map[string]any{}
		if session.transport.udp != nil {
			ingress["udp4"] = session.transport.udp.ingressSnapshot()
		}
		if session.transport.udp6 != nil {
			ingress["udp6"] = session.transport.udp6.ingressSnapshot()
		}
		writeJSON(w, 200, map[string]any{"active": true, "stats": stats, "ingress": ingress})
	case r.URL.Path == "/api/state" && r.Method == "GET":
		writeJSON(w, 200, a.state(r.URL.Query().Get("view") != "share"))
	case r.URL.Path == "/api/network-settings" && r.Method == "GET":
		writeJSON(w, 200, readNetworkSettings(r.Context()))
	case r.URL.Path == "/api/network-check" && r.Method == "GET":
		a.mu.Lock()
		s := a.session
		a.mu.Unlock()
		if s == nil {
			writeJSON(w, 400, map[string]string{"error": "Create a share first"})
			return
		}
		servers := append([]string{}, a.cfg.UDPSTUN...)
		if a.cfg.TCPSTUN != "" {
			servers = append(servers, a.cfg.TCPSTUN)
		}
		writeJSON(w, 200, map[string]any{"probes": s.transport.diagnoseMappings(r.Context(), servers)})
	case r.URL.Path == "/api/share" && r.Method == "POST":
		var input struct {
			Serial       string `json:"serial"`
			DeviceName   string `json:"deviceName"`
			Minutes      int    `json:"minutes"`
			Control      bool   `json:"control"`
			ViewerUnlock bool   `json:"viewerUnlock"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&input) != nil {
			writeJSON(w, 400, map[string]string{"error": "请求无效"})
			return
		}
		if input.Minutes < 1 || input.Minutes > 60 {
			input.Minutes = 15
		}
		_, err := a.startShare(input.Serial, input.DeviceName, input.Minutes, input.Control, input.ViewerUnlock)
		if err != nil {
			a.mu.Lock()
			a.lastError = err.Error()
			a.mu.Unlock()
			status := http.StatusBadRequest
			if errors.Is(err, errInvitationHostUpdate) {
				status = http.StatusUpgradeRequired
			}
			writeJSON(w, status, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, a.state(true))
	case r.URL.Path == "/api/end" && r.Method == "POST":
		a.mu.Lock()
		s := a.session
		a.mu.Unlock()
		if s != nil {
			s.Close()
		}
		writeJSON(w, 200, map[string]bool{"ended": true})
	case r.URL.Path == "/api/stop" && r.Method == "POST":
		writeJSON(w, 200, map[string]bool{"stopping": true})
		go a.stop()
	default:
		writeJSON(w, 404, map[string]string{"error": "地址不存在"})
	}
}
func main() {
	version := flag.Bool("version", false, "print build and protocol metadata without starting the service")
	configFile := flag.String("config", ".kaka/p2p/host-config.json", "private host configuration")
	configStdin := flag.Bool("config-stdin", false, "read one bounded private configuration line from the parent pipe")
	adb := flag.String("adb", "adb", "ADB executable")
	server := flag.String("scrcpy-server", "", "scrcpy-server 5.0.1 file")
	listen := flag.String("listen", "127.0.0.1:17461", "owner UI loopback address")
	runtimeFile := flag.String("runtime", ".kaka/p2p/runtime.json", "private runtime receipt")
	managed := flag.Bool("managed-control", false, "desktop host owns the input lease")
	stdinLifetime := flag.Bool("exit-on-stdin-close", false, "stop when the parent host exits")
	flag.Parse()
	if *version {
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"protocolVersion": protocolVersion, "buildId": buildID, "platform": runtime.GOOS, "arch": runtime.GOARCH, "transportPolicy": directTCPPolicy, "mediaProtocols": []string{"tcp6", "tcp4"}, "temporaryRooms": true, "oneTimeLinks": true, "mapping": map[string]any{"udp": "go", "tcp": "go", "externalHelper": false}})
		return
	}
	var raw []byte
	var err error
	if *configStdin {
		raw, err = bufio.NewReader(io.LimitReader(os.Stdin, 65536)).ReadBytes('\n')
	} else {
		raw, err = os.ReadFile(*configFile)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "Private P2P configuration is missing.")
		os.Exit(1)
	}
	var cfg config
	if json.Unmarshal(raw, &cfg) != nil || (cfg.APIKey == "" && !cfg.TemporaryRooms) || (cfg.APIKey != "" && cfg.TemporaryRooms) {
		fmt.Fprintln(os.Stderr, "P2P configuration is invalid.")
		os.Exit(1)
	}
	u, err := url.Parse(cfg.Broker)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		fmt.Fprintln(os.Stderr, "Broker must be an HTTPS endpoint.")
		os.Exit(1)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	listener, err := net.Listen("tcp4", *listen)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Owner UI listen failed:", err)
		os.Exit(1)
	}
	address := listener.Addr().String()
	host, _, _ := net.SplitHostPort(address)
	if host != "127.0.0.1" {
		listener.Close()
		fmt.Fprintln(os.Stderr, "Owner UI must bind to loopback.")
		os.Exit(1)
	}
	a := &app{cfg: cfg, adb: *adb, server: *server, listen: address, adminToken: randomString(32), ctx: ctx, stop: stop, runtimePath: *runtimeFile}
	a.managed = *managed
	if *stdinLifetime {
		go func() { _, _ = io.Copy(io.Discard, os.Stdin); stop() }()
	}
	a.unlocks, err = newUnlockStore(filepath.Join(filepath.Dir(*runtimeFile), "device-unlocks.json"))
	if err != nil {
		listener.Close()
		fmt.Fprintln(os.Stderr, "Local unlock configuration could not be read.")
		os.Exit(1)
	}
	if err := os.MkdirAll(filepath.Dir(*runtimeFile), 0700); err != nil {
		listener.Close()
		fmt.Fprintln(os.Stderr, "Private runtime directory could not be created.")
		os.Exit(1)
	}
	receipt, _ := json.MarshalIndent(map[string]any{"pid": os.Getpid(), "protocolVersion": protocolVersion, "buildId": buildID, "url": "http://" + address + "/#token=" + a.adminToken, "adminToken": a.adminToken, "listen": address, "broker": cfg.Broker}, "", "  ")
	if err := os.WriteFile(*runtimeFile, receipt, 0600); err != nil {
		listener.Close()
		fmt.Fprintln(os.Stderr, "Private runtime receipt could not be saved.")
		os.Exit(1)
	}
	defer removeOwnedRuntimeReceipt(*runtimeFile, receipt)
	httpServer := &http.Server{Handler: http.HandlerFunc(a.handler), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second}
	go func() {
		<-ctx.Done()
		a.mu.Lock()
		s := a.session
		a.mu.Unlock()
		if s != nil {
			s.Close()
		}
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(cleanup)
	}()
	fmt.Println("OPENBAKA P2P owner UI listening on http://" + address + " (authorization URL in the private runtime receipt)")
	if err := httpServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func removeOwnedRuntimeReceipt(file string, receipt []byte) {
	if current, err := os.ReadFile(file); err == nil && bytes.Equal(current, receipt) {
		_ = os.Remove(file)
	}
}
