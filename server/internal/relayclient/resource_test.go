//go:build linux || windows

package relayclient

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
	"github.com/multica-ai/multica/server/pkg/remotemcp"
)

func TestOverloadReturnsBusy(t *testing.T) {
	result := make(chan bool, 1)
	upgrader := websocket.Upgrader{}
	peer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			result <- false
			return
		}
		defer ws.Close()
		ws.SetReadDeadline(time.Now().Add(3 * time.Second))
		var response relayprotocol.Response
		var end relayprotocol.End
		result <- ws.ReadJSON(&response) == nil && response.Status == 429 && ws.ReadJSON(&end) == nil && end.Type == "end"
	}))
	defer peer.Close()
	c := New(t.TempDir())
	c.roots = peer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	s, err := c.newCalls(identity{ServerURL: peer.URL, Token: rand.Text()})
	if err != nil {
		t.Fatal(err)
	}
	for range cap(s.active) {
		s.active <- struct{}{}
	}
	var group sync.WaitGroup
	c.invoke(t.Context(), &group, s, relayprotocol.Invoke{ID: "20000000-0000-4000-a000-000000000001"})
	group.Wait()
	select {
	case ok := <-result:
		if !ok {
			t.Error("missing overload response")
		}
	case <-time.After(time.Second):
		t.Error("no overload response")
	}
}

func TestLocalResourceValidation(t *testing.T) {
	base := resource{Kind: "mcp", Target: "https://mcp.example/mcp"}
	adapter := resource{Kind: "mcp", Adapter: "ones", Python: filepath.Join(t.TempDir(), "python"), BundleDir: t.TempDir()}
	for _, r := range []resource{base, adapter, {Kind: "gitlab", Target: "https://git.example"}} {
		if !validResource(r) {
			t.Error("rejected valid resource", r.Kind)
		}
	}
	for _, r := range []resource{{Kind: "mcp", Target: "http://mcp.example"}, {Kind: "mcp", Target: "https://user@mcp.example"}, {Kind: "mcp", Target: "https://mcp.example?host=other"}, {Kind: "mcp", Adapter: "custom", Python: adapter.Python, BundleDir: adapter.BundleDir}, {Kind: "mcp", Adapter: "ones", Target: base.Target, Python: adapter.Python, BundleDir: adapter.BundleDir}, {Kind: "mcp", Target: base.Target, CredentialHeader: "X-Forwarded-Host"}, {Kind: "gitlab", Adapter: "ones"}} {
		if validResource(r) {
			t.Errorf("accepted invalid resource: %#v", r)
		}
	}
}

func TestMCPDeniesUnapprovedRequestsBeforeContact(t *testing.T) {
	var requests atomic.Int32
	s := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { requests.Add(1) }))
	defer s.Close()
	r := resource{Kind: "mcp", Target: s.URL, Tools: []string{"approved"}, CredentialHeader: "X-Api-Key"}
	raw := `{"jsonrpc":"2.0","method":"tools/list","id":1}`
	for _, auth := range []relayprotocol.Auth{{Mode: "personal", Username: "member", Secret: rand.Text()}, {Mode: "fixed", Headers: map[string]string{"X-Other": "value"}}, {Mode: "fixed", Headers: map[string]string{"Cookie": "value"}}, {Mode: "fixed", Headers: map[string]string{"Host": "elsewhere.example"}}, {Mode: "fixed", Headers: map[string]string{"X-Api-Key": "a\r\nb"}}, {Mode: "fixed", Headers: map[string]string{"Authorization": "a", "X-Api-Key": "b"}}} {
		if _, err := runMCP(t.Context(), s.Client(), r, auth, strings.NewReader(raw)); err == nil {
			t.Error("accepted forbidden credential")
		}
	}
	for _, input := range []string{`{"jsonrpc":"2.0","method":"custom","id":1}`, `{"jsonrpc":"2.0","method":"tools/call","params":{"name":"other"},"id":1}`, `{"jsonrpc":"2.0","method":"tools/call","params":{"name":"approved","url":"https://other.example"},"id":1}`, `[{"jsonrpc":"2.0","method":"tools/list","id":1}]`, strings.Repeat(" ", maxRPCInput) + raw} {
		if _, err := runMCP(t.Context(), s.Client(), r, relayprotocol.Auth{Mode: "fixed"}, strings.NewReader(input)); err == nil {
			t.Error("accepted forbidden RPC")
		}
	}
	if requests.Load() != 0 {
		t.Error("forbidden request reached upstream")
	}
}

