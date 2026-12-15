package handler

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// DaemonRepoGitCredential returns the workspace code-host credential for one
// repository URL. The daemon uses it only for that git command. A repository
// whose host is not a connected code host gets 404, and the daemon keeps
// using the machine's own git credentials. That is how intranet GitLab stays
// on the domain account while Gitea uses the account connected in Settings.
func (h *Handler) DaemonRepoGitCredential(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	workspaceID := strings.TrimSpace(chi.URLParam(r, "workspaceId"))
	if !h.requireDaemonWorkspaceAccess(w, r, workspaceID) {
		return
	}
	if !h.daemonCredentialSeesWorkspaceConfig(r, workspaceID) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	var req struct {
		URL string `json:"url"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil || dec.Decode(&struct{}{}) != io.EOF || strings.TrimSpace(req.URL) == "" {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	if h.VCSSecretBox == nil {
		writeError(w, http.StatusServiceUnavailable, "code host credential unavailable")
		return
	}
	conns, err := h.Queries.ListVCSConnectionsByWorkspace(r.Context(), wsUUID)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "code host credential unavailable")
		return
	}
	conn, matched := matchingCodeHost(conns, req.URL)
	if !matched || conn.RelayID.Valid || conn.AuthMode == "personal" {
		writeError(w, http.StatusNotFound, "no code host for repository")
		return
	}
	token, err := h.openVCSSecret(conn.AccessTokenEncrypted)
	if err != nil || strings.TrimSpace(token) == "" {
		writeError(w, http.StatusServiceUnavailable, "code host credential unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"authorization": gitAuthorizationValue(conn.Provider, conn.AccountLogin, strings.TrimSpace(token)),
	})
}

// matchingCodeHost picks the connected code host whose instance is a prefix
// of the repository URL. The longest instance path wins when several share a host.
func matchingCodeHost(conns []db.VcsConnection, repoURL string) (db.VcsConnection, bool) {
	repo, err := url.Parse(strings.TrimSpace(repoURL))
	if err != nil || repo.Host == "" || (repo.Scheme != "http" && repo.Scheme != "https") {
		return db.VcsConnection{}, false
	}
	repoPath := strings.Trim(repo.Path, "/")
	var best db.VcsConnection
	bestLen := -1
	found := false
	for _, conn := range conns {
		inst, err := url.Parse(vcs.NormalizeInstanceURL(conn.InstanceUrl))
		if err != nil || inst.Host == "" || (inst.Scheme != "http" && inst.Scheme != "https") {
			continue
		}
		if !strings.EqualFold(inst.Scheme, repo.Scheme) || !strings.EqualFold(inst.Host, repo.Host) {
			continue
		}
		base := strings.Trim(inst.Path, "/")
		if base != "" && repoPath != base && !strings.HasPrefix(repoPath, base+"/") {
			continue
		}
		if !found || len(base) > bestLen {
			best = conn
			bestLen = len(base)
			found = true
		}
	}
	return best, found
}

func gitAuthorizationValue(provider, login, token string) string {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "gitea", "forgejo":
		return "token " + token
	default:
		user := strings.TrimSpace(login)
		if user == "" {
			user = "oauth2"
		}
		return "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+token))
	}
}
