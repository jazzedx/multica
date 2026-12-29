package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/multica-ai/multica/server/internal/custom/gitlabtask"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/pullrequest"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type codeHostPullRequest struct {
	RepoURL string `json:"repo_url"`
	pullrequest.Request
}

// proxiedCodeHostRepo resolves a task's /api/relay/git URL back to its
// connection and repository path.
func (h *Handler) proxiedCodeHostRepo(conns []db.VcsConnection, raw string) (db.VcsConnection, string, bool) {
	public := strings.TrimRight(h.cfg.PublicURL, "/")
	if public == "" {
		return db.VcsConnection{}, "", false
	}
	rest, ok := strings.CutPrefix(raw, public+"/api/relay/git/")
	if !ok {
		return db.VcsConnection{}, "", false
	}
	parts := strings.SplitN(rest, "/", 3)
	if len(parts) != 3 {
		return db.VcsConnection{}, "", false
	}
	path := strings.TrimSuffix(strings.TrimSuffix(parts[2], "/"), ".git")
	for _, c := range conns {
		if c.ID.String() == parts[1] && relayRepository.MatchString(path) {
			return c, path, true
		}
	}
	return db.VcsConnection{}, "", false
}

// CodeHostPullRequest lists, views, creates and merges pull requests (Gitea,
// Forgejo) and merge requests (GitLab) on a code host configured under
// Settings → Code repositories. A task acts only on the repositories of its
// own project. Owners and admins may act on any repository of a configured
// host, and so may members on a host that signs in with their own identity;
// on a host with a shared token, members act only on the repositories the
// workspace registered.
func (h *Handler) CodeHostPullRequest(w http.ResponseWriter, r *http.Request) {
	ws, ok := h.serverAccess(w, r, false, false)
	if !ok {
		return
	}
	var in codeHostPullRequest
	dec := json.NewDecoder(io.LimitReader(r.Body, pullrequest.MaxRequestBytes+8192))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || in.Validate() != nil || len(in.RepoURL) > 4096 {
		writeError(w, 400, "invalid pull request operation")
		return
	}
	ctx := r.Context()
	conns, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, parseUUID(ws))
	if err != nil {
		writeError(w, 500, "failed to load code hosts")
		return
	}
	conn, path, ok := h.proxiedCodeHostRepo(conns, in.RepoURL)
	if !ok {
		conn, path, ok = codeHostRepo(conns, strings.TrimSpace(in.RepoURL))
	}
	if !ok {
		conn, path, ok = codeHostRepoByHost(conns, in.RepoURL)
	}
	if !ok {
		writeError(w, 404, "repository does not belong to a configured code host")
		return
	}
	var user string
	var recheck func(context.Context) bool
	if isMachineCredentialActor(r) {
		taskID := r.Header.Get("X-Task-ID")
		run, task, ok := h.relayGitRun(ctx, taskID, conn.AuthMode == "personal")
		if !ok || run.Workspace != ws {
			writeError(w, 403, "active workspace task required")
			return
		}
		project, err := h.currentGitProject(ctx, run, task)
		if err != nil {
			writeError(w, 403, "task project unavailable")
			return
		}
		inProject := func(project claimProjectContext, conns []db.VcsConnection) bool {
			if conn.Provider == "gitlab" && !taskProjectPaths(project, conns, conn).Has(path) {
				return false
			}
			for _, repo := range project.Repos {
				if p, ok := projectRepoPath(conns, conn, repo.URL); ok && p == path {
					return true
				}
			}
			return false
		}
		if !inProject(project, conns) {
			writeError(w, 403, "repository is not in this task's project")
			return
		}
		recheck = h.recheckCodeHostTask(run, func(ctx context.Context, task db.AgentTaskQueue, current []db.VcsConnection) bool {
			live, err := h.currentGitProject(ctx, run, task)
			return err == nil && live.ProjectID == project.ProjectID && gitlabtask.SameConnection(conn, current) && inProject(live, current)
		})
		user = run.User
	} else {
		member, ok := h.workspaceMember(w, r, ws)
		if !ok {
			return
		}
		user = member.UserID.String()
		// A shared token acts with the admin's authority, as on /vcs/api.
		if conn.AuthMode != "personal" && !roleAllowed(member.Role, "owner", "admin") && !h.workspaceRegistersCodeHostRepo(ctx, ws, conns, conn, path) {
			writeError(w, 403, "this code host uses a shared token; members may only work on pull requests of the workspace's repositories")
			return
		}
	}
	auth, err := h.relayGitAuth(ctx, conn, user)
	if err != nil {
		writeError(w, 403, err.Error())
		return
	}
	var projectID int
	call := gitRelayCall{user: user, recheck: recheck}
	if conn.Provider == "gitlab" && recheck != nil {
		projectID, _ = gitlabtask.Find(path, h.taskProjectLookup(ctx, conn, auth, call))
		live, err := h.relayGitAuth(ctx, conn, user)
		if err != nil || !gitlabtask.SameIdentity(auth, live) || !recheck(ctx) {
			writeError(w, 403, errGitRelayGrantChanged.Error())
			return
		}
	}
	if conn.RelayID.Valid && projectID == 0 {
		h.relayPullRequest(w, r, conn, gitRelayCall{user: user, recheck: recheck}, path, auth, in.Request)
		return
	}
	instance, err := url.Parse(vcs.NormalizeInstanceURL(conn.InstanceUrl))
	if err != nil {
		writeError(w, 502, "invalid code host")
		return
	}
	var result any
	switch conn.Provider {
	case "gitlab":
		client, project := directGitClient, path
		if projectID > 0 {
			project = strconv.Itoa(projectID)
			if conn.RelayID.Valid {
				instance = &url.URL{Scheme: "https", Host: "relay.invalid"}
				client = &http.Client{Transport: gitlabtask.PullTransport{ID: projectID, Call: func(ctx context.Context, method, path string, body []byte) (*http.Response, error) {
					req := pullrequest.APIRequest{Method: method, Path: path, Body: body}
					if err := req.Validate(); err != nil {
						return nil, err
					}
					res, err := h.gitlabRelayAPI(ctx, conn, auth, call, req)
					if err != nil {
						return nil, err
					}
					return activityAPIResponse(res), nil
				}}}
			}
		}
		result, err = pullrequest.GitLab(ctx, client, instance, auth.Secret, project, in.Request)
	case "gitea", "forgejo":
		result, err = pullrequest.Gitea(ctx, directGitClient, instance, auth.Secret, path, in.Request)
	default:
		writeError(w, 400, "code host does not support pull requests")
		return
	}
	var upstream *pullrequest.UpstreamError
	switch {
	case errors.As(err, &upstream):
		writeError(w, pullStatus(upstream.Status), upstream.Error())
	case err != nil:
		writeError(w, 502, "code host unavailable")
	default:
		writeJSON(w, 200, result)
	}
}

func pullStatus(status int) int {
	switch status {
	case 400, 401, 403, 404, 405, 409, 422, 429:
		return status
	}
	return 502
}

func (h *Handler) relayPullRequest(w http.ResponseWriter, r *http.Request, conn db.VcsConnection, call gitRelayCall, path string, auth relay.Auth, in pullrequest.Request) {
	if h.RelaySessions == nil {
		writeError(w, 503, "relay unavailable")
		return
	}
	body, _ := json.Marshal(in)
	req := relay.Request{Operation: "merge_requests", Repository: path, ContentLength: int64(len(body)), Auth: auth}
	call.readOnly, call.payload = in.Action == "list" || in.Action == "view", body
	res, err := h.dispatchGitRelay(r.Context(), conn, req, call)
	if errors.Is(err, errGitRelayGrantChanged) {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if err != nil {
		writeError(w, 502, "GitLab relay unavailable")
		return
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 4<<20+1))
	if err != nil || len(data) > 4<<20 {
		writeError(w, 502, "invalid GitLab response")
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
	writeError(w, pullStatus(res.StatusCode), "GitLab relay request failed")
}
