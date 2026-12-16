package daemon

import (
	"errors"
	"github.com/google/uuid"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
	"testing"
)

func TestWorkspaceRelayDaemonCredentials(t *testing.T) {
	ws, id, conn := uuid.NewString(), uuid.NewString(), uuid.NewString()
	repo := "https://public.example.test/base/api/relay/git/" + id + "/" + conn + "/a/b.git"
	d := Daemon{workspaces: map[string]*workspaceState{ws: {}}}
	task := Task{ID: id, WorkspaceID: ws, RelayGitTokens: map[string]string{repo: "fixture"}, Repos: []RepoData{{URL: repo, Ref: "release"}}}
	release := d.registerRelayGit(&task)
	defer release()
	if wire.GitTaskID(repo) != id || wire.GitTaskID("https://example.test/api/relay/git/team/repo.git") != "" {
		t.Fatal("invalid task route match")
	}
	if d.taskRepoDefaultRef(ws, id, repo) != "release" {
		t.Fatal("relay ref lost")
	}
	if _, err := d.ensureTaskRepoReady(t.Context(), ws, uuid.NewString(), repo); !errors.Is(err, ErrRepoNotConfigured) {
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
	if d.relayGitToken(ws, id, repo) != "" {
		t.Fatal("completed task retained credential")
	}
	if d.resolveWorkspaceRepoURL(ws, repo) != "" {
		t.Fatal("completed task's proxied repository still resolves")
	}
}
