package main

import (
	"context"
	"fmt"
	"net"
	"strings"

	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
)

const directTCPPolicy = "ipv6-ipv4-natmap-tcp"

// The browser is the active TCP endpoint. No UDP media socket, STUN discovery
// or reverse TCP connection to a viewer is needed by this transport.
func newTCPBoundTransport(parent context.Context, onChange func(), bindIP net.IP) (*transport, error) {
	if err := parent.Err(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(parent)
	t := &transport{maps: map[string]mapping{}, ctx: ctx, cancel: cancel, onChange: onChange, tcpOnly: true, boundIP: bindIP}
	network, address := "tcp", ":0"
	if bindIP != nil {
		network = "tcp6"
		if bindIP.To4() != nil {
			network = "tcp4"
		}
		address = net.JoinHostPort(bindIP.String(), "0")
	}
	var err error
	t.tcp, err = net.Listen(network, address)
	if err != nil {
		cancel()
		return nil, err
	}
	t.tcpMux = webrtc.NewICETCPMux(nil, t.tcp, 16)
	return t, nil
}

func publicIPv6(ip net.IP) bool {
	return ip != nil && ip.To4() == nil && ip.IsGlobalUnicast() && !ip.IsPrivate() && !ip.IsLinkLocalUnicast()
}

func (t *transport) ipv6Available() bool {
	address := t.tcp.Addr().(*net.TCPAddr)
	if address.IP.To4() != nil {
		return false
	}
	if t.boundIP != nil {
		return t.boundIP.To4() == nil
	}
	interfaces, _ := net.Interfaces()
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 {
			continue
		}
		addresses, _ := iface.Addrs()
		for _, raw := range addresses {
			ip, _, err := net.ParseCIDR(raw.String())
			if err == nil && publicIPv6(ip) {
				return true
			}
		}
	}
	return false
}

func (t *transport) tcpPlan() map[string]any {
	mapped := false
	unstable := false
	for _, m := range t.snapshot() {
		if m.Source == "natmap-tcp" && m.State == "mapped" {
			mapped = true
		}
		if m.Source == "natmap-tcp" && m.State == "unstable" {
			unstable = true
		}
	}
	return map[string]any{"name": directTCPPolicy, "ipv6Available": t.ipv6Available(), "ipv4Mapped": mapped, "ipv4Unstable": unstable}
}

func (t *transport) tcpAPI() (*webrtc.API, error) {
	se := webrtc.SettingEngine{}
	se.SetICETCPMux(t.tcpMux)
	se.DisableActiveTCP(true)
	se.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeTCP6, webrtc.NetworkTypeTCP4})
	// Loopback supplies a publication slot for the mapped IPv4 listener. It is
	// never sent to a guest, except in an explicitly loopback-bound test.
	se.SetIncludeLoopbackCandidate(true)
	if t.boundIP != nil {
		se.SetIPFilter(func(ip net.IP) bool { return ip.Equal(t.boundIP) })
	}
	var rules []webrtc.ICEAddressRewriteRule
	for _, m := range t.snapshot() {
		ip := net.ParseIP(m.PublicIP)
		if m.Source != "natmap-tcp" || m.State != "mapped" || ip == nil || ip.To4() == nil || m.PublicPort < 1 || m.PublicPort > 65535 {
			continue
		}
		rules = append(rules, webrtc.ICEAddressRewriteRule{External: []string{m.PublicIP}, Local: "127.0.0.1", OriginalPort: m.LocalPort, NewPort: m.PublicPort, AsCandidateType: webrtc.ICECandidateTypeHost, Mode: webrtc.ICEAddressRewriteAppend, Networks: []webrtc.NetworkType{webrtc.NetworkTypeTCP4}})
	}
	if err := se.SetICEAddressRewriteRules(rules...); err != nil {
		return nil, fmt.Errorf("TCP mapping candidate configuration: %w", err)
	}
	return webrtc.NewAPI(webrtc.WithSettingEngine(se)), nil
}

func (t *transport) publishTCP(c *webrtc.ICECandidate) bool {
	if c.Protocol != webrtc.ICEProtocolTCP || c.Typ == webrtc.ICECandidateTypeRelay || c.TCPType != "passive" {
		return false
	}
	ip := net.ParseIP(c.Address)
	if ip == nil {
		return false
	}
	if t.boundIP != nil && ip.Equal(t.boundIP) {
		return true
	}
	if publicIPv6(ip) {
		return true
	}
	for _, m := range t.snapshot() {
		if m.Source == "natmap-tcp" && m.State == "mapped" && c.Address == m.PublicIP && int(c.Port) == m.PublicPort {
			return true
		}
	}
	return false
}

// Keep candidate exchange separate from SDP so private/UDP candidates cannot
// escape the publication policy through a fully gathered description.
func withoutICECandidates(sdp string) string {
	lines := strings.Split(strings.ReplaceAll(sdp, "\r\n", "\n"), "\n")
	kept := lines[:0]
	for _, line := range lines {
		if !strings.HasPrefix(line, "a=candidate:") && line != "a=end-of-candidates" {
			kept = append(kept, line)
		}
	}
	return strings.Join(kept, "\r\n")
}

func activeTCPCandidate(raw string) bool {
	if raw == "" {
		return true
	}
	fields := strings.Fields(raw)
	if len(fields) < 8 || !strings.EqualFold(fields[2], "tcp") || fields[6] != "typ" || fields[7] == "relay" {
		return false
	}
	for i := 8; i+1 < len(fields); i++ {
		if fields[i] == "tcptype" {
			return fields[i+1] == "active"
		}
	}
	return false
}

func activeTCPDescription(sdp string) string {
	lines := strings.Split(strings.ReplaceAll(sdp, "\r\n", "\n"), "\n")
	kept := lines[:0]
	for _, line := range lines {
		if strings.HasPrefix(line, "a=candidate:") && !activeTCPCandidate(strings.TrimPrefix(line, "a=")) {
			continue
		}
		kept = append(kept, line)
	}
	return strings.Join(kept, "\r\n")
}

func (s *share) selectedTCPPath() string {
	s.mu.Lock()
	pc := s.pc
	s.mu.Unlock()
	if pc == nil || pc.SCTP() == nil || pc.SCTP().Transport() == nil {
		return ""
	}
	pair, err := pc.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil || pair == nil || pair.Local.Protocol != webrtc.ICEProtocolTCP {
		return ""
	}
	if net.ParseIP(pair.Local.Address).To4() == nil {
		return "ipv6"
	}
	return "ipv4-natmap"
}
