package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type phoneFrame struct {
	Data []byte
	PTS  time.Duration
	Key  bool
}

type videoClock struct {
	origin, last time.Time
	source       time.Duration
}

func (clock *videoClock) stamp(now time.Time, source time.Duration) time.Time {
	next := clock.origin.Add(source - clock.source)
	// Use capture time through brief arrival bursts. Re-anchor after long stalls or
	// encoder resets so a recovered peer never inherits a growing playback delay.
	if clock.origin.IsZero() || source < clock.source ||
		next.Before(now.Add(-80*time.Millisecond)) || next.After(now.Add(40*time.Millisecond)) {
		clock.origin, clock.source = now, source
		next = now
	}
	if !next.After(clock.last) {
		next = clock.last.Add(12 * time.Microsecond) // one 90 kHz RTP tick
	}
	clock.last = next
	return next
}

type Phone struct {
	adb, serial, forward string
	remoteJar            string
	video, control       net.Conn
	process              *exec.Cmd
	processDone          chan struct{}
	videoReady           chan struct{}
	videoDone            chan struct{}
	cancel               context.CancelFunc
	writeMu              sync.Mutex
	touchMu              sync.Mutex
	touchDown            bool
	touchX, touchY       float64
	lastReset            atomic.Int64
	width                atomic.Int32
	height               atomic.Int32
	frames               atomic.Uint64
	closed               sync.Once
	onFrame              func(phoneFrame)
	onSize               func(int, int)
}

var errPhoneVideoStartup = errors.New("手机视频编码器启动失败")

func adbCommand(ctx context.Context, adb, serial string, args ...string) *exec.Cmd {
	all := append([]string{"-s", serial}, args...)
	cmd := exec.CommandContext(ctx, adb, all...)
	hideProcess(cmd)
	return cmd
}
func adbOutput(ctx context.Context, adb, serial string, args ...string) (string, error) {
	childCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	data, err := adbCommand(childCtx, adb, serial, args...).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("ADB command failed: %w (%s)", err, strings.TrimSpace(string(data)))
	}
	return strings.TrimSpace(string(data)), nil
}
func startPhone(parent context.Context, adb, serial, server string, onFrame func(phoneFrame), onSize func(int, int), shared ...bool) (*Phone, error) {
	return startPhoneWithFallback(parent, func(options string) (*Phone, error) {
		return startPhoneAttempt(parent, adb, serial, server, options, onFrame, onSize, len(shared) > 0 && shared[0])
	})
}

func startPhoneWithFallback(ctx context.Context, attempt func(string) (*Phone, error)) (*Phone, error) {
	// Some Android encoders (including MuMu's software encoder) reject an
	// explicitly requested baseline profile despite producing it by default.
	for _, options := range []string{"profile=1,i-frame-interval:float=1", "i-frame-interval:float=1"} {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		p, err := attempt(options)
		if err == nil || !errors.Is(err, errPhoneVideoStartup) {
			return p, err
		}
	}
	return nil, errPhoneVideoStartup
}

