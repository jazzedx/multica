package main

import (
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/cli"
)

func TestRepoAPIErrorShowsServerReason(t *testing.T) {
	refused := &cli.HTTPError{StatusCode: 403, Body: `{"error":"this code host signs in with the requester's own Poisson domain account"}`}
	if got := cli.FormatError(repoAPIError(refused), false); !strings.Contains(got, "own Poisson domain account") {
		t.Fatalf("403 message = %q", got)
	}
	signIn := &cli.HTTPError{StatusCode: 401, Body: `{"error":"invalid token"}`}
	if got := cli.FormatError(repoAPIError(signIn), false); strings.Contains(got, "invalid token") {
		t.Fatalf("401 should keep the sign-in guidance, got %q", got)
	}
}

func TestNextPagePath(t *testing.T) {
	cases := []struct {
		path    string
		headers map[string]string
		want    string
	}{
		{"projects?membership=true&per_page=100", map[string]string{"link": `<https://gl.example/api/v4/projects?membership=true&page=2&per_page=100>; rel="next", <https://gl.example/api/v4/projects?page=5>; rel="last"`}, "projects?membership=true&page=2&per_page=100"},
		{"user/repos?limit=50", map[string]string{"link": `<http://gitea.example/api/v1/user/repos?limit=50&page=3>; rel="next"`}, "user/repos?limit=50&page=3"},
		{"projects?simple=true", map[string]string{"x-next-page": "4"}, "projects?page=4&simple=true"},
		{"projects", map[string]string{"x-next-page": ""}, ""},
		{"projects", map[string]string{"link": `<https://gl.example/api/v4/projects?page=1>; rel="prev"`}, ""},
	}
	for _, c := range cases {
		if got := nextPagePath(c.path, c.headers); got != c.want {
			t.Errorf("nextPagePath(%q) = %q, want %q", c.path, got, c.want)
		}
	}
}
