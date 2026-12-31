package handler

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/custom/welinkapp"
	"github.com/multica-ai/multica/server/internal/custom/welinkmcp"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// WeLink 通知中心 MCP（VTX-564）.
//
// The endpoint is a Streamable HTTP MCP server for internal Multica agents.
// Its trust anchor is the daemon claim: when an agent has been assigned a
// workspace MCP entry of the built-in kind {"type":"welink"}, the claim mints a
// short-lived HS256 token bound to the run and the initiating member, and
// injects it into the task's mcp_config in place of the placeholder entry.
// Every MCP request revalidates that task principal before any tool runs, so a
// shared static credential can never stand in for "who asked to send this to
// me". No recipient argument exists: the recipient is the initiator's own
// bound WeLink account.
const (
	welinkMCPIssuer    = "multica-welink-mcp"
	welinkMCPTransport = "welink"

	// Shared MCP entries of the old built-in kind are closed to new writes.
	// Existing rows stay readable, renameable, unbindable and deletable, and
	// the claim overlay keeps them working for current runs.
	welinkMCPLegacyCreateClosed = `the legacy {"type":"welink"} shared MCP entry can no longer be created; use the independent WeLink MCP endpoint or a generic MCP configuration`
	welinkMCPLegacyRenameOnly   = `the legacy {"type":"welink"} shared MCP entry can only be renamed; remove it and use the independent WeLink MCP endpoint to change its configuration`
)

type welinkMCPClaims struct {
	Run poissonRun `json:"run"`
	jwt.RegisteredClaims
}

func welinkMCPKey() ([]byte, error) {
	secret := auth.JWTSecret()
	if err := auth.ValidateJWTSecret(string(secret)); err != nil {
		return nil, err
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(welinkMCPIssuer))
	return mac.Sum(nil), nil
}

// welinkMCPURL is the public endpoint URL injected into a task claim. It must
// be HTTPS; an unset or insecure origin leaves the placeholder unusable rather
// than silently falling back to a non-TLS credential.
func (h *Handler) welinkMCPURL() string {
	base := strings.TrimSpace(h.cfg.PublicURL)
	if base == "" {
		base = strings.TrimSpace(h.cfg.AppURL)
	}
	if base == "" {
		return ""
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	return u.JoinPath("api/welink/mcp").String()
}

// welinkMCPConfigValid reports whether a stored workspace MCP entry is the
// built-in WeLink notification server. It accepts exactly {"type":"welink"}.
func welinkMCPConfigValid(raw json.RawMessage) bool {
	var entry map[string]json.RawMessage
	if json.Unmarshal(raw, &entry) != nil || len(entry) != 1 {
		return false
	}
	var typ string
	return json.Unmarshal(entry["type"], &typ) == nil && typ == welinkMCPTransport
}

// addWelinkMCPForClaim replaces each bound WeLink built-in entry with the
// per-run endpoint and token. When the initiating member cannot be verified,
// the entry still points at the endpoint but carries no token, so every call
// fails closed instead of borrowing an agent owner or default recipient.
func (h *Handler) addWelinkMCPForClaim(ctx context.Context, task db.AgentTaskQueue, base json.RawMessage) json.RawMessage {
	mcpURL := h.welinkMCPURL()
	if mcpURL == "" {
		return base
	}
	bound, err := h.Queries.ListEnabledAgentMcpServers(ctx, task.AgentID)
	if err != nil {
		slog.Warn("daemon claim: load agent mcp servers for weLink MCP failed", "task_id", uuidToString(task.ID), "error", err)
		return base
	}
	var names []string
	for _, server := range bound {
		config, err := h.boundMcpServerConfig(task.AgentID, server)
		if err != nil {
			continue
		}
		if welinkMCPConfigValid(config) {
			names = append(names, server.Name)
		}
	}
	if len(names) == 0 {
		return base
	}
	// Once the agent uses the native WeLink Connected App, the legacy shared
	// MCP entry is not injected too: one agent never exposes two send paths.
	if h.ConnectedApps != nil && h.ConnectedApps.IsWeLinkApp(welinkapp.Slug) {
		if agent, err := h.Queries.GetAgent(ctx, task.AgentID); err == nil &&
			h.ConnectedApps.Catalog(ctx, agent.WorkspaceID).Allows(welinkapp.Slug) {
			if apps, err := h.Queries.ListAgentApps(ctx, task.AgentID); err == nil {
				for _, app := range apps {
					if connectedapps.NormalizeSlug(app.ToolkitSlug) == welinkapp.Slug {
						return removeMCPServers(base, names)
					}
				}
			}
		}
	}
	token := ""
	if run, ok := h.relayMCPTask(ctx, uuidToString(task.ID)); ok && relayClaimBoundToTask(task, run) {
		if principal, ok := h.relayTaskPrincipalForClaim(ctx, task, run); ok && relayPersonalPrincipalMatches(task, run, principal) {
			if key, err := welinkMCPKey(); err == nil {
				claims := welinkMCPClaims{
					Run: principal,
					RegisteredClaims: jwt.RegisteredClaims{
						Issuer:    welinkMCPIssuer,
						Audience:  jwt.ClaimStrings{welinkMCPIssuer},
						ExpiresAt: jwt.NewNumericDate(time.Now().Add(12 * time.Hour)),
					},
				}
				if signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key); err == nil {
					token = signed
				}
			}
		}
	}
	servers := make(map[string]any, len(names))
	for _, name := range names {
		entry := map[string]any{"type": "http", "url": mcpURL}
		if token != "" {
			entry["headers"] = map[string]string{"Authorization": "Bearer " + token}
		}
		servers[name] = entry
	}
	overlay, err := json.Marshal(map[string]any{"mcpServers": servers})
	if err != nil {
		return base
	}
	merged, err := mergeMCPOverlay(base, overlay)
	if err != nil {
		slog.Warn("daemon claim: merge weLink MCP overlay failed", "task_id", uuidToString(task.ID), "error", err)
		return base
	}
	return merged
}

