package mcpprobe

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestListToolsHandshakesPagesAndSendsSession(t *testing.T) {
	var methods []string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			if r.Header.Get("Mcp-Session-Id") != "sess-1" || r.Header.Get("X-Api-Key") != "secret" {
				t.Error("session close without the session or configured headers")
			}
			methods = append(methods, "DELETE")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		var req struct {
			Method string         `json:"method"`
			ID     any            `json:"id"`
			Params map[string]any `json:"params"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Fatalf("decode: %v", err)
		}
		methods = append(methods, req.Method)
		if r.Header.Get("X-Api-Key") != "secret" {
			t.Errorf("%s: configured header not sent", req.Method)
		}
		if req.Method != "initialize" && r.Header.Get("Mcp-Session-Id") != "sess-1" {
			t.Errorf("%s: session header missing", req.Method)
		}
		w.Header().Set("Content-Type", "application/json")
		switch req.Method {
		case "initialize":
			w.Header().Set("Mcp-Session-Id", "sess-1")
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}}`))
		case "notifications/initialized":
			w.WriteHeader(http.StatusAccepted)
		case "tools/list":
			if req.Params["cursor"] == "p2" {
				_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":3,"result":{"tools":[{"name":"c","description":" third "}]}}`))
				return
			}
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"a","description":"first"},{"name":"b"}],"nextCursor":"p2"}}`))
		}
	}))
	defer srv.Close()

	tools, err := ListTools(context.Background(), srv.Client(), srv.URL, map[string]string{"X-Api-Key": "secret"})
	if err != nil {
		t.Fatalf("ListTools: %v", err)
	}
	if len(tools) != 3 || tools[0].Name != "a" || strings.TrimSpace(tools[0].Description) != "first" || tools[2].Name != "c" || tools[2].Description != "third" {
		t.Fatalf("tools = %+v", tools)
	}
	if len(methods) != 5 || methods[0] != "initialize" || methods[1] != "notifications/initialized" || methods[2] != "tools/list" || methods[3] != "tools/list" || methods[4] != "DELETE" {
		t.Fatalf("methods = %v", methods)
	}
}

func TestListToolsDoesNotFollowRedirects(t *testing.T) {
	var leaked atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Api-Key") != "" {
			leaked.Add(1)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}}`))
	}))
	defer other.Close()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer srv.Close()

	if _, err := ListTools(context.Background(), srv.Client(), srv.URL, map[string]string{"X-Api-Key": "secret"}); err != ErrUnreachable {
		t.Fatalf("err = %v, want ErrUnreachable", err)
	}
	if leaked.Load() != 0 {
		t.Fatal("configured headers were sent to the redirect target")
	}
}

func TestListToolsAcceptsSSEReply(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Method string }
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Method == "notifications/initialized" {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		if req.Method == "initialize" {
			_, _ = w.Write([]byte("event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2024-11-05\"}}\n\n"))
			return
		}
		_, _ = w.Write([]byte("event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"x\",\"description\":\"d\"}]}}\n\n"))
	}))
	defer srv.Close()

	tools, err := ListTools(context.Background(), srv.Client(), srv.URL, nil)
	if err != nil || len(tools) != 1 || tools[0].Name != "x" {
		t.Fatalf("tools = %+v, err = %v", tools, err)
	}
}

func TestListToolsRejectsAuthAndRPCError(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()

	if _, err := ListTools(context.Background(), srv.Client(), srv.URL, nil); err != ErrRejected {
		t.Fatalf("err = %v, want ErrRejected", err)
	}

	bad := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Method string }
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Content-Type", "application/json")
		if req.Method == "initialize" {
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}}`))
			return
		}
		if req.Method == "notifications/initialized" {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":2,"error":{"code":-32601,"message":"no"}}`))
	}))
	defer bad.Close()
	if _, err := ListTools(context.Background(), bad.Client(), bad.URL, nil); err != ErrRejected {
		t.Fatalf("err = %v, want ErrRejected", err)
	}
}

func TestListToolsStopsOnRepeatedCursor(t *testing.T) {
	calls := 0
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Method string }
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Content-Type", "application/json")
		switch req.Method {
		case "initialize":
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}}`))
		case "notifications/initialized":
			w.WriteHeader(http.StatusAccepted)
		default:
			calls++
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"a"}],"nextCursor":"same"}}`))
		}
	}))
	defer srv.Close()

	tools, err := ListTools(context.Background(), srv.Client(), srv.URL, nil)
	if err != ErrUnreachable || len(tools) != 0 || calls != 2 {
		t.Fatalf("tools = %v, calls = %d, err = %v", tools, calls, err)
	}
}

func TestParseToolPageReadsToolsAndErrors(t *testing.T) {
	tools, _, err := ParseToolPage(strings.NewReader(`{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"a","description":" first "},{"name":"b"}]}}`), "application/json")
	if err != nil || len(tools) != 2 || strings.TrimSpace(tools[0].Description) != "first" || tools[1].Name != "b" {
		t.Fatalf("tools = %+v, err = %v", tools, err)
	}
	if _, _, err := ParseToolPage(strings.NewReader(`{"jsonrpc":"2.0","id":1,"error":{"code":-32601}}`), "application/json"); err != ErrRejected {
		t.Fatalf("err = %v, want ErrRejected", err)
	}
	if _, _, err := ParseToolPage(strings.NewReader(`not json`), "application/json"); err != ErrUnreachable {
		t.Fatalf("err = %v, want ErrUnreachable", err)
	}
}

func TestCollectToolPagesCountsUniqueTools(t *testing.T) {
	tools, err := CollectToolPages(func(page int, cursor string) ([]Tool, string, error) {
		if page == 0 {
			return []Tool{{Name: "read", Description: " first "}}, "next", nil
		}
		if page != 1 || cursor != "next" {
			t.Fatal("wrong cursor")
		}
		return []Tool{{Name: "read"}, {Name: ""}, {Name: "write"}}, "", nil
	})
	if err != nil || len(tools) != 2 || tools[0].Description != "first" || tools[1].Name != "write" {
		t.Fatalf("got %v %v", tools, err)
	}
}
