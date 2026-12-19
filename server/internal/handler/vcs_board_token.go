package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// SetVCSBoardToken (PUT|DELETE /workspaces/{id}/vcs/connections/{connectionId}/board-token)
// stores or clears the board service token: one fixed credential that the
// repository and board reads act as, so a workspace whose members have not
// bound their own token still sees code data. It never touches the credential a
// push or pull request uses — those keep acting as the member who asked for
// them — and it is not the connection's own axis: a personal-mode connection
// keeps acting as each member for writes while reads use this token.
func (h *Handler) SetVCSBoardToken(w http.ResponseWriter, r *http.Request) {
	if !h.isVCSAvailable() || !h.isVCSConfigured() {
		writeFeatureDisabled(w, "vcs_not_configured", "vcs integration not configured (MULTICA_VCS_SECRET_KEY unset)")
		return
	}
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "connectionId"), "connection id")
	if !ok {
		return
	}
	conn, err := h.Queries.GetVCSConnectionByID(r.Context(), id)
	if err != nil || conn.WorkspaceID != ws {
		writeError(w, http.StatusNotFound, "vcs connection not found")
		return
	}

	var encrypted, login string
	switch r.Method {
	case http.MethodDelete:
	case http.MethodPut:
		var in struct {
			Token string `json:"token"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
		dec.DisallowUnknownFields()
		if dec.Decode(&in) != nil || dec.Decode(&struct{}{}) != io.EOF {
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		token := strings.TrimSpace(in.Token)
		if token == "" {
			writeError(w, http.StatusBadRequest, "token is required")
			return
		}
		// The token must work against this exact code host (directly or through
		// its relay station) before it is stored: a rejected token would leave
		// every board empty and look like a data problem.
		// A new token invalidates prior backup approvals. Only the configured
		// primary station may validate the replacement before it is saved.
		conn.RelayFallbackIds = nil
		login, err = h.codeHostTokenLogin(r.Context(), conn, token)
		switch {
		case errors.Is(err, errCodeHostTokenRejected):
			writeError(w, http.StatusBadRequest, err.Error())
			return
		case err != nil:
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		encrypted, err = h.sealVCSSecret(token)
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "credential storage unavailable")
			return
		}
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	updated, err := h.Queries.SetVCSBoardToken(r.Context(), db.SetVCSBoardTokenParams{
		BoardTokenEncrypted: encrypted,
		BoardAccountLogin:   login,
		ID:                  id,
		WorkspaceID:         ws,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save the board token")
		return
	}
	writeJSON(w, http.StatusOK, h.vcsConnectionToResponse(updated))
}
