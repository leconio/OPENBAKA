package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"
)

type proxyConfig struct {
	Type string `json:"type"`
	Host string `json:"host"`
	Port int    `json:"port"`
}

func validateProxy(p *proxyConfig) error {
	if p == nil {
		return nil
	}
	if (p.Type != "http" && p.Type != "socks5") || p.Host == "" || p.Port < 1 || p.Port > 65535 {
		return errors.New("invalid upstream proxy")
	}
	return nil
}

type router struct {
	cfg            config
	http           *http.Client
	transport      *http.Transport
	udpIdleTimeout time.Duration
}

func newRouter(cfg config) (*router, error) {
	u, err := url.Parse(cfg.DNS)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
		return nil, errors.New("DNS must use an HTTPS endpoint")
	}
	r := &router{cfg: cfg, udpIdleTimeout: 60 * time.Second}
	r.transport = &http.Transport{Proxy: nil, DialContext: r.dial, ForceAttemptHTTP2: false, TLSHandshakeTimeout: 10 * time.Second, ResponseHeaderTimeout: 10 * time.Second, MaxIdleConns: 8}
	r.http = &http.Client{Transport: r.transport, Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("DNS redirects are disabled") }}
	return r, nil
}
func (r *router) close() { r.transport.CloseIdleConnections() }
func (r *router) dial(ctx context.Context, network, address string) (net.Conn, error) {
	dialer := net.Dialer{Timeout: 12 * time.Second, KeepAlive: 30 * time.Second}
	if r.cfg.Proxy == nil {
		return dialer.DialContext(ctx, network, address)
	}
	p := r.cfg.Proxy
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(p.Host, strconv.Itoa(p.Port)))
	if err != nil {
		return nil, err
	}
	success := false
	defer func() {
		if !success {
			_ = conn.Close()
		}
	}()
	_ = conn.SetDeadline(time.Now().Add(12 * time.Second))
	if p.Type == "http" {
		request := &http.Request{Method: http.MethodConnect, URL: &url.URL{Opaque: address}, Host: address, Header: make(http.Header)}
		if err = request.Write(conn); err != nil {
			return nil, err
		}
		reader := bufio.NewReader(conn)
		response, readErr := http.ReadResponse(reader, request)
		if readErr != nil {
			return nil, readErr
		}
		if response.StatusCode != 200 {
			return nil, fmt.Errorf("upstream CONNECT refused (%d)", response.StatusCode)
		}
		conn = &bufferedConn{Conn: conn, reader: reader}
	} else {
		if err = socksHello(conn); err != nil {
			return nil, err
		}
		if _, err = socksRequest(conn, 1, address); err != nil {
			return nil, err
		}
	}
	_ = conn.SetDeadline(time.Time{})
	success = true
	return conn, nil
}

type bufferedConn struct {
	net.Conn
	reader *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) { return c.reader.Read(p) }
func (c *bufferedConn) CloseWrite() error {
	if conn, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return conn.CloseWrite()
	}
	return c.Conn.Close()
}

