package handler

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/daemonws"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const poissonMCPPath = "/api/poisson/mcp"

//go:embed poisson_query_tools.json
var poissonToolList json.RawMessage

type poissonAccountReader func(context.Context, string) (string, string, error)

type poissonQueryGateway struct {
	mcpURL, syncAgent, runtimeID string
	signingKey                   []byte
	getAccount                   poissonAccountReader
	dispatch                     func(context.Context, string, []byte) ([]byte, error)
}

func (g *poissonQueryGateway) syncEnabled(run poissonRun) bool {
	return g.dispatch != nil && run.Runtime == g.runtimeID && g.syncAgent != "" && run.Agent == g.syncAgent
}

func (h *Handler) PoissonQueryHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	status := http.StatusOK
	if h.poissonQuery == nil {
		status = http.StatusServiceUnavailable
	}
	writeJSON(w, status, map[string]bool{"configured": h.poissonQuery != nil})
}

type poissonRun struct {
	Task      string `json:"task"`
	User      string `json:"user"`
	Workspace string `json:"workspace"`
	Agent     string `json:"agent"`
	Chat      string `json:"chat"`
	Runtime   string `json:"runtime"`
	Dispatch  int64  `json:"dispatch"`
	// A secondary origin is authorized by the stored registration of the pinned host.
	Egress       string `json:"egress,omitempty"`
	RuntimeOwner string `json:"runtime_owner,omitempty"`
	Daemon       string `json:"daemon,omitempty"`
}

type poissonClaims struct {
	Run poissonRun `json:"run"`
	jwt.RegisteredClaims
}

// Use the writer for a fresh view on every RPC. Check the authenticated
// sender stamp and the task-owned input row together. Channel sessions may
// still have a binding after retirement and a separate delivery snapshot.
func (h *Handler) poissonRun(ctx context.Context, taskID string) (poissonRun, bool) {
	var run poissonRun
	err := h.DB.QueryRow(ctx, `SELECT t.id, t.originator_user_id, a.workspace_id, a.id, s.id, t.runtime_id,
		(extract(epoch from t.dispatched_at)*1000000)::bigint
		FROM agent_task_queue t JOIN chat_session s ON s.id=t.chat_session_id
		JOIN agent a ON a.id=t.agent_id AND a.id=s.agent_id AND a.workspace_id=s.workspace_id AND a.runtime_id=t.runtime_id
		WHERE t.id=$1 AND t.status IN ('dispatched','running') AND t.dispatched_at IS NOT NULL
		AND a.archived_at IS NULL AND s.status='active' AND s.creator_id=t.originator_user_id
		AND t.originator_user_id=t.initiator_user_id AND t.chat_input_task_id=t.id
		AND t.context->>'chat_input_actor_type'='member' AND t.trigger_evidence_kind='chat' AND t.trigger_evidence_ref_id=s.id
		AND t.issue_id IS NULL AND t.doc_id IS NULL AND t.trigger_comment_id IS NULL AND t.autopilot_run_id IS NULL
		AND t.rule_version_id IS NULL AND t.squad_id IS NULL AND t.escalation_for_task_id IS NULL AND t.parent_task_id IS NULL
		AND t.delegated_from_task_id IS NULL AND t.rerun_of_task_id IS NULL AND t.retry_of_task_id IS NULL
		AND t.channel_context_revision IS NULL AND t.context->>'private_query_sender'=s.creator_id::text
		AND EXISTS (SELECT 1 FROM chat_message m WHERE m.task_id=t.id AND m.chat_session_id=s.id AND m.role='user' AND m.message_kind='message' AND NOT m.channel_ingested AND m.wakeup_id IS NULL)
		AND NOT EXISTS (SELECT 1 FROM channel_chat_session_binding b WHERE b.chat_session_id=s.id)
		AND NOT EXISTS (SELECT 1 FROM channel_task_delivery d WHERE d.task_id=t.id)`, taskID).Scan(&run.Task, &run.User, &run.Workspace, &run.Agent, &run.Chat, &run.Runtime, &run.Dispatch)
	if err != nil || auth.CheckAccountAccess(ctx, run.User, "") != nil || !h.CanActFor(ctx, parseUUID(run.Workspace), parseUUID(run.Agent), parseUUID(run.User)) {
		return poissonRun{}, false
	}
	if run.Runtime != h.poissonQuery.runtimeID {
		err := h.DB.QueryRow(ctx, `SELECT pin.id, pin.owner_id, pin.daemon_id
			FROM agent_runtime pin JOIN agent_runtime origin ON origin.daemon_id=pin.daemon_id AND origin.owner_id=pin.owner_id
			JOIN member mp ON mp.workspace_id=pin.workspace_id AND mp.user_id=pin.owner_id
			JOIN member mo ON mo.workspace_id=origin.workspace_id AND mo.user_id=origin.owner_id
			WHERE pin.id=$1 AND origin.id=$2 AND origin.workspace_id=$3 AND btrim(pin.daemon_id)<>''`,
			h.poissonQuery.runtimeID, run.Runtime, run.Workspace).Scan(&run.Egress, &run.RuntimeOwner, &run.Daemon)
		if err != nil {
			return poissonRun{}, false
		}
	}
	return run, true
}

