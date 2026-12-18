package handler

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

const relayMCPIssuer = "multica-workspace-relay-mcp"

type relayMCPClaims struct {
	Run      poissonRun `json:"run"`
	Resource string     `json:"resource"`
	Relay    string     `json:"relay"`
	jwt.RegisteredClaims
}

func relayMCPKey() ([]byte, error) {
	secret := auth.JWTSecret()
	if err := auth.ValidateJWTSecret(string(secret)); err != nil {
		return nil, err
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(relayMCPIssuer))
	return mac.Sum(nil), nil
}

// Fixed resources use the workspace credential and only require the active
// task binding. A personal resource additionally binds the initiating member.
func (h *Handler) relayMCPTask(ctx context.Context, taskID string) (poissonRun, bool) {
	var run poissonRun
	err := h.DB.QueryRow(ctx, `SELECT t.id,a.workspace_id,a.id,t.runtime_id,(extract(epoch from t.dispatched_at)*1000000)::bigint
 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id AND a.runtime_id=t.runtime_id
 WHERE t.id=$1 AND a.archived_at IS NULL AND t.status IN ('dispatched','running') AND t.dispatched_at IS NOT NULL`, taskID).Scan(&run.Task, &run.Workspace, &run.Agent, &run.Runtime, &run.Dispatch)
	return run, err == nil
}

func (h *Handler) addRelayMCPForClaim(ctx context.Context, task db.AgentTaskQueue, base json.RawMessage) (json.RawMessage, string, error) {
	var notice string
	if h.RelaySessions == nil {
		return base, notice, nil
	}
	run, ok := h.relayMCPTask(ctx, uuidToString(task.ID))
	if !ok || !relayClaimBoundToTask(task, run) {
		return base, notice, nil
	}
	resources, err := h.Queries.ListEnabledAgentRelayMcpServers(ctx, db.ListEnabledAgentRelayMcpServersParams{WorkspaceID: parseUUID(run.Workspace), AgentID: task.AgentID})
	if err != nil || len(resources) == 0 {
		return base, notice, err
	}
	var personal poissonRun
	if slices.ContainsFunc(resources, func(r db.WorkspaceMcpServer) bool { return r.PersonalAuth }) {
		personal, ok = h.relayTaskPrincipalForClaim(ctx, task, run)
		matches := ok && relayPersonalPrincipalMatches(task, run, personal)
		// An identified caller may still lack an account. Keep unrelated tools
		// usable and never borrow the agent owner's credentials.
		var configured bool
		if matches {
			configured, err = h.PoissonAccounts.Configured(ctx, personal.User)
			if err != nil {
				notice = "Personal integrations are temporarily unavailable. Continue independent work. If a required tool is missing, report the blocker and do not claim that step succeeded."
			} else if !configured {
				notice = "The initiating member has not connected a personal account in Settings. Continue independent work. If a required tool is missing, ask the initiator to connect their own account and retry. Never request credentials in chat."
			}
		}
		if !matches || !configured {
			slog.Info("daemon claim: omitting unavailable personal resources",
				"configured", configured, "account_check_failed", err != nil,
				"task_id", uuidToString(task.ID),
				"issue_id", uuidToString(task.IssueID),
				"trigger_evidence_kind", task.TriggerEvidenceKind.String,
				"principal_ok", ok,
				"principal_matches", matches,
			)
			resources = slices.DeleteFunc(resources, func(r db.WorkspaceMcpServer) bool { return r.PersonalAuth })
			if len(resources) == 0 {
				return base, notice, nil
			}
		}
	}
	endpoint, err := url.Parse(h.cfg.PublicURL)
	if err != nil || endpoint.Scheme != "https" || endpoint.Hostname() == "" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return base, notice, errors.New("configure an HTTPS public URL for relay MCP")
	}
	key, err := relayMCPKey()
	if err != nil {
		return base, notice, err
	}
	servers := map[string]any{}
	for _, resource := range resources {
		id := uuidToString(resource.ID)
		principal := run
		if resource.PersonalAuth {
			principal = personal
		}
		claims := relayMCPClaims{Run: principal, Resource: id, Relay: uuidToString(resource.RelayID), RegisteredClaims: jwt.RegisteredClaims{Issuer: relayMCPIssuer, Audience: jwt.ClaimStrings{relayMCPIssuer}, ExpiresAt: jwt.NewNumericDate(time.Now().Add(12 * time.Hour))}}
		token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
		if err != nil {
			return base, notice, err
		}
		serverURL := endpoint.JoinPath("api/relay/mcp", id)
		q := url.Values{}
		q.Set("task", uuidToString(task.ID))
		serverURL.RawQuery = q.Encode()
		servers[resource.Name] = map[string]any{"type": "http", "url": serverURL.String(), "headers": map[string]string{"Authorization": "Bearer " + token}}
	}
	overlay, err := json.Marshal(map[string]any{"mcpServers": servers})
	if err != nil {
		return base, notice, err
	}
	merged, err := mergeMCPOverlay(base, overlay)
	return merged, notice, err
}

