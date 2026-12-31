// Package welinkmcp serves the internal WeLink notification MCP endpoint
// (VTX-564): a small Streamable HTTP JSON-RPC surface exposing exactly two
// tools, welink_send_notification and welink_get_delivery.
//
// The package is transport- and storage-agnostic: the handler authenticates
// the per-run token, revalidates the initiating member and passes a Backend
// bound to that trusted principal. Nothing here infers a recipient from model
// arguments, prompt text or an agent owner.
package welinkmcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
)

const (
	ServerName      = "welink-notification"
	ServerVersion   = "1.0.0"
	defaultProtocol = "2025-03-26"

	ToolSendNotification = "welink_send_notification"
	ToolGetDelivery      = "welink_get_delivery"

	maxRequestBodyBytes = 256 << 10
)

// Backend executes the two tools for one already-authenticated run.
type Backend interface {
	SendNotification(ctx context.Context, args SendArgs) (map[string]any, error)
	GetDelivery(ctx context.Context, deliveryID string) (map[string]any, error)
}

// ToolError is a user-facing refusal (missing binding, forbidden issue,
// rate limit, invalid reference). It is returned as an MCP tool error so the
// agent sees the reason instead of a transport failure.
type ToolError struct {
	Code    string
	Message string
}

func (e *ToolError) Error() string { return e.Message }

// Service handles Streamable HTTP MCP requests (JSON responses).
type Service struct {
	backend Backend
}

// New builds the MCP service over backend.
func New(backend Backend) *Service {
	return &Service{backend: backend}
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// ServeHTTP serves one Streamable HTTP POST. GET/DELETE are not used because
// the server keeps no session state.
func (s *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBodyBytes+1))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "failed to read request body"})
		return
	}
	if len(body) > maxRequestBodyBytes {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "request too large"})
		return
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		writeRPC(w, rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{Code: -32700, Message: "parse error"}})
		return
	}
	var reqs []rpcRequest
	if trimmed[0] == '[' {
		if err := json.Unmarshal(trimmed, &reqs); err != nil || len(reqs) == 0 {
			writeRPC(w, rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{Code: -32600, Message: "invalid request"}})
			return
		}
	} else {
		var one rpcRequest
		if err := json.Unmarshal(trimmed, &one); err != nil {
			writeRPC(w, rpcResponse{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{Code: -32700, Message: "parse error"}})
			return
		}
		reqs = []rpcRequest{one}
	}

	var out []rpcResponse
	for _, req := range reqs {
		resp, notify := s.dispatch(r.Context(), req)
		if !notify {
			out = append(out, resp)
		}
	}
	if len(out) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	if trimmed[0] == '[' {
		writeJSON(w, http.StatusOK, out)
		return
	}
	writeRPC(w, out[0])
}

func (s *Service) dispatch(ctx context.Context, req rpcRequest) (rpcResponse, bool) {
	resp := rpcResponse{JSONRPC: "2.0", ID: req.ID}
	if req.JSONRPC != "2.0" {
		resp.Error = &rpcError{Code: -32600, Message: "invalid request: jsonrpc must be 2.0"}
		return resp, len(req.ID) == 0
	}
	if strings.HasPrefix(req.Method, "notifications/") {
		return resp, true
	}
	switch req.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &params)
		resp.Result = map[string]any{
			"protocolVersion": negotiateProtocolVersion(params.ProtocolVersion),
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]string{"name": ServerName, "version": ServerVersion},
			"instructions":    "Use welink_send_notification to send a short briefing to the initiating member's own WeLink notification center, and welink_get_delivery to check its delivery state. The recipient is always the initiating member; do not pass a recipient.",
		}
	case "ping":
		resp.Result = map[string]any{}
	case "tools/list":
		resp.Result = map[string]any{"tools": ToolList()}
	case "tools/call":
		resp.Result = s.callTool(ctx, req.Params)
	default:
		resp.Error = &rpcError{Code: -32601, Message: fmt.Sprintf("method not found: %s", req.Method)}
	}
	return resp, len(req.ID) == 0
}

func negotiateProtocolVersion(requested string) string {
	switch strings.TrimSpace(requested) {
	case "2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25":
		return strings.TrimSpace(requested)
	default:
		return defaultProtocol
	}
}

