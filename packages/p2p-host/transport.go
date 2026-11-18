package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
	"net"
	"os"
	"sort"
	"sync"
	"time"
)

type udpPacket struct {
	data []byte
	addr net.Addr
}

type udpIngress struct {
	Address           string `json:"address"`
	Packets           uint64 `json:"packets"`
	STUNRequests      uint64 `json:"stunRequests"`
	STUNResponses     uint64 `json:"stunResponses"`
	CurrentICE        uint64 `json:"currentIceRequests"`
	StaleICE          uint64 `json:"staleIceRequests"`
	SentSTUNRequests  uint64 `json:"sentStunRequests"`
	SentSTUNResponses uint64 `json:"sentStunResponses"`
	SendErrors        uint64 `json:"stunSendErrors"`
	DTLS              uint64 `json:"dtls"`
	RTP               uint64 `json:"rtp"`
	LastPort          int    `json:"lastPort"`
	LastAt            string `json:"lastAt"`
}

// managedUDP owns the only reader of the real socket. Mapping STUN responses
// are demultiplexed by transaction ID; all other packets reach Pion unchanged.
type managedUDP struct {
	conn            *net.UDPConn
	packets         chan udpPacket
	done            chan struct{}
	once            sync.Once
	mu              sync.Mutex
	pending         map[string]chan udpPacket
	resolver        *net.Resolver
	deadline        time.Time
	deadlineChanged chan struct{}
	ingress         map[string]udpIngress
	iceRecipient    string
}

