package handler

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Native site app handlers (VTX-282): Ones, Confluence and SonarQube.

func connectionFromSiteApp(row db.SiteAppConnection) AppConnectionResponse {
	conn := AppConnectionResponse{
		ID:          uuidToString(row.ID),
		ToolkitSlug: row.AppSlug,
		Status:      row.Status,
		ConnectedAt: timestampToString(row.ConnectedAt),
		LastUsedAt:  timestampToPtr(row.LastUsedAt),
		Metadata: &AppConnectionMetadata{
			Brand:          row.AppSlug,
			AccountName:    row.Username,
			SiteURL:        row.SiteUrl,
			AuthMode:       "site_login",
			ConnectionMode: connectionModeOrDefault(row.ConnectionMode),
		},
	}
	if row.RelayID.Valid {
		conn.Metadata.RelayID = uuidToString(row.RelayID)
	}
	if row.AppSlug == connectedapps.SiteAppOnes && len(row.Password) == 0 &&
		(len(row.McpToken) != 0 || len(row.ApiKey) != 0) {
		conn.Metadata.AuthMode = "ones_personal_token"
	}
	if row.AppSlug == connectedapps.SiteAppConfluence && len(row.Password) == 0 && len(row.AccessToken) != 0 {
		conn.Metadata.AuthMode = "confluence_personal_token"
	}
	return conn
}

func (h *Handler) siteAppConnections(r *http.Request, scope string, workspaceID, owner pgtype.UUID) ([]db.SiteAppConnection, error) {
	if h.ConnectedApps == nil || !h.ConnectedApps.SiteAppEnabled() {
		return nil, nil
	}
	return h.Queries.ListSiteAppConnectionsForOwner(r.Context(), db.ListSiteAppConnectionsForOwnerParams{
		Scope: scope, OwnerID: owner, WorkspaceID: workspaceID,
	})
}

// GetSiteAppInfo (GET /api/apps/site/{slug}/info) returns what the connect
// dialog needs: the app name, the site address it prefills and whether the
// caller already connected an account.
func (h *Handler) GetSiteAppInfo(w http.ResponseWriter, r *http.Request) {
	if !h.appsReady(w, r) {
		return
	}
	member, workspaceID, _, ok := h.appsMember(w, r)
	if !ok {
		return
	}
	slug := connectedapps.NormalizeSlug(chi.URLParam(r, "slug"))
	if !h.ConnectedApps.IsSiteApp(slug) {
		writeError(w, http.StatusNotFound, "unknown app")
		return
	}
	var existing *AppConnectionResponse
	if row, err := h.Queries.GetSiteAppConnectionForScope(r.Context(), db.GetSiteAppConnectionForScopeParams{
		AppSlug: slug, Scope: connectedapps.ScopePersonal, OwnerID: member.UserID, WorkspaceID: workspaceID,
	}); err == nil && row.Status != "revoked" {
		conn := connectionFromSiteApp(row)
		existing = &conn
	}
	personalAccount := map[string]any{"configured": false}
	if h.PoissonAccounts != nil {
		if username, _, err := h.PoissonAccounts.Get(r.Context(), uuidToString(member.UserID)); err == nil {
			personalAccount = map[string]any{"configured": true, "username": connectedapps.SiteAppPersonalLogin(slug, username)}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"slug":             slug,
		"name":             h.ConnectedApps.SiteAppName(slug),
		"default_site":     connectedapps.SiteAppDefaultSite(slug),
		"existing":         existing,
		"personal_account": personalAccount,
	})
}