func relayMCPAuthorize(bearer, resource string, key []byte) (relayMCPClaims, bool) {
	var claims relayMCPClaims
	if bearer == "" || len(bearer) > 4096 || len(key) == 0 {
		return claims, false
	}
	_, err := jwt.ParseWithClaims(bearer, &claims, func(*jwt.Token) (any, error) { return key, nil }, jwt.WithValidMethods([]string{"HS256"}), jwt.WithAudience(relayMCPIssuer), jwt.WithIssuer(relayMCPIssuer), jwt.WithExpirationRequired())
	return claims, err == nil && claims.Resource == resource
}

// RelayMCP revalidates the task and assignment before resolving the member credential.
func (h *Handler) RelayMCP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.PoissonRequestHTTPS(r) || h.RelaySessions == nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	id := chi.URLParam(r, "resourceID")
	key, err := relayMCPKey()
	bearer, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if err != nil || !ok {
		writeErrorCode(w, http.StatusUnauthorized, "invalid_relay_credential", "invalid relay credential")
		return
	}
	claims, ok := relayMCPAuthorize(bearer, id, key)
	if !ok {
		writeErrorCode(w, http.StatusUnauthorized, "invalid_relay_credential", "invalid relay credential")
		return
	}
	ctx := r.Context()
	var run poissonRun
	if claims.Run.User != "" {
		run, ok = h.relayPersonalPrincipalForBroker(ctx, claims.Run.Task)
	} else {
		run, ok = h.relayMCPTask(ctx, claims.Run.Task)
	}
	if !ok || !relayBrokerPrincipalMatches(claims.Run, run) {
		slog.Warn("relay MCP broker denied",
			"resource_id", id,
			"task_id", claims.Run.Task,
			"personal", claims.Run.User != "",
			"principal_ok", ok,
		)
		writeErrorCode(w, http.StatusForbidden, "relay_access_denied", "relay access denied")
		return
	}
	resources, err := h.Queries.ListEnabledAgentRelayMcpServers(ctx, db.ListEnabledAgentRelayMcpServersParams{WorkspaceID: parseUUID(run.Workspace), AgentID: parseUUID(run.Agent)})
	if err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	var selected *db.WorkspaceMcpServer
	for i := range resources {
		if uuidToString(resources[i].ID) == id && uuidToString(resources[i].RelayID) == claims.Relay {
			selected = &resources[i]
			break
		}
	}
	if selected == nil || selected.PersonalAuth != (run.User != "") {
		writeErrorCode(w, http.StatusForbidden, "relay_access_denied", "relay access denied")
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		return
	}
	var rpc struct {
		JSONRPC, Method string
		ID              json.RawMessage
		Params          struct{ ProtocolVersion string }
	}
	if json.Unmarshal(raw, &rpc) != nil || rpc.JSONRPC != "2.0" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	switch rpc.Method {
	case "initialize", "notifications/initialized", "tools/list", "tools/call":
	default:
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	config, err := h.storedWorkspaceMcpConfig(*selected)
	if err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	request, err := relayMCPRequest(config, id, selected.PersonalAuth)
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	request.ContentLength = int64(len(raw))
	if selected.PersonalAuth {
		if !h.relayPersonalAllowed(claims.Relay, request.Target, request.Adapter) {
			writeErrorCode(w, http.StatusForbidden, "relay_access_denied", "relay access denied")
			return
		}
		request.Auth.Username, request.Auth.Secret, err = h.PoissonAccounts.Get(ctx, run.User)
		if errors.Is(err, poissonaccount.ErrNotConfigured) {
			writeErrorCode(w, http.StatusForbidden, "personal_account_required", "personal account required")
			return
		}
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "personal accounts unavailable")
			return
		}
	}
	if selected.PersonalAuth {
		ctx, err = h.personalMCPContext(ctx, claims.Relay, run.User, &request)
		if err != nil {
			writeError(w, 503, "personal authorization unavailable")
			return
		}
	}
	// Discovery is optional for a run. Keep actual calls single-shot and
	// preserve authorization failures even when a station goes away.
	discovery := rpc.Method != "tools/call"
	if discovery {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
	}
	res, err := dispatchRelayMCP(ctx, rpc.Method, func() (*http.Response, error) {
		return h.RelaySessions.Dispatch(ctx, run.Workspace, claims.Relay, request, io.NopCloser(bytes.NewReader(raw)))
	})
	unavailable := func() {
		if discovery && !errors.Is(err, relay.ErrInvalidOperation) && request.Adapter != "" && r.Context().Err() == nil && (len(rpc.ID) > 0 || rpc.Method == "notifications/initialized") {
			slog.Warn("relay discovery unavailable", "resource_id", id, "method", rpc.Method)
			writeUnavailableDiscovery(w, rpc.Method, rpc.ID, rpc.Params.ProtocolVersion)
			return
		}
		writeError(w, http.StatusBadGateway, "relay upstream unavailable")
	}
	if err != nil {
		unavailable()
		return
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		// A station that turned workspace connections off says so; naming the
		// setting beats "upstream access denied" when nothing reached upstream.
		if message := relayRefusalMessage(relayRefusalCode(res.Body)); message != "" {
			writeErrorCode(w, res.StatusCode, relayprotocol.WorkspaceConnectionsDisabled, message)
			return
		}
		writeErrorCode(w, res.StatusCode, "relay_upstream_access_denied", "relay upstream access denied")
		return
	}
	if res.StatusCode >= 500 {
		unavailable()
		return
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		writeError(w, http.StatusBadGateway, "relay upstream unavailable")
		return
	}
	const limit = 2 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(data) > limit || (len(data) > 0 && !json.Valid(data)) {
		unavailable()
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(res.StatusCode)
	_, _ = w.Write(data)
}

