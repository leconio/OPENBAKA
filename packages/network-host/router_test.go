package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestFramingRejectsInvalidOrTruncatedPackets(t *testing.T) {
	for _, size := range []uint32{0, 19, 65536, 0xffffffff} {
		var data bytes.Buffer
		_ = binary.Write(&data, binary.BigEndian, size)
		if _, err := readFrame(&data); err == nil {
			t.Fatalf("accepted size %d", size)
		}
	}
	var data bytes.Buffer
	original := bytes.Repeat([]byte{42}, 1500)
	if err := writeFrame(&data, original); err != nil {
		t.Fatal(err)
	}
	copy, err := readFrame(&data)
	if err != nil || !bytes.Equal(copy, original) {
		t.Fatal("packet changed", err)
	}
	data.Write([]byte{0, 0, 0, 40, 1})
	if _, err := readFrame(&data); err == nil {
		t.Fatal("accepted incomplete packet")
	}
}
func tcpEcho(t *testing.T) (string, *atomic.Int32) {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	count := &atomic.Int32{}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			count.Add(1)
			go func() { defer conn.Close(); _, _ = io.Copy(conn, conn) }()
		}
	}()
	return listener.Addr().String(), count
}
func testRouter(t *testing.T, p *proxyConfig) *router {
	t.Helper()
	r, err := newRouter(config{Proxy: p, DNS: "https://dns.alidns.com/dns-query"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(r.close)
	return r
}
func echoThrough(t *testing.T, r *router, target string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, err := r.dial(ctx, "tcp", target)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	if _, err = conn.Write([]byte("test-packet")); err != nil {
		t.Fatal(err)
	}
	reply := make([]byte, 11)
	if _, err = io.ReadFull(conn, reply); err != nil || string(reply) != "test-packet" {
		t.Fatal("invalid TCP echo", err)
	}
}
func TestDirectRouteIgnoresProxyEnvironment(t *testing.T) {
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	t.Setenv("ALL_PROXY", "socks5://127.0.0.1:1")
	address, count := tcpEcho(t)
	echoThrough(t, testRouter(t, nil), address)
	if count.Load() != 1 {
		t.Fatal("did not use direct connection")
	}
}
func TestHTTPConnectAndRefusalNeverFallBack(t *testing.T) {
	address, count := tcpEcho(t)
	var requests atomic.Int32
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Method != "CONNECT" {
			t.Error("expected CONNECT")
			w.WriteHeader(400)
			return
		}
		conn, err := net.Dial("tcp", r.Host)
		if err != nil {
			w.WriteHeader(502)
			return
		}
		hijacked, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		_, _ = hijacked.Write([]byte("HTTP/1.1 200 Connection established\r\n\r\n"))
		go func() {
			defer conn.Close()
			defer hijacked.Close()
			go func() { _, _ = io.Copy(conn, hijacked) }()
			_, _ = io.Copy(hijacked, conn)
		}()
	}))
	defer proxy.Close()
	host, port, _ := net.SplitHostPort(proxy.Listener.Addr().String())
	var pn int
	_, _ = fmtSscan(port, &pn)
	echoThrough(t, testRouter(t, &proxyConfig{Type: "http", Host: host, Port: pn}), address)
	if requests.Load() != 1 || count.Load() != 1 {
		t.Fatal("CONNECT route not used")
	}
	refused := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(403) }))
	defer refused.Close()
	host, port, _ = net.SplitHostPort(refused.Listener.Addr().String())
	_, _ = fmtSscan(port, &pn)
	_, err := testRouter(t, &proxyConfig{Type: "http", Host: host, Port: pn}).dial(context.Background(), "tcp", address)
	if err == nil || count.Load() != 1 {
		t.Fatal("refused upstream fell back to direct")
	}
}

// Keep address parsing in tests explicit, independent of production encoding.
func fmtSscan(text string, n *int) (int, error) {
	value, err := strconv.Atoi(text)
	*n = value
	return 1, err
}

