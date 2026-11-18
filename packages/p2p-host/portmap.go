package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"github.com/huin/goupnp/dcps/internetgateway2"
	"github.com/huin/goupnp/soap"
	"github.com/jackpal/gateway"
	natpmp "github.com/jackpal/go-nat-pmp"
	"net"
	"time"
)

func (t *transport) startGateways() {
	if t.udp.LocalAddr().(*net.UDPAddr).IP.IsLoopback() {
		return
	}
	t.startBackground(t.mapGateways)
}

func (t *transport) mapGateways(ctx context.Context) {
	gatewayIP, err := gateway.DiscoverGateway()
	if err != nil {
		t.update(mapping{Source: "gateway", Protocol: "udp", State: "unavailable", Error: "default gateway discovery failed"})
		return
	}
	dial, err := net.DialUDP("udp4", nil, &net.UDPAddr{IP: gatewayIP, Port: 5351})
	if err != nil {
		return
	}
	localIP := dial.LocalAddr().(*net.UDPAddr).IP
	dial.Close()
	udpPort := t.udp.LocalAddr().(*net.UDPAddr).Port
	tcpPort := t.tcp.Addr().(*net.TCPAddr).Port
	for _, item := range []struct {
		protocol string
		port     int
	}{{"udp", udpPort}, {"tcp", tcpPort}} {
		t.startBackground(func(ctx context.Context) { t.pmpLease(ctx, gatewayIP, localIP, item.protocol, item.port) })
		t.startBackground(func(ctx context.Context) { t.pcpLease(ctx, gatewayIP, localIP, item.protocol, item.port) })
	}
	t.startBackground(func(ctx context.Context) { t.upnpLeases(ctx, localIP, udpPort, tcpPort) })
}
func (t *transport) pmpLease(ctx context.Context, gw, local net.IP, protocol string, port int) {
	if ctx.Err() != nil {
		return
	}
	client := natpmp.NewClientWithLocalAndTimeout(gw, local, 2500*time.Millisecond)
	public, err := client.GetExternalAddress()
	if err != nil {
		t.update(mapping{Source: "nat-pmp", Protocol: protocol, LocalPort: port, State: "unavailable", Error: "gateway does not provide NAT-PMP"})
		return
	}
	var external int
	attempted := false
	defer func() {
		if attempted {
			// RFC 6886 section 3.4 identifies deletion by internal port and
			// protocol; both the suggested external port and lifetime are zero.
			_, _ = client.AddPortMapping(protocol, port, 0, 0)
		}
	}()
	for {
		if ctx.Err() != nil {
			return
		}
		desired := external
		if desired == 0 {
			desired = port
		}
		attempted = true
		result, err := client.AddPortMapping(protocol, port, desired, 600)
		if err != nil {
			t.update(mapping{Source: "nat-pmp", Protocol: protocol, LocalPort: port, State: "unavailable", Error: "NAT-PMP mapping refused"})
			return
		}
		external = int(result.MappedExternalPort)
		ip := net.IP(public.ExternalIPAddress[:])
		t.update(mapping{Source: "nat-pmp", Protocol: protocol, LocalPort: port, PublicIP: ip.String(), PublicPort: external, State: "mapped"})
		renew := time.Duration(result.PortMappingLifetimeInSeconds) * time.Second / 2
		if renew < time.Second {
			renew = time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(renew):
		}
	}
}
func pcpRequest(ctx context.Context, gw, local net.IP, nonce [12]byte, protocol string, port, external int, lifetime uint32) (net.IP, int, uint32, error) {
	if err := ctx.Err(); err != nil {
		return nil, 0, 0, err
	}
	conn, err := net.DialUDP("udp4", &net.UDPAddr{IP: local}, &net.UDPAddr{IP: gw, Port: 5351})
	if err != nil {
		return nil, 0, 0, err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	conn.SetDeadline(time.Now().Add(2500 * time.Millisecond))
	b := make([]byte, 60)
	b[0] = 2
	b[1] = 1
	binary.BigEndian.PutUint32(b[4:8], lifetime)
	copy(b[8:24], local.To16())
	copy(b[24:36], nonce[:])
	b[36] = 17
	if protocol == "tcp" {
		b[36] = 6
	}
	binary.BigEndian.PutUint16(b[40:42], uint16(port))
	binary.BigEndian.PutUint16(b[42:44], uint16(external))
	if _, err = conn.Write(b); err != nil {
		return nil, 0, 0, err
	}
	r := make([]byte, 1100)
	n, err := conn.Read(r)
	if err != nil {
		return nil, 0, 0, err
	}
	if n < 60 || r[0] != 2 || r[1] != 0x81 || r[3] != 0 || string(r[24:36]) != string(nonce[:]) || binary.BigEndian.Uint16(r[40:42]) != uint16(port) {
		return nil, 0, 0, fmt.Errorf("PCP MAP not accepted")
	}
	return net.IP(append([]byte(nil), r[44:60]...)), int(binary.BigEndian.Uint16(r[42:44])), binary.BigEndian.Uint32(r[4:8]), nil
}
func (t *transport) pcpLease(ctx context.Context, gw, local net.IP, protocol string, port int) {
	var nonce [12]byte
	rand.Read(nonce[:])
	external := port
	attempted := false
	defer func() {
		if attempted {
			cleanup, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			_, _, _, _ = pcpRequest(cleanup, gw, local, nonce, protocol, port, external, 0)
		}
	}()
	for {
		if ctx.Err() != nil {
			return
		}
		attempted = true
		ip, p, lifetime, err := pcpRequest(ctx, gw, local, nonce, protocol, port, external, 600)
		if err != nil {
			t.update(mapping{Source: "pcp", Protocol: protocol, LocalPort: port, State: "unavailable", Error: "gateway does not provide PCP MAP"})
			return
		}
		external = p
		t.update(mapping{Source: "pcp", Protocol: protocol, LocalPort: port, PublicIP: ip.String(), PublicPort: p, State: "mapped"})
		renew := time.Duration(lifetime) * time.Second / 2
		if renew < time.Second {
			renew = time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(renew):
		}
	}
}
func (t *transport) upnpLeases(ctx context.Context, local net.IP, udpPort, tcpPort int) {
	discovery, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	clients, _, err := internetgateway2.NewWANIPConnection1ClientsCtx(discovery)
	if err != nil || len(clients) == 0 {
		t.update(mapping{Source: "upnp", Protocol: "udp", LocalPort: udpPort, State: "unavailable", Error: "no UPnP IGD mapping service discovered"})
		return
	}
	client := clients[0]
	for _, item := range []struct {
		protocol string
		port     int
	}{{"UDP", udpPort}, {"TCP", tcpPort}} {
		item := item
		t.startBackground(func(ctx context.Context) { t.upnpLease(ctx, client, local, item.protocol, item.port) })
	}
}

func (t *transport) upnpLease(ctx context.Context, client *internetgateway2.WANIPConnection1, local net.IP, protocol string, port int) {
	t.upnpLeaseWithRenewal(ctx, client, local, protocol, port, 5*time.Minute)
}

func (t *transport) upnpLeaseWithRenewal(ctx context.Context, client *internetgateway2.WANIPConnection1, local net.IP, protocol string, port int, renewal time.Duration) {
	if ctx.Err() != nil {
		return
	}
	op, cancel := context.WithTimeout(ctx, 4*time.Second)
	_, _, _, _, _, existingErr := client.GetSpecificPortMappingEntryCtx(op, "", uint16(port), protocol)
	cancel()
	var fault *soap.SOAPFaultError
	if !errors.As(existingErr, &fault) || fault.Detail.UPnPError.Errorcode != 714 {
		t.update(mapping{Source: "upnp", Protocol: lowerProtocol(protocol), LocalPort: port, State: "unavailable", Error: "port is mapped or its existing mapping could not be checked; existing rules preserved"})
		return
	}
	var identity [6]byte
	_, _ = rand.Read(identity[:])
	description := fmt.Sprintf("OPENBAKA-P2P-%d-%x", port, identity)
	attempted := false
	defer func() {
		if attempted {
			cleanup, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			internal, host, _, desc, _, e := client.GetSpecificPortMappingEntryCtx(cleanup, "", uint16(port), protocol)
			if e == nil && int(internal) == port && host == local.String() && desc == description {
				_ = client.DeletePortMappingCtx(cleanup, "", uint16(port), protocol)
			}
		}
	}()
	for ctx.Err() == nil {
		op, cancel := context.WithTimeout(ctx, 4*time.Second)
		if attempted {
			internal, host, _, desc, _, err := client.GetSpecificPortMappingEntryCtx(op, "", uint16(port), protocol)
			if err != nil || int(internal) != port || host != local.String() || desc != description {
				cancel()
				t.update(mapping{Source: "upnp", Protocol: lowerProtocol(protocol), LocalPort: port, State: "unavailable", Error: "UPnP mapping ownership changed; existing rules preserved"})
				return
			}
		}
		ip, err := client.GetExternalIPAddressCtx(op)
		if err == nil {
			attempted = true
			err = client.AddPortMappingCtx(op, "", uint16(port), protocol, uint16(port), local.String(), true, description, 600)
		}
		cancel()
		if err != nil {
			t.update(mapping{Source: "upnp", Protocol: lowerProtocol(protocol), LocalPort: port, State: "unavailable", Error: "UPnP mapping unavailable"})
			return
		}
		t.update(mapping{Source: "upnp", Protocol: lowerProtocol(protocol), LocalPort: port, PublicIP: ip, PublicPort: port, State: "mapped"})
		if !waitMapping(ctx, renewal) {
			return
		}
	}
}
func lowerProtocol(value string) string {
	if value == "TCP" {
		return "tcp"
	}
	return "udp"
}