func newManagedUDP(conn *net.UDPConn) *managedUDP {
	m := &managedUDP{conn: conn, packets: make(chan udpPacket, 512), done: make(chan struct{}), deadlineChanged: make(chan struct{}), pending: map[string]chan udpPacket{}, ingress: map[string]udpIngress{}}
	go m.readLoop()
	return m
}
func (m *managedUDP) readLoop() {
	defer m.Close()
	for {
		b := make([]byte, 65536)
		n, a, e := m.conn.ReadFrom(b)
		if e != nil {
			return
		}
		b = b[:n]
		m.recordIngress(b, a)
		packet := udpPacket{b, a}
		var target chan udpPacket
		if n >= 20 && binary.BigEndian.Uint32(b[4:8]) == 0x2112a442 && b[0]&0xc0 == 0 {
			m.mu.Lock()
			target = m.pending[string(b[8:20])]
			m.mu.Unlock()
		}
		if target != nil {
			select {
			case target <- packet:
			default:
			}
			continue
		}
		select {
		case m.packets <- packet:
		case <-m.done:
			return
		}
	}
}
func (m *managedUDP) recordIngress(b []byte, address net.Addr) {
	udp, ok := address.(*net.UDPAddr)
	if !ok {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	key := udp.IP.String()
	if _, exists := m.ingress[key]; !exists && len(m.ingress) >= 64 {
		return
	}
	entry := m.ingress[key]
	entry.Address = key
	entry.LastPort = udp.Port
	entry.LastAt = time.Now().UTC().Format(time.RFC3339)
	entry.Packets++
	if len(b) >= 20 && binary.BigEndian.Uint32(b[4:8]) == 0x2112a442 && b[0]&0xc0 == 0 {
		switch binary.BigEndian.Uint16(b[:2]) {
		case 1:
			entry.STUNRequests++
			if target := stunRecipient(b); target != "" && m.iceRecipient != "" {
				if target == m.iceRecipient {
					entry.CurrentICE++
				} else {
					entry.StaleICE++
				}
			}
		case 0x101, 0x111:
			entry.STUNResponses++
		}
	} else if len(b) > 0 && b[0] >= 20 && b[0] <= 63 {
		entry.DTLS++
	} else if len(b) > 0 && b[0] >= 128 && b[0] <= 191 {
		entry.RTP++
	}
	m.ingress[key] = entry
}

// Return only the recipient ufrag for in-memory matching; no STUN payload or
// credential is retained in diagnostic records.
func stunRecipient(b []byte) string {
	for i := 20; i+4 <= len(b); {
		kind, size := binary.BigEndian.Uint16(b[i:i+2]), int(binary.BigEndian.Uint16(b[i+2:i+4]))
		if i+4+size > len(b) {
			return ""
		}
		if kind == 6 {
			value := b[i+4 : i+4+size]
			split := bytes.IndexByte(value, ':')
			if split > 0 && split <= 256 {
				return string(value[:split])
			}
			return ""
		}
		i += 4 + ((size + 3) &^ 3)
	}
	return ""
}
func (m *managedUDP) ingressSnapshot() []udpIngress {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]udpIngress, 0, len(m.ingress))
	for _, entry := range m.ingress {
		out = append(out, entry)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Address < out[j].Address })
	return out
}
func (m *managedUDP) ReadFrom(b []byte) (int, net.Addr, error) {
	for {
		m.mu.Lock()
		d, changed := m.deadline, m.deadlineChanged
		m.mu.Unlock()
		var timeout <-chan time.Time
		var timer *time.Timer
		if !d.IsZero() {
			if !time.Now().Before(d) {
				return 0, nil, os.ErrDeadlineExceeded
			}
			timer = time.NewTimer(time.Until(d))
			timeout = timer.C
		}
		stopTimer := func() {
			if timer != nil {
				timer.Stop()
			}
		}
		select {
		case p := <-m.packets:
			stopTimer()
			return copy(b, p.data), p.addr, nil
		case <-m.done:
			stopTimer()
			return 0, nil, net.ErrClosed
		case <-changed:
		case <-timeout:
			// Recheck the current deadline: a simultaneous clear/extension must
			// not let a timer for an obsolete deadline fail this read.
		}
		stopTimer()
	}
}
func (m *managedUDP) WriteTo(b []byte, a net.Addr) (int, error) {
	n, err := m.conn.WriteTo(b, a)
	if udp, ok := a.(*net.UDPAddr); ok && len(b) >= 20 && binary.BigEndian.Uint32(b[4:8]) == 0x2112a442 && b[0]&0xc0 == 0 {
		m.mu.Lock()
		key := udp.IP.String()
		if entry, exists := m.ingress[key]; exists || len(m.ingress) < 64 {
			entry.Address = key
			if err != nil {
				entry.SendErrors++
			} else {
				switch binary.BigEndian.Uint16(b[:2]) {
				case 1:
					entry.SentSTUNRequests++
				case 0x101, 0x111:
					entry.SentSTUNResponses++
				}
			}
			m.ingress[key] = entry
		}
		m.mu.Unlock()
	}
	return n, err
}
func (m *managedUDP) Close() error {
	var e error
	m.once.Do(func() { close(m.done); e = m.conn.Close() })
	return e
}
func (m *managedUDP) LocalAddr() net.Addr { return m.conn.LocalAddr() }
func (m *managedUDP) SetDeadline(t time.Time) error {
	_ = m.SetReadDeadline(t)
	return m.SetWriteDeadline(t)
}
func (m *managedUDP) SetReadDeadline(t time.Time) error {
	m.mu.Lock()
	m.deadline = t
	close(m.deadlineChanged)
	m.deadlineChanged = make(chan struct{})
	m.mu.Unlock()
	return nil
}
func (m *managedUDP) SetWriteDeadline(t time.Time) error { return m.conn.SetWriteDeadline(t) }
func parseBinding(b []byte, tx []byte) (*net.UDPAddr, error) {
	if len(b) < 20 || len(tx) != 12 || binary.BigEndian.Uint16(b[:2]) != 0x101 ||
		binary.BigEndian.Uint32(b[4:8]) != 0x2112a442 || !bytes.Equal(b[8:20], tx) {
		return nil, errors.New("invalid STUN binding response")
	}
	length := int(binary.BigEndian.Uint16(b[2:4]))
	if length%4 != 0 || length != len(b)-20 {
		return nil, errors.New("invalid STUN binding response length")
	}
	for i := 20; i+4 <= len(b); {
		kind, size := binary.BigEndian.Uint16(b[i:i+2]), int(binary.BigEndian.Uint16(b[i+2:i+4]))
		if i+4+size > len(b) {
			return nil, errors.New("truncated STUN attribute")
		}
		if (kind == 0x20 || kind == 1) && size >= 8 && b[i+5] == 1 {
			cookie := uint32(0)
			if kind == 0x20 {
				cookie = 0x2112a442
			}
			ip := binary.BigEndian.Uint32(b[i+8:i+12]) ^ cookie
			return &net.UDPAddr{IP: net.IPv4(byte(ip>>24), byte(ip>>16), byte(ip>>8), byte(ip)), Port: int(binary.BigEndian.Uint16(b[i+6:i+8]) ^ uint16(cookie>>16))}, nil
		}
		i += 4 + (size+3)&^3
	}
	return nil, errors.New("STUN response has no mapped IPv4 address")
}
func (m *managedUDP) Binding(ctx context.Context, server string) (*net.UDPAddr, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	host, portText, err := net.SplitHostPort(server)
	if err != nil {
		return nil, err
	}
	resolver := m.resolver
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	port, err := resolver.LookupPort(ctx, "udp4", portText)
	if err != nil || port < 1 || port > 65535 {
		return nil, errors.New("invalid UDP STUN endpoint port")
	}
	addresses, err := resolver.LookupNetIP(ctx, "ip4", host)
	if err != nil {
		return nil, err
	}
	if len(addresses) == 0 {
		return nil, errors.New("UDP STUN endpoint has no IPv4 address")
	}
	addr := &net.UDPAddr{IP: net.IP(addresses[0].AsSlice()), Port: port}
	b := make([]byte, 20)
	binary.BigEndian.PutUint16(b[:2], 1)
	binary.BigEndian.PutUint32(b[4:8], 0x2112a442)
	rand.Read(b[8:20])
	key := string(b[8:20])
	ch := make(chan udpPacket, 1)
	m.mu.Lock()
	m.pending[key] = ch
	m.mu.Unlock()
	defer func() { m.mu.Lock(); delete(m.pending, key); m.mu.Unlock() }()
	if _, err = m.conn.WriteTo(b, addr); err != nil {
		return nil, err
	}
	timer := time.NewTicker(600 * time.Millisecond)
	defer timer.Stop()
	tries := 0
	for {
		select {
		case p := <-ch:
			if p.addr.String() != addr.String() {
				continue
			}
			return parseBinding(p.data, b[8:20])
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-m.done:
			return nil, net.ErrClosed
		case <-timer.C:
			if tries++; tries >= 5 {
				return nil, errors.New("domestic STUN did not respond")
			}
			_, _ = m.conn.WriteTo(b, addr)
		}
	}
}