func startPhoneAttempt(parent context.Context, adb, serial, server, codecOptions string, onFrame func(phoneFrame), onSize func(int, int), managed bool) (*Phone, error) {
	ctx, cancel := context.WithCancel(parent)
	p := &Phone{adb: adb, serial: serial, cancel: cancel, onFrame: onFrame, onSize: onSize, videoReady: make(chan struct{}), videoDone: make(chan struct{})}
	fail := func(err error) (*Phone, error) { p.Close(); return nil, err }
	var id [4]byte
	if _, err := rand.Read(id[:]); err != nil {
		return fail(err)
	}
	scid := fmt.Sprintf("%08x", binary.BigEndian.Uint32(id[:])&0x7fffffff)
	// scrcpy cleanup removes its own jar. A failed attempt must never delete a
	// replacement session's server while the replacement is starting.
	p.remoteJar = "/data/local/tmp/kaka-p2p-scrcpy-" + scid + ".jar"
	if _, err := adbOutput(ctx, adb, serial, "push", server, p.remoteJar); err != nil {
		return fail(err)
	}
	port, err := adbOutput(ctx, adb, serial, "forward", "tcp:0", "localabstract:scrcpy_"+scid)
	if err != nil {
		return fail(err)
	}
	if _, err := strconv.Atoi(port); err != nil {
		return fail(errors.New("invalid ADB forward port"))
	}
	p.forward = "tcp:" + port
	// The logical display is awake while scrcpy switches only the physical panel off.
	if !managed {
		if _, err = adbOutput(ctx, adb, serial, "shell", "input", "keyevent", "KEYCODE_WAKEUP"); err != nil {
			return fail(err)
		}
	}
	args := []string{"shell", "CLASSPATH=" + p.remoteJar, "app_process", "/", "com.genymobile.scrcpy.Server", "5.0.1", "scid=" + scid, "tunnel_forward=true", "audio=false", "video=true", "control=true", "video_codec=h264", "video_codec_options=" + codecOptions, "max_size=1280", "max_fps=30", "video_bit_rate=2500000", "send_device_meta=false", "send_dummy_byte=true", "send_frame_meta=true", "send_stream_meta=true", "stay_awake=true", "power_on=false", "power_off_on_close=true", "clipboard_autosync=false", "cleanup=true", "log_level=warn"}
	if managed {
		for i, arg := range args {
			if arg == "power_off_on_close=true" {
				args[i] = "power_off_on_close=false"
			}
		}
	}
	p.process = adbCommand(ctx, adb, serial, args...)
	p.process.Stdout = io.Discard
	p.process.Stderr = io.Discard
	if err = p.process.Start(); err != nil {
		return fail(err)
	}
	p.processDone = make(chan struct{})
	go func() { _ = p.process.Wait(); close(p.processDone) }()
	address := "127.0.0.1:" + port
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); {
		p.video, err = net.DialTimeout("tcp", address, 500*time.Millisecond)
		if err == nil {
			p.video.SetReadDeadline(time.Now().Add(time.Second))
			var dummy [1]byte
			_, err = io.ReadFull(p.video, dummy[:])
			if err == nil {
				break
			}
			p.video.Close()
		}
		select {
		case <-ctx.Done():
			return fail(ctx.Err())
		case <-p.processDone:
			return fail(errPhoneVideoStartup)
		case <-time.After(150 * time.Millisecond):
		}
	}
	if err != nil {
		return fail(errPhoneVideoStartup)
	}
	p.control, err = net.DialTimeout("tcp", address, 3*time.Second)
	if err != nil {
		return fail(errPhoneVideoStartup)
	}
	go io.Copy(io.Discard, p.control)
	if err = p.write([]byte{10, 0}); err != nil {
		return fail(errPhoneVideoStartup)
	}
	if managed {
		if err = p.WakeForControl(ctx); err != nil {
			return fail(err)
		}
	}
	p.video.SetReadDeadline(time.Now().Add(10 * time.Second))
	var codec [4]byte
	if _, err = io.ReadFull(p.video, codec[:]); err != nil {
		return fail(errPhoneVideoStartup)
	}
	if string(codec[:]) != "h264" {
		return fail(errors.New("scrcpy did not negotiate H.264"))
	}
	p.video.SetReadDeadline(time.Time{})
	go func() { defer close(p.videoDone); p.readVideo(ctx) }()
	if err := p.waitVideoReady(ctx, 10*time.Second); err != nil {
		return fail(err)
	}
	go p.keepPhysicalScreenOff(ctx)
	return p, nil
}

func (p *Phone) waitVideoReady(ctx context.Context, timeout time.Duration) error {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-p.videoDone:
		return errPhoneVideoStartup
	case <-timer.C:
		return errPhoneVideoStartup
	case <-p.videoReady:
		return nil
	}
}