func (h *Handler) addPoissonQueryForClaim(ctx context.Context, task db.AgentTaskQueue, base json.RawMessage, socket daemonws.ClientIdentity) json.RawMessage {
	if h.poissonQuery == nil || !task.ChatSessionID.Valid {
		return base
	}
	run, ok := h.poissonRun(ctx, uuidToString(task.ID))
	if !ok || run.Dispatch != task.DispatchedAt.Time.UnixMicro() || run.Runtime != uuidToString(task.RuntimeID) {
		return base
	}
	if !slices.Contains(socket.RuntimeIDs, h.poissonQuery.runtimeID) || !slices.Contains(socket.RuntimeIDs, run.Runtime) {
		return base
	}
	if socket.Subscribed != nil && (!socket.Subscribed(h.poissonQuery.runtimeID) || !socket.Subscribed(run.Runtime)) {
		return base
	}
	if run.Runtime != h.poissonQuery.runtimeID && (socket.Subscribed == nil || run.RuntimeOwner != socket.UserID) {
		return base
	}
	claims := poissonClaims{Run: run, RegisteredClaims: jwt.RegisteredClaims{Issuer: "multica-poisson-query", ExpiresAt: jwt.NewNumericDate(time.Now().Add(12 * time.Hour))}}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(h.poissonQuery.signingKey)
	if err != nil {
		return base
	}
	overlay, _ := json.Marshal(map[string]any{"mcpServers": map[string]any{"poisson-services": map[string]any{"type": "http", "url": h.poissonQuery.mcpURL, "headers": map[string]string{"Authorization": "Bearer " + token}}}})
	merged, err := mergeMCPOverlay(base, overlay)
	if err != nil {
		return base
	}
	return merged
}

func (h *Handler) PoissonQueryMCP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	g := h.poissonQuery
	if g == nil || !h.PoissonRequestHTTPS(r) {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	bearer, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	var claims poissonClaims
	if !ok || len(bearer) > 2048 {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	_, err := jwt.ParseWithClaims(bearer, &claims, func(*jwt.Token) (any, error) { return g.signingKey, nil }, jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired(), jwt.WithIssuer("multica-poisson-query"))
	if err != nil {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	run, ok := h.poissonRun(r.Context(), claims.Run.Task)
	if !ok || run != claims.Run {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	var rpc struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params"`
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 32<<10))
	if err != nil || json.Unmarshal(raw, &rpc) != nil || rpc.JSONRPC != "2.0" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if len(rpc.ID) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	response := map[string]any{"jsonrpc": "2.0", "id": rpc.ID}
	switch rpc.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(rpc.Params, &params)
		version := "2025-03-26"
		switch params.ProtocolVersion {
		case "2025-11-25", "2025-06-18", "2024-11-05":
			version = params.ProtocolVersion
		}
		response["result"] = map[string]any{"protocolVersion": version, "capabilities": map[string]any{"tools": struct{}{}}, "serverInfo": map[string]string{"name": "poisson-services", "version": "1"}}
	case "ping":
		response["result"] = struct{}{}
	case "tools/list":
		if g.syncEnabled(run) {
			response["result"] = map[string]any{"tools": gitlabSyncTools()}
		} else {
			response["result"] = map[string]any{"tools": poissonToolList}
		}
	case "tools/call":
		var params struct {
			Name      string                     `json:"name"`
			Arguments map[string]json.RawMessage `json:"arguments"`
			Meta      json.RawMessage            `json:"_meta"`
		}
		// MCP permits protocol metadata outside arguments.
		decoder := json.NewDecoder(bytes.NewReader(rpc.Params))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&params) != nil || (!poissonArgumentsAllowed(params.Name, params.Arguments) && !h.allowSync(r.Context(), run, params.Name, params.Arguments)) {
			response["error"] = map[string]any{"code": -32602, "message": "Unknown tool or invalid arguments"}
			break
		}
		if params.Arguments == nil {
			params.Arguments = map[string]json.RawMessage{}
		}
		text, success := g.call(r.Context(), run, params.Name, params.Arguments)
		response["result"] = map[string]any{"isError": !success, "content": []map[string]string{{"type": "text", "text": text}}}
	default:
		response["error"] = map[string]any{"code": -32601, "message": "Method not found"}
	}
	writeJSON(w, http.StatusOK, response)
}

