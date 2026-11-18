package main

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"strings"
	"time"
)

func unlockRead(ctx context.Context, adb, serial string, args ...string) (string, error) {
	child, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	data, err := adbCommand(child, adb, serial, args...).Output()
	if err != nil {
		return "", errors.New("无法检查手机解锁状态")
	}
	return string(data), nil
}
func phoneIdentity(ctx context.Context, adb, serial string) (string, error) {
	value, err := unlockRead(ctx, adb, serial, "shell", "getprop", "ro.serialno")
	value = strings.TrimSpace(value)
	if err != nil || value == "" || value == "unknown" || value == "null" || value == "0" {
		return "", errors.New("无法确认物理手机标识")
	}
	hash := sha256.Sum256([]byte(value))
	return hex.EncodeToString(hash[:]), nil
}
func (p *Phone) UnlockIdentity(ctx context.Context) (string, error) {
	return phoneIdentity(ctx, p.adb, p.serial)
}
func parseKeyguard(dump string) *bool {
	var showing, restricted *bool
	for _, line := range strings.Split(dump, "\n") {
		switch strings.TrimSpace(line) {
		case "showing=true":
			v := true
			showing = &v
		case "showing=false":
			v := false
			showing = &v
		case "inputRestricted=true":
			v := true
			restricted = &v
		case "inputRestricted=false":
			v := false
			restricted = &v
		}
	}
	if showing == nil || restricted == nil || *showing != *restricted {
		return nil
	}
	return showing
}
func (p *Phone) UnlockStatus(ctx context.Context) (*bool, bool, error) {
	policy, err := unlockRead(ctx, p.adb, p.serial, "shell", "dumpsys", "window", "policy")
	if err != nil {
		return nil, false, err
	}
	display, err := unlockRead(ctx, p.adb, p.serial, "shell", "dumpsys", "SurfaceFlinger")
	if err != nil {
		return nil, false, err
	}
	return parseKeyguard(policy), physicalScreenOff(display), nil
}
func (p *Phone) unlockKey(code uint32) error {
	b := make([]byte, 28)
	for i := 0; i < 2; i++ {
		packet := b[i*14 : (i+1)*14]
		packet[0] = 0
		packet[1] = byte(i)
		binary.BigEndian.PutUint32(packet[2:6], code)
	}
	return p.write(b)
}
func credentialFieldKind(dump string) string {
	if start := strings.Index(dump, "<hierarchy"); start >= 0 {
		dump = dump[start:]
	}
	decoder := xml.NewDecoder(strings.NewReader(dump))
	for {
		token, err := decoder.Token()
		if err != nil {
			return ""
		}
		node, ok := token.(xml.StartElement)
		if !ok || node.Name.Local != "node" {
			continue
		}
		attrs := map[string]string{}
		for _, a := range node.Attr {
			attrs[a.Name.Local] = a.Value
		}
		id := strings.ToLower(attrs["resource-id"])
		pkg := attrs["package"]
		if pkg != "com.android.systemui" && pkg != "com.android.keyguard" {
			continue
		}
		if attrs["enabled"] != "true" || attrs["focused"] != "true" || attrs["password"] != "true" {
			continue
		}
		switch {
		case strings.HasSuffix(id, "/pinentry"), strings.HasSuffix(id, "/pin_entry"):
			return "pin"
		case strings.HasSuffix(id, "/passwordentry"), strings.HasSuffix(id, "/password_entry"):
			return "password"
		}
	}
}

func (p *Phone) readCredentialField(ctx context.Context) (string, error) {
	// Force an ADB PTY so uiautomator can stream its hierarchy through /dev/tty.
	dump, err := unlockRead(ctx, p.adb, p.serial, "shell", "-tt", "uiautomator", "dump", "/dev/tty")
	return credentialFieldKind(dump), err
}

func (p *Phone) WakeForControl(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := p.write([]byte{10, 0}); err != nil {
		return err
	}
	power, err := unlockRead(ctx, p.adb, p.serial, "shell", "dumpsys", "power")
	if err == nil && strings.Contains(power, "mWakefulness=Awake") {
		return nil
	}
	// Route KEYCODE_WAKEUP through scrcpy so it schedules a second display-off
	// request after Android handles the key. An immediate request can race wakeup.
	if err := p.unlockKey(224); err != nil {
		return err
	}
	if !waitMapping(ctx, 500*time.Millisecond) {
		return ctx.Err()
	}
	return p.EnsureScreenOff(ctx)
}
func (p *Phone) ensureUnlockContext(ctx context.Context, identity string) (bool, error) {
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	locked, off, err := p.UnlockStatus(ctx)
	if err != nil || locked == nil || !off {
		return false, errors.New("手机状态未确认")
	}
	if !*locked {
		return false, nil
	}
	actual, err := p.UnlockIdentity(ctx)
	if err != nil || actual != identity {
		return false, errors.New("物理手机标识已变化")
	}
	return true, nil
}
func (p *Phone) UnlockKnownCredential(ctx context.Context, identity string, secret []byte) error {
	needed, err := p.ensureUnlockContext(ctx, identity)
	if err != nil || !needed {
		return err
	}
	// Waking the logical display does not dismiss a secure keyguard. Physical
	// power-off is reapplied immediately and verified before credential input.
	if err = p.WakeForControl(ctx); err != nil {
		return err
	}
	defer func() { _ = p.write([]byte{10, 0}) }()
	if _, err = unlockRead(ctx, p.adb, p.serial, "shell", "wm", "dismiss-keyguard"); err != nil {
		return errors.New("无法打开手机解锁界面")
	}
	select {
	case <-time.After(250 * time.Millisecond):
	case <-ctx.Done():
		return ctx.Err()
	}
	needed, err = p.ensureUnlockContext(ctx, identity)
	if err != nil || !needed {
		return err
	}
	kind, err := p.readCredentialField(ctx)
	if err != nil || kind == "" {
		return errors.New("手机未显示受支持的 PIN 或密码输入框")
	}
	if err = validateUnlockSecret(kind, secret); err != nil {
		return err
	}
	if err = p.unlockKey(123); err != nil {
		return errors.New("无法准备解锁输入框")
	}
	for i := 0; i < 64; i++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if p.unlockKey(67) != nil {
			return errors.New("无法清理解锁输入框")
		}
	}
	needed, err = p.ensureUnlockContext(ctx, identity)
	if err != nil || !needed {
		return err
	}
	// Enter the supplied credential through the local scrcpy control socket.
	message := make([]byte, 5+len(secret))
	defer clear(message)
	message[0] = 1
	binary.BigEndian.PutUint32(message[1:5], uint32(len(secret)))
	copy(message[5:], secret)
	if err = p.write(message); err != nil {
		return errors.New("解锁输入未完成")
	}
	select {
	case <-time.After(350 * time.Millisecond):
	case <-ctx.Done():
		return ctx.Err()
	}
	needed, err = p.ensureUnlockContext(ctx, identity)
	if err != nil {
		return err
	}
	if needed {
		field, err := p.readCredentialField(ctx)
		if err != nil || field != kind {
			return errors.New("手机解锁界面已变化")
		}
		if p.unlockKey(66) != nil {
			return errors.New("无法确认解锁")
		}
		select {
		case <-time.After(650 * time.Millisecond):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	locked, off, err := p.UnlockStatus(ctx)
	if err != nil || locked == nil || *locked || !off {
		return errors.New("手机未完成解锁")
	}
	return nil
}
