//go:build linux || windows

package relayclient

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestBoundCallReturnsApprovedMCPResponseOnce(t *testing.T) {
	const resourceID = "ff155e97-08f5-4bcd-8de8-1b256f127363"
	const callID = "ee155e97-08f5-4bcd-8de8-1b256f127363"
	var calls atomic.Int32
	personal := rand.Text()
	token := rand.Text()
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		user, credential, ok := r.BasicAuth()
		if !ok || user != "reader" || credential != personal || r.Method != "POST" || r.URL.Path != "/mcp" {
			t.Error("incorrect upstream request")
		}
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), `"method":"tools/list"`) {
			t.Error("incorrect RPC")
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"lookup"},{"name":"other"}]}}`)
	}))
	defer upstream.Close()
	target := upstream.URL + "/mcp"
	invoke := relayprotocol.Invoke{Type: "invoke", ID: callID, ResourceID: resourceID, Kind: "mcp", Operation: "rpc"}
	done := make(chan struct{})
	mux := http.NewServeMux()
	upgrader := websocket.Upgrader{}
	mux.HandleFunc("/api/relay/enroll", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]string{"relay_id": "site", "token": token})
	})
	mux.HandleFunc("/api/relay/connect", func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.WriteJSON(invoke)
		ws.WriteJSON(invoke)
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
		ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(1008, ""), time.Now().Add(time.Second))
	})
	var dials atomic.Int32
	mux.HandleFunc("/api/relay/calls/"+callID, func(w http.ResponseWriter, r *http.Request) {
		if dials.Add(1) > 1 {
			t.Error("duplicate call")
			w.WriteHeader(409)
			return
		}
		defer close(done)
		if r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("missing call bearer")
		}
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.SetReadDeadline(time.Now().Add(4 * time.Second))
		raw := []byte(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`)
		ws.WriteJSON(relayprotocol.Request{Type: "request", ResourceID: resourceID, Kind: "mcp", Operation: "rpc", Target: target, ContentLength: int64(len(raw)), Auth: relayprotocol.Auth{Mode: "personal", Username: "reader", Secret: personal}})
		ws.WriteMessage(websocket.BinaryMessage, raw)
		ws.WriteJSON(relayprotocol.End{Type: "end"})
		var res relayprotocol.Response
		if ws.ReadJSON(&res) != nil || res.Status != 200 || res.Type != "response" {
			t.Error("missing successful response")
			return
		}
		kind, b, err := ws.ReadMessage()
		if err != nil || kind != websocket.BinaryMessage || !strings.Contains(string(b), "lookup") || strings.Contains(string(b), "other") {
			t.Error("incorrect filtered response")
		}
		var end relayprotocol.End
		if ws.ReadJSON(&end) != nil || end.Type != "end" {
			t.Error("missing response end")
		}
	})
	server := httptest.NewTLSServer(mux)
	defer server.Close()
	c := New(t.TempDir())
	c.roots = server.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	if err := c.Enroll(t.Context(), server.URL, rand.Text()); err != nil {
		t.Fatal(err)
	}
	config, _ := json.Marshal(map[string]any{"resources": []resource{{ID: resourceID, Kind: "mcp", Target: target, PersonalBasic: true, Tools: []string{"lookup"}}}})
	if err := os.WriteFile(filepath.Join(c.directory, "resources.json"), config, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 7*time.Second)
	defer cancel()
	if err := c.Run(ctx); !errors.Is(err, ErrCredentialRejected) || calls.Load() != 1 || dials.Load() != 1 {
		t.Fatalf("calls=%d dials=%d run=%v", calls.Load(), dials.Load(), err)
	}
}
