//go:build linux || windows

package relayclient

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

func fixturePublicKey(t *testing.T) ssh.PublicKey {
	t.Helper()
	public, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	key, err := ssh.NewPublicKey(public)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func TestKnownHostStationCall(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	if err := os.Mkdir(filepath.Join(home, ".ssh"), 0700); err != nil {
		t.Fatal(err)
	}
	filename := filepath.Join(home, ".ssh", "known_hosts")
	c := New(t.TempDir())
	dir := c.directory
	d, err := openRelayDirectory(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	d.Close()
	state, err := c.newCalls(identity{})
	if err != nil {
		t.Fatal(err)
	}
	if state.trustSSHKnownHosts {
		t.Fatal("trust enabled by default")
	}
	// Turn off the enabled-by-default workspace connections so this exercise
	// reaches the known-hosts path.
	if err := os.WriteFile(filepath.Join(dir, "resources.json"), []byte(`{"trust_ssh_known_hosts":false,"trust_workspace_connections":false}`), 0600); err != nil {
		t.Fatal(err)
	}
	if state, err = c.newCalls(identity{}); err != nil || state.trustWorkspaceConnections {
		t.Fatalf("explicit opt out: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "resources.json"), []byte(`{"trust_ssh_known_hosts":true,"trust_workspace_connections":false}`), 0600); err != nil {
		t.Fatal(err)
	}
	enabled, err := c.newCalls(identity{})
	if err != nil || !enabled.trustSSHKnownHosts || enabled.trustWorkspaceConnections {
		t.Fatalf("opt in: %v", err)
	}
	target := serverconn.Target{Name: "fixture", Protocol: "ssh", Host: "127.0.0.1", Port: 2222, Username: "reader", Root: "/proc", AuthType: "password"}
	id := target.RelayResourceID()
	req := relayprotocol.Request{Type: "request", Kind: "server", Operation: "test", ResourceID: id, Auth: relayprotocol.Auth{Mode: "fixed"}}
	call := serverconn.RelayCall{Target: target}
	invoke := func(s *calls, req relayprotocol.Request, call serverconn.RelayCall, wantStatus int, wantBody string) {
		t.Helper()
		raw, err := json.Marshal(call)
		if err != nil {
			t.Fatal(err)
		}
		req.ContentLength = int64(len(raw))
		done := make(chan struct{})
		up := websocket.Upgrader{}
		peer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer close(done)
			ws, err := up.Upgrade(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer ws.Close()
			ws.SetReadDeadline(time.Now().Add(5 * time.Second))
			ws.WriteJSON(req)
			ws.WriteMessage(websocket.BinaryMessage, raw)
			ws.WriteJSON(relayprotocol.End{Type: "end"})
			var resp relayprotocol.Response
			if err := ws.ReadJSON(&resp); err != nil || resp.Status != wantStatus {
				t.Errorf("status %v, want %d, err %v", resp, wantStatus, err)
				return
			}
			if wantBody != "" {
				typ, data, err := ws.ReadMessage()
				if err != nil || resp.ContentType != "application/json" || typ != websocket.BinaryMessage || string(data) != wantBody {
					t.Errorf("unexpected wire body %q: %v", data, err)
					return
				}
			}
			var end relayprotocol.End
			if err := ws.ReadJSON(&end); err != nil || end.Type != "end" {
				t.Errorf("missing end: %v", err)
			}
		}))
		defer peer.Close()
		c.roots = peer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
		s.site = identity{ServerURL: peer.URL, Token: rand.Text()}
		c.call(t.Context(), s, relayprotocol.Invoke{ID: "20000000-0000-4000-a000-000000000001", Kind: req.Kind, ResourceID: req.ResourceID, Operation: req.Operation})
		<-done
	}
	const denied = `{"error":"ssh_host_untrusted"}`
	// With neither trust setting the call is refused before any connection, and
	// the station names the setting that admits it.
	invoke(state, req, call, 403, `{"error":"workspace_connections_disabled"}`)
	invoke(enabled, req, call, 403, denied)
	key := fixturePublicKey(t)
	trust := func(entries string) {
		t.Helper()
		if err := os.WriteFile(filename, []byte(entries), 0600); err != nil {
			t.Fatal(err)
		}
	}
	trust(knownhosts.Line([]string{net.JoinHostPort(target.Host, "2222")}, key) + "\n")
	if runtime.GOOS == "linux" {
		// A matching key cannot override an unsafe home directory. Set both
		// modes explicitly so the result is independent of the runner's umask.
		if err := os.Chmod(home, 0770); err != nil {
			t.Fatal(err)
		}
		invoke(enabled, req, call, 403, denied)
		if err := os.Chmod(home, 0700); err != nil {
			t.Fatal(err)
		}
	}
	// Once the matching key exists, the existing network policy rejects loopback.
	invoke(enabled, req, call, 400, "")
	trust("")
	invoke(enabled, req, call, 403, denied)
	altered := call
	altered.Target.Host = "different.example"
	invoke(enabled, req, altered, 403, "")
	altered = call
	altered.Target.Protocol = "sftp"
	nonSSH := req
	nonSSH.ResourceID = altered.Target.RelayResourceID()
	invoke(enabled, nonSSH, altered, 403, "")
	metadata := req
	metadata.Query = "unexpected"
	invoke(enabled, metadata, call, 403, "")
	metadata = req
	metadata.Operation = "shell"
	invoke(enabled, metadata, call, 403, "")
	pinned := target
	pinned.Fingerprint = ssh.FingerprintSHA256(key)
	enabled.resources[id] = resource{Kind: "server", ID: id, Server: &pinned}
	altered = call
	altered.Target.Fingerprint = ssh.FingerprintSHA256(fixturePublicKey(t))
	invoke(enabled, req, altered, 403, "")
}

func TestExactKnownHostKeys(t *testing.T) {
	key := fixturePublicKey(t)
	line := func(host string) string { return host + " " + string(ssh.MarshalAuthorizedKey(key)) }
	for _, tc := range []struct {
		name, host string
		port       int
		data       string
		want       bool
	}{
		{"default port", "server.example", 22, line("server.example"), true},
		{"explicit nondefault port", "server.example", 2222, line("[server.example]:2222"), true},
		{"hashed", "server.example", 2222, line(knownhosts.HashHostname("[server.example]:2222")), true},
		{"literal alias", "server.example", 22, line("one.example,server.example"), true},
		{"IPv6", "2001:db8::1", 2200, line("[2001:db8::1]:2200"), true},
		{"wrong port", "server.example", 22, line("[server.example]:2222"), false},
		{"wrong host", "other.example", 2222, line(knownhosts.HashHostname("[server.example]:2222")), false},
		{"wildcard", "server.example", 22, line("*.example"), false},
		{"negation", "server.example", 22, line("!server.example,server.example"), false},
		{"CA", "server.example", 22, line("@cert-authority server.example"), false},
		{"revoked after exact", "server.example", 22, line("server.example") + line("@revoked *"), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			keys, err := exactKnownHostKeys([]byte(tc.data), tc.host, tc.port)
			if tc.want && (err != nil || len(keys) != 1 || ssh.FingerprintSHA256(keys[0]) != ssh.FingerprintSHA256(key)) {
				t.Fatalf("missing exact key: %v", err)
			}
			if !tc.want && len(keys) != 0 {
				t.Fatalf("accepted %s", strings.TrimSpace(tc.data))
			}
		})
	}
}
