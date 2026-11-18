// OPENBAKA's unprivileged, per-phone network relay. No system proxy or routes are changed.
package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"sync"
	"sync/atomic"
	"time"

	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/channel"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv6"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
	"gvisor.dev/gvisor/pkg/waiter"
)

type config struct {
	Token string       `json:"token"`
	Proxy *proxyConfig `json:"proxy"`
	DNS   string       `json:"dns,omitempty"`
}
type counters struct {
	Up         atomic.Uint64
	Down       atomic.Uint64
	TCP        atomic.Uint64
	UDP        atomic.Uint64
	UDPReplies atomic.Uint64
	Errors     atomic.Uint64
}
type events struct{ sync.Mutex }

func (e *events) send(v any) { e.Lock(); defer e.Unlock(); _ = json.NewEncoder(os.Stdout).Encode(v) }

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "Network relay:", err)
		os.Exit(1)
	}
}
func run() error {
	var cfg config
	reader := bufio.NewReader(io.LimitReader(os.Stdin, 16384))
	line, err := reader.ReadBytes('\n')
	if err != nil {
		return errors.New("configuration is required on stdin")
	}
	if err = json.Unmarshal(line, &cfg); err != nil {
		return errors.New("invalid configuration")
	}
	if len(cfg.Token) != 64 {
		return errors.New("invalid session token")
	}
	if err = validateProxy(cfg.Proxy); err != nil {
		return err
	}
	if cfg.DNS == "" {
		cfg.DNS = "https://dns.alidns.com/dns-query"
	}
	router, err := newRouter(cfg)
	if err != nil {
		return err
	}
	defer router.close()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	// Closing the parent's private stdin also closes the relay after a Host crash.
	go func() { _, _ = io.Copy(io.Discard, os.Stdin); stop() }()
	go func() { <-ctx.Done(); _ = listener.Close() }()
	out := &events{}
	stats := &counters{}
	udpMode := "available"
	if cfg.Proxy != nil {
		if cfg.Proxy.Type == "http" {
			udpMode = "unsupported"
		} else {
			udpMode = "unverified"
		}
	}
	out.send(map[string]any{"event": "ready", "port": listener.Addr().(*net.TCPAddr).Port, "udp": udpMode})
	var activeMu sync.Mutex
	var active net.Conn
	var connectionID atomic.Uint64
	var sessions sync.WaitGroup
	defer sessions.Wait()
	for {
		conn, err := listener.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		sessions.Add(1)
		go func() {
			defer sessions.Done()
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
			hello := make([]byte, 68)
			if _, err := io.ReadFull(conn, hello); err != nil || string(hello[:4]) != "KNET" || subtle.ConstantTimeCompare(hello[4:], []byte(cfg.Token)) != 1 {
				return
			}
			id := connectionID.Add(1)
			activeMu.Lock()
			previous := active
			active = conn
			activeMu.Unlock()
			if previous != nil {
				_ = previous.Close()
			}
			defer func() {
				activeMu.Lock()
				if active == conn {
					active = nil
				}
				activeMu.Unlock()
			}()
			if _, err := conn.Write([]byte("OKAY")); err != nil {
				return
			}
			var ready [4]byte
			if _, err := io.ReadFull(conn, ready[:]); err != nil || string(ready[:]) != "RDY!" {
				return
			}
			_ = conn.SetDeadline(time.Time{})
			out.send(map[string]any{"event": "connected", "connection": id})
			err := serveTunnel(ctx, conn, router, stats, out)
			if err != nil && ctx.Err() == nil {
				out.send(map[string]any{"event": "disconnected", "connection": id})
			}
		}()
	}
}