func closeOnCancel(ctx context.Context, connections ...io.Closer) func() {
	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			for _, c := range connections {
				_ = c.Close()
			}
		case <-done:
		}
	}()
	return func() { close(done) }
}
func (r *router) tcp(ctx context.Context, phone net.Conn, address string, stats *counters) {
	if isDNS(address) {
		defer phone.Close()
		stop := closeOnCancel(ctx, phone)
		defer stop()
		r.dnsTCP(ctx, phone, stats)
		return
	}
	remote, err := r.dial(ctx, "tcp", address)
	if err != nil {
		stats.Errors.Add(1)
		_ = phone.Close()
		return
	}
	forwardTCP(ctx, phone, remote, stats)
}
func forwardTCP(ctx context.Context, phone, remote net.Conn, stats *counters) {
	defer phone.Close()
	defer remote.Close()
	stop := closeOnCancel(ctx, phone, remote)
	defer stop()
	stats.TCP.Add(1)
	var workers sync.WaitGroup
	workers.Add(1)
	go func() {
		defer workers.Done()
		_, _ = io.Copy(remote, phone)
		if c, ok := remote.(interface{ CloseWrite() error }); ok {
			_ = c.CloseWrite()
		} else {
			_ = remote.Close()
		}
	}()
	_, _ = io.Copy(phone, remote)
	_ = phone.Close()
	_ = remote.Close()
	workers.Wait()
}
func isDNS(address string) bool {
	host, port, _ := net.SplitHostPort(address)
	return port == "53" && (host == "10.203.0.1" || host == "fd42:4b41::1")
}
func (r *router) dns(ctx context.Context, query []byte) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, r.cfg.DNS, bytes.NewReader(query))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/dns-message")
	request.Header.Set("Accept", "application/dns-message")
	response, err := r.http.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return nil, errors.New("DNS upstream refused request")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, 65536))
	if err != nil || len(data) < 12 || len(data) > 65535 {
		return nil, errors.New("invalid DNS response")
	}
	return data, nil
}
func (r *router) dnsTCP(ctx context.Context, phone net.Conn, stats *counters) {
	for {
		_ = phone.SetDeadline(time.Now().Add(30 * time.Second))
		var size [2]byte
		if _, err := io.ReadFull(phone, size[:]); err != nil {
			return
		}
		n := binary.BigEndian.Uint16(size[:])
		if n < 12 {
			return
		}
		query := make([]byte, n)
		if _, err := io.ReadFull(phone, query); err != nil {
			return
		}
		answer, err := r.dns(ctx, query)
		if err != nil {
			stats.Errors.Add(1)
			return
		}
		binary.BigEndian.PutUint16(size[:], uint16(len(answer)))
		if writeAll(phone, size[:]) != nil || writeAll(phone, answer) != nil {
			return
		}
	}
}
func (r *router) udp(ctx context.Context, phone net.Conn, address string, stats *counters) {
	defer phone.Close()
	stop := closeOnCancel(ctx, phone)
	defer stop()
	if isDNS(address) {
		buf := make([]byte, 65535)
		for {
			_ = phone.SetReadDeadline(time.Now().Add(30 * time.Second))
			n, err := phone.Read(buf)
			if err != nil {
				return
			}
			answer, err := r.dns(ctx, buf[:n])
			if err != nil {
				stats.Errors.Add(1)
				continue
			}
			if _, err = phone.Write(answer); err != nil {
				return
			}
		}
	}
	if r.cfg.Proxy != nil && r.cfg.Proxy.Type == "http" {
		stats.Errors.Add(1)
		return
	}
	remote, err := r.udpDial(ctx, address)
	if err != nil {
		stats.Errors.Add(1)
		return
	}
	defer remote.Close()
	stopRemote := closeOnCancel(ctx, remote)
	defer stopRemote()
	stats.UDP.Add(1)
	// Either direction keeps a datagram flow alive. Receive-only streams must
	// not expire just because the phone has no more packets to upload.
	var activity sync.Mutex
	touch := func() {
		activity.Lock()
		defer activity.Unlock()
		deadline := time.Now().Add(r.udpIdleTimeout)
		_ = phone.SetReadDeadline(deadline)
		_ = remote.SetReadDeadline(deadline)
	}
	touch()
	var workers sync.WaitGroup
	workers.Add(1)
	go func() {
		defer workers.Done()
		buf := make([]byte, 65535)
		for {
			n, err := phone.Read(buf)
			if err != nil {
				_ = remote.Close()
				return
			}
			touch()
			if _, err = remote.Write(buf[:n]); err != nil {
				_ = remote.Close()
				return
			}
		}
	}()
	buf := make([]byte, 65535)
	for {
		n, err := remote.Read(buf)
		if err != nil {
			break
		}
		touch()
		stats.UDPReplies.Add(1)
		if _, err = phone.Write(buf[:n]); err != nil {
			break
		}
	}
	_ = phone.Close()
	workers.Wait()
}

