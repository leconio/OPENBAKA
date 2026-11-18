package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"github.com/huin/goupnp/dcps/internetgateway2"
	"github.com/huin/goupnp/soap"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func emit(v any) { _ = json.NewEncoder(os.Stdout).Encode(v) }
func absent(err error) bool {
	var fault *soap.SOAPFaultError
	return errors.As(err, &fault) && fault.Detail.UPnPError.Errorcode == 714
}
func run() error {
	external := flag.Int("external", 0, "reviewed external TCP port")
	router := flag.String("router", "", "reviewed LAN IGD address")
	internal := flag.String("internal", "", "this gateway LAN address")
	internalPort := flag.Int("port", 0, "component TCP port")
	seconds := flag.Int("seconds", 720, "lease owner duration; 0 while its managing service runs")
	flag.Parse()
	if *external < 1024 || *external > 65535 || *internalPort < 1024 || *internalPort > 49151 || net.ParseIP(*router).To4() == nil || net.ParseIP(*internal).To4() == nil || !net.ParseIP(*router).IsPrivate() || !net.ParseIP(*internal).IsPrivate() || *seconds < 0 || *seconds > 1800 || (*seconds > 0 && *seconds < 30) {
		return fmt.Errorf("invalid bounded lease settings")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *seconds > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Duration(*seconds)*time.Second)
		defer cancel()
	}
	discover, done := context.WithTimeout(ctx, 6*time.Second)
	clients, _, err := internetgateway2.NewWANIPConnection1ClientsCtx(discover)
	done()
	if err != nil {
		return err
	}
	var client *internetgateway2.WANIPConnection1
	for _, c := range clients {
		if c.Location.Hostname() == *router {
			client = c
			break
		}
	}
	if client == nil {
		return fmt.Errorf("reviewed ASUS IGD not discovered")
	}
	op, done := context.WithTimeout(ctx, 4*time.Second)
	public, err := client.GetExternalIPAddressCtx(op)
	done()
	if err != nil {
		return err
	}
	ip := net.ParseIP(public)
	_, cgnat, _ := net.ParseCIDR("100.64.0.0/10")
	if ip == nil || ip.To4() == nil || !ip.IsGlobalUnicast() || ip.IsPrivate() || cgnat.Contains(ip) {
		return fmt.Errorf("gateway external IPv4 is not public")
	}
	hash := sha256.Sum256([]byte(public))
	op, done = context.WithTimeout(ctx, 4*time.Second)
	_, _, _, _, _, err = client.GetSpecificPortMappingEntryCtx(op, "", uint16(*external), "TCP")
	done()
	if !absent(err) {
		return fmt.Errorf("external port already mapped or ownership cannot be checked; preserved")
	}
	nonce := make([]byte, 6)
	if _, err = rand.Read(nonce); err != nil {
		return err
	}
	description := "OPENBAKA-P2P-Direct-" + hex.EncodeToString(nonce)
	owned := false
	defer func() {
		if !owned {
			return
		}
		clean, end := context.WithTimeout(context.Background(), 5*time.Second)
		defer end()
		mappedPort, host, _, desc, _, e := client.GetSpecificPortMappingEntryCtx(clean, "", uint16(*external), "TCP")
		if e == nil && mappedPort == uint16(*internalPort) && host == *internal && desc == description {
			e = client.DeletePortMappingCtx(clean, "", uint16(*external), "TCP")
		} else if !absent(e) {
			emit(map[string]any{"stage": "cleanup-preserved", "reason": "mapping ownership changed"})
			return
		}
		emit(map[string]any{"stage": "removed", "success": e == nil || absent(e)})
	}()
	for {
		op, end := context.WithTimeout(ctx, 5*time.Second)
		if owned {
			mappedPort, host, _, desc, _, e := client.GetSpecificPortMappingEntryCtx(op, "", uint16(*external), "TCP")
			if e != nil || mappedPort != uint16(*internalPort) || host != *internal || desc != description {
				end()
				return fmt.Errorf("mapping ownership changed; no replacement performed")
			}
		}
		// A lost acknowledgement can still leave our lease installed. Cleanup
		// checks the exact random description before deleting anything.
		owned = true
		err = client.AddPortMappingCtx(op, "", uint16(*external), "TCP", uint16(*internalPort), *internal, true, description, 120)
		end()
		if err != nil {
			return err
		}
		emit(map[string]any{"stage": "mapped", "externalPort": *external, "internalPort": *internalPort, "publicAddressId": hex.EncodeToString(hash[:])[:10], "leaseSeconds": 120})
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(50 * time.Second):
		}
	}
}
func main() {
	if err := run(); err != nil {
		emit(map[string]any{"error": err.Error()})
		os.Exit(1)
	}
}
