package repoactivity

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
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
