package handler

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/pullrequest"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// VCSRepositoryResponse is one repository a code hosting account can reach.
type VCSRepositoryResponse struct {
	ID                string `json:"id,omitempty"`
	PathWithNamespace string `json:"path_with_namespace"`
	WebURL            string `json:"web_url,omitempty"`
}

// ListVCSConnectionRepositories (GET
// /workspaces/{id}/vcs/connections/{connectionId}/repositories?account=team|personal)
// lists the repositories one of a connection's accounts can access. `team`
// reads with the workspace team account (admin-configured, shared by every
// member); `personal` reads with the calling member's own bound code host
// token. Both are listed on the code host detail page so a connection can show
// what each account reaches without changing the other.
//
// Nothing here changes the connection's access identity mode: the list is the
// account's own view of the code host.
func (h *Handler) ListVCSConnectionRepositories(w http.ResponseWriter, r *http.Request) {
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
	account := strings.TrimSpace(r.URL.Query().Get("account"))
	if account == "" {
		account = "team"
	}
	if account != "team" && account != "personal" {
		writeError(w, http.StatusBadRequest, "account must be team or personal")
		return
	}
	var login, token string
	if account == "team" {
		if !h.isVCSConfigured() {
			writeError(w, http.StatusServiceUnavailable, "vcs credential key unavailable")
			return
		}
		login, token, ok = h.vcsTeamCredential(conn)
		if !ok {
			writeError(w, http.StatusBadRequest, "no team account token is configured for this code host")
			return
		}
	} else {
		userID, ok := h.codeHostIdentityUser(w, r)
		if !ok {
			return
		}
		var found bool
		login, token, found, err = h.codeHostIdentity(r.Context(), conn, userID)
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "personal account unavailable")
			return
		}
		if !found {
			writeError(w, http.StatusBadRequest, "no token is bound for this code host")
			return
		}
	}
	query := strings.TrimSpace(r.URL.Query().Get("query"))
	if len(query) > 512 {
		writeError(w, http.StatusBadRequest, "query too long")
		return
	}
	repos, err := h.listVCSRepositories(r, conn, login, token, query, account == "team")
	if err != nil {
		var upstream *vcsRepositoryError
		if errors.As(err, &upstream) {
			writeError(w, upstream.status, upstream.message)
			return
		}
		writeError(w, http.StatusBadGateway, "code host unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"repositories": repos})
}

type vcsRepositoryError struct {
	status  int
	message string
}

func (e *vcsRepositoryError) Error() string { return e.message }

// listVCSRepositories asks the code host for the repositories the credential
// can reach: directly when the connection is direct, through its relay station
// otherwise. A station answers with the same JSON array shape as GitLab
// (Gitea/Forgejo projects are reshaped by the station); a direct Gitea call
// answers with its own repos/search envelope, which is normalized here.
func (h *Handler) listVCSRepositories(r *http.Request, conn db.VcsConnection, login, token, query string, team bool) ([]VCSRepositoryResponse, error) {
	ctx := r.Context()
	if conn.RelayID.Valid {
		if h.RelaySessions == nil || !h.PoissonRequestHTTPS(r) {
			return nil, &vcsRepositoryError{http.StatusServiceUnavailable, "HTTPS relay unavailable"}
		}
		auth := relay.Auth{Mode: "token", Username: gitUsername(conn, login), Secret: token}
		req := relay.Request{Operation: "list_projects", Query: query, Auth: auth}
		res, err := h.dispatchGitRelay(ctx, conn, req, gitRelayCall{readOnly: true, boardToken: team})
		if err != nil {
			return nil, &vcsRepositoryError{http.StatusBadGateway, "Git relay unavailable"}
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			switch res.StatusCode {
			case http.StatusUnauthorized:
				return nil, &vcsRepositoryError{http.StatusBadRequest, "the code host rejected the token"}
			case http.StatusForbidden:
				return nil, &vcsRepositoryError{http.StatusForbidden, "the relay station refused the request"}
			case http.StatusNotFound:
				return nil, &vcsRepositoryError{http.StatusNotFound, "the relay station could not list the code host's repositories"}
			default:
				return nil, &vcsRepositoryError{http.StatusBadGateway, "the relay station could not reach the code host"}
			}
		}
		media, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
		if media != "application/json" {
			return nil, &vcsRepositoryError{http.StatusBadGateway, "invalid code host response"}
		}
		data, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
		if err != nil {
			return nil, &vcsRepositoryError{http.StatusBadGateway, "invalid code host response"}
		}
		return parseVCSRepositories(data, conn.Provider)
	}
	if !relayGitProvider(conn.Provider) {
		return nil, &vcsRepositoryError{http.StatusBadRequest, "code host does not support repository listing"}
	}
	instance, err := url.Parse(vcs.NormalizeInstanceURL(conn.InstanceUrl))
	if err != nil {
		return nil, &vcsRepositoryError{http.StatusBadGateway, "invalid code host"}
	}
	path := repositoryListPath(conn.Provider, query)
	result, err := pullrequest.API(ctx, directGitClient, conn.Provider, instance, pullrequest.Authorization(conn.Provider, token), pullrequest.APIRequest{Method: http.MethodGet, Path: path})
	if err != nil {
		return nil, &vcsRepositoryError{http.StatusBadGateway, "code host unavailable: " + err.Error()}
	}
	if result.Status == http.StatusUnauthorized {
		return nil, &vcsRepositoryError{http.StatusBadRequest, "the code host rejected the token"}
	}
	if result.Status != http.StatusOK {
		return nil, &vcsRepositoryError{http.StatusBadGateway, "the code host could not list repositories"}
	}
	return parseVCSRepositories(result.Body, conn.Provider)
}

func repositoryListPath(provider, query string) string {
	params := url.Values{}
	if provider == "gitlab" {
		params.Set("membership", "true")
		params.Set("simple", "true")
		params.Set("per_page", "100")
		params.Set("order_by", "last_activity_at")
		if query != "" {
			params.Set("search", query)
		}
		return "projects?" + params.Encode()
	}
	params.Set("limit", "50")
	params.Set("sort", "updated")
	params.Set("order", "desc")
	if query != "" {
		params.Set("q", query)
	}
	return "repos/search?" + params.Encode()
}

func parseVCSRepositories(data []byte, provider string) ([]VCSRepositoryResponse, error) {
	// Gitea/Forgejo's direct repos/search answers with an envelope; the relay
	// station reshapes it to the plain array below, so both are accepted.
	var envelope struct {
		Data []struct {
			ID       int64  `json:"id"`
			FullName string `json:"full_name"`
			HTMLURL  string `json:"html_url"`
			WebURL   string `json:"web_url"`
		} `json:"data"`
	}
	if provider != "gitlab" && json.Unmarshal(data, &envelope) == nil && envelope.Data != nil {
		out := make([]VCSRepositoryResponse, 0, len(envelope.Data))
		for _, item := range envelope.Data {
			if item.FullName == "" {
				continue
			}
			out = append(out, VCSRepositoryResponse{
				ID:                intString(item.ID),
				PathWithNamespace: item.FullName,
				WebURL:            firstNonEmpty(item.HTMLURL, item.WebURL),
			})
		}
		return out, nil
	}
	var items []struct {
		ID                json.RawMessage `json:"id"`
		PathWithNamespace string          `json:"path_with_namespace"`
		FullName          string          `json:"full_name"`
		WebURL            string          `json:"web_url"`
		HTMLURL           string          `json:"html_url"`
	}
	if err := json.Unmarshal(data, &items); err != nil {
		return nil, &vcsRepositoryError{http.StatusBadGateway, "invalid code host response"}
	}
	out := make([]VCSRepositoryResponse, 0, len(items))
	for _, item := range items {
		path := firstNonEmpty(item.PathWithNamespace, item.FullName)
		if path == "" {
			continue
		}
		out = append(out, VCSRepositoryResponse{
			ID:                rawJSONString(item.ID),
			PathWithNamespace: path,
			WebURL:            firstNonEmpty(item.WebURL, item.HTMLURL),
		})
	}
	return out, nil
}

func intString(value int64) string {
	if value == 0 {
		return ""
	}
	data, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	return string(data)
}

func rawJSONString(value json.RawMessage) string {
	var text string
	if json.Unmarshal(value, &text) == nil {
		return text
	}
	var number int64
	if json.Unmarshal(value, &number) == nil && number != 0 {
		return intString(number)
	}
	return ""
}