func (p *Phone) keepPhysicalScreenOff(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			// Device input or an Android transition may bring the physical panel
			// back on; keep the scrcpy logical capture independent of that panel.
			if p.write([]byte{10, 0}) != nil {
				return
			}
		}
	}
}
func (p *Phone) readVideo(ctx context.Context) {
	var config []byte
	ready := false
	for {
		var header [12]byte
		if _, err := io.ReadFull(p.video, header[:]); err != nil {
			return
		}
		pts := binary.BigEndian.Uint64(header[:8])
		if pts&(uint64(1)<<63) != 0 {
			w, h := binary.BigEndian.Uint32(header[4:8]), binary.BigEndian.Uint32(header[8:12])
			if w == 0 || h == 0 || w > 16384 || h > 16384 {
				return
			}
			p.width.Store(int32(w))
			p.height.Store(int32(h))
			config = nil
			if p.onSize != nil {
				p.onSize(int(w), int(h))
			}
			continue
		}
		size := binary.BigEndian.Uint32(header[8:12])
		if size == 0 || size > 16<<20 {
			return
		}
		data := make([]byte, int(size))
		if _, err := io.ReadFull(p.video, data); err != nil {
			return
		}
		isConfig := pts&(uint64(1)<<62) != 0
		key := pts&(uint64(1)<<61) != 0
		pts &= (uint64(1) << 61) - 1
		if isConfig {
			config = append([]byte(nil), data...)
			continue
		}
		if key && len(config) > 0 {
			data = append(append(make([]byte, 0, len(config)+len(data)), config...), data...)
		}
		if !ready && key && len(config) > 0 && p.width.Load() > 0 && p.height.Load() > 0 {
			ready = true
			if p.videoReady != nil {
				close(p.videoReady)
			}
		}
		p.frames.Add(1)
		if p.onFrame != nil {
			p.onFrame(phoneFrame{Data: data, PTS: time.Duration(pts) * time.Microsecond, Key: key})
		}
		select {
		case <-ctx.Done():
			return
		default:
		}
	}
}
func (p *Phone) write(data []byte) error {
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	if p.control == nil {
		return errors.New("phone control not connected")
	}
	p.control.SetWriteDeadline(time.Now().Add(2 * time.Second))
	_, err := p.control.Write(data)
	return err
}

