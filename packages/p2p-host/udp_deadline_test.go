package main

import (
	"errors"
	"net"
	"os"
	"testing"
	"time"
)

func TestManagedUDPDeadlineChangesWakeBlockedReads(t *testing.T) {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	m := newManagedUDP(conn)
	defer m.Close()
	result := make(chan error, 1)
	go func() { _, _, err := m.ReadFrom(make([]byte, 32)); result <- err }()
	time.Sleep(20 * time.Millisecond)
	_ = m.SetReadDeadline(time.Now().Add(-time.Second))
	select {
	case err := <-result:
		if !errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatalf("deadline did not interrupt pending read: %v", err)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("changing the deadline did not wake an already blocked read")
	}
}

func TestManagedUDPClearedDeadlineDoesNotExpirePendingRead(t *testing.T) {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	m := newManagedUDP(conn)
	defer m.Close()
	_ = m.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	result := make(chan error, 1)
	go func() { _, _, err := m.ReadFrom(make([]byte, 32)); result <- err }()
	time.Sleep(20 * time.Millisecond)
	_ = m.SetReadDeadline(time.Time{})
	select {
	case err := <-result:
		t.Fatalf("cleared deadline still interrupted the pending read: %v", err)
	case <-time.After(250 * time.Millisecond):
	}
	sender, err := net.DialUDP("udp4", nil, conn.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	defer sender.Close()
	_, _ = sender.Write([]byte("late but valid media"))
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("cleared read deadline did not allow later media")
	}
}
