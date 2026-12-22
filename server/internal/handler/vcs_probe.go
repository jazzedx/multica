package handler

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
)

// TestVCSConnection (POST /workspaces/{id}/vcs/connections/{connectionId}/test)
// re-checks a stored code host connection end to end: it uses the credential
// the connection actually acts with — its sealed token, or the calling
// member's bound token in personal mode — and asks the instance who it belongs
// to, directly or through the connection's relay station. Admins use it to
// tell a rejected or rotated token apart from an unreachable instance without
// reconnecting the host.
func (h *Handler) TestVCSConnection(w http.ResponseWriter, r *http.Request) {
	if !h.isVCSAvailable() {
		writeError(w, http.StatusNotFound, "vcs integration is not available on this deployment")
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

	var token string
	// `account=team` tests the workspace team account whatever the connection's
	// access identity mode is: the account row on the detail page has its own
	// test action. Without it the connection's acting credential is tested.
	account := r.URL.Query().Get("account")
	if account == "team" {
		if !h.isVCSConfigured() {
			writeError(w, http.StatusServiceUnavailable, "vcs credential key unavailable")
			return
		}
		_, teamToken, ok := h.vcsTeamCredential(conn)
		if !ok {
			writeError(w, http.StatusBadRequest, "no team account token is configured for this code host")
			return
		}
		token = teamToken
	} else if account == "personal" || account == "" && conn.AuthMode == "personal" {
		// Personal connections act as the member whose token is bound, so the
		// test runs under that member's verified browser session.
		userID, ok := h.codeHostIdentityUser(w, r)
		if !ok {
			return
		}
		_, token, err = h.PoissonAccounts.CodeHostToken(r.Context(), userID, vcs.NormalizeInstanceURL(conn.InstanceUrl))
		if errors.Is(err, poissonaccount.ErrNotConfigured) {
			writeError(w, http.StatusBadRequest, "no token is bound for this code host")
			return
		}
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
			return
		}
	} else {
		if !h.isVCSConfigured() {
			writeError(w, http.StatusServiceUnavailable, "vcs credential key unavailable")
			return
		}
		_, teamToken, ok := h.vcsTeamCredential(conn)
		if !ok {
			writeError(w, http.StatusBadRequest, "no credential is stored for this code host")
			return
		}
		token = teamToken
	}

	login, err := h.codeHostTokenLogin(r.Context(), conn, token)
	switch {
	case errors.Is(err, errCodeHostTokenRejected):
		writeError(w, http.StatusBadRequest, err.Error())
		return
	case err != nil:
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	if login == "" {
		login = conn.AccountLogin
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "connected", "login": login})
}
