package main

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"testing"
	"time"
)

func TestPhoneVideoReadinessRequiresCompleteKeyframe(t *testing.T) {
	left, right := net.Pipe()
	defer left.Close()
	defer right.Close()
	p := &Phone{video: left, videoReady: make(chan struct{}), videoDone: make(chan struct{})}
	go func() { defer close(p.videoDone); p.readVideo(context.Background()) }()
	write := func(flags uint64, data []byte) {
		t.Helper()
		var header [12]byte
		binary.BigEndian.PutUint64(header[:8], flags)
		binary.BigEndian.PutUint32(header[8:], uint32(len(data)))
		if _, err := right.Write(append(header[:], data...)); err != nil {
			t.Fatal(err)
		}
	}
	assertWaiting := func() {
		t.Helper()
		select {
		case <-p.videoReady:
			t.Fatal("metadata or incomplete media was accepted as a playable stream")
		default:
		}
	}
	var dimensions [12]byte
	binary.BigEndian.PutUint64(dimensions[:8], uint64(1)<<63|1280)
	binary.BigEndian.PutUint32(dimensions[8:], 720)
	if _, err := right.Write(dimensions[:]); err != nil {
		t.Fatal(err)
	}
	assertWaiting()
	write(uint64(1)<<62, []byte{0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x29})
	assertWaiting()
	write(123, []byte{0, 0, 1, 0x41, 1})
	assertWaiting()
	write(uint64(1)<<61|124, []byte{0, 0, 1, 0x65, 1})
	if err := p.waitVideoReady(context.Background(), time.Second); err != nil {
		t.Fatal(err)
	}
	right.Close()
	select {
	case <-p.videoDone:
	case <-time.After(time.Second):
		t.Fatal("encoder EOF did not terminate video lifecycle")
	}
}

func TestPhoneVideoStartupRejectsTruncatedEncoder(t *testing.T) {
	left, right := net.Pipe()
	defer left.Close()
	p := &Phone{video: left, videoReady: make(chan struct{}), videoDone: make(chan struct{})}
	go func() { defer close(p.videoDone); p.readVideo(context.Background()) }()
	_, _ = right.Write([]byte{0x80, 0, 0})
	right.Close()
	if err := p.waitVideoReady(context.Background(), time.Second); !errors.Is(err, errPhoneVideoStartup) {
		t.Fatalf("encoder failure must be distinguished from screen-off failure: %v", err)
	}
}

func TestPhoneEncoderFallbackIsBoundedAndDoesNotRetryADBFailures(t *testing.T) {
	for _, first := range []error{errPhoneVideoStartup, io.EOF, context.Canceled} {
		calls := 0
		want := &Phone{}
		p, err := startPhoneWithFallback(context.Background(), func(options string) (*Phone, error) {
			calls++
			if calls == 1 {
				return nil, first
			}
			if options != "i-frame-interval:float=1" {
				t.Fatal("fallback still forces an unsupported encoder profile")
			}
			return want, nil
		})
		if first == errPhoneVideoStartup {
			if calls != 2 || p != want || err != nil {
				t.Fatalf("compatible encoder fallback failed: calls=%d err=%v", calls, err)
			}
		} else if calls != 1 || !errors.Is(err, first) {
			t.Fatal("connection/authorization/cancellation failure was retried as a codec failure")
		}
	}
	calls := 0
	_, err := startPhoneWithFallback(context.Background(), func(string) (*Phone, error) {
		calls++
		return nil, errPhoneVideoStartup
	})
	if calls != 2 || !errors.Is(err, errPhoneVideoStartup) {
		t.Fatal("encoder retries are not bounded")
	}
}
