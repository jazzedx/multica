//go:build linux || windows

package relayclient

import (
	"crypto/rand"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// A station must accept the token scope lookup on its GitLab resource, so a
// binding through a relay can report missing repository scopes before checkout.
func TestGitLabResourceAcceptsTokenScopes(t *testing.T) {
	r := resource{ID: "20000000-0000-4000-a000-000000000002", Kind: "gitlab", Target: "https://git.example.test"}
	invoke := relayprotocol.Invoke{Kind: "gitlab", ResourceID: r.ID, Operation: "token_scopes"}
	if !r.accepts(invoke) {
		t.Fatal("GitLab resource refused a token scope lookup")
	}
	invoke.ResourceID = "20000000-0000-4000-a000-000000000003"
	if r.accepts(invoke) {
		t.Fatal("token scope lookup accepted on another resource")
	}
	other := resource{ID: r.ID, Kind: "mcp", Adapter: "ones"}
	if other.accepts(relayprotocol.Invoke{Kind: "gitlab", ResourceID: r.ID, Operation: "token_scopes"}) {
		t.Fatal("MCP resource accepted a GitLab token scope lookup")
	}
}

// The station performs the lookup against the code host and returns the
// scopes to the server, which uses them to refuse a binding early.
func TestTokenScopesCallThroughStation(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/v4/personal_access_tokens/self" || r.Header.Get("Authorization") != "Bearer fixture" {
			t.Errorf("unexpected scope request %s %s %q", r.Method, r.URL.Path, r.Header.Get("Authorization"))
			w.WriteHeader(404)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"scopes":["read_api","read_repository"]}`)
	}))
	defer upstream.Close()
	invoke := relayprotocol.Invoke{Type: "invoke", Kind: "gitlab", Operation: "token_scopes", ID: "20000000-0000-4000-a000-000000000001", ResourceID: "20000000-0000-4000-a000-000000000002"}
	done := make(chan struct{})
	upgrader := websocket.Upgrader{}
	peer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		ws.SetReadDeadline(time.Now().Add(4 * time.Second))
		ws.WriteJSON(relayprotocol.Request{Type: "request", ResourceID: invoke.ResourceID, Kind: "gitlab", Operation: invoke.Operation, Target: upstream.URL, Auth: relayprotocol.Auth{Mode: "fixed", Secret: "fixture"}})
		ws.WriteJSON(relayprotocol.End{Type: "end"})
		var head relayprotocol.Response
		if err := ws.ReadJSON(&head); err != nil || head.Status != 200 || head.ContentType != "application/json" {
			t.Errorf("invalid scope response: %+v, err %v", head, err)
			return
		}
		kind, body, err := ws.ReadMessage()
		var end relayprotocol.End
		if err != nil || kind != websocket.BinaryMessage || string(body) != `{"scopes":["read_api","read_repository"]}` || ws.ReadJSON(&end) != nil || end.Type != "end" {
			t.Errorf("invalid scope response body %q: %v", body, err)
		}
	}))
	defer peer.Close()
	client := New(t.TempDir())
	client.roots = peer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	state, err := client.newCalls(identity{ServerURL: peer.URL, Token: rand.Text()})
	if err != nil {
		t.Fatal(err)
	}
	defer state.http.CloseIdleConnections()
	state.resources = map[string]resource{invoke.ResourceID: {ID: invoke.ResourceID, Kind: "gitlab", Target: upstream.URL}}
	client.call(t.Context(), state, invoke)
	<-done
}
