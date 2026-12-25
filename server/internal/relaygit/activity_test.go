package relaygit

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestRepositoryActivityScope(t *testing.T) {
	sha := strings.Repeat("ab", 20)
	page := "?page=4&per_page=25"
	history := "/repository/commits" + page + "&since=2024-01-01T00%3A00%3A00Z&until=2025-01-01T00%3A00%3A00Z&stat=true&with_stats=true"
	merges := "/merge_requests" + page + "&state=merged&scope=all&sort=desc&order_by=updated_at&updated_after=2024-01-01T08%3A00%3A00.123456789%2B08%3A00"
	// The pipeline board's open-pull section: GitLab scopes it with state=opened
	// and orders by creation, so it carries no updated_after bound.
	opened := "/merge_requests" + page + "&state=opened&scope=all&sort=desc&order_by=created_at"
	commit := "/repository/commits/" + sha
	for _, path := range []string{history, merges, opened, commit + "?stat=true", "/repository/commits/" + strings.Repeat("0", 64) + "?stat=true", commit + "/diff" + page, commit + "/merge_requests?page=1&per_page=25", "/merge_requests/2/diffs" + page, "/merge_requests/42/commits" + page} {
		if !ValidRepositoryActivity("group/sub/group_2.repo", path) {
			t.Errorf("rejected %s", path)
		}
	}
	for _, path := range []string{
		"", "//example.com" + history, "https://example.com" + history, "/../" + history,
		strings.Replace(commit, "/commits/", "/%63ommits/", 1) + "?stat=true",
		history + "#fragment", history + "&sudo=1", history + "&page=1",
		strings.Replace(history, "page=4", "page=0", 1),
		strings.Replace(history, "page=4", "page=5", 1),
		strings.Replace(history, "per_page=25", "per_page=100", 1),
		strings.Replace(history, "&with_stats=true", "", 1),
		strings.Replace(history, "&stat=true", "&stat=false", 1),
		strings.Replace(history, "until=2025-01-01", "until=2025-01-02", 1),
		strings.Replace(history, "since=2024-01-01", "since=2025-01-01", 1),
		strings.Replace(merges, "state=merged", "state=all", 1),
		strings.Replace(merges, "scope=all", "scope=created_by_me", 1),
		strings.Replace(merges, "updated_after=2024", "updated_after=bad", 1),
		strings.Replace(opened, "state=opened", "state=closed", 1),
		strings.Replace(opened, "state=opened", "merged", 1),
		strings.Replace(opened, "order_by=created_at", "order_by=updated_at", 1),
		strings.Replace(opened, "&order_by=created_at", "", 1),
		strings.Replace(opened, "scope=all", "scope=created_by_me", 1),
		commit + "?stat=%xx", commit + "?stat=true;sudo=1", commit + "/diff" + page + "&path=secret", commit + "/merge_requests" + page,
		strings.Replace(commit, sha, "main", 1) + "?stat=true",
		strings.Replace(commit, sha, strings.ToUpper(sha), 1) + "?stat=true",
		"/merge_requests/0/diffs" + page, "/merge_requests/01/diffs" + page,
		"/merge_requests/999999999999999999999/diffs" + page, "/merge_requests/1/changes" + page,
	} {
		if ValidRepositoryActivity("group/repo", path) {
			t.Errorf("accepted %s", path)
		}
	}
	for _, repo := range []string{"", "root", "/group/project", "group/../project", "group/%2fproject", "group//project", "group/" + strings.Repeat("a", 4096)} {
		if ValidRepositoryActivity(repo, history) {
			t.Errorf("accepted invalid project %q", repo)
		}
	}
}

