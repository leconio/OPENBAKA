package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type mockUnlockPhone struct {
	mu       sync.Mutex
	id       string
	locked   *bool
	off      bool
	wakes    int
	attempts int
	fail     bool
	release  chan struct{}
	started  chan struct{}
	secret   string
}

func boolean(v bool) *bool                                                { return &v }
func (p *mockUnlockPhone) UnlockIdentity(context.Context) (string, error) { return p.id, nil }
func (p *mockUnlockPhone) WakeForControl(ctx context.Context) error {
	p.wakes++
	return ctx.Err()
}
func (p *mockUnlockPhone) UnlockStatus(context.Context) (*bool, bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.locked == nil {
		return nil, p.off, nil
	}
	v := *p.locked
	return &v, p.off, nil
}
func (p *mockUnlockPhone) UnlockKnownCredential(ctx context.Context, id string, secret []byte) error {
	p.mu.Lock()
	p.attempts++
	p.secret = string(secret)
	fail := p.fail
	p.mu.Unlock()
	if p.started != nil {
		select {
		case p.started <- struct{}{}:
		default:
		}
	}
	if p.release != nil {
		select {
		case <-p.release:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if fail {
		return errors.New("private failure must not escape")
	}
	p.mu.Lock()
	p.locked = boolean(false)
	p.mu.Unlock()
	return nil
}
func unlockFixture(t *testing.T) (*unlockStore, *mockUnlockPhone) {
	t.Helper()
	s, err := newUnlockStore(filepath.Join(t.TempDir(), "unlocks.json"))
	if err != nil {
		t.Fatal(err)
	}
	memory := map[string][]byte{}
	s.seal = func(p, e []byte) ([]byte, error) {
		key := randomString(24)
		memory[key+string(e)] = append([]byte(nil), p...)
		return []byte(key), nil
	}
	s.open = func(c, e []byte) ([]byte, error) {
		p, ok := memory[string(c)+string(e)]
		if !ok {
			return nil, errors.New("wrong binding")
		}
		return append([]byte(nil), p...), nil
	}
	return s, &mockUnlockPhone{id: "test-physical-phone-A", locked: boolean(true), off: true}
}
func TestUnlockSecretIsPrivateBoundAndRemovable(t *testing.T) {
	s, p := unlockFixture(t)
	secret := []byte("739254")
	if s.save(p.id, "automatic", "pin", secret) != nil {
		t.Fatal("save failed")
	}
	b, _ := os.ReadFile(s.path)
	snapshot, _ := json.Marshal(s.snapshot(p.id))
	if strings.Contains(string(b), string(secret)) || strings.Contains(string(snapshot), string(secret)) || strings.Contains(string(snapshot), "Ciphertext") {
		t.Fatal("credential escaped encrypted storage")
	}
	other := &mockUnlockPhone{id: "different-physical-device", locked: boolean(true), off: true}
	if s.prepare(context.Background(), other).State != "not-configured" || other.attempts != 0 {
		t.Fatal("credential crossed devices")
	}
	if s.prepare(context.Background(), p).State != "unlocked" || p.attempts != 1 {
		t.Fatal("stored owner credential was not used once")
	}
	if s.save(p.id, "manual", "", nil) != nil || s.snapshot(p.id)["configured"] != false {
		t.Fatal("remove failed")
	}
}
func TestWrongUnlockCredentialBlocksReplayAcrossSessionsAndRestarts(t *testing.T) {
	s, p := unlockFixture(t)
	_ = s.save(p.id, "automatic", "pin", []byte("739254"))
	p.fail = true
	if s.prepare(context.Background(), p).State != "blocked" {
		t.Fatal("wrong attempt was not blocked")
	}
	s.prepare(context.Background(), p)
	if p.attempts != 1 {
		t.Fatal("wrong credential replayed")
	}
	reloaded, err := newUnlockStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	reloaded.prepare(context.Background(), p)
	if p.attempts != 1 {
		t.Fatal("restart replayed a failed attempt")
	}
	if s.save(p.id, "automatic", "pin", nil) == nil {
		t.Fatal("empty resave cleared lockout")
	}
	_ = s.save(p.id, "automatic", "pin", []byte("846291"))
	p.fail = false
	if s.prepare(context.Background(), p).State != "unlocked" || p.attempts != 2 {
		t.Fatal("explicit replacement did not recover")
	}
}
func TestUnlockUnknownLitUnlockedAndCanceledNeverType(t *testing.T) {
	for _, mode := range []string{"unknown", "lit", "unlocked", "canceled"} {
		t.Run(mode, func(t *testing.T) {
			s, p := unlockFixture(t)
			_ = s.save(p.id, "automatic", "pin", []byte("739254"))
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			switch mode {
			case "unknown":
				p.locked = nil
			case "lit":
				p.off = false
			case "unlocked":
				p.locked = boolean(false)
			case "canceled":
				cancel()
			}
			s.prepare(ctx, p)
			if p.attempts != 0 {
				t.Fatal("unsafe credential dispatch")
			}
		})
	}
}
func TestUnlockReservationPersistenceFailureNeverTypes(t *testing.T) {
	s, p := unlockFixture(t)
	_ = s.save(p.id, "automatic", "pin", []byte("739254"))
	s.persist = func(map[string]unlockEntry) error { return errors.New("disk failure") }
	s.prepare(context.Background(), p)
	s.prepare(context.Background(), p)
	if p.attempts != 0 || s.snapshot(p.id)["blocked"] != true {
		t.Fatal("failed reservation dispatched a credential")
	}
}
func TestConcurrentUnlockPreparationUsesOneAttempt(t *testing.T) {
	s, p := unlockFixture(t)
	_ = s.save(p.id, "automatic", "pin", []byte("739254"))
	p.release = make(chan struct{})
	p.started = make(chan struct{}, 1)
	results := make(chan unlockOutcome, 2)
	go func() { results <- s.prepare(context.Background(), p) }()
	<-p.started
	go func() { results <- s.prepare(context.Background(), p) }()
	close(p.release)
	a, b := <-results, <-results
	if a.State != "unlocked" || b.State != "unlocked" || p.attempts != 1 {
		t.Fatal("concurrent attempts were not deduplicated")
	}
}
func TestCredentialFieldOnlyAcceptsKnownSystemKeyguardNodes(t *testing.T) {
	for kind, xml := range map[string]string{
		"pin":      `<hierarchy><node package="com.android.systemui" resource-id="com.android.systemui:id/pinEntry" enabled="true" password="true" focused="true"/></hierarchy>`,
		"password": `<hierarchy><node package="com.android.keyguard" resource-id="com.android.keyguard:id/password_entry" enabled="true" password="true" focused="true"/></hierarchy>`,
	} {
		if credentialFieldKind(xml) != kind {
			t.Fatal("valid keyguard field not recognized")
		}
	}
	for _, xml := range []string{
		`<hierarchy><node package="com.other.app" resource-id="com.other.app:id/pinEntry" enabled="true" password="true" focused="true"/></hierarchy>`,
		`<hierarchy><node package="com.android.systemui" resource-id="com.android.systemui:id/pinEntry" enabled="false" password="true" focused="true"/></hierarchy>`,
		`<hierarchy><node package="com.android.systemui" resource-id="com.android.systemui:id/pinEntry" enabled="true" password="true" focused="false"/></hierarchy>`,
		`<hierarchy><node package="com.android.systemui" resource-id="com.android.systemui:id/pattern" enabled="true" password="true" focused="true"/></hierarchy>`,
	} {
		if credentialFieldKind(xml) != "" {
			t.Fatal("non-credential UI accepted")
		}
	}
}

func TestViewerWakeDoesNotTypeAndFailedPasswordsAreLimited(t *testing.T) {
	ctx := context.Background()
	_, phone := unlockFixture(t)
	session := &share{}
	if result := session.wakeAndUnlock(ctx, phone, nil); result.State != "locked" || phone.wakes != 1 || phone.attempts != 0 {
		t.Fatal("wake-only action typed a credential or reported the wrong lock state")
	}
	if result := session.wakeAndUnlock(ctx, phone, []byte("1234")); result.State != "wait" || phone.attempts != 0 {
		t.Fatal("wake cooldown was skipped")
	}
	phone.fail = true
	for i, expected := range []string{"retry", "retry", "limit", "limit"} {
		session.nextWake = time.Time{}
		result := session.wakeAndUnlock(ctx, phone, []byte("1234"))
		if result.State != expected || strings.Contains(result.Message, "private failure") {
			t.Fatalf("attempt %d returned %q", i+1, result.State)
		}
	}
	if phone.attempts != 3 || phone.wakes != 4 {
		t.Fatal("credential retry budget was exceeded")
	}
}

func TestViewerPasswordRequiresVerifiedScreenOffAndUnlock(t *testing.T) {
	ctx := context.Background()
	_, phone := unlockFixture(t)
	session := &share{}
	phone.off = false
	if result := session.wakeAndUnlock(ctx, phone, []byte("1234")); result.State != "unknown" || phone.attempts != 0 {
		t.Fatal("credential entered without verified screen-off")
	}
	session.nextWake = time.Time{}
	phone.off = true
	result := session.wakeAndUnlock(ctx, phone, []byte("1234"))
	if result.State != "unlocked" || !result.ScreenOff || result.Locked == nil || *result.Locked || phone.attempts != 1 {
		t.Fatal("verified unlock was not reported")
	}
}

func TestVideoDoesNotCacheFramesDuringUnlock(t *testing.T) {
	session := &share{}
	frame := phoneFrame{Key: true, Data: []byte{1, 2, 3}}
	session.unlocking.Store(true)
	session.frame(frame)
	if session.bootstrap != nil {
		t.Fatal("cached a frame during protected input")
	}
	session.unlocking.Store(false)
	session.frame(frame)
	if session.bootstrap == nil {
		t.Fatal("video did not resume after protected input")
	}
}
func TestKeyguardParserDoesNotTreatUnknownOrTransitionAsUnlocked(t *testing.T) {
	if parseKeyguard("showing=true\ninputRestricted=false") != nil || parseKeyguard("anything") != nil {
		t.Fatal("unknown state became known")
	}
	locked := parseKeyguard("showing=true\ninputRestricted=true")
	if locked == nil || !*locked {
		t.Fatal("locked not parsed")
	}
	unlocked := parseKeyguard("showing=false\ninputRestricted=false")
	if unlocked == nil || *unlocked {
		t.Fatal("unlocked not parsed")
	}
}
func TestLocalSystemProtectionRoundTripAndDeviceEntropy(t *testing.T) {
	if !localUnlockStorageAvailable() {
		t.Skip("native system protection only on Windows in this prototype")
	}
	plain := []byte("739254")
	cipher, err := protectCredential(plain, credentialEntropy("phone-A"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(cipher), string(plain)) {
		t.Fatal("plaintext in cipher")
	}
	opened, err := openCredential(cipher, credentialEntropy("phone-A"))
	if err != nil || string(opened) != string(plain) {
		t.Fatal("DPAPI roundtrip failed")
	}
	clear(opened)
	if _, err = openCredential(cipher, credentialEntropy("phone-B")); err == nil {
		t.Fatal("device binding was ignored")
	}
}