// removeMCPServers drops the named legacy WeLink entries from an agent's MCP
// config so the Connected App path is the only one mounted for that run.
func removeMCPServers(base json.RawMessage, names []string) json.RawMessage {
	var cfg map[string]json.RawMessage
	if err := json.Unmarshal(base, &cfg); err != nil {
		return base
	}
	var servers map[string]json.RawMessage
	if err := json.Unmarshal(cfg["mcpServers"], &servers); err != nil {
		return base
	}
	for _, name := range names {
		delete(servers, name)
	}
	rawServers, err := json.Marshal(servers)
	if err != nil {
		return base
	}
	cfg["mcpServers"] = rawServers
	out, err := json.Marshal(cfg)
	if err != nil {
		return base
	}
	return out
}

func welinkMCPAuthorize(bearer string) (welinkMCPClaims, bool) {
	var claims welinkMCPClaims
	key, err := welinkMCPKey()
	if err != nil || bearer == "" || len(bearer) > 4096 {
		return claims, false
	}
	_, err = jwt.ParseWithClaims(bearer, &claims, func(*jwt.Token) (any, error) { return key, nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithAudience(welinkMCPIssuer), jwt.WithIssuer(welinkMCPIssuer), jwt.WithExpirationRequired())
	if err != nil {
		return welinkMCPClaims{}, false
	}
	run := claims.Run
	if run.Task == "" || run.Workspace == "" || run.Agent == "" || run.Runtime == "" || run.User == "" {
		return welinkMCPClaims{}, false
	}
	return claims, true
}

// WelinkMCP serves the internal WeLink notification MCP endpoint. It is
// mounted outside the user auth group: the run presents the task-scoped bearer
// minted at claim, and the principal is revalidated from the live task row.
func (h *Handler) WelinkMCP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.PoissonRequestHTTPS(r) {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	bearer, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		writeErrorCode(w, http.StatusUnauthorized, "invalid_run_credential", "invalid run credential")
		return
	}
	claims, ok := welinkMCPAuthorize(strings.TrimSpace(bearer))
	if !ok {
		writeErrorCode(w, http.StatusUnauthorized, "invalid_run_credential", "invalid run credential")
		return
	}
	live, ok := h.relayPersonalPrincipalForBroker(r.Context(), claims.Run.Task)
	if !ok || !relayBrokerPrincipalMatches(claims.Run, live) {
		writeErrorCode(w, http.StatusForbidden, "identity_unverified", "the initiating member could not be verified for this run")
		return
	}
	backend := &welinkMCPBackend{h: h, run: live}
	welinkmcp.New(backend).ServeHTTP(w, r)
}

