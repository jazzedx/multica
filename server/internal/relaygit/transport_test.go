package relaygit

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestExchangeRoutesOnlyGitOperations(t *testing.T) {
	for _, tt := range []struct {
		op                         Operation
		method, path, query, media string
	}{
		{DiscoverFetch, "GET", "info/refs", "service=git-upload-pack", "application/x-git-upload-pack-advertisement"},
		{DiscoverPush, "GET", "info/refs", "service=git-receive-pack", "application/x-git-receive-pack-advertisement"},
		{Fetch, "POST", "git-upload-pack", "", "application/x-git-upload-pack-result"},
		{Push, "POST", "git-receive-pack", "", "application/x-git-receive-pack-result"},
	} {
		t.Run(string(tt.op), func(t *testing.T) {
			s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != tt.method || r.URL.Path != "/git/team/sub/repo.git/"+tt.path || r.URL.RawQuery != tt.query {
					t.Errorf("unexpected route %s %s", r.Method, r.URL)
				}
				if user, token, ok := r.BasicAuth(); !ok || user != "fixture" || token != "ephemeral" {
					t.Error("expected per-call credentials")
				}
				if tt.method == "POST" {
					data, _ := io.ReadAll(r.Body)
					if string(data) != "payload" {
						t.Error("missing streamed body")
					}
				}
				w.Header().Set("Content-Type", tt.media)
				_, _ = io.WriteString(w, "result")
			}))
			defer s.Close()
			base, _ := url.Parse(s.URL + "/git")
			var body io.Reader
			if tt.method == "POST" {
				body = strings.NewReader("payload")
			}
			res, err := Exchange(context.Background(), s.Client(), base, "team/sub/repo", tt.op, "fixture", "ephemeral", true, body, -1)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			data, err := io.ReadAll(res.Body)
			if err != nil || string(data) != "result" {
				t.Fatal("unexpected response")
			}
		})
	}
}

func TestExchangeRejectsInvalidRepositoryAndRedirect(t *testing.T) {
	calls := 0
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Location", "/elsewhere")
		w.WriteHeader(http.StatusTemporaryRedirect)
	}))
	defer s.Close()
	base, _ := url.Parse(s.URL)
	for _, name := range []string{"", "repo", "/group/repo", "group//repo", "group/../repo", "group/%2Fother", "group/repo?override", `group\repo`, "group/repo#fragment"} {
		if _, err := Exchange(t.Context(), s.Client(), base, name, DiscoverFetch, "fixture", "ephemeral", false, nil, 0); err == nil {
			t.Errorf("accepted %q", name)
		}
	}
	if calls != 0 {
		t.Fatal("invalid input reached upstream")
	}
	if _, err := Exchange(t.Context(), s.Client(), base, "group/repo", DiscoverFetch, "fixture", "ephemeral", false, nil, 0); err == nil {
		t.Error("accepted redirect")
	}
	if calls != 1 {
		t.Errorf("requests = %d", calls)
	}
}
