package main

import "testing"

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