type welinkMCPBackend struct {
	h   *Handler
	run poissonRun
}

func (b *welinkMCPBackend) SendNotification(ctx context.Context, args welinkmcp.SendArgs) (map[string]any, error) {
	h := b.h
	switch h.welinkSenderMode() {
	case "disabled":
		return nil, &welinkmcp.ToolError{Code: "welink_unavailable", Message: "WeLink delivery is disabled on this server; nothing was queued."}
	case "real":
		if h.WelinkBox == nil || h.DB == nil {
			return nil, &welinkmcp.ToolError{Code: "welink_not_configured", Message: "WeLink app credentials are not configured; nothing was queued."}
		}
		inst, err := welink.LoadInstallation(ctx, h.DB, h.WelinkBox)
		if err != nil || inst == nil || inst.AppID == "" || inst.AppSecret == "" {
			return nil, &welinkmcp.ToolError{Code: "welink_not_configured", Message: "WeLink app credentials are not configured; nothing was queued."}
		}
	}
	binding, err := welink.LoadBinding(ctx, h.DB, b.run.User)
	if err != nil {
		return nil, err
	}
	if binding == nil || binding.Status == welink.BindingStatusUnbound || binding.WelinkUserID == "" {
		return nil, &welinkmcp.ToolError{
			Code:    "welink_not_bound",
			Message: "The initiating member has not bound a WeLink account. Ask them to bind it in Multica (Connected Apps); nothing was queued.",
		}
	}
	urlPath := ""
	if args.Issue != "" {
		issue, ok, err := h.welinkMCPIssueRef(ctx, b.run, args.Issue)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, &welinkmcp.ToolError{
				Code:    "issue_not_accessible",
				Message: "The referenced issue was not found in this workspace or is not visible to the initiating member; nothing was queued.",
			}
		}
		urlPath = h.welinkMCPIssueURL(ctx, b.run.Workspace, issue)
	}
	key := args.IdempotencyKey
	if key == "" {
		key = welinkMCPDefaultKey(b.run.Task, args)
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	result, err := welink.EnqueueAgentNotification(ctx, tx, h.WelinkConfig, welink.AgentNotificationInput{
		WorkspaceID:     b.run.Workspace,
		RecipientUserID: b.run.User,
		AgentID:         b.run.Agent,
		TaskID:          b.run.Task,
		IdempotencyKey:  key,
		Message:         welink.Message{Title: args.Title, Content: args.Content, URLPath: urlPath},
	})
	if err != nil {
		if errors.Is(err, welink.ErrAgentNotificationRateLimited) {
			return nil, &welinkmcp.ToolError{Code: "rate_limited", Message: "Too many notifications were sent to this member in the last minute; retry shortly."}
		}
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	view := map[string]any{"delivery_id": result.ID, "status": "queued"}
	if row, rowErr := welink.GetAgentNotification(ctx, h.DB, b.run.Workspace, b.run.User, result.ID); rowErr == nil && row != nil {
		view = welinkapp.DeliveryView(row)
	}
	view["duplicate"] = result.Duplicate
	return view, nil
}

func (b *welinkMCPBackend) GetDelivery(ctx context.Context, deliveryID string) (map[string]any, error) {
	if _, err := util.ParseUUID(deliveryID); err != nil {
		return nil, &welinkmcp.ToolError{Code: "invalid_arguments", Message: "delivery_id must be a UUID returned by welink_send_notification."}
	}
	row, err := welink.GetAgentNotification(ctx, b.h.DB, b.run.Workspace, b.run.User, deliveryID)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, &welinkmcp.ToolError{Code: "delivery_not_found", Message: "No delivery with this id belongs to the initiating member in this workspace."}
	}
	return welinkapp.DeliveryView(row), nil
}

// welinkMCPDeliveryStatus maps queue status to the MCP-facing lifecycle. It
// delegates to the shared WeLink app view so both paths agree; the mode comes
// from the persisted delivery, never from the current configuration.
func welinkMCPDeliveryStatus(status string, attempts int, lastError string, simulated bool) string {
	mode := welinkapp.ModeReal
	if simulated {
		mode = welinkapp.ModeMock
	}
	return welinkapp.DeliveryStatus(status, attempts, lastError, mode)
}

