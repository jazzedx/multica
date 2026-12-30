package daemon

import (
	"context"
	"github.com/multica-ai/multica/server/internal/gitenv"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func (d *Daemon) registerRelayGit(task *Task) func() {
	if len(task.RelayGitTokens) == 0 {
		return func() {}
	}
	d.mu.Lock()
	ws := d.workspaces[task.WorkspaceID]
	if ws != nil {
		if ws.relayGitTokens == nil {
			ws.relayGitTokens = make(map[string]map[string]string)
		}
		ws.relayGitTokens[task.ID] = task.RelayGitTokens
		if ws.relayGitCacheScopes == nil {
			ws.relayGitCacheScopes = make(map[string]map[string]string)
		}
		ws.relayGitCacheScopes[task.ID] = task.RelayGitCacheScopes
		if len(task.RelayGitUpstreams) > 0 {
			if ws.relayGitUpstreams == nil {
				ws.relayGitUpstreams = make(map[string]map[string]string)
			}
			ws.relayGitUpstreams[task.ID] = task.RelayGitUpstreams
		}
		if ws.taskRepoRefs == nil {
			ws.taskRepoRefs = make(map[string]map[string]string)
		}
		refs := make(map[string]string)
		for _, repo := range task.Repos {
			if task.RelayGitTokens[repo.URL] != "" {
				refs[repo.URL] = repo.Ref
			}
		}
		ws.taskRepoRefs[task.ID] = refs
		// Relay URLs are excluded from registerTaskRepos, which normally
		// records sparse defaults for the checkout handler.
		if paths := repoSparsePathsMap(task.Repos); len(paths) > 0 {
			if ws.taskRepoSparsePaths == nil {
				ws.taskRepoSparsePaths = make(map[string]map[string][]string)
			}
			ws.taskRepoSparsePaths[task.ID] = paths
		}
	}
	d.mu.Unlock()
	return func() {
		d.mu.Lock()
		defer d.mu.Unlock()
		if ws != nil {
			delete(ws.relayGitTokens, task.ID)
			delete(ws.relayGitCacheScopes, task.ID)
			delete(ws.relayGitUpstreams, task.ID)
		}
	}
}
func (d *Daemon) relayGitToken(workspace, task, repo string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	if ws := d.workspaces[workspace]; ws != nil {
		return ws.relayGitTokens[task][repo]
	}
	return ""
}

// proxiedTaskRepo returns the proxied URL this task received for a configured
// code-host URL, so either spelling checks out the same repository.
func (d *Daemon) proxiedTaskRepo(workspace, task, repo string) string {
	want := normalizeRepoURL(repo)
	d.mu.Lock()
	defer d.mu.Unlock()
	ws := d.workspaces[workspace]
	if ws == nil {
		return ""
	}
	for proxied, upstream := range ws.relayGitUpstreams[task] {
		if normalizeRepoURL(upstream) == want && ws.relayGitTokens[task][proxied] != "" {
			return proxied
		}
	}
	return ""
}

func normalizeRepoURL(raw string) string {
	return strings.ToLower(strings.TrimSuffix(strings.TrimRight(strings.TrimSpace(raw), "/"), ".git"))
}

func (d *Daemon) ensureTaskRepoReady(ctx context.Context, workspace, task, repo, requestedRef string, sparse bool) (string, error) {
	if wire.GitTaskID(repo) == "" {
		if proxied := d.proxiedTaskRepo(workspace, task, repo); proxied != "" {
			repo = proxied
		}
	}
	if wire.GitTaskID(repo) == "" {
		return d.ensureRepoReady(ctx, workspace, repo)
	}
	if d.relayGitToken(workspace, task, repo) == "" {
		return "", ErrRepoNotConfigured
	}
	// Only warm an explicitly selected branch of a full checkout. Sparse
	// checkouts and detached revisions retain their ordinary lazy fetch.
	var branch string
	if !sparse && len(d.taskRepoDefaultSparsePaths(workspace, task, repo)) == 0 {
		branch = strings.TrimSpace(requestedRef)
		if branch == "" {
			branch = d.taskRepoDefaultRef(workspace, task, repo)
		}
	}
	return d.ensureRepoReadyForRef(ctx, workspace, repo, branch)
}
func directTaskRepos(repos []RepoData, tokens map[string]string) []RepoData {
	if len(tokens) == 0 {
		return repos
	}
	out := make([]RepoData, 0, len(repos))
	for _, r := range repos {
		if _, ok := tokens[r.URL]; !ok {
			out = append(out, r)
		}
	}
	return out
}

// disableInteractiveGitCredentials makes git run by an agent — or by a shell,
// hook, or editor it launches from the task workdir — fail on a missing
// credential instead of asking for one.
//
// On Windows, Git Credential Manager opens a modal Windows Security dialog for
// any request that answers 401 and has no stored credential. A task repository
// whose origin is a relay URL answers 401 to every request that does not carry
// the task token — an expired token, an agent subprocess that scrubbed its
// environment, or a plain `git fetch` someone runs in the workdir — so the
// dialog kept reappearing while the task ran, and nothing typed into it could
// work. Both variables still allow stored credentials to be used; only
// interactive prompting is disabled.
func disableInteractiveGitCredentials(env map[string]string) {
	env["GIT_TERMINAL_PROMPT"] = "0"
	env["GCM_INTERACTIVE"] = "never"
}

func applyRelayGitEnv(env map[string]string, tokens map[string]string) []string {
	return applyRelayGitEnvWithFile(env, tokens, "")
}

// applyRelayGitEnvWithFile hands the task's relay authorization to git through
// a per-task config file loaded as GIT_CONFIG_GLOBAL when configPath is set.
//
// The file keeps the headers out of a single environment variable: a project
// can attach dozens of repositories, and one GIT_CONFIG_PARAMETERS value with
// an Authorization header per repository quickly exceeds Windows' 32,767
// character variable limit, where it is truncated or dropped before git sees
// it. Loading the same file as GIT_CONFIG_GLOBAL also survives child
// environments that rebuild their variables and drop GIT_CONFIG_PARAMETERS
// (the caller adapter's local_env(), agent sandboxes), so even a small token
// set keeps working there. Checkouts additionally record the header in their
// own Git config (see applyRelayCheckoutAuthContext), so commands inside the
// workdir do not depend on any inherited Git configuration at all.
func applyRelayGitEnvWithFile(env map[string]string, tokens map[string]string, configPath string) []string {
	if len(tokens) == 0 {
		return nil
	}
	var pairs []gitenv.Pair
	seenOrigin := make(map[string]bool, len(tokens))
	for raw, token := range tokens {
		// An empty helper resets the helper list inherited from the machine
		// config for this relay host only. The task environment already turns
		// interactive prompting off, but a git process that lost part of its
		// environment still reads this config, so the reset is repeated here
		// where every git in the task inherits it.
		if origin := relayGitOrigin(raw); origin != "" && !seenOrigin[origin] {
			seenOrigin[origin] = true
			pairs = append(pairs, gitenv.Pair{Key: "credential." + origin + ".helper", Value: ""})
		}
		pairs = append(pairs,
			gitenv.Pair{Key: "http." + raw + ".extraHeader", Value: "Authorization: Bearer " + token},
			gitenv.Pair{Key: "http." + raw + ".followRedirects", Value: "false"},
		)
	}
	if configPath != "" {
		if err := writeRelayGitConfig(env, pairs, configPath); err == nil {
			env["GIT_CONFIG_GLOBAL"] = configPath
			return []string{"GIT_CONFIG_GLOBAL"}
		}
	}
	// AppendPairs repairs any malformed counted config inherited from the
	// daemon environment (for example an empty GIT_CONFIG_KEY_<n>) instead of
	// numbering new entries after a broken count.
	return gitenv.AppendPairs(env, os.Environ(), pairs)
}

// writeRelayGitConfig writes the relay headers into a per-task config file
// (mode 0600, inside the task's private temp directory) and keeps the user's
// own global config by including it first. The file replaces GIT_CONFIG_GLOBAL
// for this task only; the system config is still read normally.
func writeRelayGitConfig(env map[string]string, pairs []gitenv.Pair, path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	var includes []string
	existing := strings.TrimSpace(env["GIT_CONFIG_GLOBAL"])
	if existing == "" {
		existing = strings.TrimSpace(os.Getenv("GIT_CONFIG_GLOBAL"))
	}
	if existing != "" && existing != "/dev/null" {
		includes = append(includes, existing)
	} else {
		includes = append(includes, "~/.gitconfig", "~/.config/git/config")
	}
	var b strings.Builder
	if len(includes) > 0 {
		b.WriteString("[include]\n")
		for _, include := range includes {
			b.WriteString("\tpath = \"")
			b.WriteString(gitConfigEscape(include))
			b.WriteString("\"\n")
		}
	}
	for _, p := range pairs {
		switch {
		case strings.HasPrefix(p.Key, "http.") && strings.HasSuffix(p.Key, ".extraHeader"):
			url := strings.TrimSuffix(strings.TrimPrefix(p.Key, "http."), ".extraHeader")
			b.WriteString("[http \"")
			b.WriteString(gitConfigEscape(url))
			b.WriteString("\"]\n\textraHeader = ")
			b.WriteString(gitConfigEscape(p.Value))
			b.WriteByte('\n')
		case strings.HasPrefix(p.Key, "http.") && strings.HasSuffix(p.Key, ".followRedirects"):
			url := strings.TrimSuffix(strings.TrimPrefix(p.Key, "http."), ".followRedirects")
			b.WriteString("[http \"")
			b.WriteString(gitConfigEscape(url))
			b.WriteString("\"]\n\tfollowRedirects = ")
			b.WriteString(gitConfigEscape(p.Value))
			b.WriteByte('\n')
		case strings.HasPrefix(p.Key, "credential.") && strings.HasSuffix(p.Key, ".helper"):
			origin := strings.TrimSuffix(strings.TrimPrefix(p.Key, "credential."), ".helper")
			b.WriteString("[credential \"")
			b.WriteString(gitConfigEscape(origin))
			b.WriteString("\"]\n\thelper =\n")
		}
	}
	return os.WriteFile(path, []byte(b.String()), 0o600)
}

func gitConfigEscape(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	return strings.ReplaceAll(s, "\n", `\n`)
}

// relayGitOrigin returns the scheme and host of a relay repository URL, the
// key git credential configuration is scoped to.
func relayGitOrigin(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

// relayGitDeniedStage asks the relay which step refused a task Git request
// after a checkout failed, so the CLI can name the recovery action instead of
// reporting a bare 403 (VTX-324). It returns the stage only for a recognised
// refusal and never surfaces anything else from the response.
func (d *Daemon) relayGitDeniedStage(ctx context.Context, workspace, task, repo string) string {
	if wire.GitTaskID(repo) == "" {
		return ""
	}
	token := d.relayGitToken(workspace, task, repo)
	if token == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(repo, "/")+"/info/refs?service=git-upload-pack", nil)
	if err != nil {
		return ""
	}
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		return ""
	}
	stage := res.Header.Get(wire.GitDeniedStageHeader)
	switch stage {
	case wire.GitDeniedCredential, wire.GitDeniedTaskIdentity, wire.GitDeniedProjectRepo, wire.GitDeniedUpstreamPermission, wire.GitDeniedRelayForward:
		return stage
	}
	return ""
}

// writeRelayGitDeniedStage copies the relay's refusal stage onto a failed
// checkout response. Only a failed request that mentioned 403 is probed, so a
// successful checkout pays nothing.
func (d *Daemon) writeRelayGitDeniedStage(w http.ResponseWriter, r *http.Request, workspace, task, repo string, checkoutErr error) {
	if checkoutErr == nil || !strings.Contains(checkoutErr.Error(), "403") {
		return
	}
	if stage := d.relayGitDeniedStage(r.Context(), workspace, task, repo); stage != "" {
		w.Header().Set(wire.GitDeniedStageHeader, stage)
	}
}