func serveTunnel(parent context.Context, conn net.Conn, router *router, stats *counters, out *events) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	go func() { <-ctx.Done(); _ = conn.Close() }()
	link := channel.New(256, 1500, "")
	s := stack.New(stack.Options{
		NetworkProtocols:   []stack.NetworkProtocolFactory{ipv4.NewProtocol, ipv6.NewProtocol},
		TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol, udp.NewProtocol},
	})
	defer s.Close()
	// Closing the stack alone does not close sockets opened through the host OS.
	var flows sync.WaitGroup
	var slots = make(chan struct{}, 256)
	acquire := func() bool {
		select {
		case slots <- struct{}{}:
			flows.Add(1)
			return true
		default:
			stats.Errors.Add(1)
			return false
		}
	}
	release := func() { <-slots; flows.Done() }
	defer func() { cancel(); flows.Wait() }()
	s.SetTransportProtocolHandler(tcp.ProtocolNumber, tcp.NewForwarder(s, 0, 128, func(req *tcp.ForwarderRequest) {
		if !acquire() {
			req.Complete(true)
			return
		}
		id := req.ID()
		go func() {
			defer release()
			address := endpoint(id)
			var remote net.Conn
			if !isDNS(address) {
				var err error
				remote, err = router.dial(ctx, "tcp", address)
				if err != nil {
					stats.Errors.Add(1)
					req.Complete(true)
					return
				}
			}
			// Only acknowledge the phone's SYN after the chosen exit connects.
			// Otherwise an unreachable IPv6 exit looks successful to browsers,
			// preventing their normal IPv4 connection fallback.
			var queue waiter.Queue
			ep, err := req.CreateEndpoint(&queue)
			req.Complete(err != nil)
			if err != nil {
				if remote != nil {
					_ = remote.Close()
				}
				return
			}
			phone := gonet.NewTCPConn(&queue, ep)
			if remote == nil {
				router.tcp(ctx, phone, address, stats)
			} else {
				forwardTCP(ctx, phone, remote, stats)
			}
		}()
	}).HandlePacket)
	s.SetTransportProtocolHandler(udp.ProtocolNumber, udp.NewForwarder(s, func(req *udp.ForwarderRequest) bool {
		if !acquire() {
			return false
		}
		var queue waiter.Queue
		ep, err := req.CreateEndpoint(&queue)
		if err != nil {
			release()
			return true
		}
		id := req.ID()
		go func() { defer release(); router.udp(ctx, gonet.NewUDPConn(&queue, ep), endpoint(id), stats) }()
		return true
	}).HandlePacket)
	if err := s.CreateNIC(1, link); err != nil {
		return fmt.Errorf("create NIC: %v", err)
	}
	if err := s.SetPromiscuousMode(1, true); err != nil {
		return fmt.Errorf("promiscuous: %v", err)
	}
	if err := s.SetSpoofing(1, true); err != nil {
		return fmt.Errorf("spoofing: %v", err)
	}
	s.SetRouteTable([]tcpip.Route{{Destination: header.IPv4EmptySubnet, NIC: 1}, {Destination: header.IPv6EmptySubnet, NIC: 1}})
	go func() {
		defer cancel()
		for {
			pkt := link.ReadContext(ctx)
			if pkt == nil {
				return
			}
			view := pkt.ToView()
			data := view.AsSlice()
			err := writeFrame(conn, data)
			stats.Down.Add(uint64(len(data)))
			view.Release()
			pkt.DecRef()
			if err != nil {
				return
			}
		}
	}()
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				out.send(map[string]any{"event": "stats", "up": stats.Up.Load(), "down": stats.Down.Load(), "tcp": stats.TCP.Load(), "udp": stats.UDP.Load(), "udpReplies": stats.UDPReplies.Load(), "errors": stats.Errors.Load()})
			}
		}
	}()
	for {
		packet, err := readFrame(conn)
		if err != nil {
			return err
		}
		var protocol tcpip.NetworkProtocolNumber
		switch packet[0] >> 4 {
		case 4:
			protocol = ipv4.ProtocolNumber
		case 6:
			protocol = ipv6.ProtocolNumber
		default:
			return errors.New("invalid IP packet")
		}
		pkt := stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: buffer.MakeWithData(packet)})
		link.InjectInbound(protocol, pkt)
		pkt.DecRef()
		stats.Up.Add(uint64(len(packet)))
	}
}
func endpoint(id stack.TransportEndpointID) string {
	return net.JoinHostPort(id.LocalAddress.String(), fmt.Sprint(id.LocalPort))
}
func readFrame(r io.Reader) ([]byte, error) {
	var size [4]byte
	if _, err := io.ReadFull(r, size[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(size[:])
	if n < 20 || n > 65535 {
		return nil, errors.New("invalid packet length")
	}
	data := make([]byte, n)
	_, err := io.ReadFull(r, data)
	return data, err
}
func writeFrame(w io.Writer, data []byte) error {
	var size [4]byte
	binary.BigEndian.PutUint32(size[:], uint32(len(data)))
	if err := writeAll(w, size[:]); err != nil {
		return err
	}
	return writeAll(w, data)
}
func writeAll(w io.Writer, data []byte) error {
	for len(data) > 0 {
		n, err := w.Write(data)
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
		data = data[n:]
	}
	return nil
}
