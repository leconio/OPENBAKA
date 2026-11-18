package main

import (
	"bytes"
	"context"
	"net"
	"net/http/httptest"
	"testing"
	"time"
)

type recordedControl struct{ bytes.Buffer }

func (c *recordedControl) Close() error                     { return nil }
func (c *recordedControl) LocalAddr() net.Addr              { return nil }
func (c *recordedControl) RemoteAddr() net.Addr             { return nil }
func (c *recordedControl) SetDeadline(time.Time) error      { return nil }
func (c *recordedControl) SetReadDeadline(time.Time) error  { return nil }
func (c *recordedControl) SetWriteDeadline(time.Time) error { return nil }

func managedFixture() (*share, *recordedControl) {
	c := &recordedControl{}
	a := &app{managed: true, listen: "127.0.0.1:17461", adminToken: "synthetic-admin"}
	s := &share{app: a, grant: roomGrant{Control: true}, phone: &Phone{control: c}, ctx: context.Background()}
	a.session = s
	return s, c
}

func TestManagedViewDeniesInputUntilHostGrantsCurrentLease(t *testing.T) {
	s, c := managedFixture()
	if s.controlPhone([]byte(`{"type":"key","key":"home"}`)) || c.Len() != 0 {
		t.Fatal("view mode accepted input")
	}
	s.requestControl([]byte(`{"Action":"takeover"}`))
	if s.control.lease != "" || s.control.request == nil {
		t.Fatal("browser granted itself control")
	}
	if s.controlPhone([]byte(`{"type":"key","key":"home","lease":"forged"}`)) {
		t.Fatal("forged lease accepted")
	}
	// This unit exercises native packet enforcement; a live WebRTC grant has its own channel checks.
	s.control.lease = "current-lease"
	if !s.controlPhone([]byte(`{"type":"key","key":"home","lease":"current-lease"}`)) || c.Len() == 0 {
		t.Fatal("current lease did not send navigation")
	}
	c.Reset()
	s.revokeControl()
	if s.controlPhone([]byte(`{"type":"key","key":"home","lease":"current-lease"}`)) || c.Len() != 0 {
		t.Fatal("revoked lease accepted input")
	}
}

func TestManagedCompletionRevokesBeforeDesktopResumes(t *testing.T) {
	s, c := managedFixture()
	s.control.lease = "current-lease"
	s.requestControl([]byte(`{"Action":"continue","Lease":"old"}`))
	if s.control.request != nil || s.control.lease == "" {
		t.Fatal("stale completion affected current control")
	}
	s.requestControl([]byte(`{"Action":"continue","Lease":"current-lease"}`))
	if s.control.request == nil || s.control.request.Kind != "continue" || s.control.lease != "" {
		t.Fatal("completion did not revoke synchronously")
	}
	if s.controlPhone([]byte(`{"type":"key","key":"home","lease":"current-lease"}`)) || c.Len() != 0 {
		t.Fatal("late input accepted after completion")
	}
}

func TestManagedGrantRejectsStaleOrDisconnectedRequests(t *testing.T) {
	s, _ := managedFixture()
	s.requestControl([]byte(`{"Action":"takeover"}`))
	if s.updateControl("wrong-id", true, "") == nil {
		t.Fatal("stale request granted")
	}
	id := s.control.request.ID
	if s.updateControl(id, true, "") == nil {
		t.Fatal("disconnected browser granted input")
	}
	s.control.request.Expires = time.Now().Add(-time.Second).UnixMilli()
	if s.updateControl(id, true, "") == nil {
		t.Fatal("expired request granted")
	}
}

func TestManagedControlEndpointRequiresLocalAuthorization(t *testing.T) {
	s, _ := managedFixture()
	for _, authorized := range []bool{false, true} {
		r := httptest.NewRequest("GET", "http://127.0.0.1:17461/api/control", nil)
		if authorized {
			r.Header.Set("X-Kaka-Admin", "synthetic-admin")
		}
		w := httptest.NewRecorder()
		s.app.handler(w, r)
		want := 401
		if authorized {
			want = 200
		}
		if w.Code != want {
			t.Fatalf("authorized=%v got %d", authorized, w.Code)
		}
	}
}
