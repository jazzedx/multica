package pullrequest

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestAPIRequestValidate(t *testing.T) {
	cases := []struct {
		req  APIRequest
		want error
	}{
		{APIRequest{Method: "GET", Path: "projects?membership=true&per_page=100"}, nil},
		{APIRequest{Method: "GET", Path: "/projects/group%2Fsub%2Fapp/repository/files/src%2Fkeys.go/raw?ref=main"}, nil},
		{APIRequest{Method: "PUT", Path: "projects/1/merge_requests/3/merge", Body: json.RawMessage(`{"squash":true}`)}, nil},
		{APIRequest{Method: "GET", Path: "repos/org/keys/contents/secrets/variables.txt"}, nil},
		{APIRequest{Method: "GET", Path: "repos/org/app/branches/tokens"}, nil},
		{APIRequest{Method: "POST", Path: "user/keys", Body: json.RawMessage(`{}`)}, ErrCredentialEndpoint},
		{APIRequest{Method: "GET", Path: "projects/group%2Fapp/variables"}, ErrCredentialEndpoint},
		{APIRequest{Method: "POST", Path: "users/7/personal_access_tokens"}, ErrCredentialEndpoint},
		{APIRequest{Method: "GET", Path: "repos/org/app/actions/secrets"}, ErrCredentialEndpoint},
		{APIRequest{Method: "GET", Path: "admin/users"}, ErrCredentialEndpoint},
		{APIRequest{Method: "GET", Path: "repos/org/app/keys"}, ErrCredentialEndpoint},
		{APIRequest{Method: "GET", Path: "projects/../../admin"}, ErrInvalid},
		{APIRequest{Method: "GET", Path: "projects/%2e%2e/x"}, ErrInvalid},
		{APIRequest{Method: "GET", Path: "https://evil.example/x"}, ErrInvalid},
		{APIRequest{Method: "TRACE", Path: "projects"}, ErrInvalid},
		{APIRequest{Method: "POST", Path: "projects", Body: json.RawMessage(`{`)}, ErrInvalid},
		{APIRequest{Method: "GET", Path: ""}, ErrInvalid},
	}
	for _, c := range cases {
		if got := c.req.Validate(); !errors.Is(got, c.want) {
			t.Errorf("%s %s: Validate() = %v, want %v", c.req.Method, c.req.Path, got, c.want)
		}
	}
}

func TestAPIRequestRepository(t *testing.T) {
	if got := (APIRequest{Method: "GET", Path: "projects/group%2Fapp/merge_requests"}).Repository("gitlab"); got != "group/app" {
		t.Fatalf("gitlab repository = %q", got)
	}
	if got := (APIRequest{Method: "GET", Path: "projects/12/merge_requests"}).Repository("gitlab"); got != "" {
		t.Fatalf("numeric gitlab project must not be treated as scoped, got %q", got)
	}
	if got := (APIRequest{Method: "GET", Path: "repos/org/app/pulls"}).Repository("gitea"); got != "org/app" {
		t.Fatalf("gitea repository = %q", got)
	}
	if got := (APIRequest{Method: "GET", Path: "user/repos"}).Repository("gitea"); got != "" {
		t.Fatalf("unscoped gitea request = %q", got)
	}
}

func TestAPIForwardsPathQueryBodyAndPagination(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(401)
			return
		}
		if r.URL.EscapedPath() != "/gl/api/v4/projects/group%2Fapp/issues" || r.URL.RawQuery != "state=opened" || r.Method != "POST" {
			t.Errorf("upstream got %s %s?%s", r.Method, r.URL.EscapedPath(), r.URL.RawQuery)
		}
		body, _ := io.ReadAll(r.Body)
		if string(body) != `{"title":"x"}` {
			t.Errorf("body = %s", body)
		}
		w.Header().Set("X-Total", "42")
		w.Header().Set("X-Secret-Header", "dropped")
		w.WriteHeader(201)
		_, _ = w.Write([]byte(`{"iid":5}`))
	}))
	defer srv.Close()
	instance, _ := url.Parse(srv.URL + "/gl")
	got, err := API(context.Background(), srv.Client(), "gitlab", instance, Authorization("gitlab", "tok"), APIRequest{Method: "POST", Path: "projects/group%2Fapp/issues?state=opened", Body: json.RawMessage(`{"title":"x"}`)})
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != 201 || string(got.Body) != `{"iid":5}` || got.Headers["x-total"] != "42" || len(got.Headers) != 1 {
		t.Fatalf("result = %+v", got)
	}
}

func TestAPIWrapsNonJSONAndUsesGiteaBase(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/repos/org/app/raw/README.md" || r.Header.Get("Authorization") != "token tok" {
			t.Errorf("upstream got %s auth=%q", r.URL.Path, r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write([]byte("# hello\n"))
	}))
	defer srv.Close()
	instance, _ := url.Parse(srv.URL)
	got, err := API(context.Background(), srv.Client(), "gitea", instance, Authorization("gitea", "tok"), APIRequest{Method: "GET", Path: "repos/org/app/raw/README.md"})
	if err != nil {
		t.Fatal(err)
	}
	var text string
	if got.Status != 200 || json.Unmarshal(got.Body, &text) != nil || text != "# hello" {
		t.Fatalf("result = %+v", got)
	}
}
