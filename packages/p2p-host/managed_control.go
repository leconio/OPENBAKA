package main

import (
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

// Permission to request control is distinct from the current input lease.
// Only the desktop host may grant that lease, after its Agent has paused.
type managedControl struct {
	mu      sync.Mutex
	lease   string
	request *controlRequest
	message string
}

type controlRequest struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Expires int64  `json:"expiresAt"`
}

func (s *share) controlStateLocked() map[string]any {
	mode := "view"
	if s.control.lease != "" {
		mode = "control"
	}
	return map[string]any{"type": "control-state", "managed": true, "mode": mode,
		"lease": s.control.lease, "request": s.control.request, "message": s.control.message}
}

func (s *share) sendControlStateLocked() {
	s.mu.Lock()
	dc := s.dc
	s.mu.Unlock()
	if dc != nil && dc.ReadyState() == webrtc.DataChannelStateOpen {
		b, _ := json.Marshal(s.controlStateLocked())
		_ = dc.SendText(string(b))
	}
}

func (s *share) controlState() map[string]any {
	s.control.mu.Lock()
	defer s.control.mu.Unlock()
	return s.controlStateLocked()
}

func (s *share) revokeControl() {
	if !s.app.managed {
		return
	}
	s.control.mu.Lock()
	defer s.control.mu.Unlock()
	s.control.lease = ""
	s.control.request = nil
	if s.phone != nil {
		s.phone.Release()
	}
	s.sendControlStateLocked()
}

func (s *share) requestControl(data []byte) {
	var input struct{ Action, Lease string }
	if json.Unmarshal(data, &input) != nil || !s.grant.Control {
		return
	}
	s.control.mu.Lock()
	defer s.control.mu.Unlock()
	if s.control.request != nil {
		s.sendControlStateLocked()
		return
	}
	if input.Action != "takeover" && input.Action != "continue" {
		return
	}
	if input.Action == "takeover" && s.control.lease != "" {
		return
	}
	if input.Action == "continue" && (s.control.lease == "" || input.Lease != s.control.lease) {
		return
	}
	// Revoke before asking the host to resume. No trailing packet may reach Android.
	s.control.lease = ""
	if s.phone != nil {
		s.phone.Release()
	}
	s.control.request = &controlRequest{ID: randomString(18), Kind: input.Action, Expires: time.Now().Add(45 * time.Second).UnixMilli()}
	s.control.message = ""
	s.sendControlStateLocked()
}

func (s *share) updateControl(id string, grant bool, message string) error {
	s.control.mu.Lock()
	defer s.control.mu.Unlock()
	if grant {
		r := s.control.request
		if r == nil || r.ID != id || r.Kind != "takeover" || r.Expires <= time.Now().UnixMilli() {
			return errors.New("接管请求已失效，请重新接管")
		}
		s.mu.Lock()
		dc := s.dc
		s.mu.Unlock()
		if dc == nil || dc.ReadyState() != webrtc.DataChannelStateOpen || s.ctx.Err() != nil {
			return errors.New("远程连接已断开")
		}
		s.control.lease = randomString(24)
	} else {
		s.control.lease = ""
		if s.phone != nil {
			s.phone.Release()
		}
	}
	s.control.request = nil
	s.control.message = message
	s.sendControlStateLocked()
	return nil
}

func (s *share) controlPhone(data []byte) bool {
	if !s.app.managed {
		return s.phone.Control(data) == nil
	}
	s.control.mu.Lock()
	defer s.control.mu.Unlock()
	var input struct{ Lease string }
	if json.Unmarshal(data, &input) != nil || s.control.lease == "" || input.Lease != s.control.lease {
		return false
	}
	return s.phone.Control(data) == nil
}
