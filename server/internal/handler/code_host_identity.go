package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// CodeHostIdentityResponse is one code host a member can act on as
// themselves. ConnectionID is empty for a token bound in another workspace.
type CodeHostIdentityResponse struct {
	ConnectionID string     `json:"connection_id,omitempty"`
	Provider     string     `json:"provider"`
	InstanceURL  string     `json:"instance_url"`
	RelayID      string     `json:"relay_id,omitempty"`
	Bound        bool       `json:"bound"`
	Login        string     `json:"login,omitempty"`
	UpdatedAt    *time.Time `json:"updated_at,omitempty"`
}

var errCodeHostTokenRejected = errors.New("the code host rejected the token")

// errCodeHostTokenScope is a token the code host understood but would not use
// for its account endpoint: the station sees that as a permission denial, and
// the token needs a scope the member has not granted.
var errCodeHostTokenScope = fmt.Errorf("%w; a GitLab personal access token needs the api or read_user scope", errCodeHostTokenRejected)

// errCodeHostTokenRepositoryScope is a GitLab token that signs in but cannot
// read repositories over Git: the API check passed on read_api, while a native
// checkout needs read_repository (VTX-324).
var errCodeHostTokenRepositoryScope = errors.New("this GitLab personal access token cannot read repositories; add the read_repository scope to the token (api also works) and bind it again")

// codeHostIdentityUser admits only a verified browser session of the member
// itself: agents and API tokens can never read or replace a personal token.
func (h *Handler) codeHostIdentityUser(w http.ResponseWriter, r *http.Request) (string, bool) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.secureBrowserRequest(r) || h.PoissonAccounts == nil {
		writeError(w, http.StatusServiceUnavailable, "secure personal accounts unavailable")
		return "", false
	}
	userID, verified := poissonVerifiedBrowserUser(r)
	if !verified || isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, "verified browser login required")
		return "", false
	}
	if member, ok := middleware.MemberFromContext(r.Context()); ok && member.UserID.String() != userID {
		writeError(w, http.StatusForbidden, "verified browser login required")
		return "", false
	}
	if !auth.ValidateCSRF(r) {
		writeError(w, http.StatusForbidden, "CSRF validation failed")
		return "", false
	}
	return userID, true
}

// ListCodeHostIdentities (GET /workspaces/{id}/vcs/identities) lists the
// workspace's personal-mode code hosts with the member's binding, followed by
// tokens the member bound for instances this workspace does not connect.
func (h *Handler) ListCodeHostIdentities(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.codeHostIdentityUser(w, r)
	if !ok {
		return
	}
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	conns, err := h.Queries.ListVCSConnectionsByWorkspace(r.Context(), ws)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load code hosts")
		return
	}
	bound, err := h.PoissonAccounts.CodeHostIdentities(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
		return
	}
	byInstance := make(map[string]poissonaccount.CodeHostIdentity, len(bound))
	for _, id := range bound {
		byInstance[id.InstanceURL] = id
	}
	out := []CodeHostIdentityResponse{}
	listed := map[string]bool{}
	for _, conn := range conns {
		// Every connection carries the member's own token binding: in
		// member-mode access settings it is the acting credential, and the
		// detail page shows it beside the team account either way.
		instance := vcs.NormalizeInstanceURL(conn.InstanceUrl)
		item := CodeHostIdentityResponse{ConnectionID: conn.ID.String(), Provider: conn.Provider, InstanceURL: instance}
		if conn.RelayID.Valid {
			item.RelayID = conn.RelayID.String()
		}
		if id, ok := byInstance[instance]; ok {
			updated := id.UpdatedAt
			item.Bound, item.Login, item.UpdatedAt = true, id.Login, &updated
		}
		listed[instance] = true
		out = append(out, item)
	}
	for _, id := range bound {
		if listed[id.InstanceURL] {
			continue
		}
		updated := id.UpdatedAt
		out = append(out, CodeHostIdentityResponse{Provider: id.Provider, InstanceURL: id.InstanceURL, Bound: true, Login: id.Login, UpdatedAt: &updated})
	}
	writeJSON(w, http.StatusOK, map[string]any{"identities": out})
}

