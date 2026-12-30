package repocache

import (
	"bytes"
	"context"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestPlanCaseCollisionSkips(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name          string
		refs          []string
		defaultBranch string
		existing      map[string]bool
		want          map[string]string
	}{
		{
			name: "no collision",
			refs: []string{"refs/heads/main", "refs/heads/feature"},
			want: map[string]string{},
		},
		{
			name: "keeps lexicographically first without hints",
			refs: []string{"refs/heads/dev", "refs/heads/DEV"},
			want: map[string]string{"refs/heads/dev": "refs/heads/DEV"},
		},
		{
			name:          "default branch wins",
			refs:          []string{"refs/heads/DEV", "refs/heads/dev"},
			defaultBranch: "refs/heads/dev",
			want:          map[string]string{"refs/heads/DEV": "refs/heads/dev"},
		},
		{
			name:          "already cached ref wins over default",
			refs:          []string{"refs/heads/DEV", "refs/heads/dev"},
			defaultBranch: "refs/heads/DEV",
			existing:      map[string]bool{"refs/heads/dev": true},
			want:          map[string]string{"refs/heads/DEV": "refs/heads/dev"},
		},
		{
			name: "three-way collision",
			refs: []string{"refs/heads/Dev", "refs/heads/DEV", "refs/heads/dev"},
			want: map[string]string{
				"refs/heads/Dev": "refs/heads/DEV",
				"refs/heads/dev": "refs/heads/DEV",
			},
		},
		{
			name: "tags collide independently",
			refs: []string{"refs/tags/T1", "refs/tags/t1", "refs/heads/T1"},
			want: map[string]string{"refs/tags/t1": "refs/tags/T1"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got := planCaseCollisionSkips(tt.refs, tt.defaultBranch, tt.existing)
			if len(got) != len(tt.want) {
				t.Fatalf("skips = %v, want %v", got, tt.want)
			}
			for skipped, kept := range tt.want {
				if got[skipped] != kept {
					t.Errorf("skip[%s] = %q, want %q", skipped, got[skipped], kept)
				}
			}
		})
	}
}

func TestIsCaseCollisionOutput(t *testing.T) {
	t.Parallel()
	real := "error: You're on a case-insensitive filesystem, and the remote you are\ntrying to fetch from has references that only differ in casing."
	if !isCaseCollisionOutput(real) {
		t.Fatal("git's case-collision message was not recognised")
	}
	if isCaseCollisionOutput("fatal: unable to access 'https://example.invalid/': Could not resolve host") {
		t.Fatal("unrelated git error was classified as a case collision")
	}
}

func TestAddCaseCollisionFetchExclusions(t *testing.T) {
	t.Parallel()
	repo := createTestRepo(t)
	if err := runGit("-C", repo, "config", modernFetchRefspecKey(), modernFetchRefspec); err != nil {
		t.Fatal(err)
	}
	skipped := map[string]string{
		"refs/heads/dev": "refs/heads/DEV",
		"refs/tags/t1":   "refs/tags/T1",
	}
	if err := addCaseCollisionFetchExclusions(context.Background(), repo, skipped); err != nil {
		t.Fatalf("addCaseCollisionFetchExclusions: %v", err)
	}
	refspecs, err := readFetchRefspecsContext(context.Background(), repo)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{modernFetchRefspec, "^refs/heads/dev", "+refs/tags/*:refs/tags/*", "^refs/tags/t1"} {
		if !containsString(refspecs, want) {
			t.Errorf("refspecs %v missing %q", refspecs, want)
		}
	}
	if got := gitConfigGet(t, repo, "remote.origin.tagOpt"); got != "--no-tags" {
		t.Errorf("remote.origin.tagOpt = %q, want --no-tags", got)
	}
	// A second pass must not duplicate exclusions.
	if err := addCaseCollisionFetchExclusions(context.Background(), repo, skipped); err != nil {
		t.Fatalf("second addCaseCollisionFetchExclusions: %v", err)
	}
	refspecs, err = readFetchRefspecsContext(context.Background(), repo)
	if err != nil {
		t.Fatal(err)
	}
	if n := countString(refspecs, "^refs/heads/dev"); n != 1 {
		t.Errorf("negative refspec count = %d, want 1 (%v)", n, refspecs)
	}
}