// ConnectSiteApp (POST /api/apps/site/{slug}/connect) signs in to the app with
// the caller's domain account, creates its service tokens and stores the
// connection. When use_relay is set the workspace relay station forwards the
// requests; relay_id names that station.
func (h *Handler) ConnectSiteApp(w http.ResponseWriter, r *http.Request) {
	if !h.appsReady(w, r) {
		return
	}
	member, workspaceID, _, ok := h.appsMember(w, r)
	if !ok {
		return
	}
	slug := connectedapps.NormalizeSlug(chi.URLParam(r, "slug"))
	if !h.ConnectedApps.IsSiteApp(slug) {
		writeError(w, http.StatusNotFound, "unknown app")
		return
	}
	if !h.ConnectedApps.Catalog(r.Context(), workspaceID).Allows(slug) {
		writeError(w, http.StatusForbidden, "this workspace does not allow this app")
		return
	}
	var req struct {
		SiteURL            string  `json:"site_url"`
		Username           string  `json:"username"`
		Password           string  `json:"password"`
		OnesMCPToken       *string `json:"ones_mcp_token"`
		OnesAPIKey         *string `json:"ones_api_key"`
		ConfluencePAT      *string `json:"confluence_pat"`
		UsePersonalAccount bool    `json:"use_personal_account"`
		UseRelay           bool    `json:"use_relay"`
		RelayID            string  `json:"relay_id"`
		ConnectionMode     string  `json:"connection_mode"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	var onesToken, onesAPIKey, confluencePAT string
	tokenRequest := req.OnesMCPToken != nil || req.OnesAPIKey != nil || req.ConfluencePAT != nil
	if tokenRequest {
		user, verified := poissonVerifiedBrowserUser(r)
		browserCode := "ones_browser_required"
		if req.ConfluencePAT != nil {
			browserCode = "confluence_browser_required"
		}
		if !verified || user != uuidToString(member.UserID) || !h.secureBrowserRequest(r) || !auth.ValidateCSRF(r) {
			writeErrorCode(w, http.StatusForbidden, browserCode, "verified browser required")
			return
		}
		if req.OnesMCPToken != nil {
			onesToken = strings.TrimSpace(*req.OnesMCPToken)
		}
		if req.OnesAPIKey != nil {
			onesAPIKey = strings.TrimSpace(*req.OnesAPIKey)
		}
		if req.ConfluencePAT != nil {
			confluencePAT = strings.TrimSpace(*req.ConfluencePAT)
		}
		if req.ConfluencePAT != nil {
			if req.UsePersonalAccount || slug != connectedapps.SiteAppConfluence || confluencePAT == "" ||
				onesToken != "" || onesAPIKey != "" || req.Username != "" || req.Password != "" {
				writeErrorCode(w, http.StatusBadRequest, "confluence_pat_invalid", "supply only a Confluence personal access token")
				return
			}
		} else if req.UsePersonalAccount || (onesToken == "" && onesAPIKey == "") {
			writeErrorCode(w, http.StatusBadRequest, "ones_token_invalid", "supply only personal ONES tokens")
			return
		}
	} else if req.UsePersonalAccount {
		username, password, err := h.personalSiteAccountCredentials(r, member.UserID)
		if err != nil {
			var missing *personalAccountError
			if errors.As(err, &missing) {
				writeErrorCode(w, missing.status, missing.code, missing.message)
				return
			}
			writeErrorCode(w, http.StatusServiceUnavailable, "personal_account_unavailable", "personal account is unavailable")
			return
		}
		req.Username, req.Password = connectedapps.SiteAppPersonalLogin(slug, username), password
	}
	connectionMode := strings.TrimSpace(req.ConnectionMode)
	if connectionMode == "" {
		if req.UseRelay {
			connectionMode = connectionModeRelay
		} else {
			connectionMode = connectionModeDirect
		}
	}
	if !validConnectionMode(connectionMode) {
		writeError(w, http.StatusBadRequest, "invalid connection_mode")
		return
	}
	var relayID pgtype.UUID
	if usesRelay(connectionMode) {
		if strings.TrimSpace(req.RelayID) != "" {
			id, ok := parseUUIDOrBadRequest(w, req.RelayID, "relay_id")
			if !ok {
				return
			}
			relayID = id
		} else {
			primary, err := h.relayPoolBinding(r.Context(), workspaceID)
			if err != nil {
				writeError(w, http.StatusServiceUnavailable, "relay configuration unavailable")
				return
			}
			if !primary.Valid {
				writeErrorCode(w, http.StatusBadRequest, connectedapps.SiteAppCodeRelayRequired, "relay is unavailable in this workspace")
				return
			}
			relayID = primary
		}
	}
	login := connectedapps.SiteAppLogin{Username: req.Username, Password: req.Password,
		OnesMCPToken: onesToken, OnesAPIKey: onesAPIKey, ConfluencePAT: confluencePAT}
	row, err := h.ConnectedApps.ConnectSiteApp(r.Context(), slug, workspaceID, member.UserID, member.UserID, req.SiteURL, login, relayID, connectionMode)
	if err != nil {
		writeSiteAppConnectError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connection": connectionFromSiteApp(row)})
}

// writeSiteAppConnectError answers a failed connect with a stable code and a
// fixed sentence. The cause may be an adapter, relay or database error, so it
// goes to the server log only.
func writeSiteAppConnectError(w http.ResponseWriter, r *http.Request, err error) {
	var input *connectedapps.SiteAppInputError
	switch {
	case errors.As(err, &input):
		writeErrorCode(w, http.StatusBadRequest, input.Code, input.Message)
		return
	case errors.Is(err, connectedapps.ErrSiteAppUnsupported):
		writeError(w, http.StatusNotFound, "unknown app")
		return
	}
	slog.Warn("site app connect failed", append(logger.RequestAttrs(r), "error", err)...)
	switch {
	case errors.Is(err, connectedapps.ErrSiteAppRelayUnavailable):
		writeErrorCode(w, http.StatusForbidden, connectedapps.SiteAppCodeRelayNotAllowed, "this relay cannot forward the app requests")
	case errors.Is(err, connectedapps.ErrSiteAppRelayOffline):
		writeErrorCode(w, http.StatusBadGateway, connectedapps.SiteAppCodeRelayOffline, "the relay is offline")
	case errors.Is(err, connectedapps.ErrSiteAppRelayFailed):
		writeErrorCode(w, http.StatusBadGateway, connectedapps.SiteAppCodeRelayFailed, "the relay did not complete the request")
	case errors.Is(err, connectedapps.ErrSiteAppMembershipRequired):
		writeErrorCode(w, http.StatusForbidden, connectedapps.SiteAppCodeMembershipRequired, "you are no longer a member of this workspace, so the account was not saved")
	default:
		writeErrorCode(w, http.StatusBadGateway, connectedapps.SiteAppCodeConnectFailed, "could not connect; check the account and password, then try again")
	}
}

// listSiteAppTools returns the connected site app account's tools with the
// workspace's class overrides applied.
func (h *Handler) listSiteAppTools(w http.ResponseWriter, r *http.Request, workspaceID, userID pgtype.UUID, slug string) {
	tools, err := h.ConnectedApps.ListSiteAppTools(r.Context(), workspaceID, userID, slug, connectedapps.ScopePersonal)
	if err != nil {
		if errors.Is(err, connectedapps.ErrAccountMissing) {
			writeJSON(w, http.StatusOK, map[string]any{"tools": []AppToolResponse{}})
			return
		}
		slog.Warn("site app tools failed", append(logger.RequestAttrs(r), "error", err)...)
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

type personalAccountError struct {
	status  int
	code    string
	message string
}

func (e *personalAccountError) Error() string { return e.message }

// personalSiteAccountCredentials reads the member's saved domain account for a
// site app connect. The password never leaves the server.
func (h *Handler) personalSiteAccountCredentials(r *http.Request, userID pgtype.UUID) (string, string, error) {
	if h.PoissonAccounts == nil {
		return "", "", &personalAccountError{status: http.StatusServiceUnavailable, code: "personal_account_unavailable", message: "personal account is unavailable"}
	}
	username, password, err := h.PoissonAccounts.Get(r.Context(), uuidToString(userID))
	if errors.Is(err, poissonaccount.ErrNotConfigured) {
		return "", "", &personalAccountError{status: http.StatusBadRequest, code: "personal_account_missing", message: "save a personal account first"}
	}
	if err != nil {
		return "", "", err
	}
	return username, password, nil
}
