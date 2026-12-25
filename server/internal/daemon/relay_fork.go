package daemon

// Fork-specific daemon logic. Code added by the Vertex fork lives here instead
// of daemon.go so upstream changes to daemon.go stop colliding with it. Keep
// upstream code out of this file: new fork additions to daemon.go belong here.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
	"github.com/multica-ai/multica/server/internal/daemon/repocache"
	"github.com/multica-ai/multica/server/internal/relay"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// lookupRepoGitAuth asks the server for the code-host credential of one
// repository. A 404 means the host is not connected, so git keeps the
// machine credentials. The returned value is a secret and is not logged.
func (d *Daemon) lookupRepoGitAuth(ctx context.Context, workspaceID, repoURL string) (string, error) {
	if d == nil || d.client == nil {
		return "", nil
	}
	if taskID := wire.GitTaskID(repoURL); taskID != "" {
		token := d.relayGitToken(workspaceID, taskID, repoURL)
		if token == "" {
			return "", ErrRepoNotConfigured
		}
		return "Bearer " + token, nil
	}
	cred, err := d.client.RepoGitCredential(ctx, workspaceID, repoURL)
	if err != nil {
		var reqErr *requestError
		if errors.As(err, &reqErr) && reqErr.StatusCode == http.StatusNotFound {
			return "", nil
		}
		d.logger.Warn("repo credential lookup failed", "workspace_id", workspaceID, "url", repoURL, "error", err)
		return "", err
	}
	return strings.TrimSpace(cred.Authorization), nil
}

func (d *Daemon) ensureRepoReadyForRef(ctx context.Context, workspaceID, repoURL, relayBranch string) (string, error) {
	if d.repoCache == nil {
		return "", fmt.Errorf("repo cache not initialized")
	}

	repoURL = strings.TrimSpace(repoURL)

	d.mu.Lock()
	ws, ok := d.workspaces[workspaceID]
	d.mu.Unlock()
	if !ok {
		return "", fmt.Errorf("workspace is not watched by this daemon: %s", workspaceID)
	}

	// Record whether the cache already had this repo before we took the
	// per-workspace mutex. The two states behave differently below:
	//
	//   - cacheHitOnEntry=true: the repo is already cloned; we still must
	//     refresh `workspaceState.settings` because the /repo/checkout
	//     handler reads workspaceCoAuthoredByEnabled right after this. The
	//     periodic workspace sync deliberately does not refresh repos or
	//     settings, so this is the point at which a freshly-flipped GitHub
	//     master switch / `co_authored_by_enabled` toggle becomes live.
	//
	//   - cacheHitOnEntry=false but cache hit *after* we acquire the mutex:
	//     a sibling goroutine on a concurrent cold-miss already refreshed
	//     and populated the cache. We can skip the duplicate refresh — the
	//     sibling's refresh is fresh enough for our gate read.
	registeredURL := d.resolveWorkspaceRepoURL(workspaceID, repoURL)
	cacheHitOnEntry := registeredURL != "" && d.repoCache.Lookup(workspaceID, registeredURL) != ""

	if err := ws.repoRefreshMu.Lock(ctx); err != nil {
		return "", err
	}
	defer ws.repoRefreshMu.Unlock()

	registeredURL = d.resolveWorkspaceRepoURL(workspaceID, repoURL)
	if !cacheHitOnEntry && registeredURL != "" && d.repoCache.Lookup(workspaceID, registeredURL) != "" {
		return registeredURL, nil
	}

	resp, err := d.refreshWorkspaceRepos(ctx, workspaceID)
	if err != nil {
		return "", fmt.Errorf("refresh workspace repos: %w", err)
	}

	registeredURL = d.resolveWorkspaceRepoURL(workspaceID, repoURL)
	if registeredURL == "" {
		return "", ErrRepoNotConfigured
	}

	if d.repoCache.Lookup(workspaceID, registeredURL) != "" {
		return registeredURL, nil
	}

	reposToSync := resp.Repos
	// Relay Git and other task-scoped URLs are not listed in the daemon's
	// workspace repo payload (GitLab entries are filtered server-side). The
	// checkout path must still clone the resolved URL the task registered.
	if wire.GitTaskID(registeredURL) != "" {
		reposToSync = []RepoData{{URL: registeredURL, Ref: relayBranch}}
	} else if registeredURL != "" && !workspaceRepoListIncludes(reposToSync, registeredURL) {
		reposToSync = append(reposToSync, RepoData{URL: registeredURL})
	}

	syncErr := d.syncWorkspaceReposContext(ctx, workspaceID, reposToSync)
	if err := ctx.Err(); err != nil {
		return "", context.Cause(ctx)
	}

	if d.repoCache.Lookup(workspaceID, registeredURL) != "" {
		return registeredURL, nil
	}

	if syncErr != nil {
		return "", fmt.Errorf("repo is configured but not synced: %w", syncErr)
	}

	return "", fmt.Errorf("repo is configured but not synced")
}