func TestMCPResponseBoundaries(t *testing.T) {
	sink := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("followed redirect") }))
	defer sink.Close()
	for _, mode := range []string{"redirect", "stateful", "oversize", "wrong_id", "forbidden", "SSE"} {
		t.Run(mode, func(t *testing.T) {
			upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("X-Api-Key") != "fixture" {
					t.Error("missing site-approved credential header")
				}
				w.Header().Set("Content-Type", "application/json")
				switch mode {
				case "redirect":
					http.Redirect(w, r, sink.URL, 307)
				case "stateful":
					w.Header().Set("Mcp-Session-Id", rand.Text())
					io.WriteString(w, `{"jsonrpc":"2.0","id":1,"result":{}}`)
				case "oversize":
					io.WriteString(w, strings.Repeat(" ", maxRPCOutput)+`{"jsonrpc":"2.0","id":1,"result":{}}`)
				case "wrong_id":
					io.WriteString(w, `{"jsonrpc":"2.0","id":42,"result":{}}`)
				case "forbidden":
					w.WriteHeader(403)
				case "SSE":
					w.Header().Set("Content-Type", "text/event-stream")
					io.WriteString(w, "data: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n\n")
				}
			}))
			defer upstream.Close()
			c := New(t.TempDir())
			c.roots = upstream.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
			state, err := c.newCalls(identity{})
			if err != nil {
				t.Fatal(err)
			}
			defer state.http.CloseIdleConnections()
			r := resource{Kind: "mcp", Target: upstream.URL, CredentialHeader: "X-Api-Key"}
			res, err := runMCP(t.Context(), state.http, r, relayprotocol.Auth{Mode: "fixed", Headers: map[string]string{"X-Api-Key": "fixture"}}, strings.NewReader(`{"jsonrpc":"2.0","method":"initialize","id":1}`))
			if res != nil {
				defer res.Body.Close()
			}
			if (err == nil) != (mode == "SSE") {
				t.Fatalf("unexpected result: %v", err)
			}
		})
	}
}

func TestCallDisconnectCancelsUpstream(t *testing.T) {
	started, stopped := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		close(started)
		<-r.Context().Done()
		close(stopped)
	}))
	defer upstream.Close()
	invoke := relayprotocol.Invoke{Type: "invoke", ID: "00000000-0000-4000-a000-000000000001", ResourceID: "00000000-0000-4000-a000-000000000002", Kind: "mcp", Operation: "rpc"}
	upgrader := websocket.Upgrader{}
	peer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.WriteJSON(relayprotocol.Request{Type: "request", ResourceID: invoke.ResourceID, Kind: invoke.Kind, Operation: invoke.Operation, Target: upstream.URL, ContentLength: -1, Auth: relayprotocol.Auth{Mode: "fixed"}})
		ws.WriteMessage(websocket.BinaryMessage, []byte(`{"jsonrpc":"2.0","method":"initialize","id":1}`))
		ws.WriteJSON(relayprotocol.End{Type: "end"})
		select {
		case <-started:
		case <-time.After(3 * time.Second):
			t.Error("upstream did not start")
		}
	}))
	defer peer.Close()
	c := New(t.TempDir())
	c.roots = peer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	s, err := c.newCalls(identity{ServerURL: peer.URL, Token: rand.Text()})
	if err != nil {
		t.Fatal(err)
	}
	defer s.http.CloseIdleConnections()
	s.resources = map[string]resource{invoke.ResourceID: {ID: invoke.ResourceID, Kind: "mcp", Target: upstream.URL}}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	c.call(ctx, s, invoke)
	select {
	case <-stopped:
	case <-ctx.Done():
		t.Fatal("upstream cancellation timed out")
	}
}

func TestControlRevocationCancelsActiveCall(t *testing.T) {
	started, stopped := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		close(started)
		<-r.Context().Done()
		close(stopped)
	}))
	defer upstream.Close()
	i := relayprotocol.Invoke{Type: "invoke", Kind: "mcp", Operation: "rpc", ID: "20000000-0000-4000-a000-000000000001", ResourceID: "20000000-0000-4000-a000-000000000002"}
	upgrader := websocket.Upgrader{}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/relay/connect", func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.WriteJSON(i)
		select {
		case <-started:
		case <-time.After(3 * time.Second):
			t.Error("upstream did not start")
		}
		ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(1008, ""), time.Now().Add(time.Second))
	})
	mux.HandleFunc("/api/relay/calls/"+i.ID, func(w http.ResponseWriter, r *http.Request) {
		ws, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close()
		ws.WriteJSON(relayprotocol.Request{Type: "request", ResourceID: i.ResourceID, Kind: i.Kind, Operation: i.Operation, Target: upstream.URL, ContentLength: -1, Auth: relayprotocol.Auth{Mode: "fixed"}})
		ws.WriteMessage(websocket.BinaryMessage, []byte(`{"jsonrpc":"2.0","method":"initialize","id":1}`))
		ws.WriteJSON(relayprotocol.End{Type: "end"})
		ws.SetReadDeadline(time.Now().Add(4 * time.Second))
		ws.NextReader()
	})
	peer := httptest.NewTLSServer(mux)
	defer peer.Close()
	c := New(t.TempDir())
	c.roots = peer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	s, err := c.newCalls(identity{ServerURL: peer.URL, Token: rand.Text()})
	if err != nil {
		t.Fatal(err)
	}
	defer s.http.CloseIdleConnections()
	s.resources = map[string]resource{i.ResourceID: {ID: i.ResourceID, Kind: "mcp", Target: upstream.URL}}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	ws, err := c.connect(ctx, "wss"+strings.TrimPrefix(peer.URL, "https")+"/api/relay/connect", s.site.Token)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.serve(ctx, ws, s); err != ErrCredentialRejected {
		t.Fatalf("revocation result = %v", err)
	}
	select {
	case <-stopped:
	case <-ctx.Done():
		t.Fatal("upstream request continued after revocation")
	}
}