type mapping struct {
	Source     string `json:"source"`
	Server     string `json:"server,omitempty"`
	Protocol   string `json:"protocol"`
	LocalPort  int    `json:"localPort"`
	BindPort   int    `json:"bindPort,omitempty"`
	PublicIP   string `json:"publicIP,omitempty"`
	PublicPort int    `json:"publicPort,omitempty"`
	State      string `json:"state"`
	Error      string `json:"error,omitempty"`
	UpdatedAt  string `json:"updatedAt"`
}
type transport struct {
	udp      *managedUDP
	udp6     *managedUDP
	udpMux   *ice.MultiUDPMuxDefault
	tcp      net.Listener
	tcpMux   ice.TCPMux
	tcpOnly  bool
	boundIP  net.IP
	mu       sync.Mutex
	maps     map[string]mapping
	onChange func()
	ctx      context.Context
	cancel   context.CancelFunc
	stopping bool
	workers  sync.WaitGroup
	once     sync.Once
}

// An unspecified IPv6 socket reports IPv4 addresses through Pion's generic
// interface enumeration, but net.ListenUDP("udp6") is IPv6-only. Do not let
// that mux overwrite the IPv4 address keys in MultiUDPMuxDefault.
type familyUDPMux struct {
	ice.UDPMux
	ipv4 bool
}

func (m familyUDPMux) GetListenAddresses() []net.Addr {
	var result []net.Addr
	for _, address := range m.UDPMux.GetListenAddresses() {
		if udp, ok := address.(*net.UDPAddr); ok && (udp.IP.To4() != nil) == m.ipv4 {
			result = append(result, address)
		}
	}
	return result
}

// Pion deduplicates UDP-mux candidates before applying the advertised port
// rewrite. Give the loopback publication slot its mapped port so that NATMap
// and gateway candidates with the same public IP survive that deduplication.
// GetConn always returns the original media socket; no second probe socket or
// extra UDP forwarder is created.
type mappedPublicationMux struct {
	ice.UDPMux
	mediaPort, mappedPort int
}