func TestRepositoryActivityUpstream(t *testing.T) {
	const activity = "/merge_requests/23/diffs?page=3&per_page=25"
	for _, mode := range []string{"fixed", "personal"} {
		t.Run(mode, func(t *testing.T) {
			var steps []string
			upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				steps = append(steps, r.URL.EscapedPath())
				switch r.URL.Path {
				case "/gitlab/oauth/token":
					if r.Method != "POST" || r.FormValue("scope") != "api" || r.FormValue("username") != "alice" || r.FormValue("grant_type") != "password" || r.FormValue("password") != "fixture" {
						t.Error("incorrect personal token request")
					}
					io.WriteString(w, `{"access_token":"temporary"}`)
				case "/gitlab/api/v4/user":
					if r.Header.Get("Authorization") != "Bearer temporary" {
						t.Error("incorrect identity verification")
					}
					io.WriteString(w, `{"username":"Alice"}`)
				case "/gitlab/oauth/revoke":
					if r.Method != "POST" || r.FormValue("token") != "temporary" {
						t.Error("incorrect revocation")
					}
				case "/gitlab/api/v4/projects/group/sub/repo/merge_requests/23/diffs":
					want := "Bearer fixture"
					if mode == "personal" {
						want = "Bearer temporary"
					}
					if r.Method != "GET" || r.Header.Get("Authorization") != want || r.URL.RawQuery != "page=3&per_page=25" || r.ContentLength != 0 {
						t.Error("incorrect activity request")
					}
					w.Header().Set("Link", `<https://gitlab.example/next>; rel="next"`)
					w.Header().Set("Set-Cookie", "sensitive=fixture")
					io.WriteString(w, `[{"diff":"example"}]`)
				default:
					t.Errorf("unexpected path %s", r.URL.Path)
					w.WriteHeader(404)
				}
			}))
			defer upstream.Close()
			instance, _ := url.Parse(upstream.URL + "/gitlab")
			res, err := Perform(t.Context(), upstream.Client(), instance, Request{Operation: RepositoryActivity, Repository: "group/sub/repo", ActivityPath: activity, Mode: mode, Username: "alice", Secret: "fixture"}, nil)
			if err != nil {
				t.Fatal(err)
			}
			b, err := io.ReadAll(res.Body)
			res.Body.Close()
			if err != nil || string(b) != `[{"diff":"example"}]` || res.Header.Get("X-Next-Page") != "4" || res.Header.Get("Link") != "" || res.Header.Get("Set-Cookie") != "" {
				t.Error("unexpected body or pagination metadata")
			}
			expected := "/gitlab/api/v4/projects/group%2Fsub%2Frepo/merge_requests/23/diffs"
			if mode == "personal" {
				expected = "/gitlab/oauth/token,/gitlab/api/v4/user," + expected
			}
			if strings.Join(steps, ",") != expected {
				t.Errorf("calls %q", steps)
			}
		})
	}
}

func TestRepositoryActivityRejectsBeforeLogin(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("invalid request reached GitLab") }))
	defer upstream.Close()
	instance, _ := url.Parse(upstream.URL)
	for _, change := range []func(*Request){
		func(r *Request) { r.Repository = "group/../other" },
		func(r *Request) { r.ActivityPath = "/projects" },
		func(r *Request) { r.ContentLength = -1 },
		func(r *Request) { r.Query = "alternate" },
		func(r *Request) { r.VersionTwo = true },
		func(r *Request) { r.Operation = ListProjects },
	} {
		r := Request{Operation: RepositoryActivity, Repository: "group/repo", ActivityPath: "/merge_requests/1/commits?page=1&per_page=25", Mode: "personal", Username: "member", Secret: "fixture"}
		change(&r)
		if _, err := Perform(t.Context(), upstream.Client(), instance, r, nil); err == nil {
			t.Error("invalid request accepted")
		}
	}
}

func TestRepositoryActivityDeadline(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.Copy(io.Discard, r.Body); <-r.Context().Done() }))
	defer upstream.Close()
	instance, _ := url.Parse(upstream.URL)
	client := upstream.Client()
	client.Timeout = 100 * time.Millisecond
	for _, mode := range []string{"fixed", "personal"} {
		_, err := Perform(t.Context(), client, instance, Request{Operation: RepositoryActivity, Repository: "team/repo", ActivityPath: "/merge_requests/1/commits?page=1&per_page=25", Mode: mode, Username: "member", Secret: "fixture"}, nil)
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("%s returned %v", mode, err)
		}
	}
}

func TestRepositoryActivityUpstreamErrors(t *testing.T) {
	for _, tc := range []struct {
		name      string
		status    int
		remaining string
		want      int
	}{{"denied", 403, "", 403}, {"missing", 404, "", 404}, {"rate", 403, "0", 429}, {"throttled", 429, "", 429}, {"oversize", 200, "", 413}, {"redirect", 302, "", 302}} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/other" {
					t.Error("redirect followed")
				}
				w.Header().Set("X-RateLimit-Remaining", tc.remaining)
				w.Header().Set("Location", "/other")
				w.WriteHeader(tc.status)
				if tc.name == "oversize" {
					io.WriteString(w, strings.Repeat("x", (4<<20)+1))
				} else {
					io.WriteString(w, "private upstream details")
				}
			}))
			defer upstream.Close()
			instance, _ := url.Parse(upstream.URL)
			res, err := Perform(context.Background(), upstream.Client(), instance, Request{Operation: RepositoryActivity, Repository: "team/repo", ActivityPath: "/merge_requests/23/commits?page=1&per_page=25", Mode: "fixed", Secret: "fixture"}, nil)
			var status *UpstreamError
			if res != nil || !errors.As(err, &status) || status.Status != tc.want || strings.Contains(err.Error(), "private") {
				t.Fatalf("res=%v err=%v", res, err)
			}
		})
	}
}
