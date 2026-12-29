package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/multica-ai/multica/server/internal/custom/gitlabtask"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/pullrequest"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type codeHostAPICall struct {
	Host    string `json:"host,omitempty"`
	RepoURL string `json:"repo_url,omitempty"`
	pullrequest.APIRequest
}

// codeHostByName matches a connection ID, its instance URL, or its host[:port].
func codeHostByName(conns []db.VcsConnection, name string) (db.VcsConnection, bool) {
	name = strings.TrimSpace(name)
	for _, c := range conns {
		instance := vcs.NormalizeInstanceURL(c.InstanceUrl)
		u, _ := url.Parse(instance)
		if c.ID.String() == name || instance == vcs.NormalizeInstanceURL(name) || u != nil && strings.EqualFold(u.Host, name) {
			return c, true
		}
	}
	return db.VcsConnection{}, false
}

func codeHostNames(conns []db.VcsConnection) string {
	names := make([]string, 0, len(conns))
	for _, c := range conns {
		names = append(names, vcs.NormalizeInstanceURL(c.InstanceUrl))
	}
	return strings.Join(names, ", ")
}

// CodeHostAPI calls the REST API of a code host configured under Settings →
// Code (GitLab /api/v4, Gitea/Forgejo /api/v1) with the connection's identity:
// the requester's own account in personal mode, the saved token otherwise.
// GitLab behind a relay station is reached through that station. A task that
// uses a shared token is held to its project's repositories.
func (h *Handler) CodeHostAPI(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.serverAccess(w, r, false, false)
	if !ok {
		return
	}
	var in codeHostAPICall
	dec := json.NewDecoder(io.LimitReader(r.Body, pullrequest.MaxAPIRequestBytes+16384))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || len(in.Host) > 4096 || len(in.RepoURL) > 4096 {
		writeError(w, 400, "invalid code host API call")
		return
	}
	if err := in.APIRequest.Validate(); err != nil {
		if errors.Is(err, pullrequest.ErrCredentialEndpoint) {
			writeError(w, 403, err.Error())
			return
		}
		writeError(w, 400, "invalid code host API call: method must be GET, POST, PUT, PATCH or DELETE and path relative to /api/v4 (GitLab) or /api/v1 (Gitea)")
		return
	}
	ctx := r.Context()
	conns, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, parseUUID(ws))
	if err != nil {
		writeError(w, 500, "failed to load code hosts")
		return
	}
	var conn db.VcsConnection
	switch {
	case in.RepoURL != "":
		conn, _, ok = h.proxiedCodeHostRepo(conns, in.RepoURL)
		if !ok {
			conn, _, ok = codeHostRepo(conns, strings.TrimSpace(in.RepoURL))
		}
		if !ok {
			conn, _, ok = codeHostRepoByHost(conns, in.RepoURL)
		}
	case in.Host != "":
		conn, ok = codeHostByName(conns, in.Host)
	case len(conns) == 1:
		conn, ok = conns[0], true
	default:
		writeError(w, 400, "several code hosts are configured; pass host (one of: "+codeHostNames(conns)+")")
		return
	}
	if !ok {
		writeError(w, 404, "no configured code host matches (configured: "+codeHostNames(conns)+")")
		return
	}
	if !relayGitProvider(conn.Provider) {
		writeError(w, 400, "code host does not support API calls")
		return
	}
	var user string
	var checked *relay.Auth
	var recheck func(context.Context) bool
	if isMachineCredentialActor(r) {
		run, task, ok := h.relayGitRun(ctx, r.Header.Get("X-Task-ID"), conn.AuthMode == "personal")
		if !ok || run.Workspace != ws {
			writeError(w, 403, "active workspace task required")
			return
		}
		user = run.User
		scoped := run.Squad != "" || conn.AuthMode != "personal"
		access := gitlabtask.Access{Connection: conn}
		recheck = h.recheckCodeHostTask(run, func(ctx context.Context, t db.AgentTaskQueue, current []db.VcsConnection) bool {
			if !scoped {
				return true
			}
			live, err := h.currentGitProject(ctx, run, t)
			return err == nil && access.Current(current, live.ProjectID, taskProjectPaths(live, current, conn))
		})
		if scoped {
			project, err := h.currentGitProject(ctx, run, task)
			if err != nil {
				writeError(w, 403, "task project unavailable")
				return
			}
			access.Project = project.ProjectID
			paths := taskProjectPaths(project, conns, conn)
			if conn.Provider == "gitlab" {
				identity, err := h.relayGitAuth(ctx, conn, user)
				if err != nil {
					writeError(w, 403, err.Error())
					return
				}
				checked = &identity
				lookup := h.taskProjectLookup(ctx, conn, identity, gitRelayCall{user: user, recheck: h.recheckCodeHostTask(run, func(ctx context.Context, t db.AgentTaskQueue, current []db.VcsConnection) bool {
					live, err := h.currentGitProject(ctx, run, t)
					return err == nil && live.ProjectID == access.Project && gitlabtask.SameConnection(conn, current)
				})})
				in.Path, access.Scope, ok = gitlabtask.Resolve(in.Method, in.Path, in.Segments(), in.Body, paths.Has, lookup)
				if !ok || in.Validate() != nil || !recheck(ctx) {
					writeError(w, 403, "GitLab source and target must be verified repositories of this task's project")
					return
				}
			} else {
				access.Scope.Source = in.Repository(conn.Provider)
				if !access.Scope.Allowed(paths.Has) {
					if run.Squad != "" {
						writeError(w, 403, "squad Git access is limited to the assigned project's repositories; call repos/<owner>/<repo>/…")
					} else {
						writeError(w, 403, "this code host uses a shared token; a task may only call paths under its project's repositories (call repos/<owner>/<repo>/…)")
					}
					return
				}
			}
		}
	} else {
		member, ok := h.workspaceMember(w, r, ws)
		if !ok {
			return
		}
		user = member.UserID.String()
		// A shared token acts with the admin's authority. Members without admin
		// rights may only read repositories the workspace registered.
		if conn.AuthMode != "personal" && !roleAllowed(member.Role, "owner", "admin") && !h.memberSharedCodeHostCallAllowed(ctx, ws, conns, conn, in.APIRequest) {
			writeError(w, 403, "this code host uses a shared token; members may only send GET requests for the workspace's repositories (GitLab projects/<url-encoded path>/…, Gitea repos/<owner>/<repo>/…) or list a GitLab group's projects")
			return
		}
	}
	auth, err := h.relayGitAuth(ctx, conn, user)
	if err != nil {
		if conn.AuthMode == "personal" && h.relayGitPersonalAllowed(conn, user) {
			writeError(w, 403, "this code host signs in with the requester's own identity, and none is usable for "+vcs.NormalizeInstanceURL(conn.InstanceUrl)+"; bind a token or check the Poisson account under Settings → Connected accounts")
			return
		}
		writeError(w, 403, err.Error())
		return
	}
	if checked != nil && !gitlabtask.SameIdentity(*checked, auth) {
		writeError(w, 403, errGitRelayGrantChanged.Error())
		return
	}
	if conn.RelayID.Valid {
		h.relayCodeHostAPI(w, r, conn, gitRelayCall{user: user, recheck: recheck}, auth, in.APIRequest)
		return
	}
	if auth.Mode != "fixed" && auth.Mode != "token" {
		writeError(w, 400, "Poisson account sign-in to this code host requires a relay station; bind a code host token under Settings → Connected accounts")
		return
	}
	instance, err := url.Parse(vcs.NormalizeInstanceURL(conn.InstanceUrl))
	if err != nil {
		writeError(w, 502, "invalid code host")
		return
	}
	result, err := pullrequest.API(ctx, directGitClient, conn.Provider, instance, pullrequest.Authorization(conn.Provider, auth.Secret), in.APIRequest)
	if err != nil {
		writeError(w, 502, "code host unavailable: "+err.Error())
		return
	}
	writeJSON(w, 200, result)
}

