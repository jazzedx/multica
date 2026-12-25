package repoactivity

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func checkLineStats(t *testing.T, additions, deletions *int, want string) {
	t.Helper()
	got, err := json.Marshal([2]*int{additions, deletions})
	if err != nil || string(got) != want {
		t.Fatalf("[additions,deletions] = %s, want %s (err=%v)", got, want, err)
	}
}

func TestGitLabHistoryAndFiles(t *testing.T) {
	sha := strings.Repeat("3", 40)
	stamp := "2025-04-05T06:07:08Z"
	commit := fmt.Sprintf(`{"id":%q,"message":"message","author_name":"Li","committed_date":%q,"stats":{"additions":7,"deletions":4}}`, sha, stamp)
	diff := `[{"old_path":"old name","new_path":"new name","renamed_file":true,"diff":"@@ -1 +1 @@\n---before\n+++after\n"},{"new_path":"huge","too_large":true}]`
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != "gl" {
			t.Error("wrong credential")
		}
		path := r.URL.EscapedPath()
		base := "/api/v4/projects/group%2Fsubgroup%2Fapp"
		switch path {
		case base + "/repository/commits":
			if r.URL.Query().Get("with_stats") != "true" {
				t.Error("missing stats")
			}
			fmt.Fprint(w, "["+commit+"]")
		case base + "/merge_requests":
			if r.URL.Query().Get("state") != "merged" {
				t.Error("missing merged filter")
			}
			fmt.Fprintf(w, `[{"iid":8,"title":"feature","merged_at":%q,"sha":%q}]`, stamp, sha)
		case base + "/merge_requests/8/diffs", base + "/repository/commits/" + sha + "/diff":
			fmt.Fprint(w, diff)
		case base + "/repository/commits/" + sha:
			fmt.Fprint(w, commit)
		default:
			t.Fatalf("unexpected %s", path)
		}
	}))
	defer s.Close()
	c := Client{Provider: "gitlab", Base: s.URL + "/api/v4/projects/group%2Fsubgroup%2Fapp", Token: "gl"}
	since, _ := time.Parse(time.RFC3339, stamp)
	h, err := c.History(context.Background(), since, since.Add(time.Hour))
	if err != nil || !h.Partial || len(h.Merges) != 1 || len(h.Commits) != 1 {
		t.Fatalf("history %+v %v", h, err)
	}
	checkLineStats(t, h.Merges[0].Additions, h.Merges[0].Deletions, "[null,null]")
	checkLineStats(t, h.Commits[0].Additions, h.Commits[0].Deletions, "[7,4]")
	d, err := c.Detail(context.Background(), sha)
	if err != nil || !d.Files[1].Truncated || d.Files[0].OldPath != "old name" || d.Files[0].Path != "new name" {
		t.Fatalf("detail %+v %v", d, err)
	}
}
func TestGitHubRebaseCountsWholePull(t *testing.T) {
	sha, old := strings.Repeat("b", 40), strings.Repeat("a", 40)
	stamp := "2026-04-07T00:00:00Z"
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer gh" {
			t.Error("missing bearer")
		}
		switch r.URL.Path {
		case "/commits":
			fmt.Fprintf(w, `[{"sha":%q,"commit":{"committer":{"date":%q},"author":{"name":"Alice"},"message":"fix"}}]`, sha, stamp)
		case "/pulls":
			fmt.Fprintf(w, `[{"number":8,"merged_at":%q,"merge_commit_sha":%q,"head":{"sha":%q}}]`, stamp, sha, old)
		case "/pulls/8":
			fmt.Fprint(w, `{"additions":17,"deletions":9}`)
		case "/commits/" + sha:
			fmt.Fprintf(w, `{"sha":%q,"parents":[{}],"stats":{"additions":2,"deletions":1},"commit":{"author":{"name":"Alice"},"committer":{"date":%q}},"files":[{"filename":"x","status":"modified","patch":"@@ -0 +1 @@\n+ok"}]}`, sha, stamp)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	c := Client{Provider: "github", Base: s.URL, Token: "gh"}
	since, _ := time.Parse(time.RFC3339, stamp)
	h, err := c.History(context.Background(), since, since.Add(time.Hour))
	if err != nil || h.Partial || len(h.Merges) != 1 || len(h.Commits) != 1 {
		t.Fatalf("history %+v %v", h, err)
	}
	checkLineStats(t, h.Merges[0].Additions, h.Merges[0].Deletions, "[17,9]")
	checkLineStats(t, h.Commits[0].Additions, h.Commits[0].Deletions, "[2,1]")
	d, err := c.Detail(context.Background(), sha)
	if err != nil || len(d.Files) != 1 || d.Files[0].Patch == "" {
		t.Fatalf("detail %+v %v", d, err)
	}
}
func TestForgejoScanLimitAndErrors(t *testing.T) {
	since := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/commits":
			calls.Add(1)
			fmt.Fprint(w, "[")
			for i := 0; i < providerPage; i++ {
				if i > 0 {
					fmt.Fprint(w, ",")
				}
				fmt.Fprintf(w, `{"sha":"%040x","commit":{"committer":{"date":%q}},"stats":{"additions":0,"deletions":0}}`, i, since.Format(time.RFC3339))
			}
			fmt.Fprint(w, "]")
		case "/pulls":
			fmt.Fprint(w, "[]")
		case "/too-big":
			fmt.Fprint(w, strings.Repeat("x", maxBody+1))
		case "/private":
			http.Error(w, "provider secret", 403)
		case "/redirect":
			http.Redirect(w, r, "/private", 302)
		default:
			w.WriteHeader(429)
		}
	}))
	defer s.Close()
	c := Client{Provider: "forgejo", Base: s.URL}
	h, err := c.History(context.Background(), since, since.Add(time.Hour))
	if err != nil || !h.Partial || len(h.Commits) != providerPage || calls.Load() != maxPages {
		t.Fatalf("%+v %v", h, err)
	}
	for path, want := range map[string]error{"/too-big": ErrLimited, "/private": ErrDenied, "/redirect": ErrProvider, "/limited": ErrRate} {
		_, _, err := c.read(context.Background(), path, nil)
		if err != want {
			t.Fatalf("%s: %v", path, err)
		}
	}
}
func TestDiffTruncationAndBinary(t *testing.T) {
	raw := "diff --git a/old b/new\nrename from old\nrename to new\n@@ -1 +1 @@\n-old\n+" + strings.Repeat("多", maxPatch) + "\ndiff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n"
	files, err := splitDiff(raw)
	if err != nil || len(files) != 2 || files[0].OldPath != "old" || files[0].Status != "renamed" || !files[0].Truncated || files[0].Additions != 1 || len(files[0].Patch) > maxPatch || !files[1].Binary {
		t.Fatal("unexpected diff metadata", err)
	}
}