func socksHello(conn net.Conn) error {
	if err := writeAll(conn, []byte{5, 1, 0}); err != nil {
		return err
	}
	var reply [2]byte
	if _, err := io.ReadFull(conn, reply[:]); err != nil {
		return err
	}
	if reply != [2]byte{5, 0} {
		return errors.New("SOCKS5 authentication refused")
	}
	return nil
}
func encodeAddress(address string) ([]byte, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	p, err := strconv.Atoi(port)
	if err != nil || p < 0 || p > 65535 {
		return nil, errors.New("invalid port")
	}
	var data []byte
	if ip := net.ParseIP(host); ip != nil {
		if v4 := ip.To4(); v4 != nil {
			data = append([]byte{1}, v4...)
		} else {
			data = append([]byte{4}, ip.To16()...)
		}
	} else {
		if len(host) == 0 || len(host) > 255 {
			return nil, errors.New("invalid hostname")
		}
		data = append([]byte{3, byte(len(host))}, []byte(host)...)
	}
	return append(data, byte(p>>8), byte(p)), nil
}
func decodeAddress(reader io.Reader) (string, error) {
	var kind [1]byte
	if _, err := io.ReadFull(reader, kind[:]); err != nil {
		return "", err
	}
	var n int
	switch kind[0] {
	case 1:
		n = 4
	case 4:
		n = 16
	case 3:
		var size [1]byte
		if _, err := io.ReadFull(reader, size[:]); err != nil {
			return "", err
		}
		n = int(size[0])
	default:
		return "", errors.New("invalid SOCKS5 address")
	}
	data := make([]byte, n+2)
	if _, err := io.ReadFull(reader, data); err != nil {
		return "", err
	}
	host := string(data[:n])
	if kind[0] != 3 {
		host = net.IP(data[:n]).String()
	}
	return net.JoinHostPort(host, strconv.Itoa(int(binary.BigEndian.Uint16(data[n:])))), nil
}
func socksRequest(conn net.Conn, command byte, address string) (string, error) {
	target, err := encodeAddress(address)
	if err != nil {
		return "", err
	}
	if err = writeAll(conn, append([]byte{5, command, 0}, target...)); err != nil {
		return "", err
	}
	var header [3]byte
	if _, err = io.ReadFull(conn, header[:]); err != nil {
		return "", err
	}
	if header[0] != 5 || header[1] != 0 || header[2] != 0 {
		return "", errors.New("SOCKS5 request refused")
	}
	return decodeAddress(conn)
}
func (r *router) udpDial(ctx context.Context, address string) (net.Conn, error) {
	dialer := net.Dialer{Timeout: 12 * time.Second}
	if r.cfg.Proxy == nil {
		return dialer.DialContext(ctx, "udp", address)
	}
	p := r.cfg.Proxy
	control, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(p.Host, strconv.Itoa(p.Port)))
	if err != nil {
		return nil, err
	}
	success := false
	defer func() {
		if !success {
			_ = control.Close()
		}
	}()
	_ = control.SetDeadline(time.Now().Add(12 * time.Second))
	if err = socksHello(control); err != nil {
		return nil, err
	}
	relay, err := socksRequest(control, 3, "0.0.0.0:0")
	if err != nil {
		return nil, err
	}
	host, port, _ := net.SplitHostPort(relay)
	if ip := net.ParseIP(host); ip != nil && ip.IsUnspecified() {
		relay = net.JoinHostPort(p.Host, port)
	}
	packet, err := dialer.DialContext(ctx, "udp", relay)
	if err != nil {
		return nil, err
	}
	encoded, err := encodeAddress(address)
	if err != nil {
		_ = packet.Close()
		return nil, err
	}
	_ = control.SetDeadline(time.Time{})
	success = true
	return &socksUDP{Conn: packet, control: control, prefix: append([]byte{0, 0, 0}, encoded...), target: address}, nil
}

type socksUDP struct {
	net.Conn
	control net.Conn
	prefix  []byte
	target  string
}

func (c *socksUDP) Close() error { _ = c.control.Close(); return c.Conn.Close() }
func (c *socksUDP) Write(data []byte) (int, error) {
	_, err := c.Conn.Write(append(append([]byte(nil), c.prefix...), data...))
	if err != nil {
		return 0, err
	}
	return len(data), nil
}
func (c *socksUDP) Read(data []byte) (int, error) {
	buf := make([]byte, 65535)
	for {
		n, err := c.Conn.Read(buf)
		if err != nil {
			return 0, err
		}
		if n < 4 || buf[0] != 0 || buf[1] != 0 || buf[2] != 0 {
			continue
		}
		reader := bytes.NewReader(buf[3:n])
		address, err := decodeAddress(reader)
		if err != nil || address != c.target {
			continue
		}
		return reader.Read(data)
	}
}
