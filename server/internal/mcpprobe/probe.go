// Package mcpprobe runs one MCP initialize handshake against a configured
// server so the settings page can tell an admin whether the entry works.
package mcpprobe

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

// ErrUnreachable means the server did not answer at all, or answered with
// something that is not a JSON-RPC reply.
var ErrUnreachable = errors.New("mcp server did not answer")

// ErrRejected means the server answered, but refused the handshake.
var ErrRejected = errors.New("mcp server rejected the handshake")

// Request is a minimal initialize call. The id is fixed because only the reply
// shape matters here.
const Request = `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"multica-settings","version":"1"}}}`

// Handshake POSTs an initialize request and returns the negotiated protocol
// version. A streamable-HTTP server may answer with an SSE frame; both are
// accepted.
func Handshake(ctx context.Context, url string, headers map[string]string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, strings.NewReader(Request))
	if err != nil {
		return "", ErrRejected
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", ErrUnreachable
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return "", ErrRejected
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", ErrUnreachable
	}
	return ParseResult(io.LimitReader(res.Body, 1<<20), res.Header.Get("Content-Type"))
}

// OpenStream checks that a legacy SSE endpoint opens its event stream. That
// endpoint carries its handshake over the same stream, so reaching it with a
// 2xx is the whole test.
func OpenStream(ctx context.Context, url string, headers map[string]string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return ErrRejected
	}
	req.Header.Set("Accept", "text/event-stream")
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return ErrUnreachable
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return ErrRejected
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return ErrUnreachable
	}
	return nil
}

// ParseResult reads a JSON-RPC initialize reply, tolerating SSE framing.
func ParseResult(body io.Reader, contentType string) (string, error) {
	raw, err := io.ReadAll(body)
	if err != nil {
		return "", ErrUnreachable
	}
	if strings.Contains(strings.ToLower(contentType), "text/event-stream") {
		raw = FirstData(raw)
	}
	var reply struct {
		Result struct {
			ProtocolVersion string `json:"protocolVersion"`
		} `json:"result"`
		Error json.RawMessage `json:"error"`
	}
	if json.Unmarshal(raw, &reply) != nil {
		return "", ErrUnreachable
	}
	if len(reply.Error) > 0 && string(reply.Error) != "null" {
		return "", ErrRejected
	}
	return reply.Result.ProtocolVersion, nil
}

// FirstData returns the payload of the first SSE `data:` line.
func FirstData(raw []byte) []byte {
	for _, line := range strings.Split(string(raw), "\n") {
		if data, ok := strings.CutPrefix(strings.TrimRight(line, "\r"), "data:"); ok {
			return []byte(strings.TrimSpace(data))
		}
	}
	return raw
}