// CodeHostIdentity (PUT|DELETE /workspaces/{id}/vcs/connections/{connectionId}/identity)
// binds the member's own token for the connection's instance after the code
// host accepts it, or removes the binding.
func (h *Handler) CodeHostIdentity(w http.ResponseWriter, r *http.Request) {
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
	instance := vcs.NormalizeInstanceURL(conn.InstanceUrl)
	switch r.Method {
	case http.MethodDelete:
		if h.PoissonAccounts.DeleteCodeHostToken(r.Context(), userID, instance) != nil {
			writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	case http.MethodPut:
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var in struct {
		Token string `json:"token"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || dec.Decode(&struct{}{}) != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid token")
		return
	}
	token := strings.TrimSpace(in.Token)
	if token == "" || len(token) > 4096 || strings.ContainsAny(token, " \t\r\n") {
		writeError(w, http.StatusBadRequest, "invalid token")
		return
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
	if scopes, known := h.codeHostTokenScopes(r.Context(), conn, token); known && !gitLabTokenReadsRepositories(scopes) {
		writeError(w, http.StatusBadRequest, errCodeHostTokenRepositoryScope.Error())
		return
	}
	err = h.PoissonAccounts.SetCodeHostToken(r.Context(), userID, instance, conn.Provider, login, token)
	if errors.Is(err, poissonaccount.ErrInvalidToken) {
		writeError(w, http.StatusBadRequest, "invalid token")
		return
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"login": login})
}

// DeleteCodeHostIdentity (DELETE /me/code-host-identities?instance_url=)
// removes a binding for an instance no workspace at hand connects.
func (h *Handler) DeleteCodeHostIdentity(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.codeHostIdentityUser(w, r)
	if !ok {
		return
	}
	instance := vcs.NormalizeInstanceURL(r.URL.Query().Get("instance_url"))
	if instance == "" {
		writeError(w, http.StatusBadRequest, "instance_url is required")
		return
	}
	if h.PoissonAccounts.DeleteCodeHostToken(r.Context(), userID, instance) != nil {
		writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// gitLabTokenReadsRepositories reports whether a GitLab token's scopes allow a
// native Git checkout. The api scope covers every endpoint and read_repository
// (or write_repository) is the narrow scope Git over HTTPS accepts.
func gitLabTokenReadsRepositories(scopes []string) bool {
	for _, scope := range scopes {
		switch scope {
		case "api", "read_repository", "write_repository":
			return true
		}
	}
	return false
}

// codeHostTokenScopes asks the code host which scopes a token carries. known
// is false when the code host cannot report them (another provider, an older
// instance, a token type without introspection); binding then proceeds as
// before and the first checkout reports the refusal.
func (h *Handler) codeHostTokenScopes(ctx context.Context, conn db.VcsConnection, token string) (scopes []string, known bool) {
	if conn.Provider != "gitlab" {
		return nil, false
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if !conn.RelayID.Valid {
		provider, ok := vcs.For(conn.Provider)
		checker, supports := provider.(vcs.TokenScopeChecker)
		if !ok || !supports {
			return nil, false
		}
		scopes, err := checker.TokenScopes(ctx, vcs.NormalizeInstanceURL(conn.InstanceUrl), token)
		if err != nil {
			return nil, false
		}
		return scopes, true
	}
	if h.RelaySessions == nil {
		return nil, false
	}
	req := relay.Request{Operation: "token_scopes", Auth: relay.Auth{Mode: "token", Username: "oauth2", Secret: token}}
	res, err := h.dispatchGitRelay(ctx, conn, req, gitRelayCall{readOnly: true})
	if err != nil {
		return nil, false
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, false
	}
	var info struct {
		Scopes []string `json:"scopes"`
	}
	if json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&info) != nil || info.Scopes == nil {
		return nil, false
	}
	return info.Scopes, true
}

// codeHostTokenLoginError turns a station's answer to a token check into the
// message the member reads. A station refusal names its own reason, so a
// disabled workspace connection is never reported as a token problem, and a
// token the code host would not use for its account endpoint names its scope.
func codeHostTokenLoginError(status int, body io.Reader) error {
	switch status {
	case http.StatusUnauthorized:
		if relayRefusalCode(body) == relayprotocol.CodeHostTokenScope {
			return errCodeHostTokenScope
		}
		return errCodeHostTokenRejected
	case http.StatusForbidden:
		if message := relayRefusalMessage(relayRefusalCode(body)); message != "" {
			return errors.New(message)
		}
		return errRelayRefused
	}
	return errors.New("the relay station could not reach the code host")
}

// codeHostTokenLogin asks the code host who the token belongs to, directly or
// through the connection's relay station.
func (h *Handler) codeHostTokenLogin(ctx context.Context, conn db.VcsConnection, token string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if !conn.RelayID.Valid {
		provider, ok := vcs.For(conn.Provider)
		if !ok {
			return "", errors.New("unsupported provider")
		}
		account, err := provider.ValidateToken(ctx, vcs.NormalizeInstanceURL(conn.InstanceUrl), token)
		if errors.Is(err, vcs.ErrUnauthorized) {
			return "", errCodeHostTokenRejected
		}
		if err != nil {
			return "", errors.New(vcsValidationFailureMessage(err))
		}
		return account.Login, nil
	}
	if h.RelaySessions == nil {
		return "", errors.New("relay unavailable")
	}
	req := relay.Request{Operation: "whoami", Auth: relay.Auth{Mode: "token", Username: "oauth2", Secret: token}}
	res, err := h.dispatchGitRelay(ctx, conn, req, gitRelayCall{readOnly: true})
	if err != nil {
		return "", errors.New("the relay station is unavailable")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", codeHostTokenLoginError(res.StatusCode, res.Body)
	}
	var user struct {
		Username string `json:"username"`
	}
	if json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&user) != nil || user.Username == "" {
		return "", errors.New("invalid code host response")
	}
	return user.Username, nil
}
