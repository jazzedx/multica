package daemon

import (
	"bytes"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestMaintainRecentCacheWithoutWorktrees(t *testing.T) {
	d := newGCTestDaemon(t, http.NewServeMux())
	d.cfg.GCRepoTTL = DefaultGCRepoTTL
	const workspaceID = "11111111-1111-1111-1111-111111111111"
	repo := newEvictTestRepo(t, d, workspaceID, testRepoURL)
	writeLastUsed(t, repo, time.Now())

	// Count actual Git commands rather than timing process startup on CI.
	trace := filepath.Join(t.TempDir(), "git-trace")
	t.Setenv("GIT_TRACE2_EVENT", trace)
	stats := runRepoGC(d)
	if stats.repoCachesReclaimed != 0 {
		t.Fatal("recent cache was reclaimed")
	}
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	if n := bytes.Count(data, []byte(`"event":"start"`)); n != 1 || !bytes.Contains(data, []byte(`"for-each-ref"`)) {
		t.Fatalf("started Git %d times, want only the branch check", n)
	}
}

type countingBarePathCache struct {
	repoCacheBackend
	lookups int
}

func (c *countingBarePathCache) BarePath(workspaceID, url string) string {
	c.lookups++
	return c.repoCacheBackend.BarePath(workspaceID, url)
}

func TestLiveCacheSkipsUnrelatedPathLookups(t *testing.T) {
	t.Parallel()
	d := newGCTestDaemon(t, http.NewServeMux())
	const wsID = "11111111-1111-1111-1111-111111111111"
	repo := d.repoCache.BarePath(wsID, testRepoURL)
	cache := &countingBarePathCache{repoCacheBackend: d.repoCache}
	d.repoCache = cache
	attachRepo(d, wsID, "https://example.com/acme/other.git")
	if d.repoBarePathIsLive(repo) || cache.lookups != 0 {
		t.Fatalf("unrelated cache considered live or probed on disk (%d lookups)", cache.lookups)
	}
	attachRepo(d, wsID, testRepoURL)
	if !d.repoBarePathIsLive(repo) || cache.lookups != 1 {
		t.Fatal("expected a matching cache path to be resolved and checked")
	}
}
