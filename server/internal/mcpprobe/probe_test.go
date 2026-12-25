package mcpprobe

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandshakeAcceptsJSONReply(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" {
			t.Errorf("unexpected request %s %s", r.Method, r.Header.Get("Content-Type"))
		}
		if r.Header.Get("X-Api-Key") != "secret" {
			t.Errorf("configured header not sent")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{}}}`))
	}))
	defer srv.Close()
	// The server certificate is self-signed; the handler validates https URLs
	// before calling in, so this test exercises only the exchange.
	previous := http.DefaultClient
	http.DefaultClient = srv.Client()
	defer func() { http.DefaultClient = previous }()

	version, err := Handshake(context.Background(), srv.URL, map[string]string{"X-Api-Key": "secret"})
	if err != nil {
		t.Fatalf("Handshake: %v", err)
	}
	if version != "2025-06-18" {
		t.Fatalf("protocol version = %q", version)
	}
}

func TestHandshakeAcceptsSSEFrame(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2024-11-05\"}}\n\n"))
	}))
	defer srv.Close()
	previous := http.DefaultClient
	http.DefaultClient = srv.Client()
	defer func() { http.DefaultClient = previous }()

	version, err := Handshake(context.Background(), srv.URL, nil)
	if err != nil {
		t.Fatalf("Handshake: %v", err)
	}
	if version != "2024-11-05" {
		t.Fatalf("protocol version = %q", version)
	}
}

func TestHandshakeRejectsAuthFailure(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	previous := http.DefaultClient
	http.DefaultClient = srv.Client()
	defer func() { http.DefaultClient = previous }()

	if _, err := Handshake(context.Background(), srv.URL, nil); err != ErrRejected {
		t.Fatalf("err = %v, want ErrRejected", err)
	}
}

func TestHandshakeReportsUnreachableServerError(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()
	previous := http.DefaultClient
	http.DefaultClient = srv.Client()
	defer func() { http.DefaultClient = previous }()

	if _, err := Handshake(context.Background(), srv.URL, nil); err != ErrUnreachable {
		t.Fatalf("err = %v, want ErrUnreachable", err)
	}
}

func TestParseResultDistinguishesErrorReply(t *testing.T) {
	if _, err := ParseResult(strings.NewReader(`{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"no"}}`), "application/json"); err != ErrRejected {
		t.Fatalf("err = %v, want ErrRejected", err)
	}
	if _, err := ParseResult(strings.NewReader("not json"), "application/json"); err != ErrUnreachable {
		t.Fatalf("err = %v, want ErrUnreachable", err)
	}
	version, err := ParseResult(strings.NewReader(`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}`), "application/json")
	if err != nil || version != "2025-03-26" {
		t.Fatalf("version = %q, err = %v", version, err)
	}
}

func TestOpenStreamChecksTheEndpoint(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Accept") != "text/event-stream" {
			t.Errorf("unexpected request %s %s", r.Method, r.Header.Get("Accept"))
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	previous := http.DefaultClient
	http.DefaultClient = srv.Client()
	defer func() { http.DefaultClient = previous }()

	if err := OpenStream(context.Background(), srv.URL, nil); err != nil {
		t.Fatalf("OpenStream: %v", err)
	}
}