func modernFetchRefspecKey() string { return "remote.origin.fetch" }

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func countString(values []string, want string) int {
	n := 0
	for _, value := range values {
		if value == want {
			n++
		}
	}
	return n
}

// dirIsCaseInsensitive reports whether dir lives on a case-insensitive
// filesystem by creating a uniquely named file and looking it up with the
// other case.
func dirIsCaseInsensitive(t *testing.T, dir string) bool {
	t.Helper()
	f, err := os.CreateTemp(dir, "multica-case-probe-*")
	if err != nil {
		t.Fatalf("create case probe: %v", err)
	}
	name := filepath.Base(f.Name())
	_ = f.Close()
	t.Cleanup(func() { _ = os.Remove(f.Name()) })
	swapped := strings.ToUpper(name)
	if swapped == name {
		swapped = strings.ToLower(name)
	}
	_, err = os.Stat(filepath.Join(dir, swapped))
	return err == nil
}

// createCaseCollidingSourceRepo builds a remote whose refs include branches
// and tags that differ only in case. The refs are written straight into
// packed-refs so the fixture itself can be created on a case-insensitive
// filesystem (where git refuses to create loose refs that collide).
func createCaseCollidingSourceRepo(t *testing.T) (dir, oid string) {
	t.Helper()
	dir = t.TempDir()
	run := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=test", "GIT_AUTHOR_EMAIL=test@test.com",
			"GIT_COMMITTER_NAME=test", "GIT_COMMITTER_EMAIL=test@test.com",
		)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	run("init", "-q", "-b", "main", dir)
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("-C", dir, "add", "a.txt")
	run("-C", dir, "commit", "-q", "-m", "initial")
	oid = run("-C", dir, "rev-parse", "HEAD")
	packed := strings.Join([]string{
		"# pack-refs with: peeled fully-peeled sorted",
		oid + " refs/heads/DEV",
		oid + " refs/heads/dev",
		oid + " refs/tags/T1",
		oid + " refs/tags/t1",
		"",
	}, "\n")
	if err := os.WriteFile(filepath.Join(dir, ".git", "packed-refs"), []byte(packed), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir, oid
}

func refsOf(t *testing.T, repoPath, pattern string) []string {
	t.Helper()
	out, err := runGitOutput("-C", repoPath, "for-each-ref", "--format=%(refname)", pattern)
	if err != nil {
		t.Fatalf("for-each-ref %s: %v", pattern, err)
	}
	var refs []string
	for line := range strings.Lines(string(out)) {
		if ref := strings.TrimSpace(line); ref != "" {
			refs = append(refs, ref)
		}
	}
	return refs
}

