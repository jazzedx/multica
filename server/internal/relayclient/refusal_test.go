//go:build linux || windows

package relayclient

import (
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// serveCall answers one invoke over a station socket and reports the denial the
// station wrote back. It is the smallest harness that exercises the wire.
func serveCall(t *testing.T, c *Client, state *calls, req relayprotocol.Request, want int, wantBody string) {
	t.Helper()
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
		if err := ws.WriteJSON(req); err != nil {
			t.Error(err)
			return
		}
		if err := ws.WriteJSON(relayprotocol.End{Type: "end"}); err != nil {
			t.Error(err)
			return
		}
		var resp relayprotocol.Response
		if err := ws.ReadJSON(&resp); err != nil || resp.Status != want {
			t.Errorf("status %v, want %d, err %v", resp, want, err)
			return
		}
		if wantBody != "" {
			typ, data, err := ws.ReadMessage()
			if err != nil || resp.ContentType != "application/json" || typ != websocket.BinaryMessage || string(data) != wantBody {
				t.Errorf("unexpected wire body %q (type %q): %v", data, resp.ContentType, err)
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
	state.site = identity{ServerURL: peer.URL, Token: rand.Text()}
	c.call(t.Context(), state, relayprotocol.Invoke{ID: "20000000-0000-4000-a000-000000000001", Kind: req.Kind, ResourceID: req.ResourceID, Operation: req.Operation})
	<-done
}

func workspaceTokenRequest(target string) relayprotocol.Request {
	return relayprotocol.Request{Type: "request", Kind: "gitlab", Operation: "whoami", ResourceID: "20000000-0000-4000-a000-000000000002", Target: target, Auth: relayprotocol.Auth{Mode: "token", Username: "oauth2", Secret: rand.Text()}}
}

// A station whose operator turned workspace connections off turns a valid call
// down with a code, so the server can name the setting instead of reporting a
// stale station.
func TestWorkspaceConnectionsDisabledRefusal(t *testing.T) {
	c := New(t.TempDir())
	dir, err := openRelayDirectory(c.directory, true)
	if err != nil {
		t.Fatal(err)
	}
	dir.Close()
	if err := os.WriteFile(filepath.Join(c.directory, "resources.json"), []byte(`{"trust_workspace_connections":false}`), 0600); err != nil {
		t.Fatal(err)
	}
	state, err := c.newCalls(identity{})
	if err != nil {
		t.Fatal(err)
	}
	if state.trustWorkspaceConnections {
		t.Fatal("explicit opt out ignored")
	}
	serveCall(t, c, state, workspaceTokenRequest("https://gitlab.example.com"), http.StatusForbidden, `{"error":"workspace_connections_disabled"}`)
}

// A fixed target the operator did not authorize stays a plain denial: its body
// must not claim that enabling workspace connections would admit it.
func TestUntrustedFixedTargetHasNoRefusalCode(t *testing.T) {
	c := New(t.TempDir())
	dir, err := openRelayDirectory(c.directory, true)
	if err != nil {
		t.Fatal(err)
	}
	dir.Close()
	if err := os.WriteFile(filepath.Join(c.directory, "resources.json"), []byte(`{"resources":[{"id":"20000000-0000-4000-a000-000000000004","kind":"gitlab","target":"https://other.example.com"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	state, err := c.newCalls(identity{})
	if err != nil {
		t.Fatal(err)
	}
	req := workspaceTokenRequest("https://gitlab.example.com")
	req.ResourceID = "20000000-0000-4000-a000-000000000004"
	serveCall(t, c, state, req, http.StatusForbidden, "")
}

// GitLab answers a personal access token without the account scope with 403.
// The station must report a refused token, not a broken station, so the member
// is told which scope to grant.
func TestWhoAmIPermissionDenialIsATokenScopeRefusal(t *testing.T) {
	upstream := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/gitlab/api/v4/user" {
			t.Errorf("wrong upstream route %q", r.URL.Path)
		}
		w.WriteHeader(http.StatusForbidden)
	}))
	upstream.Listener.Close()
	upstream.Listener = stationPrivateListener(t)
	upstream.StartTLS()
	defer upstream.Close()
	c := New(t.TempDir())
	c.roots = upstream.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	state := workspaceState(t, c)
	state.workspaceHTTP.Transport.(*http.Transport).TLSClientConfig.ServerName = "example.com"
	serveCall(t, c, state, workspaceTokenRequest(upstream.URL+"/gitlab"), http.StatusUnauthorized, `{"error":"code_host_token_scope"}`)
}
