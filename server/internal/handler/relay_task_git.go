package handler

import (
	"compress/gzip"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const relayGitIssuer = "multica-workspace-relay-git"

type relayGitClaims struct {
	Run        poissonRun `json:"run"`
	Connection string     `json:"connection"`
	Relay      string     `json:"relay"`
	Repository string     `json:"repository"`
	Project    string     `json:"project"`
	jwt.RegisteredClaims
}

func relayGitKey() ([]byte, error) {
	secret := auth.JWTSecret()
	if err := auth.ValidateJWTSecret(string(secret)); err != nil {
		return nil, err
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(relayGitIssuer))
	return mac.Sum(nil), nil
}

// boundGitRepo resolves a repository URL to its configured code host and the
// host-relative repository path served under /api/relay/git. Relay-bound
// connections are forwarded by their station; direct connections with a
// workspace credential are forwarded by the API itself.
func boundGitRepo(conns []db.VcsConnection, raw string) (db.VcsConnection, string, bool) {
	c, path, ok := codeHostRepo(conns, raw)
	return c, path, ok && proxiedGitConnection(c)
}

// codeHostRepo resolves a repository URL to its configured code host and the
// host-relative repository path.
func codeHostRepo(conns []db.VcsConnection, raw string) (db.VcsConnection, string, bool) {
	c, ok := matchingCodeHost(conns, raw)
	if !ok || !relayVCSInstanceURL(c.Provider, c.InstanceUrl, c.RelayID.Valid) || !relayVCSInstanceURL(c.Provider, raw, c.RelayID.Valid) {
		return c, "", false
	}
	target, _ := url.Parse(c.InstanceUrl)
	repo, _ := url.Parse(raw)
	path := strings.TrimSuffix(strings.TrimPrefix(repo.Path, strings.TrimRight(target.Path, "/")+"/"), ".git")
	return c, path, len(path) <= 4096 && relayRepository.MatchString(path)
}

func proxiedGitConnection(c db.VcsConnection) bool {
	return relayGitProvider(c.Provider) && (c.RelayID.Valid || c.AuthMode == "fixed" || c.AuthMode == "personal")
}

// codeHostRepoByHost resolves a repository URL whose scheme or port differs
// from the configured connection. A self-hosted instance is often registered
// twice (http://host/... in a project resource and https://host:8443/... as
// the connection); the hostname and path still name the same repository. The
// URL only identifies the repository: the request still goes to the
// connection's configured instance URL.
func codeHostRepoByHost(conns []db.VcsConnection, raw string) (db.VcsConnection, string, bool) {
	repo, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || repo.User != nil || repo.RawQuery != "" || repo.Fragment != "" || repo.ForceQuery ||
		(repo.Scheme != "http" && repo.Scheme != "https") || repo.Hostname() == "" {
		return db.VcsConnection{}, "", false
	}
	repoPath := strings.TrimSuffix(strings.Trim(repo.Path, "/"), ".git")
	var best db.VcsConnection
	var bestPath string
	bestLen, matches := -1, 0
	for _, c := range conns {
		if !relayVCSInstanceURL(c.Provider, c.InstanceUrl, c.RelayID.Valid) {
			continue
		}
		inst, err := url.Parse(strings.TrimRight(strings.TrimSpace(c.InstanceUrl), "/"))
		if err != nil || !strings.EqualFold(inst.Hostname(), repo.Hostname()) {
			continue
		}
		base := strings.Trim(inst.Path, "/")
		path := repoPath
		if base != "" {
			if !strings.HasPrefix(path, base+"/") {
				continue
			}
			path = strings.TrimPrefix(path, base+"/")
		}
		if path == "" || len(path) > 4096 || !relayRepository.MatchString(path) {
			continue
		}
		matches++
		if len(base) > bestLen {
			best, bestPath, bestLen = c, path, len(base)
		}
	}
	if matches != 1 {
		return db.VcsConnection{}, "", false
	}
	return best, bestPath, true
}

// projectRepoPath returns the repository path a project repository URL names
// on conn. It accepts the exact connection URL or the same instance under
// another scheme or port form.
func projectRepoPath(conns []db.VcsConnection, conn db.VcsConnection, raw string) (string, bool) {
	if c, p, ok := codeHostRepo(conns, raw); ok {
		return p, c.ID == conn.ID
	}
	c, p, ok := codeHostRepoByHost(conns, raw)
	return p, ok && c.ID == conn.ID
}

// relayGitCacheScope groups only equivalent upstream reads. A personal
// connection uses the requesting member, a fixed connection its configured
// account. Task and agent identities remain part of the per-request token.
func relayGitCacheScope(key []byte, claims relayGitClaims, conn db.VcsConnection) string {
	mac := hmac.New(sha256.New, key)
	fields := []string{"git-cache-v1", claims.Run.Workspace, claims.Project, claims.Connection,
		claims.Relay, conn.InstanceUrl, conn.AuthMode, claims.Run.User,
		conn.UpdatedAt.Time.UTC().Format(time.RFC3339Nano), claims.Repository}
	mac.Write([]byte(strings.Join(fields, "\x00")))
	return hex.EncodeToString(mac.Sum(nil))
}

func (h *Handler) addRelayGitForClaim(ctx context.Context, task db.AgentTaskQueue, project claimProjectContext, resp *AgentTaskResponse) error {
	if len(project.Repos) == 0 {
		return nil
	}
	conns, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, parseUUID(resp.WorkspaceID))
	if err != nil {
		return err
	}
	byMode := make(map[string]poissonRun, 2)
	var retained []RepoData
	replacements := map[string]string{}
	for _, repo := range project.Repos {
		conn, path, ok := boundGitRepo(conns, repo.URL)
		relayed := conn.RelayID.Valid
		// Never let a denied squad or automated run fall back to the
		// computer owner's credentials on a personal connection.
		scopedPersonal := conn.AuthMode == "personal" && task.IssueID.Valid && (task.SquadID.Valid || task.UsageSquadID.Valid || !task.OriginatorUserID.Valid)
		unproxied := func() {
			if relayed || scopedPersonal {
				replacements[repo.URL] = ""
			} else {
				retained = append(retained, repo)
			}
		}
		if !ok || relayed && h.RelaySessions == nil || !relayed && !relayHTTPS(h.cfg.PublicURL) {
			unproxied()
			continue
		}
		run, checked := byMode[conn.AuthMode]
		if !checked {
			run, _, _ = h.relayGitRunForOperation(ctx, task.ID.String(), conn.AuthMode == "personal", "fetch")
			byMode[conn.AuthMode] = run
		}
		if run.Task == "" || run.Workspace != resp.WorkspaceID || !relayClaimBoundToTask(task, run) {
			if scopedPersonal && !checked {
				logSquadGitWithheld(ctx, task)
			}
			if scopedPersonal && !checked && resp.Agent != nil {
				resp.Agent.Instructions += "\n\nPersonal Git access is unavailable for this run. Ask a member to request the operation directly on the assigned issue. Do not use another account or local credentials."
			}
			unproxied()
			continue
		}
		if !relayHTTPS(h.cfg.PublicURL) {
			return errors.New("configure an HTTPS public URL for relay Git")
		}
		key, err := relayGitKey()
		if err != nil {
			return err
		}
		claims := relayGitClaims{Run: run, Connection: conn.ID.String(), Relay: conn.RelayID.String(), Repository: path, Project: project.ProjectID, RegisteredClaims: jwt.RegisteredClaims{Issuer: relayGitIssuer, Audience: jwt.ClaimStrings{relayGitIssuer}, ExpiresAt: jwt.NewNumericDate(time.Now().Add(12 * time.Hour))}}
		token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
		if err != nil {
			return err
		}
		endpoint, _ := url.Parse(h.cfg.PublicURL)
		upstream := repo.URL
		repo.URL = endpoint.JoinPath("api/relay/git", run.Task, conn.ID.String(), path+".git").String()
		replacements[upstream] = repo.URL
		retained = append(retained, repo)
		if resp.RelayGitTokens == nil {
			resp.RelayGitTokens = map[string]string{}
		}
		resp.RelayGitTokens[repo.URL] = token
		if resp.RelayGitCacheScopes == nil {
			resp.RelayGitCacheScopes = map[string]string{}
		}
		resp.RelayGitCacheScopes[repo.URL] = relayGitCacheScope(key, claims, conn)
		if resp.RelayGitUpstreams == nil {
			resp.RelayGitUpstreams = map[string]string{}
		}
		resp.RelayGitUpstreams[repo.URL] = upstream
	}
	// A personal-mode write is performed as the requesting member, so a member
	// with no bound token cannot push, open or merge anything on that host.
	// Report it with the claim so the agent stops before committing: a refusal
	// buried in a git push after the work is done costs a whole run (VTX-91).
	if run, ok := byMode["personal"]; ok && run.User != "" {
		resp.CodeHostTokenMissing = h.personalTokenMissing(ctx, conns, project.Repos, run.User)
	}
	if len(replacements) > 0 {
		resources := make([]ProjectResourceData, 0, len(resp.ProjectResources))
		for _, res := range resp.ProjectResources {
			if res.ResourceType == "github_repo" {
				var fields map[string]json.RawMessage
				var raw string
				if json.Unmarshal(res.ResourceRef, &fields) == nil && json.Unmarshal(fields["url"], &raw) == nil {
					if endpoint, bound := replacements[raw]; bound {
						if endpoint == "" {
							continue
						}
						fields["url"], _ = json.Marshal(endpoint)
						res.ResourceRef, err = json.Marshal(fields)
						if err != nil {
							return err
						}
					}
				}
			}
			resources = append(resources, res)
		}
		resp.ProjectResources = resources
	}
	resp.Repos = retained
	return nil
}

