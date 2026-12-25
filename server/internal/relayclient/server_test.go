//go:build linux || windows

package relayclient

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"github.com/gorilla/websocket"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestServerResourceRequiresExactBinding(t *testing.T) {
	target := serverconn.Target{Name: "production", Protocol: "sftp", Host: "storage.internal", Port: 22, Username: "reader", Root: "/reports", AuthType: "password", Fingerprint: "SHA256:" + strings.Repeat("A", 43)}
	dir := filepath.Join(t.TempDir(), "station")
	d, err := openRelayDirectory(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	d.Close()
	entry := resource{Kind: "server", Server: &target}
	data, err := json.Marshal(map[string]any{"resources": []resource{entry}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "resources.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	resources, err := loadResources(dir)
	if err != nil {
		t.Fatal(err)
	}
	id := target.RelayResourceID()
	site, ok := resources.fixed[id]
	if !ok {
		t.Fatal("fixed target missing")
	}
	target.Name = "renamed"
	call := serverconn.RelayCall{Target: target, Secret: "fixture", Path: "/safe"}
	req := relayprotocol.Request{ResourceID: id, Kind: "server", Operation: "read", Auth: relayprotocol.Auth{Mode: "fixed"}}
	for name, mutate := range map[string]func(*serverconn.Target){
		"host":        func(t *serverconn.Target) { t.Host = "other.internal" },
		"port":        func(t *serverconn.Target) { t.Port++ },
		"username":    func(t *serverconn.Target) { t.Username = "other" },
		"root":        func(t *serverconn.Target) { t.Root = "/other" },
		"missing_pin": func(t *serverconn.Target) { t.Fingerprint = "" },
		"changed_pin": func(t *serverconn.Target) { t.Fingerprint = "SHA256:" + strings.Repeat("B", 43) },
		"protocol":    func(t *serverconn.Target) { t.Protocol = "ftp" },
		"auth_type":   func(t *serverconn.Target) { t.AuthType = "private_key" },
	} {
		changed := call
		mutate(&changed.Target)
		raw, _ := json.Marshal(changed)
		req.ContentLength = int64(len(raw))
		_, err := (&calls{}).perform(t.Context(), site, req, bytes.NewReader(raw))
		if !errors.Is(err, errDenied) {
			t.Fatalf("altered %s: got %v, expected denial", name, err)
		}
	}
	dup, err := json.Marshal(map[string]any{"resources": []resource{entry, entry}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "resources.json"), dup, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadResources(dir); err == nil {
		t.Fatal("duplicate station resource accepted")
	}
	if site.accepts(relayprotocol.Invoke{ResourceID: id, Kind: "server", Operation: "shell"}) {
		t.Fatal("unscoped operation accepted")
	}
}

// Use a private interface to exercise serverconn's production dial policy against a local fixture.
func TestServerResourceRunFTP(t *testing.T) {
	for _, mode := range []string{"explicit", "workspace"} {
		t.Run(mode, func(t *testing.T) { testStationFTP(t, mode) })
	}
}

func testStationFTP(t *testing.T, mode string) {
	l := stationPrivateListener(t)
	host := l.Addr().(*net.TCPAddr).IP.String()
	secret := rand.Text()
	go func() {
		c, err := l.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		c.SetDeadline(time.Now().Add(5 * time.Second))
		rd := bufio.NewReader(c)
		io.WriteString(c, "220 test fixture\r\n")
		if s, _ := rd.ReadString('\n'); s != "USER reader\r\n" {
			return
		}
		io.WriteString(c, "331 password required\r\n")
		if s, _ := rd.ReadString('\n'); s != "PASS "+secret+"\r\n" {
			return
		}
		io.WriteString(c, "230 logged in\r\n")
	}()
	target := serverconn.Target{Name: "files", Protocol: "ftp", Host: host, Port: l.Addr().(*net.TCPAddr).Port, Username: "reader", AuthType: "password", Root: "/reports"}
	const callID = "ae155e97-08f5-4bcd-8de8-1b256f127363"
	id := target.RelayResourceID()
	up := websocket.Upgrader{}
	done := make(chan struct{})
	mux := http.NewServeMux()
	mux.HandleFunc("/api/relay/enroll", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]string{"relay_id": "site", "token": rand.Text()})
	})
	mux.HandleFunc("/api/relay/connect", func(w http.ResponseWriter, r *http.Request) {
		ws, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.WriteJSON(relayprotocol.Invoke{Type: "invoke", ID: callID, ResourceID: id, Kind: "server", Operation: "test"})
		select {
		case <-done:
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
		ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(1008, ""), time.Now().Add(time.Second))
	})
	mux.HandleFunc("/api/relay/calls/"+callID, func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		ws, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.SetReadDeadline(time.Now().Add(5 * time.Second))
		raw, _ := json.Marshal(serverconn.RelayCall{Target: target, Secret: secret})
		req := relayprotocol.Request{Type: "request", Kind: "server", Operation: "test", ResourceID: id, ContentLength: int64(len(raw)), Auth: relayprotocol.Auth{Mode: "fixed"}}
		if ws.WriteJSON(req) != nil || ws.WriteMessage(websocket.BinaryMessage, raw) != nil || ws.WriteJSON(relayprotocol.End{Type: "end"}) != nil {
			t.Error("station request failed")
			return
		}
		var resp relayprotocol.Response
		if ws.ReadJSON(&resp) != nil || resp.Status != 200 {
			t.Errorf("station returned status %d", resp.Status)
			return
		}
		kind, b, err := ws.ReadMessage()
		if err != nil || kind != websocket.BinaryMessage || string(b) != `{"status":"connected"}` {
			t.Error("station did not complete FTP login")
		}
	})
	server := httptest.NewTLSServer(mux)
	defer server.Close()
	c := New(filepath.Join(t.TempDir(), "station"))
	c.roots = server.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	if err := c.Enroll(t.Context(), server.URL, rand.Text()); err != nil {
		t.Fatal(err)
	}
	config, _ := json.Marshal(map[string]any{"resources": []resource{{Kind: "server", Server: &target}}})
	if mode == "workspace" {
		config = []byte(`{"trust_workspace_connections":true}`)
	}
	if err := os.WriteFile(filepath.Join(c.directory, "resources.json"), config, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 7*time.Second)
	defer cancel()
	if err := c.Run(ctx); !errors.Is(err, ErrCredentialRejected) {
		t.Fatal(err)
	}
	select {
	case <-done:
	default:
		t.Fatal("station did not dispatch the configured server")
	}
}