// welinkMCPReason returns a sanitized reason for a non-accepted delivery.
func welinkMCPReason(row *welink.AgentDelivery) (reason, code string) {
	if row.Status == welink.QueueStatusPending && row.Attempts == 0 && strings.TrimSpace(row.LastError) == "" {
		return "", ""
	}
	return welinkapp.Reason(row.Status, row.Code)
}

type welinkMCPIssue struct {
	ID        string
	Number    int32
	ProjectID pgtype.UUID
}

// welinkMCPIssueRef resolves an issue reference inside the run's workspace and
// checks the initiating member can see its project.
func (h *Handler) welinkMCPIssueRef(ctx context.Context, run poissonRun, ref string) (welinkMCPIssue, bool, error) {
	var issue welinkMCPIssue
	if _, err := util.ParseUUID(ref); err == nil {
		err = h.DB.QueryRow(ctx, `
			SELECT id::text, number, project_id
			FROM issue WHERE id = $1 AND workspace_id = $2`, ref, run.Workspace).Scan(&issue.ID, &issue.Number, &issue.ProjectID)
		if errors.Is(err, pgx.ErrNoRows) {
			return issue, false, nil
		}
		if err != nil {
			return issue, false, err
		}
	} else {
		row, ok, err := h.resolveIssueByIdentifierWithDescription(ctx, ref, run.Workspace, false)
		if err != nil || !ok {
			return issue, false, err
		}
		issue.ID = uuidToString(row.ID)
		issue.Number = row.Number
		issue.ProjectID = row.ProjectID
	}
	member, err := h.Queries.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{
		UserID:      parseUUID(run.User),
		WorkspaceID: parseUUID(run.Workspace),
	})
	if err != nil {
		return issue, false, nil
	}
	hidden, err := projectaccess.ForMember(ctx, h.Queries, member)
	if err != nil {
		return issue, false, err
	}
	if !hidden.CanSeeProject(issue.ProjectID) {
		return issue, false, nil
	}
	return issue, true, nil
}

func (h *Handler) welinkMCPIssueURL(ctx context.Context, workspaceID string, issue welinkMCPIssue) string {
	base := strings.TrimSpace(h.cfg.AppURL)
	if base == "" {
		return ""
	}
	ws, err := h.getWorkspace(ctx, parseUUID(workspaceID))
	if err != nil || ws.Slug == "" {
		return ""
	}
	ref := issue.ID
	if prefix := IssuePrefixForWorkspace(ws); prefix != "" && issue.Number > 0 {
		ref = prefix + "-" + strconv.Itoa(int(issue.Number))
	}
	if ref == "" {
		return ""
	}
	return strings.TrimRight(base, "/") + "/" + ws.Slug + "/issues/" + url.PathEscape(ref)
}

func welinkMCPDefaultKey(taskID string, args welinkmcp.SendArgs) string {
	sum := sha256.Sum256([]byte(taskID + "\x00" + args.Issue + "\x00" + args.Title + "\x00" + args.Content))
	return "run:" + hex.EncodeToString(sum[:20])
}

// ResolveWeLinkIssue adapts the existing issue-reference check for the native
// Connected App adapter.
func (h *Handler) ResolveWeLinkIssue(ctx context.Context, workspaceID, userID, ref string) (welinkapp.IssueRef, bool, error) {
	issue, ok, err := h.welinkMCPIssueRef(ctx, poissonRun{Workspace: workspaceID, User: userID}, ref)
	if err != nil || !ok {
		return welinkapp.IssueRef{}, ok, err
	}
	return welinkapp.IssueRef{ID: issue.ID, Number: issue.Number, ProjectID: issue.ProjectID}, true, nil
}

// WeLinkIssueURL adapts the canonical WeLink issue link builder.
func (h *Handler) WeLinkIssueURL(ctx context.Context, workspaceID, issueID string, number int32) string {
	return h.welinkMCPIssueURL(ctx, workspaceID, welinkMCPIssue{ID: issueID, Number: number})
}
