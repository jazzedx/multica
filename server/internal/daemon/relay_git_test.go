package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"github.com/google/uuid"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestApplyRelayGitEnvRepairsMalformedInheritedConfig(t *testing.T) {
	// The daemon may inherit a broken GIT_CONFIG_* block from its launcher
	// (for example GIT_CONFIG_COUNT=1 with an empty GIT_CONFIG_KEY_0). The
	// relay entries must still land at valid indices.
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "")
	t.Setenv("GIT_CONFIG_VALUE_0", "x")
	repo := "https://public.example.test/api/relay/git/01a2a663-a898-7d85-8b11-5ae0ab8dedc0/8e4a2f5a-64fa-4277-bac4-147bb097660a/a/b.git"
	env := map[string]string{}
	keys := applyRelayGitEnv(env, map[string]string{repo: "fixture"})
	if len(keys) != 3 || keys[0] != "GIT_CONFIG_KEY_0" {
		t.Fatalf("relay entries not renumbered from zero: %v", keys)
	}
	if env["GIT_CONFIG_COUNT"] != "3" {
		t.Fatalf("GIT_CONFIG_COUNT = %q, want 3", env["GIT_CONFIG_COUNT"])
	}
	for i := 0; i < 3; i++ {
		key, hasKey := env["GIT_CONFIG_KEY_"+fmt.Sprint(i)]
		_, hasValue := env["GIT_CONFIG_VALUE_"+fmt.Sprint(i)]
		if !hasKey || key == "" || !hasValue {
			t.Fatalf("malformed entry at %d: %v", i, env)
		}
	}
}

