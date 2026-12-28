package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/multica-ai/multica/server/internal/cli"
)

func TestRepoGitLabProjectIDs(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/workspaces/ws-1/vcs/api" {
			t.Errorf("unexpected path %s", r.URL.Path)
			return
		}
		var in struct {
			Method  string `json:"method"`
			Path    string `json:"path"`
			RepoURL string `json:"repo_url"`
		}
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
			t.Errorf("decode: %v", err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch in.Path {
		case "projects/inteplm-v20%2Finteplm-configbom-v20":
			json.NewEncoder(w).Encode(map[string]any{"status": 200, "body": map[string]any{
				"id": 3497, "path_with_namespace": "inteplm-v20/inteplm-configbom-v20",
			}})
		case "projects/Vertex-Harness%2Fmultica":
			json.NewEncoder(w).Encode(map[string]any{"status": 404, "body": map[string]any{"message": "404 Project Not Found"}})
		default:
			json.NewEncoder(w).Encode(map[string]any{"status": 403, "body": map[string]any{"error": "squad Git access is limited"}})
		}
	}))
	defer srv.Close()
	client := cli.NewAPIClient(srv.URL, "ws-1", "token")
	repos := []workspaceRepo{
		{URL: "https://10.8.90.144:8443/inteplm-v20/inteplm-configbom-v20.git"},
		{URL: "https://vertex-gitea.poissonsoft.com/Vertex-Harness/multica"},
		{URL: "ssh://cardgit@172.16.0.103:8798/vertex-oppofix.git"},
		{URL: "https://10.8.90.144:8443/other/repo.git"},
	}
	ids := repoGitLabProjectIDs(t.Context(), client, "ws-1", repos)
	if ids["https://10.8.90.144:8443/inteplm-v20/inteplm-configbom-v20.git"] != 3497 {
		t.Fatalf("ids = %v", ids)
	}
	if len(ids) != 1 {
		t.Fatalf("unexpected ids: %v", ids)
	}
}

func TestGitLabRepoPathFromURL(t *testing.T) {
	if path, ok := gitLabRepoPathFromURL("https://10.8.90.144:8443/inteplm-v20/inteplm-configbom-v20.git"); !ok || path != "inteplm-v20/inteplm-configbom-v20" {
		t.Fatal(path, ok)
	}
	for _, raw := range []string{"ssh://cardgit@172.16.0.103:8798/vertex-oppofix.git", "https://user:pw@host/group/app.git", "https://host/", ""} {
		if _, ok := gitLabRepoPathFromURL(raw); ok {
			t.Errorf("accepted %q", raw)
		}
	}
}
