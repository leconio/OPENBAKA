package main

import (
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/huin/goupnp"
	"github.com/huin/goupnp/dcps/internetgateway2"
	"github.com/huin/goupnp/soap"
)

func TestUPnPOwnershipAndLostAcknowledgement(t *testing.T) {
	for _, mode := range []string{"normal", "lost-ack", "existing", "query-failed", "replaced-owner"} {
		t.Run(mode, func(t *testing.T) {
			var added, deleted atomic.Int32
			port := 40000
			exists := mode == "existing"
			description := "unrelated-existing-owner"
			var stateMu sync.Mutex
			envelope := func(content string) string {
				return `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>` + content + `</s:Body></s:Envelope>`
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				stateMu.Lock()
				defer stateMu.Unlock()
				action := strings.Trim(r.Header.Get("SOAPAction"), `"`)
				_, action, _ = strings.Cut(action, "#")
				body, _ := io.ReadAll(r.Body)
				w.Header().Set("Content-Type", "text/xml; charset=utf-8")
				fault := func(code int) {
					w.WriteHeader(500)
					_, _ = io.WriteString(w, envelope(fmt.Sprintf(`<s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>%d</errorCode><errorDescription>fixture</errorDescription></UPnPError></detail></s:Fault>`, code)))
				}
				respond := func(fields string) {
					_, _ = io.WriteString(w, envelope(`<u:`+action+`Response xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1">`+fields+`</u:`+action+`Response>`))
				}
				switch action {
				case "GetSpecificPortMappingEntry":
					if mode == "query-failed" {
						fault(501)
						return
					}
					if !exists {
						fault(714)
						return
					}
					desc := description
					if mode == "replaced-owner" && added.Load() > 0 {
						desc = "another-owner-after-creation"
					}
					respond(fmt.Sprintf(`<NewInternalPort>%d</NewInternalPort><NewInternalClient>127.0.0.1</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>%s</NewPortMappingDescription><NewLeaseDuration>600</NewLeaseDuration>`, port, desc))
				case "GetExternalIPAddress":
					respond(`<NewExternalIPAddress>203.0.113.10</NewExternalIPAddress>`)
				case "AddPortMapping":
					var request struct {
						Body struct {
							Add struct {
								Description string `xml:"NewPortMappingDescription"`
							} `xml:"AddPortMapping"`
						} `xml:"Body"`
					}
					if err := xml.Unmarshal(body, &request); err != nil {
						t.Error(err)
					}
					description = request.Body.Add.Description
					exists = true
					added.Add(1)
					if mode == "lost-ack" {
						fault(501)
						return
					}
					respond("")
				case "DeletePortMapping":
					exists = false
					deleted.Add(1)
					respond("")
				default:
					t.Errorf("unexpected SOAP action: %s", action)
					fault(401)
				}
			}))
			defer server.Close()
			endpoint, _ := url.Parse(server.URL)
			client := &internetgateway2.WANIPConnection1{ServiceClient: goupnp.ServiceClient{SOAPClient: soap.NewSOAPClient(*endpoint)}}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			tr, err := newBoundTransport(ctx, []string{"127.0.0.1:9"}, nil, net.IPv4(127, 0, 0, 1))
			if err != nil {
				t.Fatal(err)
			}
			defer tr.Close()
			renewal := time.Hour
			if mode == "replaced-owner" {
				renewal = time.Millisecond
			}
			tr.startBackground(func(ctx context.Context) {
				tr.upnpLeaseWithRenewal(ctx, client, net.IPv4(127, 0, 0, 1), "TCP", port, renewal)
			})
			ready := false
			for deadline := time.Now().Add(time.Second); time.Now().Before(deadline) && !ready; {
				for _, m := range tr.snapshot() {
					if m.Source == "upnp" && (mode != "replaced-owner" || m.State == "unavailable") {
						ready = true
					}
				}
				if !ready {
					time.Sleep(time.Millisecond)
				}
			}
			if !ready {
				t.Fatal("UPnP worker did not report a result")
			}
			tr.Close()
			if mode == "existing" || mode == "query-failed" {
				if added.Load() != 0 || deleted.Load() != 0 {
					t.Fatal("unconfirmed/existing mapping was modified")
				}
			} else if mode == "replaced-owner" {
				if added.Load() != 1 || deleted.Load() != 0 {
					t.Fatal("cleanup removed a mapping now owned by someone else")
				}
			} else if added.Load() != 1 || deleted.Load() != 1 {
				t.Fatalf("owned mapping was not removed, including after a lost acknowledgement: add=%d delete=%d", added.Load(), deleted.Load())
			}
		})
	}
}