// relayGitRun also returns the task row it loaded, so callers can hand it to
// currentGitProject instead of reading the same row again on every Git
// request.
func (h *Handler) relayGitRun(ctx context.Context, taskID string, personal bool) (poissonRun, db.AgentTaskQueue, bool) {
	return h.relayGitRunForOperation(ctx, taskID, personal, "")
}

// Checkout grants never authorize pushes or code-host API operations.
func (h *Handler) relayGitRunForOperation(ctx context.Context, taskID string, personal bool, op string) (poissonRun, db.AgentTaskQueue, bool) {
	bound, ok := h.relayMCPTask(ctx, taskID)
	if !ok {
		return poissonRun{}, db.AgentTaskQueue{}, false
	}
	task, err := h.Queries.GetAgentTask(ctx, parseUUID(bound.Task))
	if err != nil {
		return poissonRun{}, db.AgentTaskQueue{}, false
	}
	if !personal {
		return bound, task, true
	}
	var run poissonRun
	if task.SquadID.Valid ||
		(task.UsageSquadID.Valid && (task.OriginatorSource.String == "delegation" || task.OriginatorSource.String == "comment_source")) {
		run, ok = h.squadGitPrincipal(ctx, task, bound, op == "fetch" || op == "discover_fetch")
	} else {
		run, ok = h.relayTaskPrincipalForClaim(ctx, task, bound)
	}
	return run, task, ok
}