func (s *Service) callTool(ctx context.Context, rawParams json.RawMessage) map[string]any {
	var params struct {
		Name      string          `json:"name"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if err := json.Unmarshal(rawParams, &params); err != nil || strings.TrimSpace(params.Name) == "" {
		return toolError("invalid_params", "invalid params: tool name is required")
	}
	switch params.Name {
	case ToolSendNotification:
		args, err := ParseSendArgs(params.Arguments)
		if err != nil {
			return toolError("invalid_arguments", err.Error())
		}
		result, err := s.backend.SendNotification(ctx, args)
		if err != nil {
			return backendError(err)
		}
		return toolResult(result)
	case ToolGetDelivery:
		args, err := ParseGetDeliveryArgs(params.Arguments)
		if err != nil {
			return toolError("invalid_arguments", err.Error())
		}
		result, err := s.backend.GetDelivery(ctx, args.DeliveryID)
		if err != nil {
			return backendError(err)
		}
		return toolResult(result)
	default:
		return toolError("unknown_tool", fmt.Sprintf("unknown tool: %s", params.Name))
	}
}

func backendError(err error) map[string]any {
	var toolErr *ToolError
	if errors.As(err, &toolErr) {
		code := strings.TrimSpace(toolErr.Code)
		if code == "" {
			code = "rejected"
		}
		return toolError(code, toolErr.Message)
	}
	slog.Warn("weLink MCP tool failed", "error", err)
	return toolError("internal_error", "the WeLink notification service could not complete this request")
}

// SendArgs is the accepted argument set for welink_send_notification. There is
// deliberately no recipient field: the recipient is the initiating member.
type SendArgs struct {
	Title          string `json:"title"`
	Content        string `json:"content"`
	Issue          string `json:"issue,omitempty"`
	IdempotencyKey string `json:"idempotency_key,omitempty"`
}

// GetDeliveryArgs is the accepted argument set for welink_get_delivery.
type GetDeliveryArgs struct {
	DeliveryID string `json:"delivery_id"`
}

// ParseSendArgs strictly decodes the send arguments. Unknown fields are
// rejected so a caller-supplied recipient cannot be silently ignored.
func ParseSendArgs(raw json.RawMessage) (SendArgs, error) {
	var args SendArgs
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return args, errors.New("title and content are required")
	}
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&args); err != nil {
		msg := err.Error()
		if strings.Contains(msg, "unknown field") {
			msg += `; allowed arguments: title, content, issue, idempotency_key. The recipient is always the initiating member.`
		}
		return args, errors.New(msg)
	}
	args.Title = strings.TrimSpace(args.Title)
	args.Content = strings.TrimSpace(args.Content)
	args.Issue = strings.TrimSpace(args.Issue)
	args.IdempotencyKey = strings.TrimSpace(args.IdempotencyKey)
	if args.Title == "" {
		return args, errors.New("title is required")
	}
	if args.Content == "" {
		return args, errors.New("content is required")
	}
	if len(args.IdempotencyKey) > 128 {
		return args, errors.New("idempotency_key must be at most 128 characters")
	}
	if len(args.Issue) > 128 {
		return args, errors.New("issue must be at most 128 characters")
	}
	return args, nil
}

// ParseGetDeliveryArgs strictly decodes the delivery query arguments.
func ParseGetDeliveryArgs(raw json.RawMessage) (GetDeliveryArgs, error) {
	var args GetDeliveryArgs
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return args, errors.New("delivery_id is required")
	}
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&args); err != nil {
		return args, errors.New(err.Error() + "; allowed arguments: delivery_id")
	}
	args.DeliveryID = strings.TrimSpace(args.DeliveryID)
	if args.DeliveryID == "" {
		return args, errors.New("delivery_id is required")
	}
	return args, nil
}

// ToolList returns the two tool definitions exposed by the server.
func ToolList() []map[string]any {
	return []map[string]any{
		{
			"name": ToolSendNotification,
			"description": "Send a WeLink notification-center card to the initiating member's own WeLink account. " +
				"The recipient is derived from the trusted run; there is no recipient parameter. " +
				"Returns a delivery_id to check with welink_get_delivery. " +
				"Repeated calls with the same idempotency_key, or identical content in the same run, reuse the same delivery.",
			"inputSchema": map[string]any{
				"type":                 "object",
				"additionalProperties": false,
				"properties": map[string]any{
					"title": map[string]any{
						"type":        "string",
						"description": "Card title (trimmed to the WeLink limit of 128 bytes).",
					},
					"content": map[string]any{
						"type":        "string",
						"description": "Card body (trimmed to the WeLink limit of 512 bytes).",
					},
					"issue": map[string]any{
						"type":        "string",
						"description": "Optional issue UUID or identifier (for example VTX-521) in this workspace. The server checks the initiating member can see it and builds the link.",
					},
					"idempotency_key": map[string]any{
						"type":        "string",
						"description": "Optional key (max 128 characters) making retries idempotent.",
					},
				},
				"required": []string{"title", "content"},
			},
			"annotations": map[string]any{
				"readOnlyHint":    false,
				"destructiveHint": false,
				"idempotentHint":  true,
				"openWorldHint":   true,
			},
		},
		{
			"name": ToolGetDelivery,
			"description": "Check the current state of a WeLink notification sent by this run's initiating member. " +
				"States: queued or retrying (waiting for delivery), accepted (WeLink has received the notification; whether the user has read it cannot be determined), simulated (mock upstream recorded it locally and nothing was sent to WeLink), failed, expired.",
			"inputSchema": map[string]any{
				"type":                 "object",
				"additionalProperties": false,
				"properties": map[string]any{
					"delivery_id": map[string]any{
						"type":        "string",
						"description": "The delivery_id returned by welink_send_notification.",
					},
				},
				"required": []string{"delivery_id"},
			},
			"annotations": map[string]any{
				"readOnlyHint":    true,
				"destructiveHint": false,
				"idempotentHint":  true,
				"openWorldHint":   false,
			},
		},
	}
}

func toolResult(structured map[string]any) map[string]any {
	text, err := json.Marshal(structured)
	if err != nil {
		text = []byte(`{}`)
	}
	return map[string]any{
		"content":           []map[string]any{{"type": "text", "text": string(text)}},
		"structuredContent": structured,
	}
}

func toolError(code, message string) map[string]any {
	payload := map[string]any{"code": code, "error": message}
	text, _ := json.Marshal(payload)
	return map[string]any{
		"content":           []map[string]any{{"type": "text", "text": string(text)}},
		"structuredContent": payload,
		"isError":           true,
	}
}

func writeRPC(w http.ResponseWriter, resp rpcResponse) {
	writeJSON(w, http.StatusOK, resp)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
