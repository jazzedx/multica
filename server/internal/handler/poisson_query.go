package handler

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const poissonMCPPath = "/api/poisson/mcp"

//go:embed poisson_query_tools.json
var poissonToolList json.RawMessage

type poissonAccountReader func(context.Context, string) (string, string, error)

type poissonQueryGateway struct {
	mcpURL, brokerURL, serviceToken, syncAgent string
	signingKey                                 []byte
	client                                     *http.Client
	getAccount                                 poissonAccountReader
	runtimeID                                  string
	dispatch                                   func(context.Context, string, []byte) ([]byte, error)
}

// ConfigurePoissonQuery runs at startup. The public API origin and the private
// broker destination are operator-controlled and never read from a request.
func (h *Handler) ConfigurePoissonQuery(publicURL, endpoint, token string, get poissonAccountReader) error {
	h.poissonQuery = nil
	if endpoint == "" && token == "" {
		return nil
	}
	parse := func(raw string) (*url.URL, bool) {
		u, err := url.Parse(raw)
		return u, err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && !u.ForceQuery && u.RawQuery == "" && u.Fragment == "" && u.RawPath == ""
	}
	origin, ok := parse(publicURL)
	if !ok || (origin.Path != "" && origin.Path != "/") {
		return errors.New("MULTICA_PUBLIC_URL must be an HTTPS origin")
	}
	broker, ok := parse(endpoint)
	if !ok || broker.Path != "/internal/query" {
		return errors.New("MULTICA_POISSON_QUERY_URL must be an HTTPS endpoint at /internal/query")
	}
	key, err := hex.DecodeString(token)
	if err != nil || len(key) != 32 || get == nil {
		return errors.New("a 32-byte hex broker token and account store are required")
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte("multica-poisson-private-query:dispatch:v1"))
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	h.poissonQuery = &poissonQueryGateway{
		mcpURL:    origin.Scheme + "://" + origin.Host + poissonMCPPath,
		brokerURL: broker.String(), serviceToken: token,
		signingKey: mac.Sum(nil), getAccount: get, syncAgent: os.Getenv("MULTICA_POISSON_SYNC_AGENT_ID"),
		client: &http.Client{
			Transport: transport, Timeout: 35 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
	return nil
}

// ConfigurePoissonRuntimeDispatch binds all personal tools to an operator-pinned runtime.
// Call at startup, before accepting requests. The callback uses its authenticated daemon channel.
func (h *Handler) ConfigurePoissonRuntimeDispatch(runtimeID string, dispatch func(context.Context, string, []byte) ([]byte, error)) error {
	id, err := util.ParseUUID(runtimeID)
	if h.poissonQuery == nil || err != nil || dispatch == nil {
		return errors.New("configured gateway, runtime UUID and private dispatch required")
	}
	h.poissonQuery.runtimeID, h.poissonQuery.dispatch = util.UUIDToString(id), dispatch
	return nil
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
	return run, true
}

func (h *Handler) addPoissonQueryForClaim(ctx context.Context, task db.AgentTaskQueue, base json.RawMessage) json.RawMessage {
	if h.poissonQuery == nil || !task.ChatSessionID.Valid {
		return base
	}
	run, ok := h.poissonRun(ctx, uuidToString(task.ID))
	if !ok || run.Dispatch != task.DispatchedAt.Time.UnixMicro() || run.Runtime != uuidToString(task.RuntimeID) {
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
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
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

// Match the broker's public tool schema before reading the user's password.
func poissonArgumentsAllowed(name string, args map[string]json.RawMessage) bool {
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
	if (g.syncAgent != "" && g.dispatch == nil) || (g.dispatch != nil && run.Runtime != g.runtimeID) || ((name == syncPreview || name == syncPublish) && !g.syncEnabled(run)) {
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
	if g.dispatch != nil {
		result, err := g.dispatch(ctx, run.Runtime, payload)
		if err != nil {
			return "Private runtime operation failed. Check your account and service access.", false
		}
		return poissonResult(result)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.brokerURL, bytes.NewReader(payload))
	if err != nil {
		return "Query service unavailable.", false
	}
	req.Header.Set("Authorization", "Bearer "+g.serviceToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := g.client.Do(req)
	if err != nil {
		return "Query service unavailable.", false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "Query failed. Check your account and service access.", false
	}
	const limit = 2 << 20
	result, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(result) > limit {
		return "Invalid response from query service.", false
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
