package repoactivity

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestForgeActivity(t *testing.T) {
	sha := strings.Repeat("a", 40)
	stamp := "2026-05-01T12:00:00Z"
	diff := "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1,2 @@\n-old\n+new\n+added\n"
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "token secret" {
			t.Error("missing provider authorization")
		}
		switch r.URL.Path {
		case "/api/v1/repos/dev/app/commits":
			fmt.Fprintf(w, `[{"sha":%q,"commit":{"message":"change\n\nCo-authored-by: vertex-agent <dev@vertex-ai>","author":{"name":"Alice"},"committer":{"date":%q}},"stats":{"additions":2,"deletions":1}}]`, sha, stamp)
		case "/api/v1/repos/dev/app/pulls":
			fmt.Fprintf(w, `[{"number":3,"title":"squashed","merged":true,"merged_at":%q,"merge_commit_sha":%q,"user":{"login":"bob"},"head":{"ref":"feature","sha":%q},"base":{"ref":"main"}},{"number":4,"merged":false}]`, stamp, sha, sha)
		case "/api/v1/repos/dev/app/pulls/3.diff", "/api/v1/repos/dev/app/git/commits/" + sha + ".diff":
			fmt.Fprint(w, diff)
		case "/api/v1/repos/dev/app/git/commits/" + sha:
			fmt.Fprintf(w, `{"sha":%q,"commit":{"message":"change","author":{"name":"Alice"},"committer":{"date":%q}},"stats":{"additions":2,"deletions":1}}`, sha, stamp)
		default:
			t.Errorf("unexpected %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	c := Client{Provider: "gitea", Base: s.URL + "/api/v1/repos/dev/app", Token: "secret"}
	since, _ := time.Parse(time.RFC3339, "2026-05-01T00:00:00Z")
	h, err := c.History(context.Background(), since, since.Add(24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if h.Partial || len(h.Commits) != 1 || h.Commits[0].Attribution != "unknown_agent" || len(h.Merges) != 1 {
		t.Fatalf("history %+v", h)
	}
	checkLineStats(t, h.Merges[0].Additions, h.Merges[0].Deletions, "[2,1]")
	d, err := c.Detail(context.Background(), sha)
	if err != nil || len(d.Files) != 1 || d.Files[0].Patch != diff || d.Files[0].Path != "f" {
		t.Fatalf("detail %+v, %v", d, err)
	}
}

func TestGiteaMergedPullWithoutMergedAt(t *testing.T) {
	closed := "2026-06-10T15:00:00Z"
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/commits":
			fmt.Fprint(w, "[]")
		case "/pulls":
			// List payload sometimes omits merged_at; merged + closed_at still mark a merge.
			fmt.Fprintf(
				w,
				`[{"number":9,"title":"feat","merged":true,"closed_at":%q,"updated_at":%q,"merge_commit_sha":%q,"user":{"login":"liaozijie"}},{"number":10,"title":"abandoned","merged":false,"closed_at":%q,"updated_at":%q,"user":{"login":"liaozijie"}}]`,
				closed,
				closed,
				strings.Repeat("b", 40),
				closed,
				closed,
			)
		default:
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	since, _ := time.Parse(time.RFC3339, "2026-06-10T00:00:00Z")
	h, err := (Client{Provider: "gitea", Base: s.URL}).History(context.Background(), since, since.Add(24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if len(h.Merges) != 1 || h.Merges[0].Number != 9 || h.Merges[0].Author != "liaozijie" || h.Merges[0].MergedAt.IsZero() {
		t.Fatalf("merges %+v", h.Merges)
	}
}

func TestForgeRootCommitDetailWithLogHeader(t *testing.T) {
	sha := strings.Repeat("a", 40)
	const patch = "diff --git a/README.md b/README.md\nnew file mode 100644\nindex 0000000..f39fa61\n--- /dev/null\n+++ b/README.md\n@@ -0,0 +1,2 @@\n+# activity-fixture\n+\n"
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/git/commits/" + sha:
			fmt.Fprintf(w, `{"sha":%q,"parents":[],"commit":{"message":"Initial commit","committer":{"date":"2026-12-07T11:34:51Z"}},"stats":{"additions":2,"deletions":0}}`, sha)
		case "/git/commits/" + sha + ".diff":
			fmt.Fprintf(w, "commit %s\nAuthor: Test <test@example.invalid>\nDate:   Mon Dec 7 11:34:51 2026 +0000\n\n    Initial commit\n    diff --git a/fake b/fake\n\n%s", sha, patch)
		default:
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	d, err := (Client{Provider: "gitea", Base: s.URL}).Detail(context.Background(), sha)
	if err != nil || len(d.Files) != 1 {
		t.Fatalf("detail %+v err=%v", d, err)
	}
	f := d.Files[0]
	if f.Path != "README.md" || f.Status != "added" || f.Patch != patch || f.Additions != 2 || f.Deletions != 0 {
		t.Fatalf("file %+v", f)
	}
}

// memStats is a StatsStore that only lives for one test.
type memStats struct{ counts map[string]LineCount }

func newMemStats() *memStats { return &memStats{counts: map[string]LineCount{}} }

func (m *memStats) Known(_ context.Context, shas []string) (map[string]LineCount, error) {
	out := map[string]LineCount{}
	for _, sha := range shas {
		if v, ok := m.counts[sha]; ok {
			out[sha] = v
		}
	}
	return out, nil
}

func (m *memStats) Save(_ context.Context, counts map[string]LineCount) error {
	for sha, v := range counts {
		m.counts[sha] = v
	}
	return nil
}

func TestHistoryKeepsCommitStatsAcrossWindows(t *testing.T) {
	first, second := strings.Repeat("a", 40), strings.Repeat("b", 40)
	const stamp = "2026-05-01T12:00:00Z"
	var reads atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/commits":
			// The host diffs every commit in the page for stat=true, which is
			// what made a window with one snapshot commit cost seconds.
			if r.URL.Query().Get("stat") == "true" {
				t.Error("commit listing must not ask the host for stats")
			}
			fmt.Fprintf(w, `[{"sha":%q,"commit":{"committer":{"date":%q}}},{"sha":%q,"commit":{"committer":{"date":%q}}}]`, first, stamp, second, stamp)
		case r.URL.Path == "/git/commits/"+first:
			reads.Add(1)
			fmt.Fprintf(w, `{"sha":%q,"commit":{"committer":{"date":%q}},"stats":{"additions":5,"deletions":2}}`, first, stamp)
		case r.URL.Path == "/git/commits/"+second:
			reads.Add(1)
			fmt.Fprintf(w, `{"sha":%q,"commit":{"committer":{"date":%q}},"stats":{"additions":1,"deletions":1}}`, second, stamp)
		case r.URL.Path == "/pulls":
			fmt.Fprint(w, "[]")
		default:
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	stats := newMemStats()
	c := Client{Provider: "gitea", Base: s.URL, Stats: stats}
	since, _ := time.Parse(time.RFC3339, stamp)
	h, err := c.History(context.Background(), since, since.Add(time.Hour))
	if err != nil || h.Partial || len(h.Commits) != 2 {
		t.Fatalf("history %+v err=%v", h, err)
	}
	if reads.Load() != 2 {
		t.Fatalf("host reads = %d, want 2", reads.Load())
	}
	checkLineStats(t, h.Commits[0].Additions, h.Commits[0].Deletions, "[5,2]")
	if len(stats.counts) != 2 {
		t.Fatalf("stored %v", stats.counts)
	}
	// A second window over the same commits answers from the store.
	if _, err := c.History(context.Background(), since, since.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if reads.Load() != 2 {
		t.Fatalf("host re-read stats: %d reads", reads.Load())
	}
}

func TestHistoryBoundsSlowCommitStats(t *testing.T) {
	sha := strings.Repeat("c", 40)
	const stamp = "2026-05-01T12:00:00Z"
	done := make(chan struct{})
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/commits":
			fmt.Fprintf(w, `[{"sha":%q,"commit":{"committer":{"date":%q}}}]`, sha, stamp)
		case "/git/commits/" + sha:
			select {
			case <-done:
			case <-time.After(5 * time.Second):
			}
			fmt.Fprintf(w, `{"sha":%q,"commit":{"committer":{"date":%q}},"stats":{"additions":2,"deletions":2}}`, sha, stamp)
		case "/pulls":
			fmt.Fprint(w, "[]")
		default:
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	defer close(done)
	since, _ := time.Parse(time.RFC3339, stamp)
	start := time.Now()
	h, err := (Client{Provider: "gitea", Base: s.URL, budget: 40 * time.Millisecond}).
		History(context.Background(), since, since.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("window waited %v for one slow commit", elapsed)
	}
	if !h.Partial || len(h.Commits) != 1 || h.Commits[0].statsKnown() {
		t.Fatalf("history %+v", h)
	}
}

func TestHistoryToleratesUnreadableMergeStats(t *testing.T) {
	const stamp = "2026-05-01T12:00:00Z"
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/commits":
			fmt.Fprint(w, "[]")
		case "/pulls":
			fmt.Fprintf(w, `[{"number":7,"merged":true,"merged_at":%q}]`, stamp)
		default:
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	since, _ := time.Parse(time.RFC3339, stamp)
	h, err := (Client{Provider: "gitea", Base: s.URL}).History(context.Background(), since, since.Add(time.Hour))
	if err != nil || len(h.Merges) != 1 || !h.Partial {
		t.Fatalf("history %+v err=%v", h, err)
	}
}