var poissonFields = map[string][]string{
	"ones_search_tasks":          {"query", "team", "mine"},
	"confluence_search_pages":    {"query"},
	"confluence_get_page":        {"page_id"},
	"sonarqube_search_projects":  {"query"},
	"sonarqube_get_quality_gate": {"project_key"},
}

var poissonIDs = map[string]*regexp.Regexp{
	"page_id":     regexp.MustCompile(`^[0-9]{1,20}$`),
	"team":        regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`),
	"project_key": regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,400}$`),
}

var onesArgID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
var wikiRevision = regexp.MustCompile(`^[a-f0-9]{64}$`)

var wikiSpec = map[string]struct {
	required []string
	fields   []string
}{
	"wiki_tool_info":        {},
	"wiki_list_spaces":      {fields: []string{"team"}},
	"wiki_read_page":        {required: []string{"page_id"}, fields: []string{"page_id", "team", "include_content"}},
	"wiki_preview_edit":     {required: []string{"page_id", "operations"}, fields: []string{"page_id", "team", "operations", "title", "base_revision"}},
	"wiki_edit_page":        {required: []string{"page_id", "request_id", "base_revision"}, fields: []string{"page_id", "team", "request_id", "base_revision", "operations", "title"}},
	"wiki_operation_status": {required: []string{"request_id"}, fields: []string{"request_id"}},
	"wiki_create_page":      {required: []string{"title"}, fields: []string{"team", "space_id", "parent_page_id", "title", "markdown", "request_id"}},
}

func wikiArgumentsAllowed(name string, args map[string]json.RawMessage) bool {
	spec, ok := wikiSpec[name]
	if !ok {
		return false
	}
	for _, key := range spec.required {
		if args[key] == nil {
			return false
		}
	}
	for key := range args {
		if !slices.Contains(spec.fields, key) {
			return false
		}
	}
	if name == "wiki_edit_page" && args["title"] == nil && args["operations"] == nil {
		return false
	}
	if name == "wiki_create_page" && args["space_id"] == nil && args["parent_page_id"] == nil {
		return false
	}
	for key, value := range args {
		switch key {
		case "include_content":
			if string(value) != "true" && string(value) != "false" {
				return false
			}
		case "operations":
			if !wikiOperationsAllowed(value) {
				return false
			}
		case "base_revision":
			if !wikiTextAllowed(value, 64, false) || !wikiRevision.MatchString(unquote(value)) {
				return false
			}
		case "title":
			if !wikiTextAllowed(value, 120, false) {
				return false
			}
		case "markdown":
			if !wikiTextAllowed(value, 4000, true) {
				return false
			}
		default:
			if !wikiTextAllowed(value, 128, false) || !onesArgID.MatchString(unquote(value)) {
				return false
			}
		}
	}
	return true
}

func unquote(value json.RawMessage) string {
	var text string
	if json.Unmarshal(value, &text) != nil {
		return ""
	}
	return text
}

