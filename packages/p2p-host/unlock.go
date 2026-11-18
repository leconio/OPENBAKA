package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

type unlockEntry struct {
	Kind, Ciphertext, Revision string
	Blocked                    bool
}
type unlockFile struct {
	Version int
	Entries map[string]unlockEntry
}
type unlockOutcome struct {
	State, Message string
	Locked         *bool
	ScreenOff      bool
}

func (o unlockOutcome) public() map[string]any {
	return map[string]any{"state": o.State, "message": o.Message, "locked": o.Locked, "screenOff": o.ScreenOff}
}

type unlockPhone interface {
	UnlockIdentity(context.Context) (string, error)
	UnlockStatus(context.Context) (*bool, bool, error)
	UnlockKnownCredential(context.Context, string, []byte) error
}
type unlockFlight struct {
	done   chan struct{}
	result unlockOutcome
}
type unlockStore struct {
	mu      sync.Mutex
	path    string
	entries map[string]unlockEntry
	pending map[string]*unlockFlight
	seal    func([]byte, []byte) ([]byte, error)
	open    func([]byte, []byte) ([]byte, error)
	persist func(map[string]unlockEntry) error
}

func newUnlockStore(path string) (*unlockStore, error) {
	s := &unlockStore{path: path, entries: map[string]unlockEntry{}, pending: map[string]*unlockFlight{}, seal: protectCredential, open: openCredential}
	if b, err := os.ReadFile(path); err == nil {
		var file unlockFile
		if len(b) > 1<<20 || json.Unmarshal(b, &file) != nil || file.Version != 1 {
			return nil, errors.New("自动解锁配置无法读取")
		}
		if file.Entries != nil {
			s.entries = file.Entries
		}
	} else if !os.IsNotExist(err) {
		return nil, errors.New("自动解锁配置无法读取")
	}
	s.persist = func(entries map[string]unlockEntry) error {
		b, err := json.MarshalIndent(unlockFile{Version: 1, Entries: entries}, "", "  ")
		if err != nil {
			return errors.New("保存自动解锁设置失败")
		}
		if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return errors.New("保存自动解锁设置失败")
		}
		tmp := path + ".tmp"
		if os.WriteFile(tmp, b, 0600) != nil || os.Rename(tmp, path) != nil {
			_ = os.Remove(tmp)
			return errors.New("保存自动解锁设置失败")
		}
		return nil
	}
	return s, nil
}
func validateUnlockSecret(kind string, secret []byte) error {
	if kind == "pin" {
		if !regexp.MustCompile(`^[0-9]{4,16}$`).Match(secret) {
			return errors.New("请输入 4–16 位数字 PIN")
		}
		return nil
	}
	if kind != "password" || len(secret) < 4 || len(secret) > 64 {
		return errors.New("请输入 4–64 位英文、数字或半角符号密码")
	}
	for _, b := range secret {
		if b < 32 || b > 126 {
			return errors.New("密码暂支持英文、数字和半角符号")
		}
	}
	return nil
}
func credentialEntropy(identity string) []byte { return []byte("OPENBAKA-P2P-UNLOCK-v1:" + identity) }
func cloneUnlocks(entries map[string]unlockEntry) map[string]unlockEntry {
	out := map[string]unlockEntry{}
	for id, e := range entries {
		out[id] = e
	}
	return out
}
func (s *unlockStore) snapshot(identity string) map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.entries[identity]
	_, pending := s.pending[identity]
	return map[string]any{"configured": ok && entry.Ciphertext != "", "enabled": ok, "kind": entry.Kind, "blocked": entry.Blocked, "busy": pending}
}
func (s *unlockStore) save(identity, mode, kind string, secret []byte) error {
	if identity == "" {
		return errors.New("无法确认物理手机标识")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pending[identity] != nil {
		return errors.New("正在解锁手机，请稍后更改设置")
	}
	next := cloneUnlocks(s.entries)
	if mode == "manual" {
		delete(next, identity)
	} else {
		if mode != "automatic" {
			return errors.New("解锁方式无效")
		}
		previous, ok := s.entries[identity]
		if len(secret) == 0 {
			if !ok || previous.Kind != kind || previous.Blocked {
				return errors.New("请重新输入此手机的锁屏密码")
			}
			previous.Revision = randomString(12)
			next[identity] = previous
		} else {
			if err := validateUnlockSecret(kind, secret); err != nil {
				return err
			}
			cipher, err := s.seal(secret, credentialEntropy(identity))
			if err != nil {
				return err
			}
			next[identity] = unlockEntry{Kind: kind, Ciphertext: base64.StdEncoding.EncodeToString(cipher), Revision: randomString(12)}
		}
	}
	if s.persist(next) != nil {
		return errors.New("保存自动解锁设置失败")
	}
	s.entries = next
	return nil
}
func (s *unlockStore) prepare(ctx context.Context, p unlockPhone) unlockOutcome {
	locked, off, err := p.UnlockStatus(ctx)
	if err != nil || locked == nil || !off {
		return unlockOutcome{State: "unknown", Message: "手机锁屏或息屏状态未确认，请机主检查", Locked: locked, ScreenOff: off}
	}
	if !*locked {
		return unlockOutcome{State: "unlocked", Message: "手机已解锁", Locked: locked, ScreenOff: true}
	}
	id, err := p.UnlockIdentity(ctx)
	if err != nil || id == "" {
		return unlockOutcome{State: "unknown", Message: "无法确认物理手机标识", Locked: locked, ScreenOff: off}
	}
	s.mu.Lock()
	if flight := s.pending[id]; flight != nil {
		s.mu.Unlock()
		select {
		case <-flight.done:
			return flight.result
		case <-ctx.Done():
			return unlockOutcome{State: "canceled", Message: "连接已结束"}
		}
	}
	entry, ok := s.entries[id]
	if !ok {
		s.mu.Unlock()
		return unlockOutcome{State: "not-configured", Message: "手机已锁屏，请机主在本机配置自动解锁", Locked: locked, ScreenOff: true}
	}
	if entry.Blocked {
		s.mu.Unlock()
		return unlockOutcome{State: "blocked", Message: "自动解锁已暂停，请机主核对密码后重新保存", Locked: locked, ScreenOff: true}
	}
	if ctx.Err() != nil {
		s.mu.Unlock()
		return unlockOutcome{State: "canceled", Message: "连接已结束"}
	}
	flight := &unlockFlight{done: make(chan struct{})}
	s.pending[id] = flight
	// Reserve the attempt durably before dispatch, so a crash cannot replay a bad PIN.
	next := cloneUnlocks(s.entries)
	entry.Blocked = true
	next[id] = entry
	s.entries = next
	if s.persist(next) != nil {
		delete(s.pending, id)
		s.mu.Unlock()
		return unlockOutcome{State: "blocked", Message: "无法保存尝试状态，自动解锁已暂停", Locked: locked, ScreenOff: true}
	}
	s.mu.Unlock()
	result := unlockOutcome{State: "blocked", Message: "自动解锁未完成，已暂停重试，请机主核对设置", Locked: locked, ScreenOff: true}
	defer func() { s.mu.Lock(); flight.result = result; delete(s.pending, id); close(flight.done); s.mu.Unlock() }()
	cipher, err := base64.StdEncoding.DecodeString(entry.Ciphertext)
	if err != nil {
		return result
	}
	secret, err := s.open(cipher, credentialEntropy(id))
	if err != nil {
		return result
	}
	defer clear(secret)
	if validateUnlockSecret(entry.Kind, secret) != nil {
		return result
	}
	if ctx.Err() != nil {
		return result
	}
	if p.UnlockKnownCredential(ctx, id, secret) != nil {
		return result
	}
	locked, off, err = p.UnlockStatus(ctx)
	if err != nil || locked == nil || *locked || !off {
		return result
	}
	s.mu.Lock()
	current := s.entries[id]
	if current.Revision == entry.Revision {
		next := cloneUnlocks(s.entries)
		current.Blocked = false
		next[id] = current
		if s.persist(next) == nil {
			s.entries = next
		}
	}
	s.mu.Unlock()
	result = unlockOutcome{State: "unlocked", Message: "手机已自动解锁", Locked: locked, ScreenOff: true}
	return result
}

func (s *share) sendDeviceStatus(pc *webrtc.PeerConnection, dc *webrtc.DataChannel, result unlockOutcome) {
	s.mu.Lock()
	current := s.pc == pc && s.dc == dc
	if current {
		s.unlockStatus = result.public()
	}
	s.mu.Unlock()
	if !current || dc == nil || dc.ReadyState() != webrtc.DataChannelStateOpen {
		return
	}
	message := result.public()
	message["type"] = "device-status"
	message["canUnlock"] = s.viewerUnlock && s.grant.Control
	b, _ := json.Marshal(message)
	_ = dc.SendText(string(b))
}

func (s *share) resumeAfterUnlock() {
	// Discard the pre-unlock picture and request a fresh frame after the protected input.
	s.frameMu.Lock()
	s.bootstrap = nil
	s.videoNeedsKey = true
	s.unlocking.Store(false)
	s.frameMu.Unlock()
	if !s.phone.ResetVideo() {
		// A peer-open keyframe may have been emitted while frames were paused.
		time.AfterFunc(time.Second, func() {
			if s.ctx.Err() == nil && !s.unlocking.Load() {
				s.phone.ResetVideo()
			}
		})
	}
}

func (s *share) prepareViewer(pc *webrtc.PeerConnection, dc *webrtc.DataChannel) {
	if s.phone == nil || s.app == nil || s.app.unlocks == nil {
		return
	}
	s.mu.Lock()
	ctx := s.peerCtx
	current := s.pc == pc && s.dc == dc
	s.mu.Unlock()
	if !current || ctx == nil || ctx.Err() != nil || dc.ReadyState() != webrtc.DataChannelStateOpen {
		return
	}
	for !s.unlocking.CompareAndSwap(false, true) {
		select {
		case <-ctx.Done():
			return
		case <-time.After(50 * time.Millisecond):
		}
	}
	defer s.resumeAfterUnlock()
	if ctx.Err() != nil || dc.ReadyState() != webrtc.DataChannelStateOpen {
		return
	}
	s.phone.Release()
	s.sendDeviceStatus(pc, dc, unlockOutcome{State: "checking", Message: "正在检查手机"})
	ctx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	var result unlockOutcome
	if s.app.managed {
		result = phoneLockState(ctx, s.phone)
	} else {
		result = s.app.unlocks.prepare(ctx, s.phone)
	}
	s.sendDeviceStatus(pc, dc, result)
}

func phoneLockState(ctx context.Context, phone unlockPhone) unlockOutcome {
	locked, off, err := phone.UnlockStatus(ctx)
	if err != nil || locked == nil || !off {
		return unlockOutcome{State: "unknown", Message: "无法确认手机锁屏状态", Locked: locked, ScreenOff: off}
	}
	if *locked {
		return unlockOutcome{State: "locked", Message: "手机已锁屏", Locked: locked, ScreenOff: true}
	}
	return unlockOutcome{State: "unlocked", Message: "手机已解锁", Locked: locked, ScreenOff: true}
}

type wakeablePhone interface {
	unlockPhone
	WakeForControl(context.Context) error
}

// The share-wide guard serializes wake, password entry, and owner unlock tests.
func (s *share) wakeAndUnlock(ctx context.Context, phone wakeablePhone, password []byte) unlockOutcome {
	if len(password) > 0 {
		if err := validateUnlockSecret("password", password); err != nil {
			return unlockOutcome{State: "invalid", Message: err.Error()}
		}
		if s.unlockAttempts >= 3 {
			return unlockOutcome{State: "limit", Message: "本次解锁次数已用完，请联系分享者"}
		}
	}
	if time.Now().Before(s.nextWake) {
		return unlockOutcome{State: "wait", Message: "请稍等几秒再试"}
	}
	s.nextWake = time.Now().Add(2 * time.Second)
	if err := phone.WakeForControl(ctx); err != nil {
		return unlockOutcome{State: "unknown", Message: "无法唤醒手机，请联系分享者"}
	}
	state := phoneLockState(ctx, phone)
	if state.State != "locked" || len(password) == 0 {
		return state
	}
	id, err := phone.UnlockIdentity(ctx)
	if err != nil || id == "" || ctx.Err() != nil {
		return unlockOutcome{State: "unknown", Message: "无法确认手机，请联系分享者", Locked: state.Locked, ScreenOff: state.ScreenOff}
	}
	s.unlockAttempts++
	if phone.UnlockKnownCredential(ctx, id, password) == nil {
		state = phoneLockState(ctx, phone)
		if state.State == "unlocked" {
			s.unlockAttempts = 0
			return state
		}
	}
	s.nextWake = time.Now().Add(3 * time.Second)
	state = phoneLockState(ctx, phone)
	if s.unlockAttempts >= 3 {
		state.State, state.Message = "limit", "本次解锁次数已用完，请联系分享者"
	} else {
		state.State, state.Message = "retry", "解锁未完成，请核对密码后再试"
	}
	return state
}

func (s *share) startViewerUnlock(pc *webrtc.PeerConnection, dc *webrtc.DataChannel, data []byte) {
	if !s.viewerUnlock || !s.grant.Control || len(data) > 512 || !s.unlocking.CompareAndSwap(false, true) {
		return
	}
	s.mu.Lock()
	peerCtx := s.peerCtx
	current := s.pc == pc && s.dc == dc
	s.mu.Unlock()
	if !current || peerCtx == nil || peerCtx.Err() != nil {
		s.unlocking.Store(false)
		return
	}
	var request struct{ Password []byte }
	if err := json.Unmarshal(data, &request); err != nil {
		clear(request.Password)
		s.unlocking.Store(false)
		s.sendDeviceStatus(pc, dc, unlockOutcome{State: "invalid", Message: "锁屏密码格式无效"})
		return
	}
	go func() {
		defer clear(request.Password)
		defer s.resumeAfterUnlock()
		ctx, cancel := context.WithTimeout(peerCtx, 35*time.Second)
		defer cancel()
		s.phone.Release()
		s.sendDeviceStatus(pc, dc, unlockOutcome{State: "unlocking", Message: "正在唤醒手机"})
		result := s.wakeAndUnlock(ctx, s.phone, request.Password)
		s.sendDeviceStatus(pc, dc, result)
	}()
}

func (a *app) testSavedUnlock(parent context.Context, serial string) (unlockOutcome, error) {
	if serial == "" || strings.ContainsAny(serial, "\r\n \t") {
		return unlockOutcome{}, errors.New("请选择已连接的手机")
	}
	ctx, cancel := context.WithTimeout(parent, 40*time.Second)
	defer cancel()
	a.mu.Lock()
	session := a.session
	if a.starting {
		a.mu.Unlock()
		return unlockOutcome{}, errors.New("手机正在准备中，请稍后")
	}
	if session == nil {
		a.starting = true
	}
	a.mu.Unlock()
	if session != nil {
		if session.phone == nil || session.phone.serial != serial {
			return unlockOutcome{}, errors.New("请先结束另一台手机的分享")
		}
		if !session.unlocking.CompareAndSwap(false, true) {
			return unlockOutcome{}, errors.New("手机正在解锁，请稍后")
		}
		defer session.resumeAfterUnlock()
		defer context.AfterFunc(session.ctx, cancel)()
		session.mu.Lock()
		pc, dc := session.pc, session.dc
		session.mu.Unlock()
		session.phone.Release()
		session.sendDeviceStatus(pc, dc, unlockOutcome{State: "checking", Message: "正在检查手机"})
		result := a.unlocks.prepare(ctx, session.phone)
		session.sendDeviceStatus(pc, dc, result)
		return result, nil
	}
	defer func() { a.mu.Lock(); a.starting = false; a.mu.Unlock() }()
	defer context.AfterFunc(a.ctx, cancel)()
	id, err := phoneIdentity(ctx, a.adb, serial)
	if err != nil {
		return unlockOutcome{}, err
	}
	settings := a.unlocks.snapshot(id)
	if settings["configured"] != true || settings["blocked"] == true {
		return unlockOutcome{}, errors.New("请先保存这台手机的锁屏密码")
	}
	phone, err := startPhone(ctx, a.adb, serial, a.server, nil, nil)
	if err != nil {
		return unlockOutcome{}, errors.New("无法打开手机控制，请检查设备连接")
	}
	defer phone.Close()
	return a.unlocks.prepare(ctx, phone), nil
}
