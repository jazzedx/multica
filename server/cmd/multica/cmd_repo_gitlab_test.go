package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/gitlabgroup"
)

func TestGitLabGroupBoundary(t *testing.T) {
	base, path, err := parseGitLabGroup("https://git.example.com/groups/org/app/-/projects")
	if err != nil || base != "https://git.example.com" || path != "org/app" {
		t.Fatal(base, path, err)
	}
	for _, url := range []string{"http://git.example.com/team", "https://user:pw@git.example.com/team", "https://git.example.com/team/%2e%2e", "https://git.example.com/team?token=value"} {
		if _, _, err := parseGitLabGroup(url); err == nil {
			t.Errorf("accepted %s", url)
		}
	}
	for _, remote := range []string{"git@git.example.com:team/app.git", "https://git.example.com/team/app/", "ssh://git@git.example.com/team/app.git"} {
		if groupRepoKey(remote) != "git.example.com/team/app" {
			t.Fatal(remote)
		}
	}
}

func TestGitLabGroupSelection(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != "fixture" || r.URL.EscapedPath() != "/api/v4/groups/team%2Forg/projects" || r.URL.Query().Get("include_subgroups") != "true" || r.URL.Query().Get("with_shared") != "false" {
			t.Error("unexpected GitLab request")
		}
		switch r.URL.Query().Get("page") {
		case "1":
			w.Header().Set("X-Next-Page", "2")
			fmt.Fprint(w, `[{"path_with_namespace":"team/org/web"},{"path_with_namespace":"team/org/api"}]`)
		case "2":
			fmt.Fprint(w, `[{"path_with_namespace":"team/org/services/web"},{"path_with_namespace":"team/org/web"},{"path_with_namespace":"team/org/../web"},{"path_with_namespace":"team/other/web"}]`)
		default:
			t.Error("unexpected page")
		}
	}))
	defer server.Close()
	repos, err := listGitLabGroup(t.Context(), server.Client(), server.URL, "team/org", "fixture", true, "WEB")
	if err != nil || len(repos) != 2 {
		t.Fatal(repos, err)
	}
	var opts groupOptions
	cmd := &cobra.Command{}
	cmd.SetIn(strings.NewReader("1,2=feature/api\n"))
	if err := opts.choose(cmd, repos); err != nil || !slices.Equal(opts.selected, []string{"team/org/web", "team/org/services/web"}) || !slices.Equal(opts.overrides, []string{"team/org/services/web=feature/api"}) {
		t.Fatal(opts, err)
	}
}

func TestGitLabGroupCheckout(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	origin := filepath.Join(root, "origin")
	git := func(args ...string) {
		cmd := exec.Command("git", args...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v: %v %s", args, err, out)
		}
	}
	git("init", "-b", "main", origin)
	commit := func() {
		git("-C", origin, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "test")
	}
	commit()
	// code is the machine-readable outcome callers branch on; the reason
	// text is for display only.
	checkout := func(path, branch, status, code string) {
		got, gotCode, reason := syncGitLabRepo(t.Context(), root, path, origin, branch, "")
		if got != status || gotCode != code {
			t.Fatalf("%s: got %s/%s (%s), want %s/%s", path, got, gotCode, reason, status, code)
		}
	}
	checkout("group/web", "main", "success", gitlabgroup.CodeCloned)
	checkout("group/sub/web", "missing", "failed", "")
	checkout("group/sub/web", "main", "success", gitlabgroup.CodeCloned)
	checkout("group/web", "main", "skipped", gitlabgroup.CodeUpToDate)
	commit()
	file := filepath.Join(root, "group", "web", "draft")
	if err := os.WriteFile(file, []byte("local"), 0600); err != nil {
		t.Fatal(err)
	}
	checkout("group/web", "main", "skipped", gitlabgroup.CodeLocalChanges)
	checkout("group/sub/web", "main", "success", gitlabgroup.CodeUpdated)
	if data, err := os.ReadFile(file); err != nil || string(data) != "local" {
		t.Fatal("lost local changes")
	}
	git("-C", filepath.Join(root, "group", "sub", "web"), "checkout", "-q", "-b", "topic")
	checkout("group/sub/web", "main", "skipped", gitlabgroup.CodeBranchMismatch)
	if err := os.Symlink(origin, filepath.Join(root, "link")); err == nil {
		checkout("link/web", "main", "failed", "")
	}
}