// TestRelaySeedSkipsCaseCollidingRefsOnCaseInsensitiveFS covers the relay
// seed refresh and the tracking refs copied into a run's clone.
func TestRelaySeedSkipsCaseCollidingRefsOnCaseInsensitiveFS(t *testing.T) {
	root := t.TempDir()
	if !dirIsCaseInsensitive(t, root) {
		t.Skip("requires a case-insensitive filesystem")
	}
	source, _ := createCaseCollidingSourceRepo(t)
	url := "file://" + filepath.ToSlash(source)
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))

	seed := filepath.Join(root, "seed.git")
	if err := cloneBareSource(context.Background(), url, seed, false, logger); err != nil {
		t.Fatalf("cloneBareSource: %v", err)
	}
	if err := os.WriteFile(filepath.Join(source, "b.txt"), []byte("b\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGitAuthored(t, source, "add", "b.txt")
	runGitAuthored(t, source, "commit", "-q", "-m", "move DEV")
	newOID := gitRefCommit(t, source, "HEAD")
	packed := strings.Join([]string{
		"# pack-refs with: peeled fully-peeled sorted",
		newOID + " refs/heads/DEV",
		newOID + " refs/heads/dev",
		newOID + " refs/tags/T1",
		newOID + " refs/tags/t1",
		"",
	}, "\n")
	if err := os.WriteFile(filepath.Join(source, ".git", "packed-refs"), []byte(packed), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := runRelaySeedFetchContext(context.Background(), seed, logger); err != nil {
		t.Fatalf("runRelaySeedFetchContext: %v", err)
	}
	if got := gitRefCommit(t, seed, "refs/heads/DEV"); got != newOID {
		t.Errorf("seed DEV = %s, want %s", got, newOID)
	}

	runClone := filepath.Join(root, "run.git")
	if out, err := runGitCombinedOutputContext(context.Background(), "clone", "--bare", seed, runClone); err != nil {
		t.Fatalf("clone seed: %s: %v", out, err)
	}
	if err := copyRelayTrackingRefs(context.Background(), runClone, logger); err != nil {
		t.Fatalf("copyRelayTrackingRefs: %v", err)
	}
	originRefs := refsOf(t, runClone, "refs/remotes/origin/")
	if !containsString(originRefs, "refs/remotes/origin/DEV") {
		t.Errorf("run origin refs %v missing DEV", originRefs)
	}
	if containsString(originRefs, "refs/remotes/origin/dev") {
		t.Errorf("run origin refs %v contain the skipped colliding ref", originRefs)
	}
	if err := finishBareCloneContextWithLogger(context.Background(), runClone, logger); err != nil {
		t.Fatalf("finishBareCloneContextWithLogger: %v", err)
	}
	if !strings.Contains(logs.String(), "skipped case-colliding ref") {
		t.Errorf("logs do not mention the skipped ref:\n%s", logs.String())
	}
}

// TestSyncSkipsCaseCollidingRefsOnCaseInsensitiveFS exercises the Windows
// failure end to end: cloning and fetching a repository with DEV and dev
// branches used to fail because git's files ref backend cannot store both.
func TestSyncSkipsCaseCollidingRefsOnCaseInsensitiveFS(t *testing.T) {
	root := t.TempDir()
	if !dirIsCaseInsensitive(t, root) {
		t.Skip("requires a case-insensitive filesystem")
	}
	source, oid := createCaseCollidingSourceRepo(t)
	url := "file://" + filepath.ToSlash(source)

	var logs bytes.Buffer
	cache := New(root, slog.New(slog.NewTextHandler(&logs, nil)))
	if err := cache.Sync("ws-1", []RepoInfo{{URL: url}}); err != nil {
		t.Fatalf("Sync failed on case-colliding refs: %v", err)
	}
	barePath := cache.Lookup("ws-1", url)
	if barePath == "" {
		t.Fatal("cache lookup returned no path")
	}

	originRefs := refsOf(t, barePath, "refs/remotes/origin/")
	for _, want := range []string{"refs/remotes/origin/DEV", "refs/remotes/origin/main"} {
		if !containsString(originRefs, want) {
			t.Errorf("origin refs %v missing %q", originRefs, want)
		}
	}
	if containsString(originRefs, "refs/remotes/origin/dev") {
		t.Errorf("origin refs %v contain the skipped colliding ref", originRefs)
	}
	tagRefs := refsOf(t, barePath, "refs/tags/")
	if !containsString(tagRefs, "refs/tags/T1") {
		t.Errorf("tag refs = %v, want T1", tagRefs)
	}
	logText := logs.String()
	for _, want := range []string{"skipped case-colliding ref", "refs/heads/dev", "refs/tags/t1"} {
		if !strings.Contains(logText, want) {
			t.Errorf("logs do not mention %q:\n%s", want, logText)
		}
	}
	refspecs, err := readFetchRefspecsContext(context.Background(), barePath)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{modernFetchRefspec, "^refs/heads/dev", "^refs/tags/t1"} {
		if !containsString(refspecs, want) {
			t.Errorf("fetch refspecs %v missing %q", refspecs, want)
		}
	}

	// A normal sync against the now-configured cache must succeed too.
	if err := cache.Sync("ws-1", []RepoInfo{{URL: url}}); err != nil {
		t.Fatalf("second Sync failed: %v", err)
	}

	// Forget the exclusions to simulate an existing cache created before the
	// fix; the next fetch must detect the collision, record exclusions again
	// and still succeed.
	if err := setFetchRefspecContext(context.Background(), barePath, modernFetchRefspec); err != nil {
		t.Fatal(err)
	}
	_ = runGit("-C", barePath, "config", "--unset-all", "remote.origin.tagOpt")
	// Move DEV so the fetch actually has a ref to update.
	if err := os.WriteFile(filepath.Join(source, "b.txt"), []byte("b\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGitAuthored(t, source, "add", "b.txt")
	runGitAuthored(t, source, "commit", "-q", "-m", "move DEV")
	newOID := gitRefCommit(t, source, "HEAD")
	packed := strings.Join([]string{
		"# pack-refs with: peeled fully-peeled sorted",
		newOID + " refs/heads/DEV",
		newOID + " refs/heads/dev",
		newOID + " refs/tags/T1",
		newOID + " refs/tags/t1",
		"",
	}, "\n")
	if err := os.WriteFile(filepath.Join(source, ".git", "packed-refs"), []byte(packed), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := cache.Sync("ws-1", []RepoInfo{{URL: url}}); err != nil {
		t.Fatalf("Sync after removing exclusions failed: %v", err)
	}
	if got := gitRefCommit(t, barePath, "refs/remotes/origin/DEV"); got != newOID {
		t.Errorf("origin/DEV = %s, want %s (fixture oid was %s)", got, newOID, oid)
	}
	if containsString(refsOf(t, barePath, "refs/remotes/origin/"), "refs/remotes/origin/dev") {
		t.Error("recovery fetch wrote the skipped colliding ref")
	}
	if got := gitRefCommit(t, barePath, "refs/tags/T1"); got != newOID {
		t.Errorf("tag T1 = %s, want %s", got, newOID)
	}

	// The cache must still be usable for a checkout.
	result, err := cache.CreateWorktree(WorktreeParams{
		WorkspaceID: "ws-1",
		RepoURL:     url,
		WorkDir:     t.TempDir(),
		AgentName:   "Windows Agent",
		TaskID:      "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
	})
	if err != nil {
		t.Fatalf("CreateWorktree failed: %v", err)
	}
	if result.BranchName == "" {
		t.Error("CreateWorktree returned an empty branch name")
	}
}

// TestCloneBareWithCaseCollisionSkipsOnCaseInsensitiveFS covers the cold-clone
// path: git clone itself fails the whole fetch transaction on a remote with
// DEV/dev refs, before the fetch-only fallback can run.
func TestCloneBareWithCaseCollisionSkipsOnCaseInsensitiveFS(t *testing.T) {
	root := t.TempDir()
	if !dirIsCaseInsensitive(t, root) {
		t.Skip("requires a case-insensitive filesystem")
	}
	source, _ := createCaseCollidingSourceRepo(t)
	url := "file://" + filepath.ToSlash(source)
	dest := filepath.Join(root, "cold.git")
	if err := cloneBareWithCaseCollisionSkips(context.Background(), url, dest, false, testLogger()); err != nil {
		t.Fatalf("cloneBareWithCaseCollisionSkips: %v", err)
	}
	originRefs := refsOf(t, dest, "refs/remotes/origin/")
	for _, want := range []string{"refs/remotes/origin/DEV", "refs/remotes/origin/main"} {
		if !containsString(originRefs, want) {
			t.Errorf("origin refs %v missing %q", originRefs, want)
		}
	}
	if containsString(originRefs, "refs/remotes/origin/dev") {
		t.Errorf("origin refs %v contain the skipped colliding ref", originRefs)
	}
	if got := refsOf(t, dest, "refs/tags/"); !containsString(got, "refs/tags/T1") || containsString(got, "refs/tags/t1") {
		t.Errorf("tag refs = %v, want T1 only", got)
	}
}

func TestCloneBareWithCaseCollisionSkipsFetchesRefsAndTags(t *testing.T) {
	t.Parallel()
	source := createTestRepo(t)
	runGitAuthored(t, source, "tag", "v1.0")
	url := "file://" + filepath.ToSlash(source)
	dest := filepath.Join(t.TempDir(), "cold.git")
	if err := cloneBareWithCaseCollisionSkips(context.Background(), url, dest, false, testLogger()); err != nil {
		t.Fatalf("cloneBareWithCaseCollisionSkips: %v", err)
	}
	originRefs := refsOf(t, dest, "refs/remotes/origin/")
	if len(originRefs) == 0 {
		t.Fatal("no origin refs fetched")
	}
	if tags := refsOf(t, dest, "refs/tags/"); !containsString(tags, "refs/tags/v1.0") {
		t.Fatalf("tags = %v, want v1.0", tags)
	}
	if head := bareHeadBranchContext(context.Background(), dest); head == "" {
		t.Fatal("bare HEAD not set to a valid default branch")
	}
}
