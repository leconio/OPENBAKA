// p2p-probe is an acceptance peer. RTP is discarded or decoded to a null sink;
// it never records, displays, forwards, or controls the phone.
package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/rtp/codecs"
	"github.com/pion/stun/v4"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media/samplebuilder"
)

type config struct {
	Broker, Room, Ticket, TCP string
	TCPs                      map[string]string
	LocalOnly                 bool
	RemoteUDP                 string
	Decoder, Scope            string
	PublicOnly                bool
	Transport, Family         string
	ObserveSeconds            int
}

func attribute(sdp, key string) string {
	for _, line := range strings.Split(sdp, "\n") {
		if value, ok := strings.CutPrefix(strings.TrimSpace(line), "a="+key+":"); ok {
			return value
		}
	}
	return ""
}
func tcpCheck(endpoint, remoteSDP, localSDP string) error {
	conn, err := net.DialTimeout("tcp", endpoint, 5*time.Second)
	if err != nil {
		return err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	priority, role := make([]byte, 4), make([]byte, 8)
	binary.BigEndian.PutUint32(priority, 1862270975)
	binary.BigEndian.PutUint64(role, uint64(time.Now().UnixNano()))
	integrity := stun.NewShortTermIntegrity(attribute(remoteSDP, "ice-pwd"))
	request, err := stun.Build(stun.TransactionID, stun.BindingRequest, stun.NewUsername(attribute(remoteSDP, "ice-ufrag")+":"+attribute(localSDP, "ice-ufrag")), stun.RawAttribute{Type: stun.AttrPriority, Value: priority}, stun.RawAttribute{Type: stun.AttrICEControlling, Value: role}, integrity, stun.Fingerprint)
	if err != nil {
		return err
	}
	frame := make([]byte, 2+len(request.Raw))
	binary.BigEndian.PutUint16(frame, uint16(len(request.Raw)))
	copy(frame[2:], request.Raw)
	if _, err = conn.Write(frame); err != nil {
		return err
	}
	for {
		var header [2]byte
		if _, err = io.ReadFull(conn, header[:]); err != nil {
			return err
		}
		n := int(binary.BigEndian.Uint16(header[:]))
		if n < 20 || n > 4096 {
			return fmt.Errorf("invalid ICE-TCP frame")
		}
		raw := make([]byte, n)
		if _, err = io.ReadFull(conn, raw); err != nil {
			return err
		}
		m := &stun.Message{Raw: raw}
		if err = m.Decode(); err != nil {
			continue
		}
		if m.TransactionID != request.TransactionID {
			continue
		}
		if m.Type != stun.BindingSuccess {
			return fmt.Errorf("ICE-TCP response %s", m.Type)
		}
		return integrity.Check(m)
	}
}
func run() error {
	var cfg config
	if err := json.NewDecoder(io.LimitReader(os.Stdin, 16384)).Decode(&cfg); err != nil {
		return fmt.Errorf("invalid private probe configuration")
	}
	observe := cfg.ObserveSeconds
	if observe == 0 {
		observe = 8
	}
	if observe < 1 || observe > 900 {
		return fmt.Errorf("observation duration must be between 1 and 900 seconds")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(50+observe)*time.Second)
	defer cancel()
	engine := webrtc.SettingEngine{}
	tcpMode := cfg.Transport != "udp"
	if tcpMode && cfg.Family != "" && cfg.Family != "auto" && cfg.Family != "ipv4" && cfg.Family != "ipv6" {
		return fmt.Errorf("invalid TCP probe family")
	}
	engine.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	servers := []webrtc.ICEServer{{URLs: []string{"stun:stun.cloudflare.com:3478"}}}
	if tcpMode {
		networks := []webrtc.NetworkType{webrtc.NetworkTypeTCP6, webrtc.NetworkTypeTCP4}
		if cfg.Family == "ipv4" {
			networks = []webrtc.NetworkType{webrtc.NetworkTypeTCP4}
		}
		if cfg.Family == "ipv6" {
			networks = []webrtc.NetworkType{webrtc.NetworkTypeTCP6}
		}
		engine.SetNetworkTypes(networks)
		servers = nil
	}
	if cfg.LocalOnly {
		engine.SetIncludeLoopbackCandidate(true)
		engine.SetIPFilter(func(ip net.IP) bool { return ip.IsLoopback() })
		servers = nil
	}
	pc, err := webrtc.NewAPI(webrtc.WithSettingEngine(engine)).NewPeerConnection(webrtc.Configuration{ICEServers: servers})
	if err != nil {
		return err
	}
	defer pc.Close()
	dialer := websocket.Dialer{Subprotocols: []string{"kaka-p2p", "ticket." + cfg.Ticket}, HandshakeTimeout: 10 * time.Second}
	ws, response, err := dialer.DialContext(ctx, strings.Replace(cfg.Broker, "https://", "wss://", 1)+"/api/rooms/"+cfg.Room+"/signal", nil)
	if err != nil {
		if response != nil {
			return fmt.Errorf("probe signaling HTTP status %d", response.StatusCode)
		}
		return fmt.Errorf("probe signaling connection failed: %w", err)
	}
	defer ws.Close()
	var writeMu sync.Mutex
	send := func(value any) { writeMu.Lock(); defer writeMu.Unlock(); _ = ws.WriteJSON(value) }
	var packets, bytes, frames atomic.Uint64
	var lastPacket, largestGap atomic.Int64
	var keyframes atomic.Uint64
	var dropped atomic.Bool
	var historyMu sync.Mutex
	var history []map[string]any
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		historyMu.Lock()
		if len(history) < 64 {
			history = append(history, map[string]any{"at": time.Now().UTC().Format(time.RFC3339Nano), "state": state.String()})
		}
		historyMu.Unlock()
		if packets.Load() > 0 && (state == webrtc.PeerConnectionStateDisconnected || state == webrtc.PeerConnectionStateFailed) {
			dropped.Store(true)
		}
	})
	var decodedFrames atomic.Uint64
	var decoderInput io.WriteCloser
	var decoder *exec.Cmd
	var decodeMu sync.Mutex
	var samples *samplebuilder.SampleBuilder
	decodeClosed := false
	decoderDone := make(chan struct{})
	if cfg.Decoder != "" {
		decoder = exec.CommandContext(ctx, cfg.Decoder, "-hide_banner", "-loglevel", "error", "-nostdin", "-f", "h264", "-i", "pipe:0", "-an", "-f", "null", "-", "-progress", "pipe:1", "-stats_period", "0.2")
		var e error
		decoderInput, e = decoder.StdinPipe()
		if e != nil {
			return e
		}
		progress, e := decoder.StdoutPipe()
		if e != nil {
			return e
		}
		decoder.Stderr = io.Discard
		if e = decoder.Start(); e != nil {
			return fmt.Errorf("decoder could not start: %w", e)
		}
		defer decoder.Process.Kill()
		go func() {
			defer close(decoderDone)
			scanner := bufio.NewScanner(progress)
			for scanner.Scan() {
				if value, ok := strings.CutPrefix(scanner.Text(), "frame="); ok {
					if n, e := strconv.ParseUint(strings.TrimSpace(value), 10, 64); e == nil {
						decodedFrames.Store(n)
					}
				}
			}
		}()
	}
	var localCandidates, remoteCandidates atomic.Uint64
	var answerSet atomic.Bool
	var signalError atomic.Value
	signalError.Store("")
	var dcOpen atomic.Bool
	firstFrame := make(chan struct{})
	var first sync.Once
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		decodeMu.Lock()
		samples = samplebuilder.New(64, &codecs.H264Packet{}, 90000)
		decodeMu.Unlock()
		for {
			packet, _, err := track.ReadRTP()
			if err != nil {
				return
			}
			packets.Add(1)
			now := time.Now().UnixNano()
			previous := lastPacket.Swap(now)
			if previous > 0 {
				gap := now - previous
				for old := largestGap.Load(); gap > old; old = largestGap.Load() {
					if largestGap.CompareAndSwap(old, gap) {
						break
					}
				}
			}
			bytes.Add(uint64(len(packet.Payload)))
			if decoderInput != nil {
				decodeMu.Lock()
				if !decodeClosed {
					samples.Push(packet)
					for sample := samples.Pop(); sample != nil; sample = samples.Pop() {
						if _, e := decoderInput.Write(sample.Data); e != nil {
							break
						}
					}
				}
				decodeMu.Unlock()
			}
			if packet.Marker {
				frames.Add(1)
				first.Do(func() { close(firstFrame) })
			}
		}
	})
	if _, err = pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		return err
	}
	dc, err := pc.CreateDataChannel("control", nil)
	if err != nil {
		return err
	}
	dc.OnOpen(func() {
		dcOpen.Store(true)
		request := func() {
			if dc.SendText(`{"type":"request-keyframe"}`) == nil {
				keyframes.Add(1)
			}
		}
		request()
		go func() {
			ticker := time.NewTicker(10 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					if dc.ReadyState() != webrtc.DataChannelStateOpen {
						return
					}
					request()
				}
			}
		}()
	})
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil {
			send(map[string]any{"type": "ice", "candidate": webrtc.ICECandidateInit{Candidate: ""}})
			return
		}
		if c != nil && c.Typ != webrtc.ICECandidateTypeRelay {
			if tcpMode && (c.Protocol != webrtc.ICEProtocolTCP || c.TCPType != "active") {
				return
			}
			if cfg.PublicOnly && !tcpMode {
				if ip := net.ParseIP(c.Address); ip == nil || !ip.IsGlobalUnicast() || ip.IsPrivate() {
					return
				}
			}
			localCandidates.Add(1)
			send(map[string]any{"type": "ice", "candidate": c.ToJSON()})
		}
	})
	answer := make(chan string, 1)
	tcpResult := make(chan map[string]string, 1)
	var candidateMu sync.Mutex
	var heldIPv4 []webrtc.ICECandidateInit
	ipv4Released := !tcpMode || cfg.Family == "ipv4"
	var fallbackTimer *time.Timer
	defer func() {
		candidateMu.Lock()
		defer candidateMu.Unlock()
		if fallbackTimer != nil {
			fallbackTimer.Stop()
		}
	}()
	releaseIPv4 := func() {
		candidateMu.Lock()
		defer candidateMu.Unlock()
		ipv4Released = true
		for _, c := range heldIPv4 {
			_ = pc.AddICECandidate(c)
		}
		heldIPv4 = nil
	}
	addCandidate := func(c webrtc.ICECandidateInit) {
		if tcpMode && c.Candidate != "" {
			fields := strings.Fields(c.Candidate)
			if len(fields) < 8 || !strings.EqualFold(fields[2], "tcp") || fields[7] == "relay" || !strings.Contains(c.Candidate, "tcptype passive") {
				return
			}
			ip := net.ParseIP(fields[4])
			if ip == nil || (cfg.PublicOnly && (!ip.IsGlobalUnicast() || ip.IsPrivate())) {
				return
			}
			if cfg.Family == "ipv6" && ip.To4() != nil || cfg.Family == "ipv4" && ip.To4() == nil {
				return
			}
			candidateMu.Lock()
			if ip.To4() != nil && !ipv4Released {
				heldIPv4 = append(heldIPv4, c)
				candidateMu.Unlock()
				return
			}
			candidateMu.Unlock()
		}
		// End-of-candidates is not needed for the bounded acceptance peer and
		// must not end gathering while IPv4 candidates are still deferred.
		if c.Candidate != "" {
			_ = pc.AddICECandidate(c)
		}
	}
	go func() {
		var pending []webrtc.ICECandidateInit
		started := false
		for {
			var message struct {
				Type, SDP, Role string
				Peer            bool
				Candidate       webrtc.ICECandidateInit
				TCPPlan         struct {
					Name                      string
					IPv6Available, IPv4Mapped bool
				}
			}
			if ws.ReadJSON(&message) != nil {
				signalError.Store("signaling read ended")
				return
			}
			switch message.Type {
			case "ready", "peer-joined":
				if !started && (message.Peer || message.Role == "host") {
					started = true
					offer, e := pc.CreateOffer(nil)
					if e != nil {
						signalError.Store("CreateOffer: " + e.Error())
						return
					}
					if pc.SetLocalDescription(offer) != nil {
						return
					}
					send(map[string]any{"type": "offer", "sdp": offer.SDP})
				}
			case "answer":
				if cfg.PublicOnly {
					var lines []string
					for _, line := range strings.Split(message.SDP, "\n") {
						fields := strings.Fields(strings.TrimSpace(line))
						if len(fields) >= 6 && strings.HasPrefix(fields[0], "a=candidate:") {
							ip := net.ParseIP(fields[4])
							if ip == nil || !ip.IsGlobalUnicast() || ip.IsPrivate() {
								continue
							}
						}
						lines = append(lines, line)
					}
					message.SDP = strings.Join(lines, "\n")
				}
				if e := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: message.SDP}); e != nil {
					signalError.Store("SetRemoteDescription: " + e.Error())
					return
				}
				answerSet.Store(true)
				if tcpMode {
					if message.TCPPlan.Name == "ipv6-ipv4-natmap-tcp" && !message.TCPPlan.IPv6Available {
						releaseIPv4()
					}
					candidateMu.Lock()
					if cfg.Family != "ipv6" && !ipv4Released {
						fallbackTimer = time.AfterFunc(5*time.Second, releaseIPv4)
					}
					candidateMu.Unlock()
				}
				for _, c := range pending {
					addCandidate(c)
				}
				pending = nil
				select {
				case answer <- message.SDP:
				default:
				}
			case "ice":
				remoteCandidates.Add(1)
				if cfg.PublicOnly {
					fields := strings.Fields(message.Candidate.Candidate)
					if len(fields) < 6 {
						continue
					}
					ip := net.ParseIP(fields[4])
					if ip == nil || !ip.IsGlobalUnicast() || ip.IsPrivate() {
						continue
					}
				}
				if cfg.RemoteUDP != "" {
					fields := strings.Fields(message.Candidate.Candidate)
					if len(fields) < 8 || fields[2] != "udp" || net.JoinHostPort(fields[4], fields[5]) != cfg.RemoteUDP {
						continue
					}
				}
				if pc.RemoteDescription() == nil {
					pending = append(pending, message.Candidate)
				} else {
					addCandidate(message.Candidate)
				}
			}
		}
	}()
	go func() {
		select {
		case remote := <-answer:
			if tcpMode {
				tcpResult <- map[string]string{"status": "full WebRTC TCP receiver; no independent candidate-only check"}
				return
			}
			if len(cfg.TCPs) == 0 && cfg.TCP != "" {
				cfg.TCPs = map[string]string{"natmap-tcp": cfg.TCP}
			}
			results := map[string]string{}
			var mu sync.Mutex
			var checks sync.WaitGroup
			for name, endpoint := range cfg.TCPs {
				checks.Add(1)
				go func(name, endpoint string) {
					defer checks.Done()
					value := "authenticated ICE Binding success"
					if e := tcpCheck(endpoint, remote, pc.LocalDescription().SDP); e != nil {
						value = e.Error()
					}
					mu.Lock()
					results[name] = value
					mu.Unlock()
				}(name, endpoint)
			}
			checks.Wait()
			tcpResult <- results
		case <-ctx.Done():
		}
	}()
	received := false
	connectDeadline := time.NewTimer(40 * time.Second)
	select {
	case <-firstFrame:
		received = true
	case <-connectDeadline.C:
	case <-ctx.Done():
	}
	connectDeadline.Stop()
	var snapshots []map[string]any
	observedSince := time.Now()
	if received {
		until := time.NewTimer(time.Duration(observe) * time.Second)
		ticker := time.NewTicker(5 * time.Second)
		observing := true
		for observing {
			select {
			case <-until.C:
				observing = false
			case <-ctx.Done():
				observing = false
			case <-ticker.C:
				snapshots = append(snapshots, map[string]any{"seconds": int(time.Since(observedSince).Seconds()), "packets": packets.Load(), "frameMarkers": frames.Load(), "decoded": decodedFrames.Load(), "pc": pc.ConnectionState().String()})
			}
		}
		until.Stop()
		ticker.Stop()
	}
	observedSeconds := 0.0
	if received {
		observedSeconds = time.Since(observedSince).Seconds()
	}
	decoderExit := "not requested"
	if decoderInput != nil {
		decodeMu.Lock()
		decodeClosed = true
		if samples != nil {
			samples.Flush()
			for sample := samples.Pop(); sample != nil; sample = samples.Pop() {
				if _, e := decoderInput.Write(sample.Data); e != nil {
					break
				}
			}
		}
		_ = decoderInput.Close()
		decodeMu.Unlock()
		<-decoderDone
		decoderExit = "ok"
		if e := decoder.Wait(); e != nil {
			decoderExit = e.Error()
		}
	}
	var pair any
	transport := pc.SCTP().Transport().ICETransport()
	if selected, e := transport.GetSelectedCandidatePair(); e == nil && selected != nil {
		if selected.Local.Typ == webrtc.ICECandidateTypeRelay || selected.Remote.Typ == webrtc.ICECandidateTypeRelay {
			return fmt.Errorf("relay candidate is forbidden")
		}
		if cfg.PublicOnly {
			ip := net.ParseIP(selected.Remote.Address)
			if ip == nil || !ip.IsGlobalUnicast() || ip.IsPrivate() {
				return fmt.Errorf("public-only probe selected a non-public endpoint")
			}
		}
		if tcpMode && selected.Remote.Protocol != webrtc.ICEProtocolTCP {
			return fmt.Errorf("TCP probe selected a different protocol")
		}
		pair = map[string]any{"localType": selected.Local.Typ.String(), "remoteType": selected.Remote.Typ.String(), "protocol": selected.Remote.Protocol.String(), "localIP": selected.Local.Address, "localPort": selected.Local.Port, "remoteIP": selected.Remote.Address, "remotePort": selected.Remote.Port}
	}
	tcp := map[string]string{"status": "not completed"}
	select {
	case tcp = <-tcpResult:
	default:
	}
	scope := "Guangzhou server is the temporary receiving endpoint; RTP counted then discarded, no recording or forwarding"
	if cfg.Scope != "" {
		scope = cfg.Scope
	}
	if cfg.LocalOnly {
		scope = "same Windows machine, UDP-only loopback peer; no WAN claim"
	}
	if cfg.RemoteUDP != "" {
		scope += "; only the host NATMap UDP endpoint accepted from signaling"
	}
	result := map[string]any{"at": time.Now().UTC().Format(time.RFC3339), "scope": scope, "packets": packets.Load(), "payloadBytes": bytes.Load(), "completeFrameMarkers": frames.Load(), "dataChannelOpen": dcOpen.Load(), "selectedPair": pair, "natmapTCP": tcp, "connectionState": pc.ConnectionState().String(), "iceState": pc.ICEConnectionState().String(), "answerApplied": answerSet.Load(), "localCandidates": localCandidates.Load(), "remoteCandidates": remoteCandidates.Load(), "signalError": signalError.Load(), "receivedFrames": received, "decodedFrames": decodedFrames.Load(), "decoderExit": decoderExit}
	result["tcpOnly"] = tcpMode
	result["requestedFamily"] = cfg.Family
	result["observationSeconds"] = observedSeconds
	result["requestedObservationSeconds"] = observe
	result["maxPacketGapSeconds"] = float64(largestGap.Load()) / float64(time.Second)
	result["keyframeRequests"] = keyframes.Load()
	result["connectionDropped"] = dropped.Load()
	historyMu.Lock()
	result["connectionHistory"] = append([]map[string]any(nil), history...)
	historyMu.Unlock()
	result["samples"] = snapshots
	send(map[string]string{"type": "bye"})
	if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
		return err
	}
	if !received {
		return fmt.Errorf("no WAN H.264 frames before deadline")
	}
	if cfg.Decoder != "" && (decodedFrames.Load() == 0 || decoderExit != "ok") {
		return fmt.Errorf("H.264 decode did not pass")
	}
	if dropped.Load() || pc.ConnectionState() != webrtc.PeerConnectionStateConnected || observedSeconds+0.5 < float64(observe) {
		return fmt.Errorf("connection did not remain stable for the requested interval")
	}
	return nil
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