func (m mappedPublicationMux) GetListenAddresses() []net.Addr {
	addresses := m.UDPMux.GetListenAddresses()
	result := make([]net.Addr, 0, len(addresses))
	for _, address := range addresses {
		if udp, ok := address.(*net.UDPAddr); ok && udp.IP.Equal(net.IPv4(127, 0, 0, 1)) {
			copy := *udp
			copy.Port = m.mappedPort
			result = append(result, &copy)
		} else {
			result = append(result, address)
		}
	}
	return result
}
func (m mappedPublicationMux) GetConn(ufrag string, address net.Addr) (net.PacketConn, error) {
	if udp, ok := address.(*net.UDPAddr); ok && udp.IP.Equal(net.IPv4(127, 0, 0, 1)) && udp.Port == m.mappedPort {
		copy := *udp
		copy.Port = m.mediaPort
		address = &copy
	}
	return m.UDPMux.GetConn(ufrag, address)
}

func newTransport(parent context.Context, servers []string, onChange func()) (*transport, error) {
	return newTCPBoundTransport(parent, onChange, nil)
}

// Binding tests to loopback exercises the real sockets without opening a public
// test listener or generating Windows Firewall prompts for test executables.
func newBoundTransport(parent context.Context, servers []string, onChange func(), bindIP net.IP) (*transport, error) {
	if err := parent.Err(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(parent)
	t := &transport{maps: map[string]mapping{}, ctx: ctx, cancel: cancel, onChange: onChange}
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: bindIP})
	if err != nil {
		cancel()
		return nil, err
	}
	t.udp = newManagedUDP(conn)
	muxes := []ice.UDPMux{familyUDPMux{UDPMux: ice.NewUDPMuxDefault(ice.UDPMuxParams{UDPConn: t.udp}), ipv4: true}}
	if bindIP.IsUnspecified() {
		if conn6, e := net.ListenUDP("udp6", &net.UDPAddr{IP: net.IPv6unspecified, Port: conn.LocalAddr().(*net.UDPAddr).Port}); e == nil {
			t.udp6 = newManagedUDP(conn6)
			muxes = append(muxes, familyUDPMux{UDPMux: ice.NewUDPMuxDefault(ice.UDPMuxParams{UDPConn: t.udp6}), ipv4: false})
		}
	}
	t.udpMux = ice.NewMultiUDPMuxDefault(muxes...)
	t.tcp, err = net.Listen("tcp4", net.JoinHostPort(bindIP.String(), "0"))
	if err != nil {
		t.Close()
		return nil, err
	}
	t.tcpMux = webrtc.NewICETCPMux(nil, t.tcp, 16)
	if len(servers) > 0 {
		t.startBackground(func(ctx context.Context) { t.keepMapping(ctx, servers) })
	}
	return t, nil
}