// API and pull request reads may be retried after a network failure. Refresh
// the initiating task and its repository access before forwarding the retry.
func (h *Handler) recheckCodeHostTask(run poissonRun, allowed func(context.Context, db.AgentTaskQueue, []db.VcsConnection) bool) func(context.Context) bool {
	return func(ctx context.Context) bool {
		current, task, ok := h.relayGitRun(ctx, run.Task, run.User != "")
		if !ok || !relayBrokerPrincipalMatches(run, current) {
			return false
		}
		conns, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, parseUUID(run.Workspace))
		return err == nil && allowed(ctx, task, conns)
	}
}

// currentGitProject resolves the project of the run's task. The task must be
// the row relayGitRun returned for the same run.
func (h *Handler) currentGitProject(ctx context.Context, run poissonRun, task db.AgentTaskQueue) (claimProjectContext, error) {
	ws := parseUUID(run.Workspace)
	unavailable := errors.New("task Git project unavailable")
	if uuidToString(task.ID) != run.Task {
		return claimProjectContext{}, unavailable
	}
	agent, err := h.Queries.GetAgent(ctx, parseUUID(run.Agent))
	if err != nil {
		return claimProjectContext{}, err
	}
	if task.AgentID != agent.ID || agent.WorkspaceID != ws || uuidToString(task.RuntimeID) != run.Runtime || task.DispatchedAt.Time.UnixMicro() != run.Dispatch {
		return claimProjectContext{}, unavailable
	}
	var projectID pgtype.UUID
	switch {
	case task.ChatSessionID.Valid:
		session, err := h.Queries.GetChatSession(ctx, task.ChatSessionID)
		if err != nil || session.WorkspaceID != ws || session.AgentID != agent.ID || session.Status != "active" {
			return claimProjectContext{}, unavailable
		}
		projectID, err = h.chatRunProjectID(ctx, session, task, agent.OwnerID)
		if err != nil {
			return claimProjectContext{}, unavailable
		}
	case task.IssueID.Valid:
		issue, err := h.Queries.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{ID: task.IssueID, WorkspaceID: ws})
		if err != nil {
			return claimProjectContext{}, err
		}
		projectID = issue.ProjectID
		ws = issue.WorkspaceID
	case task.AutopilotRunID.Valid:
		apRun, err := h.Queries.GetAutopilotRun(ctx, task.AutopilotRunID)
		if err != nil {
			return claimProjectContext{}, err
		}
		ap, err := h.Queries.GetAutopilot(ctx, apRun.AutopilotID)
		if err != nil || ap.WorkspaceID != ws {
			return claimProjectContext{}, unavailable
		}
		projectID = ap.ProjectID
	default:
		var qc service.QuickCreateContext
		if task.DocID.Valid || json.Unmarshal(task.Context, &qc) != nil || qc.Type != service.QuickCreateContextType || qc.WorkspaceID != run.Workspace {
			return claimProjectContext{}, unavailable
		}
		if qc.ProjectID != "" {
			projectID, err = util.ParseUUID(qc.ProjectID)
			if err != nil {
				return claimProjectContext{}, unavailable
			}
		}
	}
	if !task.ChatSessionID.Valid {
		hidden, err := projectaccess.ForPrincipals(ctx, h.Queries, ws, projectaccess.RunPrincipals(task, agent.OwnerID)...)
		if err != nil || !hidden.CanSeeProject(projectID) {
			return claimProjectContext{}, unavailable
		}
	}
	return h.resolveClaimProjectContext(ctx, projectID, ws)
}