func workspaceRepoListIncludes(repos []RepoData, url string) bool {
	want := strings.TrimSpace(url)
	if want == "" {
		return false
	}
	for _, repo := range repos {
		if strings.TrimSpace(repo.URL) == want {
			return true
		}
	}
	return false
}

// relayMCPResumeProviders lists the built-in runtimes whose launch hands the
// new process this task's MCP config, credentials included, when it resumes a
// session. Claude writes a new --mcp-config file for each process and passes
// --resume separately. Add a runtime only after checking that its resumed
// session uses the new config and not the one stored with the session.
var relayMCPResumeProviders = map[string]bool{
	"claude": true,
}

// keepsSessionWithRelayMCP reports whether this launch may resume a session
// while its MCP config carries per-task relay credentials. A custom profile
// command only speaks the provider's protocol, so nothing is known about how it
// resumes.
func keepsSessionWithRelayMCP(provider string, customProfileCommand bool) bool {
	return !customProfileCommand && relayMCPResumeProviders[provider]
}

// gateResumeForTaskScopedRelayMCP drops provider session resume when the claim
// carries per-task relay MCP broker credentials and the runtime is not known to
// load the new task's config on resume. A resumed DSH/HTTP MCP client would
// otherwise keep Authorization for a completed task row and every tool call
// would fail with broker 403.
func gateResumeForTaskScopedRelayMCP(task *Task, taskCtx *execenv.TaskContextForEnv, provider string, customProfileCommand bool, mcpConfig json.RawMessage, taskLog *slog.Logger) {
	if task.PriorSessionID == "" || !relay.ConfigIncludesBrokerMCP(mcpConfig) || keepsSessionWithRelayMCP(provider, customProfileCommand) {
		return
	}
	taskLog.Info("dropping prior session: relay MCP credentials are scoped to one task row",
		"provider", provider,
		"session_id", task.PriorSessionID,
	)
	task.PriorSessionID = ""
	taskCtx.PriorSessionResumed = false
	taskCtx.PriorSessionResumeUnavailable = true
	task.PriorSessionResumeUnavailable = true
}

// repoDataToInfo converts daemon RepoData to repocache RepoInfo.
func (d *Daemon) repoDataToInfo(workspaceID string, repos []RepoData) []repocache.RepoInfo {
	info := make([]repocache.RepoInfo, len(repos))
	for i, r := range repos {
		info[i] = repocache.RepoInfo{URL: r.URL}
		if id := wire.GitTaskID(r.URL); id != "" {
			d.mu.Lock()
			if ws := d.workspaces[workspaceID]; ws != nil && ws.relayGitTokens[id][r.URL] != "" {
				info[i].RelayCacheScope = ws.relayGitCacheScopes[id][r.URL]
				info[i].RelayBranch = r.Ref
			}
			d.mu.Unlock()
		}
	}
	return info
}