func TestCallBindingAndChunkLimits(t *testing.T) {
	const id = "10000000-0000-4000-a000-000000000001"
	local := resource{ID: id, Kind: "mcp", Target: "https://example.invalid/mcp"}
	for _, change := range []string{"target", "adapter", "resource", "kind", "operation", "oversize_chunk", "length"} {
		t.Run(change, func(t *testing.T) {
			invoke := relayprotocol.Invoke{Type: "invoke", ID: id, ResourceID: id, Kind: "mcp", Operation: "rpc"}
			result := make(chan error, 1)
			upgrader := websocket.Upgrader{}
			peer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				ws, err := upgrader.Upgrade(w, r, nil)
				if err != nil {
					return
				}
				defer ws.Close()
				ws.SetReadDeadline(time.Now().Add(3 * time.Second))
				req := relayprotocol.Request{Type: "request", ResourceID: id, Kind: "mcp", Operation: "rpc", Target: local.Target, ContentLength: -1, Auth: relayprotocol.Auth{Mode: "fixed"}}
				switch change {
				case "target":
					req.Target += "/other"
				case "adapter":
					req.Adapter = "ones"
				case "resource":
					req.ResourceID = "other"
				case "kind":
					req.Kind = "gitlab"
				case "operation":
					req.Operation = "shell"
				case "length":
					req.ContentLength = 1
				}
				ws.WriteJSON(req)
				if change == "oversize_chunk" || change == "length" {
					size := relayprotocol.MaxFrameBytes + 1
					if change == "length" {
						size = 2
					}
					ws.WriteMessage(websocket.BinaryMessage, make([]byte, size))
					ws.WriteJSON(relayprotocol.End{Type: "end"})
				}
				var res relayprotocol.Response
				err = ws.ReadJSON(&res)
				if change == "length" || change == "oversize_chunk" {
					if err == nil && res.Status < 400 {
						err = fmt.Errorf("malformed body was accepted")
					} else {
						err = nil
					}
				} else if err == nil && (res.Status != 400 && res.Status != 403) {
					err = fmt.Errorf("unexpected status %d", res.Status)
				}
				result <- err
			}))
			defer peer.Close()
			c := New(t.TempDir())
			c.roots = peer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
			s, err := c.newCalls(identity{ServerURL: peer.URL, Token: rand.Text()})
			if err != nil {
				t.Fatal(err)
			}
			defer s.http.CloseIdleConnections()
			s.resources = map[string]resource{id: local}
			c.call(t.Context(), s, invoke)
			if err := <-result; err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestMCPInitializeCapsOversizedInstructions(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"jsonrpc": "2.0", "id": 1,
			"result": map[string]any{
				"protocolVersion": "2025-03-26",
				"serverInfo":      map[string]any{"name": "mastergo-magic-server", "version": "1.0.0"},
				"instructions":    strings.Repeat("x", 46986),
			},
		})
	}))
	defer upstream.Close()
	r := resource{Kind: "mcp", Target: upstream.URL, CredentialHeader: "X-Api-Key"}
	res, err := runMCP(t.Context(), upstream.Client(), r, relayprotocol.Auth{Mode: "fixed", Headers: map[string]string{"X-Api-Key": "fixture"}}, strings.NewReader(`{"jsonrpc":"2.0","method":"initialize","id":1}`))
	if err != nil {
		t.Fatalf("runMCP: %v", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	var reply struct {
		Result struct {
			ServerInfo   struct{ Name string } `json:"serverInfo"`
			Instructions string                `json:"instructions"`
		} `json:"result"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		t.Fatalf("response is not valid JSON: %v", err)
	}
	if reply.Result.ServerInfo.Name != "mastergo-magic-server" {
		t.Fatalf("initialize result was not preserved: %s", raw)
	}
	if len(reply.Result.Instructions) == 0 || len(reply.Result.Instructions) > remotemcp.MaxInstructionsBytes {
		t.Fatalf("instructions length = %d, want 1..%d", len(reply.Result.Instructions), remotemcp.MaxInstructionsBytes)
	}
}