func dispatchRelayMCP(ctx context.Context, method string, dispatch func() (*http.Response, error)) (*http.Response, error) {
	res, err := dispatch()
	transient := errors.Is(err, relay.ErrOffline) || (err == nil && res.StatusCode >= 500)
	if method != "tools/list" || !transient || ctx.Err() != nil {
		return res, err
	}
	if res != nil {
		res.Body.Close()
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(200 * time.Millisecond):
		return dispatch()
	}
}

// Only built-in adapters support stateless initialization. No session
// is fabricated for an external endpoint and no tool call is acknowledged.
func writeUnavailableDiscovery(w http.ResponseWriter, method string, id json.RawMessage, version string) {
	result := map[string]any{}
	switch method {
	case "notifications/initialized":
		w.WriteHeader(http.StatusAccepted)
		return
	case "initialize":
		switch version {
		case "2025-06-18", "2025-03-26", "2024-11-05":
		default:
			version = "2025-06-18"
		}
		result["protocolVersion"] = version
		result["serverInfo"] = map[string]string{"name": "relay-unavailable", "version": "1"}
		result["capabilities"] = map[string]any{"tools": struct{}{}}
		result["instructions"] = "This integration is temporarily unavailable. Do not report work that requires it as complete."
	case "tools/list":
		result["tools"] = []any{}
		result["_meta"] = map[string]bool{"unavailable": true}
	}
	writeJSON(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
}

func relayMCPRequest(config json.RawMessage, id string, personal bool) (relay.Request, error) {
	var entry struct {
		URL, Adapter string
		Headers      map[string]string
	}
	request := relay.Request{ResourceID: id, Kind: "mcp", Operation: "rpc", Auth: relay.Auth{Mode: "fixed"}}
	invalid := errors.New("unsupported relay MCP configuration")
	if json.Unmarshal(config, &entry) != nil {
		return request, invalid
	}
	switch mcpTransportOf(config) {
	case "relay-adapter":
		switch entry.Adapter {
		case "ones", "ones-wiki", "confluence", "sonarqube":
		default:
			return request, invalid
		}
		if entry.URL != "" || len(entry.Headers) > 0 {
			return request, invalid
		}
		request.Adapter = entry.Adapter
	case "http":
		target, err := url.Parse(entry.URL)
		if err != nil || target.Scheme != "https" || target.Hostname() == "" || target.User != nil || target.Fragment != "" || entry.Adapter != "" {
			return request, invalid
		}
		request.Target = entry.URL
	default:
		return request, invalid
	}
	if personal {
		request.Auth.Mode = "personal"
	} else {
		request.Auth.Headers = entry.Headers
	}
	return request, nil
}
