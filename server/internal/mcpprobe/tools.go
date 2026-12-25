package mcpprobe

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

// Tool is the non-secret part of one entry from an MCP server's tools/list.
// Input schemas and annotations are deliberately dropped: the settings page
// lists names and descriptions only.
type Tool struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

// maxToolPages bounds tools/list pagination against a server that never stops
// returning a nextCursor.
const maxToolPages = 20

// maxTools bounds the whole listing so one server cannot make the settings
// page hold an unbounded payload.
const maxTools = 2000

// maxToolsBody bounds each JSON-RPC reply read while listing.
const maxToolsBody = 2 << 20

// ErrNoSessionSupport means a legacy SSE endpoint cannot be queried for its
// tools in one request.
var ErrNoSessionSupport = errors.New("this transport does not expose a tool listing")

type rpcReply struct {
	Result json.RawMessage `json:"result"`
	Error  json.RawMessage `json:"error"`
}

func decodeReply(body io.Reader, contentType string) (rpcReply, error) {
	raw, err := io.ReadAll(body)
	if err != nil {
		return rpcReply{}, ErrUnreachable
	}
	if strings.Contains(strings.ToLower(contentType), "text/event-stream") {
		raw = FirstData(raw)
	}
	var reply rpcReply
	if json.Unmarshal(raw, &reply) != nil {
		return rpcReply{}, ErrUnreachable
	}
	if len(reply.Error) > 0 && string(bytes.TrimSpace(reply.Error)) != "null" {
		return rpcReply{}, ErrRejected
	}
	if len(reply.Result) == 0 {
		return rpcReply{}, ErrUnreachable
	}
	return reply, nil
}

func postRPC(ctx context.Context, client *http.Client, url string, headers map[string]string, session string, payload any) (*http.Response, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, ErrRejected
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, ErrRejected
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if session != "" {
		req.Header.Set("Mcp-Session-Id", session)
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, ErrUnreachable
	}
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		res.Body.Close()
		return nil, ErrRejected
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		res.Body.Close()
		return nil, ErrUnreachable
	}
	return res, nil
}

// noRedirects copies client (nil means http.DefaultClient) so that no
// request is ever redirected: the configured headers carry the server's
// secrets, and Go forwards custom headers to any redirect target, including
// another host or a plain-HTTP URL. A 3xx answer then fails like any other
// non-2xx status.
func noRedirects(client *http.Client) *http.Client {
	if client == nil {
		client = http.DefaultClient
	}
	copied := *client
	copied.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &copied
}

// closeSession ends the server-side session ListTools opened, so repeated
// listings do not leave sessions behind. Failures are ignored: the server
// may not support explicit termination.
func closeSession(ctx context.Context, client *http.Client, url string, headers map[string]string, session string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, url, nil)
	if err != nil {
		return
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	req.Header.Set("Mcp-Session-Id", session)
	res, err := client.Do(req)
	if err != nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 1<<16))
	res.Body.Close()
}

// ListTools runs an initialize handshake and then pages through tools/list on
// a streamable-HTTP MCP endpoint, then closes the session. Redirects are never
// followed. A legacy SSE endpoint has no single-request listing and yields
// ErrNoSessionSupport.
func ListTools(ctx context.Context, client *http.Client, url string, headers map[string]string) ([]Tool, error) {
	client = noRedirects(client)
	res, err := postRPC(ctx, client, url, headers, "", json.RawMessage(Request))
	if err != nil {
		return nil, err
	}
	session := res.Header.Get("Mcp-Session-Id")
	if session != "" {
		defer closeSession(ctx, client, url, headers, session)
	}
	_, err = decodeReply(io.LimitReader(res.Body, maxToolsBody), res.Header.Get("Content-Type"))
	res.Body.Close()
	if err != nil {
		return nil, err
	}

	// notifications/initialized has no id and may answer 202 with no body.
	note, err := postRPC(ctx, client, url, headers, session, map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"})
	if err != nil {
		return nil, err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(note.Body, 1<<16))
	note.Body.Close()

	return CollectToolPages(func(page int, cursor string) ([]Tool, string, error) {
		params := map[string]any{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		res, err := postRPC(ctx, client, url, headers, session, map[string]any{"jsonrpc": "2.0", "id": 2 + page, "method": "tools/list", "params": params})
		if err != nil {
			return nil, "", err
		}
		defer res.Body.Close()
		return ParseToolPage(res.Body, res.Header.Get("Content-Type"))
	})
}

// CollectToolPages counts unique callable names. Never present a partial or
// cyclic listing as a successful count.
func CollectToolPages(fetch func(int, string) ([]Tool, string, error)) ([]Tool, error) {
	tools := make([]Tool, 0)
	cursor := ""
	seenCursors, seenNames := map[string]bool{}, map[string]bool{}
	for page := 0; page < maxToolPages; page++ {
		items, next, err := fetch(page, cursor)
		if err != nil {
			return nil, err
		}
		for _, tool := range items {
			if strings.TrimSpace(tool.Name) == "" || seenNames[tool.Name] {
				continue
			}
			if len(tools) >= maxTools {
				return nil, ErrUnreachable
			}
			seenNames[tool.Name] = true
			tools = append(tools, Tool{Name: tool.Name, Description: strings.TrimSpace(tool.Description)})
		}
		if next == "" {
			return tools, nil
		}
		if seenCursors[next] || len(next) > maxToolsBody {
			return nil, ErrUnreachable
		}
		seenCursors[next] = true
		cursor = next
	}
	return nil, ErrUnreachable
}

// ParseToolPage reads one bounded tools/list reply, including SSE framing.
func ParseToolPage(body io.Reader, contentType string) ([]Tool, string, error) {
	reply, err := decodeReply(io.LimitReader(body, maxToolsBody), contentType)
	if err != nil {
		return nil, "", err
	}
	var listing struct {
		Tools      []Tool `json:"tools"`
		NextCursor string `json:"nextCursor"`
	}
	if json.Unmarshal(reply.Result, &listing) != nil || listing.Tools == nil {
		return nil, "", ErrUnreachable
	}
	return listing.Tools, listing.NextCursor, nil
}
