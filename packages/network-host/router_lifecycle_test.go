package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

func tcpPair(t *testing.T) (*net.TCPConn, net.Conn) {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	accepted := make(chan net.Conn, 1)
	go func() { c, _ := listener.Accept(); accepted <- c }()
	client, err := net.Dial("tcp4", listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	server := <-accepted
	if server == nil {
		t.Fatal("TCP pair was not accepted")
	}
	t.Cleanup(func() { _ = client.Close(); _ = server.Close() })
	return client.(*net.TCPConn), server
}

func TestTCPHalfClosePreservesHTTPConnectResponse(t *testing.T) {
	target, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	go func() {
		for {
			c, err := target.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				_ = c.SetDeadline(time.Now().Add(5 * time.Second))
				data, _ := io.ReadAll(c)
				_, _ = c.Write(append([]byte("ACK:"), data...))
			}()
		}
	}()
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		remote, err := net.Dial("tcp", request.Host)
		if err != nil {
			w.WriteHeader(502)
			return
		}
		phone, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			_ = remote.Close()
			t.Error(err)
			return
		}
		_, _ = phone.Write([]byte("HTTP/1.1 200 Connection established\r\n\r\n"))
		go func() {
			defer remote.Close()
			defer phone.Close()
			go func() { _, _ = io.Copy(remote, phone); _ = remote.(*net.TCPConn).CloseWrite() }()
			_, _ = io.Copy(phone, remote)
		}()
	}))
	defer proxy.Close()
	host, port, _ := net.SplitHostPort(proxy.Listener.Addr().String())
	pn, _ := strconv.Atoi(port)
	for _, route := range []struct {
		name  string
		proxy *proxyConfig
	}{
		{name: "direct"}, {name: "http", proxy: &proxyConfig{Type: "http", Host: host, Port: pn}},
	} {
		t.Run(route.name, func(t *testing.T) {
			client, phone := tcpPair(t)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			r := testRouter(t, route.proxy)
			done := make(chan struct{})
			go func() { r.tcp(ctx, phone, target.Addr().String(), &counters{}); close(done) }()
			_ = client.SetDeadline(time.Now().Add(3 * time.Second))
			if _, err := client.Write([]byte("payload")); err != nil {
				t.Fatal(err)
			}
			if err := client.CloseWrite(); err != nil {
				t.Fatal(err)
			}
			reply, err := io.ReadAll(client)
			if err != nil || string(reply) != "ACK:payload" {
				t.Fatalf("response after half-close = %q, %v", reply, err)
			}
			<-done
		})
	}
}

func TestUDPReceiveOnlyActivityRenewsIdleTimeout(t *testing.T) {
	echo, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer echo.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	const streaming = 900 * time.Millisecond
	go func() {
		data := make([]byte, 1024)
		_, peer, err := echo.ReadFrom(data)
		if err != nil {
			return
		}
		ticker := time.NewTicker(20 * time.Millisecond)
		defer ticker.Stop()
		end := time.NewTimer(streaming)
		defer end.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-end.C:
				return
			case <-ticker.C:
				_, _ = echo.WriteTo([]byte("stream"), peer)
			}
		}
	}()
	phone, client := net.Pipe()
	defer client.Close()
	r := testRouter(t, nil)
	r.udpIdleTimeout = 250 * time.Millisecond
	stats := &counters{}
	done := make(chan struct{})
	started := time.Now()
	go func() { r.udp(ctx, phone, echo.LocalAddr().String(), stats); close(done) }()
	if _, err := client.Write([]byte("subscribe")); err != nil {
		t.Fatal(err)
	}
	data := make([]byte, 1024)
	received := 0
	for {
		_, err := client.Read(data)
		if err != nil {
			break
		}
		received++
	}
	<-done
	elapsed := time.Since(started)
	if received < 20 || elapsed < streaming || elapsed > 3*time.Second {
		t.Fatalf("active receive stream or subsequent idle expiry failed: packets=%d elapsed=%v", received, elapsed)
	}
	if stats.UDPReplies.Load() != uint64(received) {
		t.Fatal("UDP response counter mismatch")
	}
}
