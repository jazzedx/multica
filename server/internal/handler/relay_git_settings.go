package handler

import (
	"encoding/json"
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

func (h *Handler) relayGitSecret(w http.ResponseWriter, mode string, supplied *string, prior string) (string, bool) {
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
		writeError(w, 400, "access_token required for fixed mode")
	default:
		writeError(w, 400, "invalid auth_mode")
	}
	return "", false
}

func (h *Handler) createRelayVCS(w http.ResponseWriter, r *http.Request, workspace pgtype.UUID, req connectVCSRequest, id pgtype.UUID) {
	target := vcs.NormalizeInstanceURL(req.InstanceURL)
	if !relayGitProvider(req.Provider) || !relayVCSInstanceURL(req.Provider, target) {
		writeError(w, 400, "relay requires a supported Git host instance URL")
		return
	}
	mode := req.AuthMode
	if mode == "" {
		mode = "fixed"
	}
	encrypted, ok := h.relayGitSecret(w, mode, &req.AccessToken, "")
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
	conn, err := q.CreateRelayVCSConnection(ctx, db.CreateRelayVCSConnectionParams{WorkspaceID: workspace, InstanceUrl: target, AccessTokenEncrypted: encrypted, WebhookSecretEncrypted: encHook, ConnectedByID: member.UserID, RelayID: id, AuthMode: mode})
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
		RelayID     json.RawMessage `json:"relay_id"`
		AuthMode    *string         `json:"auth_mode"`
		AccessToken *string         `json:"access_token"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(&struct{}{}) != io.EOF {
		writeError(w, 400, "invalid request body")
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
	conn, err := q.GetWorkspaceVCSConnectionForUpdate(ctx, db.GetWorkspaceVCSConnectionForUpdateParams{ID: id, WorkspaceID: ws})
	if err != nil {
		writeError(w, 404, "connection not found")
		return
	}
	relayID, ok := resourceRelayID(w, req.RelayID, conn.RelayID)
	if !ok {
		return
	}
	mode := conn.AuthMode
	if req.AuthMode != nil {
		mode = *req.AuthMode
	}
	if relayID.Valid && (!relayGitProvider(conn.Provider) || !relayVCSInstanceURL(conn.Provider, conn.InstanceUrl)) || !relayID.Valid && mode == "personal" {
		writeError(w, 400, "invalid Git relay binding")
		return
	}
	if !checkRelayBinding(w, ctx, q, ws, relayID) {
		return
	}
	secret, ok := h.relayGitSecret(w, mode, req.AccessToken, conn.AccessTokenEncrypted)
	if !ok {
		return
	}
	if err := q.SetWorkspaceVCSRelay(ctx, db.SetWorkspaceVCSRelayParams{ID: id, WorkspaceID: ws, RelayID: relayID, AuthMode: mode, AccessTokenEncrypted: secret}); err != nil || tx.Commit(ctx) != nil {
		writeError(w, 500, "failed to store connection")
		return
	}
	w.WriteHeader(204)
}
