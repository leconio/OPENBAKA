package main

// The HTTP-anchor / same-port STUN strategy follows NATMap (MIT).
// See NOTICE.NATMap. Socket ownership, forwarding and cancellation are native Go.
import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type tcpMappingOptions struct {
	bindPort         int
	servers          []string
	keepalive        string
	probeInterval    time.Duration
	keepInterval     time.Duration
	retryInterval    time.Duration
	operationTimeout time.Duration
}

// A stable HTTP anchor must retain the public source tuple. Repeated changes
// commonly mean a TCP-terminating gateway or an incompatible NAT; publishing
// each new observation would keep inviting the viewer to an unusable port.
type tcpMappingObservation struct {
	ip   string
	port int
}

func (o *tcpMappingObservation) stable(address *net.UDPAddr) bool {
	stable := o.ip == "" || o.ip == address.IP.String() && o.port == address.Port
	o.ip, o.port = address.IP.String(), address.Port
	return stable
}

func tcpMappingConfiguration(cfg config) tcpMappingOptions {
	server := cfg.TCPSTUN
	servers := append([]string{}, cfg.TCPFallbacks...)
	if server != "" {
		servers = append([]string{server}, servers...)
	}
	keepalive := cfg.HTTPKeepalive
	if keepalive == "" {
		keepalive = "example.com:80"
	}
	return tcpMappingOptions{bindPort: cfg.TCPBindPort, servers: servers, keepalive: keepalive, probeInterval: 15 * time.Second, keepInterval: 15 * time.Second, retryInterval: 5 * time.Second, operationTimeout: 5 * time.Second}
}

