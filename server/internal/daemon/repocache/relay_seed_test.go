package repocache

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestRelaySeed(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("git http-backend fixture uses CGI")
	}
	for _, partial := range []bool{false, true} {
		name := "full"
		if partial {
			name = "partial"
		}
		t.Run(name, func(t *testing.T) { testRelaySeed(t, partial) })
	}
}

func testRelaySeed(t *testing.T, partial bool) {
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
	commit := func(content string) string {
		t.Helper()
		if err := os.WriteFile(filepath.Join(remote, "demo"), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		git("-C", remote, "add", "demo")
		git("-C", remote, "-c", "user.name=Test", "-c", "user.email=example@example.test", "commit", "-m", "commit")
		return git("-C", remote, "rev-parse", "HEAD")
	}
	start := commit("initial")
	git("-C", remote, "checkout", "-b", "temporary")
	hidden := commit("temporary")
	git("-C", remote, "checkout", "dev")

	var denied sync.Map
	var uploads, sessions atomic.Int32
	handler := &cgi.Handler{Path: backend, Env: []string{"GIT_PROJECT_ROOT=" + root, "GIT_HTTP_EXPORT_ALL=1"}}
	relay := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/api/relay/git/"), "/")
		if r.Header.Get("Authorization") != "Bearer test-"+id {
			t.Error("wrong run credential")
			http.Error(w, "wrong run", http.StatusForbidden)
			return
		}
		if _, ok := denied.Load(id); ok {
			http.Error(w, "revoked", http.StatusForbidden)
			return
		}
		// Every Git command that contacts the remote opens with this request.
		if strings.HasSuffix(r.URL.Path, "/info/refs") {
			sessions.Add(1)
		}
		if r.Method == http.MethodPost {
			body, err := io.ReadAll(r.Body)
			if err != nil {
				t.Error(err)
				return
			}
			// Protocol v2 also posts ls-refs. Count only object requests.
			if bytes.Contains(body, []byte("want ")) {
				uploads.Add(1)
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		http.StripPrefix("/api/relay/git/"+id+"/"+relayConnectionID, handler).ServeHTTP(w, r)
	}))
	cert, pem := newServerCert(t, "relay")
	relay.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
	relay.StartTLS()
	defer relay.Close()
	ca := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(ca, []byte(pem), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_SSL_CAINFO", ca)

	var logs bytes.Buffer
	cache := New(t.TempDir(), slog.New(slog.NewTextHandler(&logs, nil)))
	cache.SetPartialClone(partial)
	cache.SetRemoteAuth(func(ctx context.Context, ws, url string) (string, error) {
		return "Bearer test-" + wire.GitTaskID(url), nil
	})
	next := func() RepoInfo {
		return RepoInfo{URL: strings.Replace(relayTestURL(relay.URL), relayTaskID, uuid.NewString(), 1), RelayCacheScope: "account-A"}
	}
	const ws = "workspace"
	a, b := next(), next()
	results := make(chan error, 2)
	for _, repo := range []RepoInfo{a, b} {
		go func() { results <- cache.Sync(ws, []RepoInfo{repo}) }()
	}
	for range 2 {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	if t.Failed() || strings.Count(logs.String(), "repo cache: cloning") != 1 || uploads.Load() != 1 {
		t.Fatalf("concurrent initialization made %d uploads: %s", uploads.Load(), logs.String())
	}

	bareA, bareB := cache.Lookup(ws, a.URL), cache.Lookup(ws, b.URL)
	if bareA == bareB || isPartialClone(bareA) != partial || isPartialClone(bareB) != partial {
		t.Fatalf("unexpected run caches: %s %s, partial=%v", bareA, bareB, partial)
	}
	packs, _ := filepath.Glob(filepath.Join(bareA, "objects", "pack", "*.pack"))
	if len(packs) == 0 {
		t.Fatal("no packs")
	}
	one, err := os.Stat(packs[0])
	if err != nil {
		t.Fatal(err)
	}
	two, err := os.Stat(filepath.Join(bareB, "objects", "pack", filepath.Base(packs[0])))
	if err != nil || !os.SameFile(one, two) {
		t.Fatal("upstream objects were duplicated", err)
	}
	checkout := func(repo RepoInfo) (*WorktreeResult, error) {
		return cache.CreateWorktree(WorktreeParams{WorkspaceID: ws, RepoURL: repo.URL, WorkDir: t.TempDir(), AgentName: "test", TaskID: wire.GitTaskID(repo.URL), Ref: "dev"})
	}
	check := func(repo RepoInfo, rev, content string) string {
		t.Helper()
		result, err := checkout(repo)
		if err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(filepath.Join(result.Path, "demo"))
		if err != nil || string(data) != content || git("-C", result.Path, "rev-parse", "HEAD") != rev || git("-C", result.Path, "remote", "get-url", "origin") != repo.URL {
			t.Fatal("unexpected checkout state", err)
		}
		return result.Path
	}
	pathA := check(a, start, "initial")
	git("-C", pathA, "branch", "local-only")
	if err := os.WriteFile(filepath.Join(pathA, "demo"), []byte("edit"), 0600); err != nil {
		t.Fatal(err)
	}
	denied.Store(wire.GitTaskID(a.URL), true)
	if _, err := checkout(a); err == nil {
		t.Fatal("revoked run received cached code")
	}
	if _, err := cache.CreateWorktree(WorktreeParams{
		WorkspaceID: ws, RepoURL: a.URL, WorkDir: t.TempDir(), AgentName: "test",
		TaskID: wire.GitTaskID(a.URL), Ref: start, Fresh: true,
	}); err == nil {
		t.Fatal("revoked run received a cached commit by ID")
	}
	git("-C", bareA, "remote", "set-url", "origin", remote)
	if _, err := checkout(a); err == nil {
		t.Fatal("replacement origin accepted as authorization")
	}
	before := uploads.Load()
	pathB := check(b, start, "initial")
	if partial && uploads.Load() <= before {
		t.Fatal("no lazy fetch with the second task credential")
	}
	if pathA == pathB || git("-C", pathB, "branch", "--list", "local-only") != "" {
		t.Fatal("local branch leaked")
	}

	update := func(workspace string, r RepoInfo) {
		t.Helper()
		if err := cache.Sync(workspace, []RepoInfo{r}); err != nil {
			t.Fatal(err)
		}
	}
	fresh := next()
	head := commit("updated")
	fresh.RelayBranch = "dev"
	update(ws, fresh)
	before = uploads.Load()
	check(fresh, head, "updated")
	repeat := next()
	repeat.RelayBranch = "dev"
	// Preparing a run from a warm seed contacts the relay once, for the fetch
	// that authorizes this task. The run's own refs come from the seed.
	contacted := sessions.Load()
	update(ws, repeat)
	if n := sessions.Load() - contacted; n != 1 {
		t.Fatalf("preparing a run from a warm seed contacted the relay %d times, want 1", n)
	}
	bareRepeat := cache.Lookup(ws, repeat.URL)
	for ref, want := range map[string]string{"dev": head, "temporary": hidden} {
		if got := git("-C", bareRepeat, "rev-parse", "refs/remotes/origin/"+ref); got != want {
			t.Fatalf("origin/%s = %s, want %s", ref, got, want)
		}
	}
	if got := git("-C", bareRepeat, "symbolic-ref", "refs/remotes/origin/HEAD"); got != "refs/remotes/origin/dev" {
		t.Fatal("unexpected default branch", got)
	}
	if got := git("-C", bareRepeat, "config", "--get-all", "remote.origin.fetch"); got != modernFetchRefspec {
		t.Fatal("unexpected fetch refspec", got)
	}
	check(repeat, head, "updated")
	if n := uploads.Load() - before; n != 0 {
		t.Fatalf("identical branch checkout requested %d additional object transfers", n)
	}
	if strings.Count(logs.String(), "repo cache: cloning") != 1 {
		t.Fatal("fast-forward did not reuse cache", logs.String())
	}

	// The seed keeps the default branch it was cloned with. A checkout must
	// still follow the remote when that has changed.
	git("-C", remote, "checkout", "temporary")
	moved := next()
	update(ws, moved)
	result, err := cache.CreateWorktree(WorktreeParams{WorkspaceID: ws, RepoURL: moved.URL, WorkDir: t.TempDir(), AgentName: "test", TaskID: wire.GitTaskID(moved.URL)})
	if err != nil || git("-C", result.Path, "rev-parse", "HEAD") != hidden {
		t.Fatalf("checkout did not follow the new default branch: %+v, %v", result, err)
	}
	git("-C", remote, "checkout", "dev")

	clones := func() int { return strings.Count(logs.String(), "repo cache: cloning") }
	// A branch merged and then deleted leaves nothing unreachable: keep the seed.
	git("-C", remote, "checkout", "-b", "merged")
	commit("merged")
	git("-C", remote, "checkout", "dev")
	update(ws, next())
	git("-C", remote, "merge", "--ff-only", "merged")
	git("-C", remote, "branch", "-D", "merged")
	update(ws, next())
	if clones() != 1 {
		t.Fatal("merged and deleted branch discarded the seed", logs.String())
	}

	// A force-pushed branch whose old tip is gone must not be copied.
	git("-C", remote, "checkout", "-b", "rewritten")
	draft := commit("draft")
	git("-C", remote, "checkout", "dev")
	update(ws, next())
	git("-C", remote, "branch", "-f", "rewritten", "dev")
	rewritten := next()
	update(ws, rewritten)
	if clones() != 2 || strings.Contains(git("-C", cache.Lookup(ws, rewritten.URL), "cat-file", "--batch-all-objects", "--batch-check=%(objectname)"), draft) {
		t.Fatal("rewritten branch history leaked into a reused seed", logs.String())
	}

	// A newly private branch may no longer be copied, even as an unreferenced object.
	git("-C", remote, "branch", "-D", "temporary")
	narrow := next()
	update(ws, narrow)
	path := cache.Lookup(ws, narrow.URL)
	if strings.Contains(git("-C", path, "cat-file", "--batch-all-objects", "--batch-check=%(objectname)"), hidden) {
		t.Fatal("hidden commit in narrower checkout")
	}

	// Removing the seed cannot break a live checkout or the original edit.
	seeds, _ := filepath.Glob(filepath.Join(cache.root, ws, "relay.*.git"))
	if len(seeds) != 1 {
		t.Fatal("unexpected seeds", seeds)
	}
	if _, ok := LastUsed(seeds[0]); !ok {
		t.Fatal("seed not tracked for eviction")
	}
	if err := cache.WithRepoLock(seeds[0], func() error { return os.RemoveAll(seeds[0]) }); err != nil {
		t.Fatal(err)
	}
	if got := git("-C", pathB, "show", "HEAD:demo"); got != "initial" {
		t.Fatal("broken after eviction", got)
	}
	if got, err := os.ReadFile(filepath.Join(pathA, "demo")); err != nil || string(got) != "edit" {
		t.Fatal("lost edit")
	}

	// Neither another account nor another workspace may reuse this scope.
	update(ws, next())
	count := strings.Count(logs.String(), "repo cache: cloning")
	other := next()
	other.RelayCacheScope = "account-B"
	update(ws, other)
	update("other-workspace", next())
	if strings.Count(logs.String(), "repo cache: cloning") != count+2 {
		t.Fatal("cross-scope reuse")
	}
	legacy := next()
	legacy.RelayCacheScope = ""
	update(ws, legacy)
	if strings.Count(logs.String(), "repo cache: cloning") != count+3 {
		t.Fatal("legacy claim reused a seed without a scope")
	}
	// A resumed task gets a new relay URL, even for the same workdir.
	for _, isolated := range []bool{false, true} {
		dir := t.TempDir()
		run := func(r RepoInfo, force bool) (*WorktreeResult, error) {
			return cache.CreateWorktree(WorktreeParams{
				WorkspaceID: ws, RepoURL: r.URL, WorkDir: dir, AgentName: "test",
				TaskID: wire.GitTaskID(r.URL), Ref: "dev", IsolatedGitMetadata: isolated, Fresh: force,
			})
		}
		first, second, third := next(), next(), next()
		update(ws, first)
		update(ws, second)
		update(ws, third)
		initial, err := run(first, false)
		if err != nil {
			t.Fatal(err)
		}
		for _, wrong := range []RepoInfo{other, legacy} {
			if _, err := run(wrong, true); !errors.Is(err, ErrCheckoutPathTaken) {
				t.Fatalf("another scope must not replace a checkout: %v", err)
			}
		}
		path := initial.Path
		git("-C", path, "remote", "set-url", "origin", strings.Replace(first.URL, "/team/", "/different/", 1))
		if _, err := run(second, true); !errors.Is(err, ErrCheckoutPathTaken) {
			t.Fatalf("same basename from another repository must conflict: %v", err)
		}
		git("-C", path, "remote", "set-url", "origin", first.URL)
		if !CheckoutBelongsTo(t.Context(), cache.Lookup(ws, second.URL), path) {
			t.Error("repeating checkout from a subdirectory would nest another repository")
		}
		resumed, err := run(second, false)
		if err != nil || resumed.Path != path || git("-C", path, "remote", "get-url", "origin") != second.URL {
			t.Fatalf("repeated checkout did not use the current task: %v", err)
		}
		if err := os.WriteFile(filepath.Join(path, "demo"), []byte("unsaved"), 0600); err != nil {
			t.Fatal(err)
		}
		denied.Store(wire.GitTaskID(third.URL), true)
		if _, err := run(third, false); err == nil || git("-C", path, "remote", "get-url", "origin") != second.URL {
			t.Fatal("revoked task changed checkout")
		}
		denied.Delete(wire.GitTaskID(third.URL))
		kept, err := run(third, false)
		if err != nil || kept.Kept == "" || git("-C", path, "remote", "get-url", "origin") != third.URL {
			t.Fatalf("dirty checkout did not move to current credentials: %v", err)
		}
		if data, err := os.ReadFile(filepath.Join(path, "demo")); err != nil || string(data) != "unsaved" {
			t.Fatal("local edits lost on resume")
		}
	}

	refused := next()
	denied.Store(wire.GitTaskID(refused.URL), true)
	if err := cache.Sync(ws, []RepoInfo{refused}); err == nil || cache.Lookup(ws, refused.URL) != "" {
		t.Fatal("denied run received cached code")
	}
}
