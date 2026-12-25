package handler

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/middleware"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"io"
	"net/http"
	"strings"
)

func (h *Handler) relayGitSecret(w http.ResponseWriter, mode string, supplied *string, prior string, team bool) (string, bool) {
	switch mode {
	case "personal":
		if supplied != nil && *supplied != "" {
			writeError(w, 400, "personal mode uses the initiating member's credential")
			return "", false
		}
		return "", true
	case "fixed":
		if supplied != nil && strings.TrimSpace(*supplied) != "" {
			secret, err := h.sealVCSSecret(strings.TrimSpace(*supplied))
			if err != nil {
				writeError(w, 503, "credential storage unavailable")
				return "", false
			}
			return secret, true
		}
		if prior != "" {
			return prior, true
		}
		if team {
			// The workspace team account backs the fixed-token mode, so no
			// separate fixed access token is needed.
			return "", true
		}
		writeError(w, 400, "access_token required for fixed mode")
	default:
		writeError(w, 400, "invalid auth_mode")
	}
	return "", false
}

// directVCSLogin checks a replacement token for a connection that will be
// direct and fixed against the code host before the update, and returns the
// account it authenticates as; other updates keep the stored login.
func (h *Handler) directVCSLogin(w http.ResponseWriter, r *http.Request, id, ws pgtype.UUID, rawRelay json.RawMessage, connectionMode *string, mode, token *string) (pgtype.Text, bool) {
	if token == nil || strings.TrimSpace(*token) == "" || mode != nil && *mode != "fixed" {
		return pgtype.Text{}, true
	}
	conn, err := h.Queries.GetVCSConnectionByID(r.Context(), id)
	if err != nil || conn.WorkspaceID != ws {
		writeError(w, 404, "connection not found")
		return pgtype.Text{}, false
	}
	relayed := conn.RelayID.Valid
	if connectionMode != nil {
		relayed = usesRelay(connectionModeOrDefault(*connectionMode))
	} else if len(rawRelay) > 0 {
		relayed = string(rawRelay) != "null"
	}
	// A plain HTTP instance cannot be relayed; it is validated directly.
	if relayed && !vcsRelayHTTPS(conn.InstanceUrl) {
		relayed = false
	}
	if relayed || mode == nil && conn.AuthMode != "fixed" {
		return pgtype.Text{}, true
	}
	provider, ok := vcs.For(conn.Provider)
	if !ok {
		writeError(w, 400, "unsupported provider")
		return pgtype.Text{}, false
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	account, err := provider.ValidateToken(ctx, vcs.NormalizeInstanceURL(conn.InstanceUrl), strings.TrimSpace(*token))
	if errors.Is(err, vcs.ErrUnauthorized) {
		writeError(w, 400, "the code host rejected the token")
		return pgtype.Text{}, false
	}
	if err != nil {
		writeError(w, 502, vcsValidationFailureMessage(err))
		return pgtype.Text{}, false
	}
	return pgtype.Text{String: account.Login, Valid: true}, true
}

func (h *Handler) createRelayVCS(w http.ResponseWriter, r *http.Request, workspace pgtype.UUID, req connectVCSRequest, id pgtype.UUID, connectionMode string) {
	target := vcs.NormalizeInstanceURL(req.InstanceURL)
	if !relayVCSInstanceURL(req.Provider, target, true) {
		writeError(w, 400, "relay requires a supported Git host instance URL")
		return
	}
	mode := req.AuthMode
	if mode == "" {
		mode = "fixed"
	}
	encrypted, ok := h.relayGitSecret(w, mode, &req.AccessToken, "", false)
	if !ok {
		return
	}
	member, ok := middleware.MemberFromContext(r.Context())
	if !ok {
		writeError(w, 403, "membership required")
		return
	}
	hook, err := newVCSWebhookSecret()
	if err != nil {
		writeError(w, 500, "webhook setup failed")
		return
	}
	encHook, err := h.sealVCSSecret(hook)
	if err != nil {
		writeError(w, 503, "credential storage unavailable")
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 503, "connection storage unavailable")
		return
	}
	defer tx.Rollback(ctx)
	q := h.Queries.WithTx(tx)
	if _, err := q.LockWorkspaceForChatSessionCreate(ctx, workspace); err != nil {
		writeError(w, 404, "workspace not found")
		return
	}
	if !checkRelayBinding(w, ctx, q, workspace, id) {
		return
	}
	if !validConnectionMode(connectionMode) {
		connectionMode = connectionModeRelay
	}
	conn, err := q.CreateRelayVCSConnection(ctx, db.CreateRelayVCSConnectionParams{WorkspaceID: workspace, Provider: req.Provider, InstanceUrl: target, AccessTokenEncrypted: encrypted, WebhookSecretEncrypted: encHook, ConnectedByID: member.UserID, RelayID: id, AuthMode: mode, ConnectionMode: connectionMode})
	if isUniqueViolation(err) {
		writeError(w, 409, "connection already exists")
		return
	}
	if err != nil || tx.Commit(ctx) != nil {
		writeError(w, 500, "failed to store connection")
		return
	}
	resp := h.vcsConnectionToResponse(conn)
	h.publish(protocol.EventVCSConnectionCreated, workspace.String(), "system", "", map[string]any{"id": resp.ID})
	writeJSON(w, 200, VCSConnectResponse{VCSConnectionResponse: resp, WebhookSecret: hook})
}