// writeRelayGitDenied answers a Git request that did not carry this run's task
// token.
//
// The status is 403, not 401, and that is the whole point. Git treats any 401
// as "the server wants credentials": it stops, asks every configured
// credential helper, and retries. On Windows the helper is Git Credential
// Manager, so a 401 here opens a modal Windows Security dialog in whatever
// process made the request — an editor's automatic fetch, a terminal in the
// task workdir, an agent subprocess — and the dialog reappears on the next
// attempt because no username and password can ever satisfy this endpoint: it
// accepts only the run's own Bearer token, which is passed to git through the
// environment and never written to disk. A 403 makes the same request fail
// immediately with an ordinary error, so no helper is invoked and nothing can
// pop up, in any process, without any setup on the machine (VTX-108).
//
// The stage header names the step that refused the request (VTX-324), so the
// caller can tell a missing credential from an upstream permission denial.
func writeRelayGitDenied(w http.ResponseWriter, stage string) {
	w.Header().Set("Cache-Control", "no-store")
	if stage != "" {
		w.Header().Set(relayprotocol.GitDeniedStageHeader, stage)
	}
	w.WriteHeader(http.StatusForbidden)
}

// writeRelayGitStatus answers a non-403 refusal (or an upstream status passed
// through) with the same stage header, so every refusal path is attributable.
func writeRelayGitStatus(w http.ResponseWriter, status int, stage string) {
	w.Header().Set("Cache-Control", "no-store")
	if stage != "" {
		w.Header().Set(relayprotocol.GitDeniedStageHeader, stage)
	}
	w.WriteHeader(status)
}

// logRelayGitDenied records which step refused a relay Git request. It logs
// only identifiers and the repository path: never the token or the code host's
// response body.
func logRelayGitDenied(r *http.Request, stage, taskID, connectionID, repository string) {
	slog.Warn("relay git denied",
		"stage", stage,
		"task_id", taskID,
		"connection_id", connectionID,
		"repository", repository,
	)
}