func TestWorkspaceRelayDaemonCredentials(t *testing.T) {
	ws, id, conn := uuid.NewString(), uuid.NewString(), uuid.NewString()
	repo := "https://public.example.test/base/api/relay/git/" + id + "/" + conn + "/a/b.git"
	d := Daemon{workspaces: map[string]*workspaceState{ws: {}}}
	// HTTP and WebSocket batch claims use the same response decoder.
	body := fmt.Sprintf(`{"tasks":[{"id":%q,"workspace_id":%q,"relay_git_tokens":{%q:"fixture"},"relay_git_cache_scopes":{%q:"scope"},"repos":[{"url":%q,"ref":"release","sparse_paths":["src"]}]}]}`, id, ws, repo, repo, repo)
	var claim claimTasksResult
	if err := json.Unmarshal([]byte(body), &claim); err != nil || len(claim.Tasks) != 1 {
		t.Fatal("batch claim", err)
	}
	task := *claim.Tasks[0]
	release := d.registerRelayGit(&task)
	defer release()
	if info := d.repoDataToInfo(ws, task.Repos); info[0].RelayCacheScope != "scope" || info[0].RelayBranch != "release" {
		t.Fatal("missing cache scope")
	}
	if info := d.repoDataToInfo(uuid.NewString(), task.Repos); info[0].RelayCacheScope != "" {
		t.Fatal("scope crossed workspace boundary")
	}
	if wire.GitTaskID(repo) != id || wire.GitTaskID("https://example.test/api/relay/git/team/repo.git") != "" {
		t.Fatal("invalid task route match")
	}
	if paths := d.taskRepoDefaultSparsePaths(ws, id, repo); len(paths) != 1 || paths[0] != "src" {
		t.Fatal("relay sparse paths lost", paths)
	}
	if d.taskRepoDefaultRef(ws, id, repo) != "release" {
		t.Fatal("relay ref lost")
	}
	if _, err := d.ensureTaskRepoReady(t.Context(), ws, uuid.NewString(), repo, "", false); !errors.Is(err, ErrRepoNotConfigured) {
		t.Fatal("foreign task", err)
	}
	if d.relayGitToken(ws, id, repo) != "fixture" {
		t.Fatal("own credential unavailable")
	}
	if d.resolveWorkspaceRepoURL(ws, repo) != repo {
		t.Fatal("running task cannot check out its proxied repository")
	}
	env := map[string]string{"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "init.defaultBranch", "GIT_CONFIG_VALUE_0": "main"}
	keys := applyRelayGitEnv(env, task.RelayGitTokens)
	if len(keys) != 3 || keys[0] != "GIT_CONFIG_KEY_1" || env["GIT_CONFIG_COUNT"] != "4" {
		t.Fatalf("unexpected process-local config keys: %v (count %q)", keys, env["GIT_CONFIG_COUNT"])
	}
	if env[keys[0]] != "credential.https://public.example.test.helper" || env["GIT_CONFIG_VALUE_1"] != "" {
		t.Fatalf("relay host does not reset the inherited credential helper: %q=%q", env[keys[0]], env["GIT_CONFIG_VALUE_1"])
	}
	if env[keys[1]] != "http."+repo+".extraHeader" || env["GIT_CONFIG_VALUE_2"] != "Authorization: Bearer fixture" || env[keys[2]] != "http."+repo+".followRedirects" || env["GIT_CONFIG_VALUE_3"] != "false" {
		t.Fatal("missing process-local repository authorization")
	}
	release()
	if info := d.repoDataToInfo(ws, task.Repos); info[0].RelayCacheScope != "" {
		t.Fatal("scope survived task")
	}
	if d.relayGitToken(ws, id, repo) != "" {
		t.Fatal("completed task retained credential")
	}
	if d.resolveWorkspaceRepoURL(ws, repo) != "" {
		t.Fatal("completed task's proxied repository still resolves")
	}
}

func TestApplyRelayGitEnvWritesLargeHeaderSetToConfigFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "relay.gitconfig")
	tokens := map[string]string{}
	for i := 0; i < 40; i++ {
		repo := fmt.Sprintf("https://public.example.test/api/relay/git/01a2a663-a898-7d85-8b11-5ae0ab8dedc0/8e4a2f5a-64fa-4277-bac4-147bb097660a/group/repo-%02d.git", i)
		tokens[repo] = strings.Repeat("x", 900)
	}
	env := map[string]string{}
	keys := applyRelayGitEnvWithFile(env, tokens, path)
	if len(keys) != 1 || keys[0] != "GIT_CONFIG_GLOBAL" || env["GIT_CONFIG_GLOBAL"] != path {
		t.Fatalf("large relay headers did not move to config file: keys=%v env=%v", keys, env)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "extraHeader = Authorization: Bearer ") {
		t.Fatalf("config file missing relay header: %s", data)
	}
	// Git must be able to read the header back from the generated file.
	repo := "https://public.example.test/api/relay/git/01a2a663-a898-7d85-8b11-5ae0ab8dedc0/8e4a2f5a-64fa-4277-bac4-147bb097660a/group/repo-00.git"
	out, err := exec.Command("git", "config", "--includes", "--file", path, "--get", "http."+repo+".extraHeader").CombinedOutput()
	if err != nil {
		t.Fatalf("git could not parse generated config: %v: %s", err, out)
	}
	if got := strings.TrimSpace(string(out)); got != "Authorization: Bearer "+tokens[repo] {
		t.Fatalf("extraHeader = %q, want %q", got, tokens[repo])
	}
}

func TestApplyRelayGitEnvUsesConfigFileForSmallHeaderSet(t *testing.T) {
	// A caller adapter can rebuild a child environment and drop
	// GIT_CONFIG_PARAMETERS; GIT_CONFIG_GLOBAL is the path that survives it,
	// so even one repository's headers go through the file.
	dir := t.TempDir()
	path := filepath.Join(dir, "relay.gitconfig")
	repo := "https://public.example.test/api/relay/git/01a2a663-a898-7d85-8b11-5ae0ab8dedc0/8e4a2f5a-64fa-4277-bac4-147bb097660a/a/b.git"
	env := map[string]string{}
	keys := applyRelayGitEnvWithFile(env, map[string]string{repo: "small-token"}, path)
	if len(keys) != 1 || keys[0] != "GIT_CONFIG_GLOBAL" || env["GIT_CONFIG_GLOBAL"] != path {
		t.Fatalf("relay headers did not use config file: keys=%v env=%v", keys, env)
	}
	for key := range env {
		if strings.HasPrefix(key, "GIT_CONFIG_KEY_") || key == "GIT_CONFIG_PARAMETERS" {
			t.Fatalf("relay headers also landed in environment: %s", key)
		}
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "extraHeader = Authorization: Bearer small-token") {
		t.Fatalf("config file missing relay header: %s", data)
	}
	if !strings.Contains(string(data), "[credential \"https://public.example.test\"]") {
		t.Fatalf("config file missing credential helper reset: %s", data)
	}
}
