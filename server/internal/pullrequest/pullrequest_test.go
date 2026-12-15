package pullrequest

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestGitLabMergeRequests(t *testing.T) {
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.EscapedPath()+"?"+r.URL.RawQuery)
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(401)
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.EscapedPath() == "/gl/api/v4/projects/grp%2Fsub%2Frepo/merge_requests":
			_, _ = w.Write([]byte(`[{"iid":3,"title":"t","state":"opened","source_branch":"f","target_branch":"main","web_url":"u","detailed_merge_status":"mergeable","author":{"username":"a"}}]`))
		case r.Method == http.MethodPut && r.URL.EscapedPath() == "/gl/api/v4/projects/grp%2Fsub%2Frepo/merge_requests/3/merge":
			var in map[string]any
			_ = json.NewDecoder(r.Body).Decode(&in)
			if in["squash"] != true {
				t.Errorf("squash not forwarded: %v", in)
			}
			_, _ = w.Write([]byte(`{"iid":3,"state":"merged","merge_commit_sha":"abc"}`))
		case r.Method == http.MethodPost:
			w.WriteHeader(409)
			_, _ = w.Write([]byte(`{"message":["Another open merge request already exists"]}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	instance, _ := url.Parse(srv.URL + "/gl")
	ctx := context.Background()

	out, err := GitLab(ctx, srv.Client(), instance, "tok", "grp/sub/repo", Request{Action: "list"})
	if err != nil {
		t.Fatalf("list: %v (%v)", err, seen)
	}
	pulls := out.([]Pull)
	if len(pulls) != 1 || pulls[0].Number != 3 || pulls[0].State != "open" || pulls[0].Mergeable == nil || !*pulls[0].Mergeable {
		t.Fatalf("list result %+v", pulls)
	}
	out, err = GitLab(ctx, srv.Client(), instance, "tok", "grp/sub/repo", Request{Action: "merge", Number: 3, Method: "squash"})
	if err != nil || out.(Pull).MergeCommitSHA != "abc" || out.(Pull).State != "merged" {
		t.Fatalf("merge %+v %v", out, err)
	}
	_, err = GitLab(ctx, srv.Client(), instance, "tok", "grp/sub/repo", Request{Action: "create", Head: "f", Base: "main", Title: "x"})
	var upstream *UpstreamError
	if !errors.As(err, &upstream) || upstream.Status != 409 || upstream.Message == "" {
		t.Fatalf("create conflict err %v", err)
	}
}

func TestGiteaPulls(t *testing.T) {
	merged := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "token tok" {
			w.WriteHeader(401)
			return
		}
		switch r.Method + " " + r.URL.Path {
		case "POST /api/v1/repos/o/r/pulls":
			var in map[string]any
			_ = json.NewDecoder(r.Body).Decode(&in)
			if in["head"] != "f" || in["base"] != "main" {
				t.Errorf("create body %v", in)
			}
			_, _ = w.Write([]byte(`{"number":7,"title":"x","state":"open","mergeable":true,"head":{"ref":"f"},"base":{"ref":"main"}}`))
		case "POST /api/v1/repos/o/r/pulls/7/merge":
			var in map[string]any
			_ = json.NewDecoder(r.Body).Decode(&in)
			if in["Do"] != "merge" || in["delete_branch_after_merge"] != true {
				t.Errorf("merge body %v", in)
			}
			merged = true
		case "GET /api/v1/repos/o/r/pulls/7":
			_, _ = w.Write([]byte(`{"number":7,"state":"closed","merged":` + map[bool]string{true: "true", false: "false"}[merged] + `,"merge_commit_sha":"def"}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	instance, _ := url.Parse(srv.URL)
	ctx := context.Background()
	out, err := Gitea(ctx, srv.Client(), instance, "tok", "o/r", Request{Action: "create", Head: "f", Base: "main", Title: "x"})
	if err != nil || out.(Pull).Number != 7 {
		t.Fatalf("create %+v %v", out, err)
	}
	out, err = Gitea(ctx, srv.Client(), instance, "tok", "o/r", Request{Action: "merge", Number: 7, DeleteBranch: true})
	if err != nil || out.(Pull).State != "merged" || out.(Pull).MergeCommitSHA != "def" {
		t.Fatalf("merge %+v %v", out, err)
	}
	if _, err := Gitea(ctx, srv.Client(), instance, "tok", "o/r/x", Request{Action: "list"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nested repo accepted: %v", err)
	}
}

func TestValidate(t *testing.T) {
	for _, r := range []Request{
		{Action: "delete"},
		{Action: "create", Head: "-x", Base: "main", Title: "t"},
		{Action: "create", Head: "a..b", Base: "main", Title: "t"},
		{Action: "create", Head: "f", Base: "main"},
		{Action: "merge"},
		{Action: "merge", Number: 1, Method: "ff"},
		{Action: "list", State: "draft"},
	} {
		if r.Validate() == nil {
			t.Errorf("accepted %+v", r)
		}
	}
}
