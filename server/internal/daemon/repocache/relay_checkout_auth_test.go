package repocache

import (
	"context"
	"crypto/tls"
	"net/http"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// assertCheckoutRelayHeader reads a relay header key with an environment that
// has no GIT_CONFIG_* variables at all, the way a caller adapter or agent
// shell that rebuilds its environment runs git inside the workdir.
func assertCheckoutRelayHeader(t *testing.T, checkoutPath, key, want string) {
	t.Helper()
	cmd := exec.Command("git", "-C", checkoutPath, "config", "--local", "--get", key)
	cmd.Env = []string{
		"PATH=" + os.Getenv("PATH"),
		"HOME=" + t.TempDir(),
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0",
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("read %s from checkout config: %v: %s", key, err, out)
	}
	if got := strings.TrimSpace(string(out)); got != want {
		t.Fatalf("%s = %q, want %q", key, got, want)
	}
}

// TestRelayCheckoutSparseDisableAuthenticatesWithoutGitConfigEnv is the
// behavior the checkout-local header exists for: a caller adapter that rebuilds
// the child environment and drops GIT_CONFIG_PARAMETERS still has to be able
// to run `git sparse-checkout disable` (a lazy promisor fetch) in the workdir.
func TestRelayCheckoutSparseDisableAuthenticatesWithoutGitConfigEnv(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("git http-backend fixture uses CGI")
	}
	isolateGitConfig(t)
	clearGitConfigEnv(t)
	git := func(args ...string) string {
		t.Helper()
		out, err := exec.Command("git", args...).CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	backend := filepath.Join(git("--exec-path"), "git-http-backend")
	if _, err := os.Stat(backend); err != nil {
		t.Skip("git-http-backend unavailable")
	}
	root := t.TempDir()
	remote := filepath.Join(root, "team", "repo.git")
	git("init", "-b", "dev", remote)
	git("-C", remote, "config", "uploadpack.allowFilter", "true")
	if err := os.MkdirAll(filepath.Join(remote, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(remote, "src", "main.txt"), []byte("source"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(remote, "README.md"), []byte("readme"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(remote, "docs"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(remote, "docs", "guide.md"), []byte("guide"), 0o600); err != nil {
		t.Fatal(err)
	}
	git("-C", remote, "add", "src/main.txt", "README.md", "docs/guide.md")
	git("-C", remote, "-c", "user.name=Test", "-c", "user.email=example@example.test", "commit", "-m", "initial")

	handler := &cgi.Handler{Path: backend, Env: []string{"GIT_PROJECT_ROOT=" + root, "GIT_HTTP_EXPORT_ALL=1"}}
	relay := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/api/relay/git/"), "/")
		if r.Header.Get("Authorization") != "Bearer test-"+id {
			http.Error(w, "wrong run", http.StatusForbidden)
			return
		}
		http.StripPrefix("/api/relay/git/"+id+"/"+relayConnectionID, handler).ServeHTTP(w, r)
	}))
	cert, pem := newServerCert(t, "relay")
	relay.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
	relay.StartTLS()
	defer relay.Close()
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, []byte(pem), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_SSL_CAINFO", ca)

	cache := New(t.TempDir(), testLogger())
	cache.SetPartialClone(true)
	cache.SetRemoteAuth(func(ctx context.Context, workspaceID, repoURL string) (string, error) {
		return "Bearer test-" + wire.GitTaskID(repoURL), nil
	})
	repoURL := relayTestURL(relay.URL)
	if err := cache.Sync("ws-1", []RepoInfo{{URL: repoURL, RelayCacheScope: "account-A"}}); err != nil {
		t.Fatalf("sync failed: %v", err)
	}
	result, err := cache.CreateWorktree(WorktreeParams{
		WorkspaceID: "ws-1",
		RepoURL:     repoURL,
		WorkDir:     t.TempDir(),
		AgentName:   "Dev",
		TaskID:      relayTaskID,
		Ref:         "dev",
		SparsePaths: []string{"src"},
	})
	if err != nil {
		t.Fatalf("CreateWorktree failed: %v", err)
	}
	assertCheckoutRelayHeader(t, result.Path, "http."+repoURL+".extraHeader", "Authorization: Bearer test-"+relayTaskID)
	assertCheckoutRelayHeader(t, result.Path, "http."+repoURL+".followRedirects", "false")
	if _, err := os.Stat(filepath.Join(result.Path, "docs", "guide.md")); !os.IsNotExist(err) {
		t.Fatalf("sparse checkout materialized docs/guide.md before disable: %v", err)
	}

	// Drop every GIT_CONFIG_* variable: only the checkout's local config can
	// authorize the lazy fetch that sparse-checkout disable performs.
	cmd := exec.Command("git", "-C", result.Path, "sparse-checkout", "disable")
	cmd.Env = []string{
		"PATH=" + os.Getenv("PATH"),
		"HOME=" + t.TempDir(),
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_SSL_CAINFO=" + ca,
	}
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("sparse-checkout disable without GIT_CONFIG_* env failed: %v: %s", err, out)
	}
	if data, err := os.ReadFile(filepath.Join(result.Path, "docs", "guide.md")); err != nil || string(data) != "guide" {
		t.Fatalf("docs/guide.md not materialized after sparse-checkout disable: %v", err)
	}
}

func TestRelayCheckoutAuthReplacesStaleTaskHeader(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if out, err := exec.Command("git", "init", dir).CombinedOutput(); err != nil {
		t.Skipf("git init failed: %s: %v", out, err)
	}
	cache := New(t.TempDir(), testLogger())
	oldURL := relayTestURL(relayOrigin)
	newURL := relayOrigin + "/api/relay/git/01a27d84-0871-7ea7-890e-fcc86850b697/" + relayConnectionID + "/team/repo.git"
	oldCtx := withGitHTTPAuth(context.Background(), oldURL, "Bearer old-token")
	if err := cache.applyRelayCheckoutAuthContext(oldCtx, dir, oldURL); err != nil {
		t.Fatalf("record old relay auth: %v", err)
	}
	newCtx := withGitHTTPAuth(context.Background(), newURL, "Bearer new-token")
	if err := cache.applyRelayCheckoutAuthContext(newCtx, dir, newURL); err != nil {
		t.Fatalf("record new relay auth: %v", err)
	}
	assertCheckoutRelayHeader(t, dir, "http."+newURL+".extraHeader", "Authorization: Bearer new-token")
	assertCheckoutRelayHeader(t, dir, "http."+newURL+".followRedirects", "false")

	out, err := exec.Command("git", "-C", dir, "config", "--local", "--name-only", "--get-regexp", `^http\.`).CombinedOutput()
	if err != nil {
		t.Fatalf("list checkout http config: %v: %s", err, out)
	}
	if strings.Contains(strings.ToLower(string(out)), strings.ToLower(oldURL)) {
		t.Fatalf("stale relay header for previous task URL remains:\n%s", out)
	}
}

func TestRelayCheckoutAuthSkipsDirectRepositories(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if out, err := exec.Command("git", "init", dir).CombinedOutput(); err != nil {
		t.Skipf("git init failed: %s: %v", out, err)
	}
	cache := New(t.TempDir(), testLogger())
	directURL := "https://gitlab.example.test/team/repo.git"
	ctx := withGitHTTPAuth(context.Background(), directURL, "Bearer direct-token")
	if err := cache.applyRelayCheckoutAuthContext(ctx, dir, directURL); err != nil {
		t.Fatalf("apply direct repo auth: %v", err)
	}
	out, err := exec.Command("git", "-C", dir, "config", "--local", "--get-regexp", `^http\.`).CombinedOutput()
	if err == nil {
		t.Fatalf("direct checkout carries relay authorization:\n%s", out)
	}
}
