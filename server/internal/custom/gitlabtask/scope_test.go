package gitlabtask

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestProjectScope(t *testing.T) {
	has := func(p string) bool { return p == "team/sub/app" || p == "alice/app" }
	get := func(p string) ([]byte, bool) {
		switch p {
		case "projects/7":
			return []byte(`{"id":7,"path_with_namespace":"team/sub/app"}`), true
		case "projects/8":
			return []byte(`{"id":8,"path_with_namespace":"alice/app"}`), true
		case "projects/9":
			return []byte(`{"id":9,"path_with_namespace":"other/app"}`), true
		case "projects/10":
			return []byte(`{"id":7,"path_with_namespace":"team/sub/app"}`), true
		case "projects?per_page=100&search=app&simple=true":
			return []byte(`[{"id":9,"path_with_namespace":"other/app"},{"id":7,"path_with_namespace":"team/sub/app"}]`), true
		}
		return nil, false
	}
	for _, tc := range []struct{ method, path, body, want string }{
		{"GET", "projects/7", "", "projects/7"},
		{"GET", "projects/7/merge_requests/1", "", "projects/7/merge_requests/1"},
		{"GET", "projects/team%2Fsub%2Fapp/merge_requests?source_branch=a%2Fb", "", "projects/7/merge_requests?source_branch=a%2Fb"},
		{"GET", "projects/team%2Fsub%2Fapp", "", "projects/7"},
		{"GET", "projects/9", "", ""},
		{"GET", "projects/10", "", ""},
		{"GET", "projects?search=app", "", ""},
		{"POST", "projects/8/merge_requests", `{"target_project_id":7,"title":"Test"}`, "projects/8/merge_requests"},
		{"POST", "projects/8/merge_requests?target_project_id=7", "", "projects/8/merge_requests?target_project_id=7"},
		{"POST", "projects/8/merge_requests", `{"target_project_id":9}`, ""},
		{"POST", "projects/8/merge_requests", `{"target_project_id":9,"target_project_id":7}`, ""},
		{"POST", "projects/8/merge_requests?target_project_id=9", `{"target_project_id":7}`, ""},
		{"POST", "projects/8/merge_requests?target_project_id[]=7", "", ""},
		{"POST", "projects/8/merge_requests", `{"target_project_id":null}`, ""},
		{"POST", "projects/alice%2Fapp/merge_requests", `{"target_project_id":"9"}`, ""},
		{"POST", "projects/9/merge_requests", `{"target_project_id":7}`, ""},
		{"DELETE", "projects/7", "", ""},
	} {
		path, _, _ := strings.Cut(tc.path, "?")
		parts := strings.Split(path, "/")
		for i, v := range parts {
			parts[i], _ = url.PathUnescape(v)
		}
		got, scope, ok := Resolve(tc.method, tc.path, parts, []byte(tc.body), has, get)
		if got != tc.want || ok != (tc.want != "") {
			t.Errorf("%s %s %s: got %q %v", tc.method, tc.path, tc.body, got, ok)
		}
		if ok && tc.method == "POST" && scope.Allowed(func(s string) bool { return s == "alice/app" }) {
			t.Error("accepted removed target")
		}
	}
}

func TestPullTransport(t *testing.T) {
	calls := 0
	tr := PullTransport{ID: 7, Call: func(ctx context.Context, method, path string, body []byte) (*http.Response, error) {
		calls++
		if method != "POST" || path != "projects/7/merge_requests" || string(body) != "{}" {
			t.Errorf("unexpected call %s %s %s", method, path, body)
		}
		return &http.Response{StatusCode: 201, Body: io.NopCloser(strings.NewReader("{}"))}, nil
	}}
	for _, id := range []string{"7", "8"} {
		req, _ := http.NewRequestWithContext(t.Context(), "POST", "https://relay.invalid/api/v4/projects/"+id+"/merge_requests", strings.NewReader("{}"))
		res, err := tr.RoundTrip(req)
		if (err == nil) != (id == "7") {
			t.Fatalf("project %s: %v", id, err)
		}
		if res != nil {
			res.Body.Close()
		}
	}
	if calls != 1 {
		t.Fatalf("got %d writes", calls)
	}
}