type controlMessage struct {
	Type   string  `json:"type"`
	Action string  `json:"action"`
	Key    string  `json:"key"`
	Text   string  `json:"text"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
}

func (p *Phone) Control(data []byte) error {
	if len(data) > 12000 {
		return errors.New("control message too large")
	}
	var m controlMessage
	if err := json.Unmarshal(data, &m); err != nil {
		return err
	}
	switch m.Type {
	case "touch":
		p.touchMu.Lock()
		defer p.touchMu.Unlock()
		actions := map[string]byte{"down": 0, "up": 1, "move": 2}
		action, ok := actions[m.Action]
		if !ok {
			return errors.New("invalid touch action")
		}
		if math.IsNaN(m.X) || math.IsNaN(m.Y) || m.X < 0 || m.X > 1 || m.Y < 0 || m.Y > 1 {
			return errors.New("invalid touch coordinates")
		}
		if action != 0 && !p.touchDown {
			return nil
		}
		if action == 0 && p.touchDown {
			return errors.New("touch already active")
		}
		w, h := p.width.Load(), p.height.Load()
		if w == 0 || h == 0 {
			return errors.New("screen dimensions unavailable")
		}
		b := make([]byte, 32)
		b[0] = 2
		b[1] = action
		binary.BigEndian.PutUint64(b[2:10], ^uint64(1))
		binary.BigEndian.PutUint32(b[10:14], uint32(m.X*float64(w-1)))
		binary.BigEndian.PutUint32(b[14:18], uint32(m.Y*float64(h-1)))
		binary.BigEndian.PutUint16(b[18:20], uint16(w))
		binary.BigEndian.PutUint16(b[20:22], uint16(h))
		if action != 1 {
			binary.BigEndian.PutUint16(b[22:24], 65535)
		}
		if err := p.write(b); err != nil {
			return err
		}
		p.touchDown = action != 1
		p.touchX = m.X
		p.touchY = m.Y
		return nil
	case "key":
		code, ok := map[string]uint32{"back": 4, "home": 3, "recent": 187}[m.Key]
		if !ok {
			return errors.New("key not allowed")
		}
		for action := byte(0); action < 2; action++ {
			b := make([]byte, 14)
			b[0] = 0
			b[1] = action
			binary.BigEndian.PutUint32(b[2:6], code)
			if err := p.write(b); err != nil {
				return err
			}
		}
		return nil
	case "text":
		if len(m.Text) > 8000 {
			return errors.New("text too long")
		}
		b := make([]byte, 14+len(m.Text))
		b[0] = 9
		b[9] = 1
		binary.BigEndian.PutUint32(b[10:14], uint32(len(m.Text)))
		copy(b[14:], m.Text)
		return p.write(b)
	default:
		return errors.New("operation not allowed")
	}
}
func (p *Phone) ResetVideo() bool {
	now := time.Now().UnixMilli()
	last := p.lastReset.Load()
	if now-last < 1000 || !p.lastReset.CompareAndSwap(last, now) {
		return false
	}
	return p.write([]byte{17}) == nil
}
func (p *Phone) Release() {
	p.touchMu.Lock()
	down, x, y := p.touchDown, p.touchX, p.touchY
	p.touchMu.Unlock()
	if down {
		data, _ := json.Marshal(controlMessage{Type: "touch", Action: "up", X: x, Y: y})
		_ = p.Control(data)
	}
}
func (p *Phone) ScreenOff(ctx context.Context) (bool, error) {
	s, err := adbOutput(ctx, p.adb, p.serial, "shell", "dumpsys", "SurfaceFlinger")
	return physicalScreenOff(s), err
}

func confirmPhysicalScreenOff(ctx context.Context, request func() error, observe func(context.Context) (bool, error)) error {
	confirmed := 0
	for ctx.Err() == nil {
		if err := request(); err != nil {
			return err
		}
		off, err := observe(ctx)
		if err != nil {
			return err
		}
		if off {
			confirmed++
		} else {
			confirmed = 0
		}
		if confirmed == 2 {
			return nil
		}
		if !waitMapping(ctx, 75*time.Millisecond) {
			return ctx.Err()
		}
	}
	return ctx.Err()
}

func (p *Phone) EnsureScreenOff(parent context.Context) error {
	ctx, cancel := context.WithTimeout(parent, 3*time.Second)
	defer cancel()
	// Android wake and display-power changes are asynchronous. Reassert off
	// through scrcpy until two consecutive physical-panel reads confirm it.
	return confirmPhysicalScreenOff(ctx, func() error { return p.write([]byte{10, 0}) }, p.ScreenOff)
}
func physicalScreenOff(dump string) bool {
	physical, found := false, false
	for _, line := range strings.Split(dump, "\n") {
		text := strings.TrimSpace(line)
		if strings.HasPrefix(text, "Virtual Display ") {
			physical = false
		}
		fields := strings.Fields(text)
		if len(fields) == 2 && fields[0] == "Display" {
			if _, err := strconv.ParseUint(fields[1], 10, 64); err == nil {
				physical = true
			}
		}
		if physical && strings.HasPrefix(text, "powerMode=") {
			found = true
			if !strings.EqualFold(strings.TrimSpace(strings.TrimPrefix(text, "powerMode=")), "off") {
				return false
			}
		}
	}
	return found
}
func (p *Phone) Close() {
	p.closed.Do(func() {
		p.Release()
		if p.control != nil {
			_ = p.write([]byte{10, 0})
			p.control.Close()
		}
		if p.video != nil {
			p.video.Close()
		}
		if p.cancel != nil {
			p.cancel()
		}
		if p.processDone != nil {
			select {
			case <-p.processDone:
			case <-time.After(2 * time.Second):
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if p.forward != "" {
			_, _ = adbOutput(ctx, p.adb, p.serial, "forward", "--remove", p.forward)
		}
		if p.remoteJar != "" {
			_, _ = adbOutput(ctx, p.adb, p.serial, "shell", "rm", "-f", p.remoteJar)
		}
		if p.serial != "" {
			if off, err := p.ScreenOff(ctx); err == nil && !off {
				_, _ = adbOutput(ctx, p.adb, p.serial, "shell", "input", "keyevent", "KEYCODE_SLEEP")
			}
		}
	})
}