func (h *Handler) UpdateVCSRelay(w http.ResponseWriter, r *http.Request) {
	if !h.isVCSAvailable() || !h.isVCSConfigured() {
		writeError(w, 503, "VCS unavailable")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "connectionId"), "connection id")
	if !ok {
		return
	}
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	var req struct {
		RelayID        json.RawMessage `json:"relay_id"`
		ConnectionMode *string         `json:"connection_mode"`
		AuthMode       *string         `json:"auth_mode"`
		AccessToken    *string         `json:"access_token"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(&struct{}{}) != io.EOF {
		writeError(w, 400, "invalid request body")
		return
	}
	ctx := r.Context()
	login, ok := h.directVCSLogin(w, r, id, ws, req.RelayID, req.ConnectionMode, req.AuthMode, req.AccessToken)
	if !ok {
		return
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 503, "connection storage unavailable")
		return
	}
	defer tx.Rollback(ctx)
	q := h.Queries.WithTx(tx)
	conn, err := q.GetWorkspaceVCSConnectionForUpdate(ctx, db.GetWorkspaceVCSConnectionForUpdateParams{ID: id, WorkspaceID: ws})
	if err != nil {
		writeError(w, 404, "connection not found")
		return
	}
	relayID, ok := resourceRelayID(w, req.RelayID, conn.RelayID)
	if !ok {
		return
	}
	connectionMode := connectionModeOrDefault(conn.ConnectionMode)
	if req.ConnectionMode != nil {
		connectionMode = strings.TrimSpace(*req.ConnectionMode)
		if !validConnectionMode(connectionMode) {
			writeError(w, 400, "invalid connection_mode")
			return
		}
	} else if len(req.RelayID) > 0 {
		if string(req.RelayID) == "null" {
			connectionMode = connectionModeDirect
		} else {
			connectionMode = connectionModeRelay
		}
	}
	if usesRelay(connectionMode) {
		// Relay stations reach code hosts only over HTTPS. An http instance
		// resolves an adaptive connection to direct and refuses an explicit
		// relay binding.
		if !vcsRelayHTTPS(conn.InstanceUrl) {
			if connectionMode == connectionModeRelay || len(req.RelayID) > 0 && string(req.RelayID) != "null" {
				writeError(w, 400, "relay requires an HTTPS instance URL")
				return
			}
			connectionMode = connectionModeDirect
			relayID = pgtype.UUID{}
		}
	}
	if usesRelay(connectionMode) {
		if !relayID.Valid {
			primary, err := h.relayPoolBinding(ctx, ws)
			if err != nil {
				writeError(w, 503, "relay configuration unavailable")
				return
			}
			if !primary.Valid {
				writeError(w, 400, "relay is unavailable in this workspace")
				return
			}
			relayID = primary
		}
		if !relayVCSInstanceURL(conn.Provider, conn.InstanceUrl, true) {
			writeError(w, 400, "invalid Git relay binding")
			return
		}
		if !checkRelayBinding(w, ctx, q, ws, relayID) {
			return
		}
	} else {
		relayID = pgtype.UUID{}
	}
	mode := conn.AuthMode
	if req.AuthMode != nil {
		mode = *req.AuthMode
	}
	secret, ok := h.relayGitSecret(w, mode, req.AccessToken, conn.AccessTokenEncrypted, conn.BoardTokenEncrypted != "")
	if !ok {
		return
	}
	if mode == "personal" {
		login = pgtype.Text{Valid: true}
	}
	if err := q.SetWorkspaceVCSRelay(ctx, db.SetWorkspaceVCSRelayParams{ID: id, WorkspaceID: ws, RelayID: relayID, AuthMode: mode, AccessTokenEncrypted: secret, AccountLogin: login, ConnectionMode: connectionMode}); err != nil || tx.Commit(ctx) != nil {
		writeError(w, 500, "failed to store connection")
		return
	}
	w.WriteHeader(204)
}
