package handler

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
)

// defaultPoissonSSOURL is the Poisson domain sign-in page the personal account
// is checked against. Sites that reach it through a different address (for
// example a relay-side proxy) override it with MULTICA_POISSON_SSO_URL.
const defaultPoissonSSOURL = "https://sso.poissonsoft.com/authentication/pc/index.html"

func poissonSSOURL() string {
	if raw := strings.TrimSpace(os.Getenv("MULTICA_POISSON_SSO_URL")); relayHTTPS(raw) {
		return raw
	}
	return defaultPoissonSSOURL
}

// TestPersonalPoissonAccount (POST /api/me/poisson-account/test) checks that a
// stored domain account can reach the Poisson SSO endpoint. It reuses the
// personal-account gate, so only the member's own verified browser can run it.
func (h *Handler) TestPersonalPoissonAccount(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.secureBrowserRequest(r) || h.PoissonAccounts == nil {
		writeError(w, http.StatusServiceUnavailable, "secure personal accounts unavailable")
		return
	}
	userID, verified := poissonVerifiedBrowserUser(r)
	if !verified {
		writeError(w, http.StatusForbidden, "verified browser login required")
		return
	}
	if !auth.ValidateCSRF(r) {
		writeError(w, http.StatusForbidden, "CSRF validation failed")
		return
	}
	if _, _, err := h.PoissonAccounts.Get(r.Context(), userID); errors.Is(err, poissonaccount.ErrNotConfigured) {
		writeError(w, http.StatusBadRequest, "domain account is not configured")
		return
	} else if err != nil {
		writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
		return
	}
	url := poissonSSOURL()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		writeError(w, http.StatusBadGateway, "invalid SSO address")
		return
	}
	req.Header.Set("Accept", "text/html,application/json")
	client := &http.Client{Timeout: 15 * time.Second}
	res, err := client.Do(req)
	if err != nil {
		writeError(w, http.StatusBadGateway, "the SSO endpoint is unreachable")
		return
	}
	defer res.Body.Close()
	if res.StatusCode >= 500 {
		writeError(w, http.StatusBadGateway, "the SSO endpoint returned an error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "connected", "url": url})
}

// TestCodeHostIdentity (POST /workspaces/{id}/vcs/connections/{connectionId}/identity/test)
// re-validates the member's stored token for a workspace code host, directly or
// through that connection's relay station.
func (h *Handler) TestCodeHostIdentity(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.codeHostIdentityUser(w, r)
	if !ok {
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
	login, token, err := h.PoissonAccounts.CodeHostToken(r.Context(), userID, vcs.NormalizeInstanceURL(conn.InstanceUrl))
	if errors.Is(err, poissonaccount.ErrNotConfigured) {
		writeError(w, http.StatusBadRequest, "no token is bound for this code host")
		return
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
		return
	}
	_ = login
	current, err := h.codeHostTokenLogin(r.Context(), conn, token)
	switch {
	case errors.Is(err, errCodeHostTokenRejected):
		writeError(w, http.StatusBadRequest, err.Error())
		return
	case err != nil:
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "connected", "login": current})
}

// TestStandaloneCodeHostIdentity (POST /api/me/code-host-identities/test?instance_url=)
// covers a token bound for an instance no workspace here connects: there is no
// relay to borrow, so the code host is asked directly.
func (h *Handler) TestStandaloneCodeHostIdentity(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.codeHostIdentityUser(w, r)
	if !ok {
		return
	}
	if member, ok := middleware.MemberFromContext(r.Context()); ok && member.UserID.String() != userID {
		writeError(w, http.StatusForbidden, "verified browser login required")
		return
	}
	instance := vcs.NormalizeInstanceURL(r.URL.Query().Get("instance_url"))
	if instance == "" {
		writeError(w, http.StatusBadRequest, "instance_url is required")
		return
	}
	identities, err := h.PoissonAccounts.CodeHostIdentities(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
		return
	}
	provider := ""
	for _, identity := range identities {
		if identity.InstanceURL == instance {
			provider = identity.Provider
			break
		}
	}
	if provider == "" {
		writeError(w, http.StatusBadRequest, "no token is bound for this code host")
		return
	}
	_, token, err := h.PoissonAccounts.CodeHostToken(r.Context(), userID, instance)
	if errors.Is(err, poissonaccount.ErrNotConfigured) {
		writeError(w, http.StatusBadRequest, "no token is bound for this code host")
		return
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
		return
	}
	p, ok := vcs.For(provider)
	if !ok {
		writeError(w, http.StatusBadRequest, "unsupported provider")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	account, err := p.ValidateToken(ctx, instance, token)
	switch {
	case errors.Is(err, vcs.ErrUnauthorized):
		writeError(w, http.StatusBadRequest, errCodeHostTokenRejected.Error())
		return
	case err != nil:
		writeError(w, http.StatusBadGateway, vcsValidationFailureMessage(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "connected", "login": account.Login})
}