func (h *Handler) memberSharedCodeHostCallAllowed(ctx context.Context, ws string, conns []db.VcsConnection, conn db.VcsConnection, in pullrequest.APIRequest) bool {
	registered, ok := h.workspaceRepoURLs(ctx, ws)
	return ok && memberSharedCodeHostCall(conns, conn, in, registered)
}

// workspaceRegistersCodeHostRepo reports whether the workspace registered the
// repository at path on conn.
func (h *Handler) workspaceRegistersCodeHostRepo(ctx context.Context, ws string, conns []db.VcsConnection, conn db.VcsConnection, path string) bool {
	registered, ok := h.workspaceRepoURLs(ctx, ws)
	return ok && registeredCodeHostRepo(conns, conn, path, registered)
}

// workspaceRepoURLs returns the URLs of the repositories the workspace
// registered; false when they cannot be read.
func (h *Handler) workspaceRepoURLs(ctx context.Context, ws string) ([]string, bool) {
	workspace, err := h.Queries.GetWorkspace(ctx, parseUUID(ws))
	if err != nil {
		return nil, false
	}
	var refs []workspaceRepoRef
	if len(workspace.Repos) > 0 && json.Unmarshal(workspace.Repos, &refs) != nil {
		return nil, false
	}
	registered := make([]string, 0, len(refs))
	for _, ref := range refs {
		registered = append(registered, ref.URL)
	}
	return registered, true
}