func waitMapping(ctx context.Context, duration time.Duration) bool {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// Mapping-only connections carry no user data. Reset them on close so a failed
// probe cannot leave the source tuple in TIME_WAIT and prevent the next probe.
func closeMappingSocket(connection net.Conn) {
	if tcp, ok := connection.(*net.TCPConn); ok {
		_ = tcp.SetLinger(0)
	}
	_ = connection.Close()
}

func tcpBinding(ctx context.Context, server string, local *net.TCPAddr, timeout time.Duration) (*net.UDPAddr, error) {
	dialer := net.Dialer{Timeout: timeout, LocalAddr: local, Control: mappingSocketControl}
	connection, err := dialer.DialContext(ctx, "tcp4", server)
	if err != nil {
		return nil, err
	}
	defer closeMappingSocket(connection)
	stop := context.AfterFunc(ctx, func() { closeMappingSocket(connection) })
	defer stop()
	_ = connection.SetDeadline(time.Now().Add(timeout))
	request := make([]byte, 20)
	binary.BigEndian.PutUint16(request[:2], 1)
	binary.BigEndian.PutUint32(request[4:8], 0x2112a442)
	if _, err = rand.Read(request[8:20]); err != nil {
		return nil, err
	}
	if _, err = io.Copy(connection, bytes.NewReader(request)); err != nil {
		return nil, err
	}
	header := make([]byte, 20)
	if _, err = io.ReadFull(connection, header); err != nil {
		return nil, err
	}
	length := int(binary.BigEndian.Uint16(header[2:4]))
	if length > 4096 || length%4 != 0 {
		return nil, errors.New("invalid TCP STUN response size")
	}
	response := make([]byte, 20+length)
	copy(response, header)
	if _, err = io.ReadFull(connection, response[20:]); err != nil {
		return nil, err
	}
	address, err := parseBinding(response, request[8:20])
	if err == nil && (address.Port == 0 || address.IP.IsUnspecified()) {
		err = errors.New("invalid mapped TCP endpoint")
	}
	return address, err
}

func probeTCPAnchor(connection net.Conn, options tcpMappingOptions) (time.Duration, error) {
	host, _, err := net.SplitHostPort(options.keepalive)
	if err != nil || host == "" || strings.ContainsAny(options.keepalive, "\r\n") {
		return 0, errors.New("invalid HTTP keepalive endpoint")
	}
	request := "HEAD / HTTP/1.1\r\nHost: " + options.keepalive + "\r\nConnection: keep-alive\r\n\r\n"
	_ = connection.SetDeadline(time.Now().Add(options.operationTimeout))
	if _, err = io.Copy(connection, strings.NewReader(request)); err != nil {
		return 0, err
	}
	reader := bufio.NewReader(io.LimitReader(connection, 65536))
	var response *http.Response
	for interim := 0; interim < 10; interim++ {
		response, err = http.ReadResponse(reader, &http.Request{Method: http.MethodHead})
		if err != nil {
			return 0, err
		}
		_ = response.Body.Close()
		if response.StatusCode == http.StatusSwitchingProtocols {
			return 0, errors.New("HTTP keepalive endpoint switched protocols")
		}
		if response.StatusCode >= 200 {
			break
		}
	}
	if response.StatusCode < 200 {
		return 0, errors.New("HTTP keepalive endpoint sent too many interim responses")
	}
	if response.Close {
		return 0, errors.New("HTTP keepalive endpoint closed its connection")
	}
	interval := options.keepInterval
	for _, parameter := range strings.Split(response.Header.Get("Keep-Alive"), ",") {
		key, value, ok := strings.Cut(strings.TrimSpace(parameter), "=")
		if ok && strings.EqualFold(key, "timeout") {
			if seconds, err := strconv.Atoi(strings.Trim(value, "\" ")); err == nil && seconds > 0 && seconds <= 86400 {
				if shorter := time.Duration(seconds) * time.Second / 2; shorter < interval {
					interval = shorter
				}
			}
		}
	}
	return interval, nil
}

func keepTCPAnchor(ctx context.Context, connection net.Conn, options tcpMappingOptions, interval time.Duration) error {
	for {
		if !waitMapping(ctx, interval) {
			return ctx.Err()
		}
		var err error
		interval, err = probeTCPAnchor(connection, options)
		if err != nil {
			return err
		}
	}
}

// Accepted streams belong to the share, not to an HTTP-anchor epoch. A mapping
// rebuild retires only its listener; share cancellation closes every stream.
type tcpForwarding struct {
	ctx     context.Context
	cancel  context.CancelFunc
	workers sync.WaitGroup
	active  atomic.Int32
	slots   chan struct{}
}

func newTCPForwarding(parent context.Context) *tcpForwarding {
	ctx, cancel := context.WithCancel(parent)
	return &tcpForwarding{ctx: ctx, cancel: cancel, slots: make(chan struct{}, 32)}
}

// The caller stops the accepting epoch before waiting, so no worker can be
// added concurrently with this final wait.
func (streams *tcpForwarding) close() {
	streams.cancel()
	streams.workers.Wait()
}

func forwardMappedTCP(listener net.Listener, target string, streams *tcpForwarding) error {
	stop := context.AfterFunc(streams.ctx, func() { _ = listener.Close() })
	defer stop()
	defer listener.Close()
	for {
		incoming, err := listener.Accept()
		if err != nil {
			return err
		}
		select {
		case streams.slots <- struct{}{}:
		default:
			_ = incoming.Close()
			continue
		}
		streams.active.Add(1)
		streams.workers.Add(1)
		go func() {
			defer streams.workers.Done()
			defer streams.active.Add(-1)
			defer func() { <-streams.slots }()
			defer incoming.Close()
			upstream, err := (&net.Dialer{Timeout: 5 * time.Second}).DialContext(streams.ctx, "tcp4", target)
			if err != nil {
				return
			}
			defer upstream.Close()
			stop := context.AfterFunc(streams.ctx, func() { _ = incoming.Close(); _ = upstream.Close() })
			defer stop()
			done := make(chan struct{})
			copyHalf := func(destination, source net.Conn) {
				if _, err := io.Copy(destination, source); err != nil {
					_ = incoming.Close()
					_ = upstream.Close()
				} else if tcp, ok := destination.(*net.TCPConn); ok {
					_ = tcp.CloseWrite()
				}
			}
			go func() {
				copyHalf(upstream, incoming)
				close(done)
			}()
			copyHalf(incoming, upstream)
			// Pion ending its stream also ends ICE-TCP. A remote peer can leave
			// its write half open indefinitely after receiving FIN; release the
			// slot instead of waiting for that peer to finish the other copy.
			_ = incoming.Close()
			_ = upstream.Close()
			<-done
		}()
	}
}

func (t *transport) runTCPMapping(ctx context.Context, options tcpMappingOptions, streams *tcpForwarding) error {
	if len(options.servers) == 0 {
		return errors.New("no TCP STUN endpoints configured")
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	dialer := net.Dialer{Timeout: options.operationTimeout, Control: mappingSocketControl}
	if options.bindPort < 0 || options.bindPort > 65535 {
		return errors.New("invalid TCP mapping bind port")
	}
	if options.bindPort != 0 {
		dialer.LocalAddr = &net.TCPAddr{Port: options.bindPort}
	}
	anchor, err := dialer.DialContext(ctx, "tcp4", options.keepalive)
	if err != nil {
		return fmt.Errorf("HTTP anchor: %w", err)
	}
	defer closeMappingSocket(anchor)
	stop := context.AfterFunc(ctx, func() { closeMappingSocket(anchor) })
	defer stop()
	interval, err := probeTCPAnchor(anchor, options)
	if err != nil {
		return fmt.Errorf("HTTP anchor: %w", err)
	}
	local := anchor.LocalAddr().(*net.TCPAddr)
	listen := net.ListenConfig{Control: mappingSocketControl}
	listener, err := listen.Listen(ctx, "tcp4", local.String())
	if err != nil {
		return fmt.Errorf("TCP mapped listener: %w", err)
	}
	failed := make(chan error, 2)
	var workers sync.WaitGroup
	background := func(name string, run func() error) {
		workers.Add(1)
		go func() {
			defer workers.Done()
			failed <- fmt.Errorf("%s: %w", name, run())
			cancel()
		}()
	}
	background("TCP forwarding", func() error {
		return forwardMappedTCP(listener, net.JoinHostPort("127.0.0.1", strconv.Itoa(t.tcp.Addr().(*net.TCPAddr).Port)), streams)
	})
	background("HTTP anchor", func() error { return keepTCPAnchor(ctx, anchor, options, interval) })
	defer func() { cancel(); closeMappingSocket(anchor); _ = listener.Close(); workers.Wait() }()
	sessionError := func() error {
		select {
		case err := <-failed:
			return err
		default:
			return ctx.Err()
		}
	}
	observation := tcpMappingObservation{}
	needsRebuild := false
	confirmed := false
	for {
		var mapped *net.UDPAddr
		for _, server := range options.servers {
			if ctx.Err() != nil {
				break
			}
			mapped, err = tcpBinding(ctx, server, local, options.operationTimeout)
			if err == nil && ctx.Err() == nil {
				current := mapping{Source: "natmap-tcp", Server: server, Protocol: "tcp", LocalPort: t.tcp.Addr().(*net.TCPAddr).Port, BindPort: local.Port, PublicIP: mapped.IP.String(), PublicPort: mapped.Port, State: "mapped"}
				first := observation.ip == ""
				if !observation.stable(mapped) {
					needsRebuild = true
				}
				confirmed = !first && !needsRebuild
				if first {
					current.State = "checking"
				}
				if needsRebuild {
					current.State = "unstable"
					current.Error = "公网映射端口发生变化，直连入口尚未确认"
				}
				t.update(current)
				// Streams accepted by this or an earlier epoch keep their share
				// context while this listener and anchor are replaced.
				if needsRebuild {
					return errors.New("TCP mapping changed; rebuilding the HTTP anchor")
				}
				break
			}
		}
		if ctx.Err() != nil {
			return sessionError()
		}
		if err != nil {
			t.update(mapping{Source: "natmap-tcp", Protocol: "tcp", State: "unavailable", Error: "TCP STUN did not provide a usable mapping"})
		}
		interval := options.probeInterval
		if !confirmed && interval > time.Second {
			interval = time.Second
		}
		if !waitMapping(ctx, interval) {
			return sessionError()
		}
	}
}

func (t *transport) startTCPMapping(cfg config) {
	t.startBackground(func(ctx context.Context) { t.keepTCPMapping(ctx, tcpMappingConfiguration(cfg)) })
}

func (t *transport) keepTCPMapping(ctx context.Context, options tcpMappingOptions) {
	streams := newTCPForwarding(ctx)
	defer streams.close()
	for ctx.Err() == nil {
		t.update(mapping{Source: "natmap-tcp", Protocol: "tcp", LocalPort: t.tcp.Addr().(*net.TCPAddr).Port, State: "checking"})
		err := t.runTCPMapping(ctx, options, streams)
		if ctx.Err() != nil {
			return
		}
		t.update(mapping{Source: "natmap-tcp", Protocol: "tcp", State: "unavailable", Error: fmt.Sprint(err)})
		if !waitMapping(ctx, options.retryInterval) {
			return
		}
	}
}
