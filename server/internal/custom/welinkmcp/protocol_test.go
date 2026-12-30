package welinkmcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type fakeBackend struct {
	sendArgs SendArgs
	delivery string
	sendOut  map[string]any
	getOut   map[string]any
	err      error
}

func (f *fakeBackend) SendNotification(_ context.Context, args SendArgs) (map[string]any, error) {
	f.sendArgs = args
	if f.err != nil {
		return nil, f.err
	}
	return f.sendOut, nil
}

func (f *fakeBackend) GetDelivery(_ context.Context, id string) (map[string]any, error) {
	f.delivery = id
	if f.err != nil {
		return nil, f.err
	}
	return f.getOut, nil
}

func call(t *testing.T, svc *Service, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/welink/mcp", strings.NewReader(body))
	w := httptest.NewRecorder()
	svc.ServeHTTP(w, req)
	var out map[string]any
	if w.Body.Len() > 0 {
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode response %q: %v", w.Body.String(), err)
		}
	}
	return w.Code, out
}

func TestInitializeAndToolList(t *testing.T) {
	svc := New(&fakeBackend{})
	code, resp := call(t, svc, `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`)
	if code != http.StatusOK || resp["error"] != nil {
		t.Fatalf("initialize: %d %v", code, resp)
	}
	result := resp["result"].(map[string]any)
	if result["protocolVersion"] != "2025-06-18" {
		t.Fatalf("protocol version = %v", result["protocolVersion"])
	}
	code, resp = call(t, svc, `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
	if code != http.StatusOK {
		t.Fatalf("tools/list: %d", code)
	}
	tools := resp["result"].(map[string]any)["tools"].([]any)
	if len(tools) != 2 {
		t.Fatalf("tools = %d, want 2", len(tools))
	}
	names := map[string]bool{}
	for _, raw := range tools {
		names[raw.(map[string]any)["name"].(string)] = true
	}
	if !names[ToolSendNotification] || !names[ToolGetDelivery] {
		t.Fatalf("unexpected tools: %v", names)
	}
	// Notifications are acknowledged without a JSON-RPC response.
	req := httptest.NewRequest(http.MethodPost, "/api/welink/mcp", strings.NewReader(`{"jsonrpc":"2.0","method":"notifications/initialized"}`))
	w := httptest.NewRecorder()
	svc.ServeHTTP(w, req)
	if w.Code != http.StatusAccepted || w.Body.Len() != 0 {
		t.Fatalf("notification = %d %q", w.Code, w.Body.String())
	}
}

func TestSendRejectsRecipientArgument(t *testing.T) {
	backend := &fakeBackend{}
	svc := New(backend)
	_, resp := call(t, svc, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"welink_send_notification","arguments":{"title":"验收简报","content":"正文","recipient":"someone-else"}}}`)
	result := resp["result"].(map[string]any)
	if result["isError"] != true {
		t.Fatalf("recipient argument was accepted: %v", result)
	}
	structured := result["structuredContent"].(map[string]any)
	if structured["code"] != "invalid_arguments" || !strings.Contains(structured["error"].(string), "recipient") {
		t.Fatalf("unexpected error: %v", structured)
	}
}

func TestSendAndGetDelivery(t *testing.T) {
	backend := &fakeBackend{
		sendOut: map[string]any{"delivery_id": "d-1", "status": "queued", "duplicate": false},
		getOut:  map[string]any{"delivery_id": "d-1", "status": "accepted"},
	}
	svc := New(backend)
	_, resp := call(t, svc, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"welink_send_notification","arguments":{"title":" 验收简报 ","content":" 3 项变更中，2 项通过，1 项待复核 ","issue":"VTX-521","idempotency_key":"k1"}}}`)
	result := resp["result"].(map[string]any)
	if result["isError"] == true {
		t.Fatalf("send failed: %v", result)
	}
	if backend.sendArgs.Title != "验收简报" || backend.sendArgs.Issue != "VTX-521" || backend.sendArgs.IdempotencyKey != "k1" {
		t.Fatalf("args = %+v", backend.sendArgs)
	}
	_, resp = call(t, svc, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"welink_get_delivery","arguments":{"delivery_id":"d-1"}}}`)
	result = resp["result"].(map[string]any)
	if result["isError"] == true || backend.delivery != "d-1" {
		t.Fatalf("get delivery: %v delivery=%q", result, backend.delivery)
	}
}

func TestToolErrorIsReportedAsMCPError(t *testing.T) {
	svc := New(&fakeBackend{err: &ToolError{Code: "welink_not_bound", Message: "bind first"}})
	_, resp := call(t, svc, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"welink_send_notification","arguments":{"title":"t","content":"c"}}}`)
	result := resp["result"].(map[string]any)
	if result["isError"] != true {
		t.Fatalf("expected tool error: %v", result)
	}
	structured := result["structuredContent"].(map[string]any)
	if structured["code"] != "welink_not_bound" {
		t.Fatalf("code = %v", structured["code"])
	}
}

func TestBatchAndUnknownMethod(t *testing.T) {
	svc := New(&fakeBackend{})
	code, resp := call(t, svc, `{"jsonrpc":"2.0","id":1,"method":"unknown"}`)
	if code != http.StatusOK || resp["error"].(map[string]any)["code"].(float64) != -32601 {
		t.Fatalf("unknown method: %d %v", code, resp)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/welink/mcp", strings.NewReader(`[{"jsonrpc":"2.0","id":1,"method":"ping"},{"jsonrpc":"2.0","id":2,"method":"tools/list"}]`))
	w := httptest.NewRecorder()
	svc.ServeHTTP(w, req)
	var batch []map[string]any
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &batch) != nil || len(batch) != 2 {
		t.Fatalf("batch = %d %q", w.Code, w.Body.String())
	}
}
