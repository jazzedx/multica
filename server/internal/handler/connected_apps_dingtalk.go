package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/integrations/composio"
	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Native DingTalk app handlers (VTX-255).

func connectionFromDingTalk(row db.DingtalkAppConnection) AppConnectionResponse {
	conn := AppConnectionResponse{
		ID:          uuidToString(row.ID),
		ToolkitSlug: row.AppSlug,
		Status:      row.Status,
		ConnectedAt: timestampToString(row.ConnectedAt),
		LastUsedAt:  timestampToPtr(row.LastUsedAt),
		Metadata: &AppConnectionMetadata{
			Brand:       connectedapps.DingTalkAppSlug,
			AppID:       row.ClientID,
			AccountName: row.AccountName,
			AuthMode:    row.AuthMode,
			CorpName:    row.CorpName,
		},
	}
	if row.Scope == connectedapps.ScopeTeam {
		conn.ConnectedBy = uuidToPtr(row.ConnectedBy)
	}
	return conn
}

func (h *Handler) dingtalkConnections(r *http.Request, scope string, workspaceID, owner pgtype.UUID) ([]db.DingtalkAppConnection, error) {
	if h.ConnectedApps == nil || !h.ConnectedApps.DingTalkAppEnabled() {
		return nil, nil
	}
	return h.Queries.ListDingTalkAppConnectionsForOwner(r.Context(), db.ListDingTalkAppConnectionsForOwnerParams{
		Scope: scope, OwnerID: owner, WorkspaceID: workspaceID,
	})
}

func (h *Handler) dingtalkPersonalConnection(ctx context.Context, id, userID pgtype.UUID) (db.DingtalkAppConnection, error) {
	if h.ConnectedApps == nil || !h.ConnectedApps.DingTalkAppEnabled() {
		return db.DingtalkAppConnection{}, pgx.ErrNoRows
	}
	return h.Queries.GetDingTalkAppConnectionForOwner(ctx, db.GetDingTalkAppConnectionForOwnerParams{
		ID: id, Scope: connectedapps.ScopePersonal, OwnerID: userID,
	})
}

// GetDingTalkAppInfo (GET /api/apps/dingtalk/info) tells the connect dialog
// whether the caller already has a DingTalk app (official client or a saved
// self-built app) so it can show the right step and account summary.
func (h *Handler) GetDingTalkAppInfo(w http.ResponseWriter, r *http.Request) {
	if !h.appsReady(w, r) {
		return
	}
	member, workspaceID, _, ok := h.appsMember(w, r)
	if !ok {
		return
	}
	if !h.ConnectedApps.DingTalkAppEnabled() {
		writeFeatureDisabled(w, "apps_not_configured", "DingTalk app is not configured")
		return
	}
	var existing map[string]any
	if row, err := h.Queries.GetDingTalkAppConnectionForScope(r.Context(), db.GetDingTalkAppConnectionForScopeParams{
		AppSlug:     connectedapps.DingTalkAppSlug,
		Scope:       connectedapps.ScopePersonal,
		OwnerID:     member.UserID,
		WorkspaceID: workspaceID,
	}); err == nil && row.Status != "revoked" && row.ClientID != "" {
		existing = map[string]any{
			"app_id":       row.ClientID,
			"auth_mode":    row.AuthMode,
			"status":       row.Status,
			"account_name": row.AccountName,
			"corp_name":    row.CorpName,
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"existing_app": existing,
	})
}