// registeredCodeHostRepo reports whether one of the registered repository
// URLs is the repository at target on conn.
func registeredCodeHostRepo(conns []db.VcsConnection, conn db.VcsConnection, target string, registered []string) bool {
	for _, raw := range registered {
		c, p, ok := codeHostRepo(conns, raw)
		if ok && c.ID == conn.ID && strings.EqualFold(p, target) {
			return true
		}
	}
	return false
}

// memberSharedCodeHostCall reports whether a member without admin rights may
// make this call with a connection's shared token: a read of one of the
// registered repositories, or the project listing of a GitLab group that the
// repository import dialog pages through.
func memberSharedCodeHostCall(conns []db.VcsConnection, conn db.VcsConnection, in pullrequest.APIRequest, registered []string) bool {
	if in.Method != http.MethodGet {
		return false
	}
	segments := in.Segments()
	if conn.Provider == "gitlab" && len(segments) == 3 && segments[0] == "groups" && segments[2] == "projects" {
		return true
	}
	target := in.Repository(conn.Provider)
	return target != "" && registeredCodeHostRepo(conns, conn, target, registered)
}

func taskProjectPaths(project claimProjectContext, conns []db.VcsConnection, conn db.VcsConnection) gitlabtask.Paths {
	paths := gitlabtask.Paths{}
	// A task must not inherit the entire workspace list if the last
	// repository was just removed from its assigned project.
	if conn.Provider == "gitlab" && project.ProjectID != "" {
		for _, resource := range project.Resources {
			if resource.ResourceType != "github_repo" {
				continue
			}
			var repo RepoData
			if json.Unmarshal(resource.ResourceRef, &repo) == nil {
				if path, ok := projectRepoPath(conns, conn, repo.URL); ok {
					paths[strings.ToLower(path)] = true
				}
			}
		}
		return paths
	}
	for _, repo := range project.Repos {
		if path, ok := projectRepoPath(conns, conn, repo.URL); ok {
			paths[strings.ToLower(path)] = true
		}
	}
	return paths
}

// taskProjectLookup uses the task's own identity and transport, never a board token.
func (h *Handler) taskProjectLookup(ctx context.Context, conn db.VcsConnection, auth relay.Auth, call gitRelayCall) gitlabtask.Lookup {
	return func(path string) ([]byte, bool) {
		request := pullrequest.APIRequest{Method: http.MethodGet, Path: path}
		var result pullrequest.APIResult
		var err error
		if conn.RelayID.Valid {
			if h.RelaySessions == nil {
				return nil, false
			}
			result, err = h.gitlabRelayAPI(ctx, conn, auth, call, request)
		} else {
			instance, e := url.Parse(vcs.NormalizeInstanceURL(conn.InstanceUrl))
			if e != nil || (auth.Mode != "token" && auth.Mode != "fixed") {
				return nil, false
			}
			result, err = pullrequest.API(ctx, directGitClient, conn.Provider, instance, pullrequest.Authorization(conn.Provider, auth.Secret), request)
		}
		return result.Body, err == nil && result.Status == http.StatusOK
	}
}

func (h *Handler) relayCodeHostAPI(w http.ResponseWriter, r *http.Request, conn db.VcsConnection, call gitRelayCall, auth relay.Auth, in pullrequest.APIRequest) {
	if h.RelaySessions == nil {
		writeError(w, 503, "relay unavailable")
		return
	}
	body, _ := json.Marshal(in)
	req := relay.Request{Operation: "api", ContentLength: int64(len(body)), Auth: auth}
	call.readOnly, call.payload = in.Method == http.MethodGet, body
	res, err := h.dispatchGitRelay(r.Context(), conn, req, call)
	if errors.Is(err, errGitRelayGrantChanged) {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if err != nil {
		writeError(w, 502, "code host relay unavailable")
		return
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 6<<20+1))
	if err != nil || len(data) > 6<<20 {
		writeError(w, 502, "invalid code host response")
		return
	}
	if res.StatusCode == 200 && json.Valid(data) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(200)
		_, _ = w.Write(data)
		return
	}
	var failure struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(data, &failure) == nil && failure.Error != "" {
		if message := relayRefusalMessage(failure.Error); message != "" {
			writeError(w, pullStatus(res.StatusCode), message)
			return
		}
		writeError(w, pullStatus(res.StatusCode), failure.Error)
		return
	}
	if res.StatusCode == 403 {
		writeError(w, 403, errRelayRefused.Error())
		return
	}
	writeError(w, pullStatus(res.StatusCode), "code host relay request failed")
}