func TestGitHubMissingLineStats(t *testing.T) {
	const stamp = "2026-04-07T00:00:00Z"
	sha := strings.Repeat("a", 40)
	row := fmt.Sprintf(`{"sha":%q,"commit":{"committer":{"date":%q}},"stats":{"deletions":0}}`, sha, stamp)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/commits":
			fmt.Fprint(w, "["+row+"]")
		case "/commits/" + sha:
			fmt.Fprint(w, strings.Replace(row, `"deletions":0`, `"additions":null`, 1))
		case "/pulls":
			fmt.Fprintf(w, `[{"number":1,"merged_at":%q}]`, stamp)
		case "/pulls/1":
			fmt.Fprint(w, `{"additions":4}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	since, _ := time.Parse(time.RFC3339, stamp)
	h, err := (Client{Provider: "github", Base: s.URL}).History(context.Background(), since, since.Add(time.Hour))
	if err != nil || !h.Partial || len(h.Commits) != 1 || len(h.Merges) != 1 {
		t.Fatalf("history %+v, err=%v", h, err)
	}
	checkLineStats(t, h.Commits[0].Additions, h.Commits[0].Deletions, "[null,0]")
	checkLineStats(t, h.Merges[0].Additions, h.Merges[0].Deletions, "[4,null]")
}

func TestForgeMergeFileLimitKeepsOtherMergeStats(t *testing.T) {
	const stamp = "2026-04-07T00:00:00Z"
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/commits":
			fmt.Fprint(w, "[]")
		case "/pulls":
			fmt.Fprintf(w, `[{"number":1,"merged":true,"merged_at":%q},{"number":2,"merged":true,"merged_at":%q}]`, stamp, stamp)
		case "/pulls/1.diff":
			fmt.Fprint(w, strings.Repeat("diff --git a/f b/f\n", 10001))
		case "/pulls/2.diff":
			fmt.Fprint(w, "")
		default:
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	since, _ := time.Parse(time.RFC3339, stamp)
	h, err := (Client{Provider: "forgejo", Base: s.URL}).History(context.Background(), since, since.Add(time.Hour))
	if err != nil || !h.Partial || len(h.Merges) != 2 {
		t.Fatalf("history %+v, err=%v", h, err)
	}
	checkLineStats(t, h.Merges[0].Additions, h.Merges[0].Deletions, "[null,null]")
	checkLineStats(t, h.Merges[1].Additions, h.Merges[1].Deletions, "[0,0]")
}

func TestEmptyRepositoryHistory(t *testing.T) {
	for _, provider := range []string{"gitea", "forgejo", "github"} {
		t.Run(provider, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/commits" {
					t.Errorf("unexpected path %s", r.URL.Path)
				}
				w.WriteHeader(409)
				fmt.Fprint(w, `{"message":"Git Repository is empty."}`)
			}))
			defer s.Close()
			c := Client{Provider: provider, Base: s.URL}
			h, err := c.History(context.Background(), time.Now().Add(-time.Hour), time.Now())
			if err != nil || h.Partial || len(h.Merges) != 0 || len(h.Commits) != 0 {
				t.Fatalf("history %+v %v", h, err)
			}
		})
	}
}