// SaveDingTalkManualApp (POST /api/apps/dingtalk/manual-app) saves an
// enterprise self-built DingTalk app (AppKey + AppSecret) before the device
// flow QR authorization.
func (h *Handler) SaveDingTalkManualApp(w http.ResponseWriter, r *http.Request) {
	if !h.appsReady(w, r) {
		return
	}
	member, workspaceID, _, ok := h.appsMember(w, r)
	if !ok {
		return
	}
	if !h.ConnectedApps.Catalog(r.Context(), workspaceID).Allows(connectedapps.DingTalkAppSlug) {
		writeError(w, http.StatusForbidden, "DingTalk is not enabled in this workspace")
		return
	}
	var req struct {
		Scope        string `json:"scope"`
		ClientID     string `json:"client_id"`
		ClientSecret string `json:"client_secret"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Scope == "" {
		req.Scope = connectedapps.ScopePersonal
	}
	row, err := h.ConnectedApps.SaveDingTalkManualApp(r.Context(), req.Scope, workspaceID, member.UserID, member.UserID, req.ClientID, req.ClientSecret)
	if err != nil {
		writeDingTalkConnectError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "ready",
		"app_id":    row.ClientID,
		"auth_mode": row.AuthMode,
	})
}

// BeginDingTalkAppAuth (POST /api/apps/dingtalk/auth/begin) starts the DingTalk
// OAuth Device Flow QR authorization.
func (h *Handler) BeginDingTalkAppAuth(w http.ResponseWriter, r *http.Request) {
	if !h.appsReady(w, r) {
		return
	}
	member, workspaceID, _, ok := h.appsMember(w, r)
	if !ok {
		return
	}
	if !h.ConnectedApps.Catalog(r.Context(), workspaceID).Allows(connectedapps.DingTalkAppSlug) {
		writeError(w, http.StatusForbidden, "DingTalk is not enabled in this workspace")
		return
	}
	var req struct {
		Scope string `json:"scope"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && !errors.Is(err, http.ErrBodyReadAfterClose) {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Scope == "" {
		req.Scope = connectedapps.ScopePersonal
	}
	res, err := h.ConnectedApps.BeginDingTalkAuth(r.Context(), req.Scope, workspaceID, member.UserID, member.UserID)
	if err != nil {
		writeDingTalkConnectError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// PollDingTalkAppAuth (POST /api/apps/dingtalk/auth/poll) polls the device
// flow and activates the connection on success.
func (h *Handler) PollDingTalkAppAuth(w http.ResponseWriter, r *http.Request) {
	if !h.appsReady(w, r) {
		return
	}
	member, workspaceID, _, ok := h.appsMember(w, r)
	if !ok {
		return
	}
	var req struct {
		Scope        string `json:"scope"`
		SessionToken string `json:"session_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Scope == "" {
		req.Scope = connectedapps.ScopePersonal
	}
	res, err := h.ConnectedApps.PollDingTalkAuth(r.Context(), req.Scope, workspaceID, member.UserID, member.UserID, req.SessionToken)
	if err != nil {
		writeDingTalkConnectError(w, r, err)
		return
	}
	out := map[string]any{
		"status": res.Status,
	}
	if res.Interval > 0 {
		out["interval"] = res.Interval
	}
	if res.Message != "" {
		out["message"] = res.Message
	}
	if res.Connection != nil {
		out["connection"] = connectionFromDingTalk(*res.Connection)
	}
	writeJSON(w, http.StatusOK, out)
}

func writeDingTalkConnectError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, composio.ErrToolkitNotSupported):
		writeFeatureDisabled(w, "apps_not_configured", "DingTalk app is not configured")
	case errors.Is(err, connectedapps.ErrDingTalkScopeUnsupported):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, connectedapps.ErrDingTalkSessionInvalid):
		writeError(w, http.StatusBadRequest, "connect session expired or invalid; please start again")
	case errors.Is(err, connectedapps.ErrDingTalkAppNotConfigured):
		writeError(w, http.StatusPreconditionFailed, "please configure a DingTalk app first")
	default:
		slog.Warn("dingtalk app connect failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusBadGateway, err.Error())
	}
}

// listDingTalkAppTools returns the connected DingTalk account's tools with the
// workspace's class overrides applied.
func (h *Handler) listDingTalkAppTools(w http.ResponseWriter, r *http.Request, workspaceID, userID pgtype.UUID, slug string) {
	tools, err := h.ConnectedApps.ListDingTalkTools(r.Context(), workspaceID, userID, connectedapps.ScopePersonal)
	if err != nil {
		if errors.Is(err, connectedapps.ErrAccountMissing) {
			writeJSON(w, http.StatusOK, map[string]any{"tools": []AppToolResponse{}})
			return
		}
		slog.Warn("dingtalk app tools failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusBadGateway, "failed to load tools")
		return
	}
	overrides := h.ConnectedApps.ClassOverrides(r.Context(), workspaceID, slug)
	out := make([]AppToolResponse, 0, len(tools))
	for _, t := range tools {
		auto := connectedapps.Classify(slug, t.Slug, t.Tags)
		class, overridden := overrides[strings.ToUpper(t.Slug)]
		if !overridden {
			class = auto
		}
		out = append(out, AppToolResponse{
			Slug: t.Slug, Name: t.Name, Description: t.Description,
			AutoClass: auto, Class: class, Overridden: overridden,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"tools": out})
}