func (t *transport) startBackground(run func(context.Context)) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.stopping || t.ctx.Err() != nil {
		return false
	}
	t.workers.Add(1)
	go func() { defer t.workers.Done(); run(t.ctx) }()
	return true
}
func (t *transport) update(m mapping) {
	m.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	key := m.Source + ":" + m.Protocol
	t.mu.Lock()
	old := t.maps[key]
	t.maps[key] = m
	changed := (m.State == "mapped" && (old.State != "mapped" || m.PublicIP != old.PublicIP || m.PublicPort != old.PublicPort)) || (old.State == "mapped" && m.State != "mapped")
	t.mu.Unlock()
	if changed && t.onChange != nil {
		t.onChange()
	}
}
func (t *transport) keepMapping(ctx context.Context, servers []string) {
	for {
		m := mapping{Source: "natmap-udp", Protocol: "udp", LocalPort: t.udp.LocalAddr().(*net.UDPAddr).Port, State: "mapped"}
		for _, server := range servers {
			probe, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
			addr, err := t.udp.Binding(probe, server)
			cancel()
			m.Server = server
			if err != nil {
				m.State = "unavailable"
				m.Error = err.Error()
				continue
			}
			m.State = "mapped"
			m.Error = ""
			m.PublicIP = addr.IP.String()
			m.PublicPort = addr.Port
			break
		}
		t.update(m)
		select {
		case <-ctx.Done():
			return
		case <-time.After(15 * time.Second):
		}
	}
}
func (t *transport) snapshot() []mapping {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]mapping, 0, len(t.maps))
	for _, m := range t.maps {
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Source+out[i].Protocol < out[j].Source+out[j].Protocol })
	return out
}
func (t *transport) diagnoseMappings(ctx context.Context, servers []string) []mapping {
	var out []mapping
	for _, server := range servers {
		probe, cancel := context.WithTimeout(ctx, 2*time.Second)
		addr, err := t.udp.Binding(probe, server)
		cancel()
		m := mapping{Source: "same-socket-comparison", Server: server, Protocol: "udp", LocalPort: t.udp.LocalAddr().(*net.UDPAddr).Port, State: "mapped", UpdatedAt: time.Now().UTC().Format(time.RFC3339)}
		if err != nil {
			m.State = "unavailable"
			m.Error = err.Error()
		} else {
			m.PublicIP = addr.IP.String()
			m.PublicPort = addr.Port
		}
		out = append(out, m)
	}
	return out
}
func (t *transport) api() (*webrtc.API, error) {
	if t.tcpOnly {
		return t.tcpAPI()
	}
	se := webrtc.SettingEngine{}
	se.SetICEUDPMux(t.udpMux)
	se.SetICETCPMux(t.tcpMux)
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4, webrtc.NetworkTypeUDP6, webrtc.NetworkTypeTCP4})
	se.SetICEMaxBindingRequests(24)
	se.SetICEMulticastDNSMode(ice.MulticastDNSModeQueryOnly)
	se.SetIncludeLoopbackCandidate(true)
	var rules []webrtc.ICEAddressRewriteRule
	all := t.snapshot()
	for _, m := range all {
		if m.Source == "natmap-udp" && m.State == "mapped" {
			se.SetICEUDPMux(mappedPublicationMux{UDPMux: t.udpMux, mediaPort: m.LocalPort, mappedPort: m.PublicPort})
			break
		}
	}
	selected := map[string]mapping{}
	for _, m := range all {
		if m.State != "mapped" {
			continue
		}
		key := m.Protocol
		if m.Source == "natmap-tcp" || m.Source == "natmap-udp" {
			key = m.Source
		}
		old := selected[key]
		priority := func(source string) int {
			switch source {
			case "natmap-udp":
				return 5
			case "pcp":
				return 4
			case "upnp":
				return 3
			case "nat-pmp":
				return 2
			case "natmap-tcp":
				return 6
			}
			return 0
		}
		if priority(m.Source) > priority(old.Source) {
			selected[key] = m
		}
	}
	keys := make([]string, 0, len(selected))
	for key := range selected {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		m := selected[key]
		address := net.ParseIP(m.PublicIP)
		// Private mapped endpoints are valid candidates for LAN/double-NAT
		// peers. ICE connectivity checks decide whether a peer can reach them.
		if m.State != "mapped" || address == nil || address.To4() == nil || address.IsUnspecified() || address.IsMulticast() || m.PublicPort < 1 || m.PublicPort > 65535 {
			continue
		}
		network := webrtc.NetworkTypeUDP4
		if m.Protocol == "tcp" {
			network = webrtc.NetworkTypeTCP4
		}
		rule := webrtc.ICEAddressRewriteRule{External: []string{m.PublicIP}, OriginalPort: m.LocalPort, NewPort: m.PublicPort, AsCandidateType: webrtc.ICECandidateTypeHost, Mode: webrtc.ICEAddressRewriteAppend, Networks: []webrtc.NetworkType{network}}
		if key == "natmap-tcp" || key == "natmap-udp" {
			rule.Local = "127.0.0.1"
			if key == "natmap-udp" {
				rule.OriginalPort = 0
			}
		}
		rules = append(rules, rule)
	}
	if err := se.SetICEAddressRewriteRules(rules...); err != nil {
		return nil, fmt.Errorf("mapping candidate configuration: %w", err)
	}
	return webrtc.NewAPI(webrtc.WithSettingEngine(se)), nil
}
func (t *transport) setICERecipient(ufrag string) {
	for _, socket := range []*managedUDP{t.udp, t.udp6} {
		if socket != nil {
			socket.mu.Lock()
			socket.iceRecipient = ufrag
			socket.mu.Unlock()
		}
	}
}
func (t *transport) Close() {
	t.once.Do(func() {
		t.mu.Lock()
		t.stopping = true
		t.mu.Unlock()
		t.cancel()
		if t.udpMux != nil {
			t.udpMux.Close()
		}
		if t.tcpMux != nil {
			t.tcpMux.Close()
		}
		if t.tcp != nil {
			t.tcp.Close()
		}
		if t.udp != nil {
			t.udp.Close()
		}
		if t.udp6 != nil {
			t.udp6.Close()
		}
		t.workers.Wait()
	})
}