func TestSOCKS5TCPConnect(t *testing.T) {
	address, _ := tcpEcho(t)
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	seen := make(chan string, 1)
	go func() {
		client, err := listener.Accept()
		if err != nil {
			return
		}
		defer client.Close()
		greeting := make([]byte, 3)
		_, _ = io.ReadFull(client, greeting)
		_, _ = client.Write([]byte{5, 0})
		header := make([]byte, 3)
		_, _ = io.ReadFull(client, header)
		target, err := decodeAddress(client)
		if err != nil {
			return
		}
		seen <- target
		remote, err := net.Dial("tcp", target)
		if err != nil {
			return
		}
		defer remote.Close()
		_, _ = client.Write([]byte{5, 0, 0, 1, 0, 0, 0, 0, 0, 0})
		go func() { _, _ = io.Copy(remote, client) }()
		_, _ = io.Copy(client, remote)
	}()
	host, port, _ := net.SplitHostPort(listener.Addr().String())
	var pn int
	_, _ = fmtSscan(port, &pn)
	echoThrough(t, testRouter(t, &proxyConfig{Type: "socks5", Host: host, Port: pn}), address)
	if got := <-seen; got != address {
		t.Fatal("wrong SOCKS5 target", got)
	}
}
func TestUDPDirectAndHTTPBlocked(t *testing.T) {
	echo, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer echo.Close()
	go func() {
		buf := make([]byte, 2048)
		for {
			n, addr, err := echo.ReadFrom(buf)
			if err != nil {
				return
			}
			_, _ = echo.WriteTo(buf[:n], addr)
		}
	}()
	r := testRouter(t, nil)
	conn, err := r.udpDial(context.Background(), echo.LocalAddr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	_, _ = conn.Write([]byte("datagram"))
	buf := make([]byte, 100)
	n, err := conn.Read(buf)
	if err != nil || string(buf[:n]) != "datagram" {
		t.Fatal("UDP echo failed", err)
	}
	r = testRouter(t, &proxyConfig{Type: "http", Host: "127.0.0.1", Port: 1})
	phone, client := net.Pipe()
	defer client.Close()
	stats := &counters{}
	r.udp(context.Background(), phone, echo.LocalAddr().String(), stats)
	if stats.Errors.Load() != 1 || stats.UDP.Load() != 0 {
		t.Fatal("HTTP route accepted generic UDP")
	}
}
func TestDNSUsesTheSelectedTransport(t *testing.T) {
	var count atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		data, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/dns-message")
		_, _ = w.Write(data)
	}))
	defer server.Close()
	r, err := newRouter(config{DNS: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer r.close()
	r.transport.TLSClientConfig = server.Client().Transport.(*http.Transport).TLSClientConfig
	query := bytes.Repeat([]byte{0}, 12)
	answer, err := r.dns(context.Background(), query)
	if err != nil || !bytes.Equal(query, answer) || count.Load() != 1 {
		t.Fatal("DoH failed", err)
	}
	r.cfg.Proxy = &proxyConfig{Type: "http", Host: "127.0.0.1", Port: 1}
	r.transport.CloseIdleConnections()
	if _, err = r.dns(context.Background(), query); err == nil || count.Load() != 1 {
		t.Fatal("DNS bypassed failed proxy")
	}
}
func TestSOCKSAddressRoundTrip(t *testing.T) {
	for _, address := range []string{"127.0.0.1:80", "[::1]:443", "dns.example:53"} {
		encoded, err := encodeAddress(address)
		if err != nil {
			t.Fatal(err)
		}
		decoded, err := decodeAddress(bufio.NewReader(bytes.NewReader(encoded)))
		if err != nil || decoded != address {
			t.Fatal(address, decoded, err)
		}
	}
	if _, err := decodeAddress(strings.NewReader("\x03\x10short")); err == nil {
		t.Fatal("accepted truncated address")
	}
}
