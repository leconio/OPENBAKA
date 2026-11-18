package main

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

var errInvitationConsumption = errors.New("one-time invitation could not be bound to its viewer")
var errInvitationHostUpdate = errors.New("share.error.updateHost")
var errInvitationBrokerUpdate = errors.New("share.error.updateBroker")
var guestNoncePattern = regexp.MustCompile("^[A-Za-z0-9_-]{24}$")

type videoTrack struct {
	*webrtc.TrackLocalStaticRTP
	ready atomic.Bool
}

// TrackLocalStaticRTP.WriteRTP can succeed with no bindings. Observe the SRTP
// writer's positive byte count so opening signaling never consumes a link.
type videoTrackContext struct {
	webrtc.TrackLocalContext
	track *videoTrack
}

func (c videoTrackContext) WriteStream() webrtc.TrackLocalWriter {
	return videoTrackWriter{TrackLocalWriter: c.TrackLocalContext.WriteStream(), track: c.track}
}

type videoTrackWriter struct {
	webrtc.TrackLocalWriter
	track *videoTrack
}

func (w videoTrackWriter) WriteRTP(header *rtp.Header, payload []byte) (int, error) {
	count, err := w.TrackLocalWriter.WriteRTP(header, payload)
	if err == nil && count > 0 && len(payload) > 0 {
		w.track.ready.Store(true)
	}
	return count, err
}

func (t *videoTrack) Bind(c webrtc.TrackLocalContext) (webrtc.RTPCodecParameters, error) {
	return t.TrackLocalStaticRTP.Bind(videoTrackContext{TrackLocalContext: c, track: t})
}

func (s *share) consumeInvitation(nonce string) {
	endpoint := strings.TrimRight(s.app.cfg.Broker, "/") + "/api/rooms/" + s.grant.ID + "/consume"
	input := map[string]string{"guestNonce": nonce}
	for attempt := 0; attempt < 3 && s.ctx.Err() == nil; attempt++ {
		ctx, cancel := context.WithTimeout(s.ctx, 3*time.Second)
		var result struct{ Consumed bool }
		err := apiRequest(ctx, "POST", endpoint, s.grant.HostTicket, input, &result)
		cancel()
		if err == nil && result.Consumed {
			return
		}
		if !waitMapping(s.ctx, 200*time.Millisecond) {
			return
		}
	}
	if s.ctx.Err() != nil {
		return
	}
	s.app.mu.Lock()
	if s.app.session == s {
		s.app.lastError = errInvitationConsumption.Error()
	}
	s.app.mu.Unlock()
	s.Close()
}