func (h *Handler) TaskRelayGit(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	op, path, media := gitExchange(r, chi.URLParam(r, "*"))
	taskID, connectionID := chi.URLParam(r, "taskID"), chi.URLParam(r, "connectionId")
	denied := func(stage string) {
		logRelayGitDenied(r, stage, taskID, connectionID, path)
		writeRelayGitDenied(w, stage)
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(token) > 4096 || !h.PoissonRequestHTTPS(r) {
		denied(relayprotocol.GitDeniedCredential)
		return
	}
	key, err := relayGitKey()
	if err != nil {
		w.WriteHeader(503)
		return
	}
	var claims relayGitClaims
	_, err = jwt.ParseWithClaims(token, &claims, func(*jwt.Token) (any, error) { return key, nil }, jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired(), jwt.WithIssuer(relayGitIssuer), jwt.WithAudience(relayGitIssuer))
	if err != nil {
		denied(relayprotocol.GitDeniedCredential)
		return
	}
	if op == "" || claims.Repository != path || claims.Connection != connectionID || claims.Run.Task != taskID {
		logRelayGitDenied(r, relayprotocol.GitDeniedTaskIdentity, taskID, connectionID, path)
		writeRelayGitDenied(w, relayprotocol.GitDeniedTaskIdentity)
		return
	}
	conn, status, stage := h.taskGitConnection(r.Context(), claims, op)
	if status != http.StatusOK {
		if stage != "" {
			logRelayGitDenied(r, stage, taskID, connectionID, path)
			writeRelayGitStatus(w, status, stage)
			return
		}
		w.WriteHeader(status)
		return
	}
	// Git gzips upload-pack requests over 1 KiB; the code host receives the
	// body without the client's headers, so it must arrive decoded.
	if r.Method == http.MethodPost {
		switch strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Encoding"))) {
		case "", "identity":
		case "gzip", "x-gzip":
			decoded, err := gzip.NewReader(r.Body)
			if err != nil {
				w.WriteHeader(400)
				return
			}
			defer decoded.Close()
			r.Body = struct {
				io.Reader
				io.Closer
			}{decoded, r.Body}
			r.ContentLength = -1
			r.Header.Del("Content-Encoding")
		default:
			w.WriteHeader(http.StatusUnsupportedMediaType)
			return
		}
	}
	if !conn.RelayID.Valid {
		h.serveDirectGit(w, r, conn, claims.Run.User, op, path, media)
		return
	}
	h.serveRelayGit(w, r, conn, claims.Run.User, op, path, media, func(ctx context.Context) bool {
		current, status, _ := h.taskGitConnection(ctx, claims, op)
		return status == http.StatusOK && current.UpdatedAt.Time.Equal(conn.UpdatedAt.Time)
	})
}

// Recheck the signed grant against live task, project and connection state on
// every request and again before a second station can receive a failed read.
// It also names the stage that refused the request (empty when the request was
// admitted or the refusal is not attributable).
func (h *Handler) taskGitConnection(ctx context.Context, claims relayGitClaims, op string) (db.VcsConnection, int, string) {
	if claims.ExpiresAt == nil || !claims.ExpiresAt.After(time.Now()) {
		return db.VcsConnection{}, http.StatusForbidden, relayprotocol.GitDeniedTaskIdentity
	}
	run, task, ok := h.relayGitRunForOperation(ctx, claims.Run.Task, claims.Run.User != "", op)
	if !ok || !relayBrokerPrincipalMatches(claims.Run, run) {
		return db.VcsConnection{}, http.StatusForbidden, relayprotocol.GitDeniedTaskIdentity
	}
	project, err := h.currentGitProject(ctx, run, task)
	if err != nil || project.ProjectID != claims.Project {
		return db.VcsConnection{}, http.StatusForbidden, relayprotocol.GitDeniedProjectRepo
	}
	conns, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, parseUUID(run.Workspace))
	if err != nil {
		return db.VcsConnection{}, http.StatusServiceUnavailable, ""
	}
	for _, repo := range project.Repos {
		conn, name, ok := boundGitRepo(conns, repo.URL)
		if ok && (conn.AuthMode == "personal") == (run.User != "") && name == claims.Repository && conn.ID.String() == claims.Connection && conn.RelayID.String() == claims.Relay {
			return conn, http.StatusOK, ""
		}
	}
	return db.VcsConnection{}, http.StatusForbidden, relayprotocol.GitDeniedProjectRepo
}