func wikiTextAllowed(value json.RawMessage, limit int, newlines bool) bool {
	text := unquote(value)
	if text == "" || utf8.RuneCountInString(text) > limit || strings.Contains(text, "//") || len(value) == 0 || value[0] != '"' {
		return false
	}
	for _, char := range text {
		if (char == '\n' || char == '\t') && newlines {
			continue
		}
		if char < 32 || char == 127 {
			return false
		}
	}
	return true
}

func wikiOperationsAllowed(value json.RawMessage) bool {
	var operations []map[string]json.RawMessage
	if json.Unmarshal(value, &operations) != nil || len(operations) == 0 || len(operations) > 8 {
		return false
	}
	for _, item := range operations {
		if len(item) == 0 {
			return false
		}
		for key := range item {
			if !slices.Contains([]string{"block_id", "old", "new", "markdown", "before", "after"}, key) {
				return false
			}
		}
		_, old := item["old"]
		_, newText := item["new"]
		_, markdown := item["markdown"]
		_, block := item["block_id"]
		switch {
		case old || newText:
			if !old || !newText || !block || len(item) > 3 {
				return false
			}
		case block && markdown:
			if len(item) != 2 {
				return false
			}
		case markdown:
			if _, before := item["before"]; before {
				if _, after := item["after"]; after {
					return false
				}
			}
		default:
			return false
		}
		for key, raw := range item {
			if key == "block_id" || key == "before" || key == "after" {
				if !wikiTextAllowed(raw, 128, false) || !onesArgID.MatchString(unquote(raw)) {
					return false
				}
				continue
			}
			if !wikiTextAllowed(raw, 2000, true) {
				return false
			}
		}
	}
	return true
}

// Match the runtime helper's public tool schema before reading the user's password.
func poissonArgumentsAllowed(name string, args map[string]json.RawMessage) bool {
	if strings.HasPrefix(name, "wiki_") {
		return wikiArgumentsAllowed(name, args)
	}
	fields, ok := poissonFields[name]
	if !ok || (name == "confluence_get_page" && args["page_id"] == nil) || (name == "sonarqube_get_quality_gate" && args["project_key"] == nil) {
		return false
	}
	for key, value := range args {
		if !slices.Contains(fields, key) {
			return false
		}
		if key == "mine" {
			if string(value) != "true" && string(value) != "false" {
				return false
			}
			continue
		}
		var text string
		if len(value) == 0 || value[0] != '"' || json.Unmarshal(value, &text) != nil {
			return false
		}
		if key == "query" {
			if utf8.RuneCountInString(text) > 256 || strings.Contains(text, "//") || strings.IndexFunc(text, unicode.IsControl) >= 0 {
				return false
			}
		} else if !poissonIDs[key].MatchString(text) {
			return false
		}
	}
	return true
}

func (g *poissonQueryGateway) call(ctx context.Context, run poissonRun, name string, args map[string]json.RawMessage) (string, bool) {
	if g.dispatch == nil || (run.Runtime != g.runtimeID && (run.Egress != g.runtimeID || run.RuntimeOwner == "" || run.Daemon == "")) || ((name == syncPreview || name == syncPublish) && !g.syncEnabled(run)) {
		return "Private runtime unavailable.", false
	}
	username, password, err := g.getAccount(ctx, run.User)
	if err != nil || username == "" || password == "" {
		return "Personal account unavailable. Check your Poisson account in personal settings.", false
	}
	body := map[string]any{"name": name, "arguments": args, "username": username, "password": password}
	if name == syncPreview || name == syncPublish {
		body["scope"] = syncScope(run)
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return "Invalid query arguments.", false
	}
	result, err := g.dispatch(ctx, g.runtimeID, payload)
	if err != nil {
		return "Private runtime operation failed. Check your account and service access.", false
	}
	return poissonResult(result)
}

func poissonResult(result []byte) (string, bool) {
	result = bytes.TrimSpace(result)
	if len(result) > 2<<20 || len(result) == 0 || result[0] != '{' || !json.Valid(result) {
		return "Invalid response from query service.", false
	}
	return string(result), true
}
