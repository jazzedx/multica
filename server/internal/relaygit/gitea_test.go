package relaygit

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestGiteaProviderRequests(t *testing.T) {
	base := relayprotocol.Request{Kind: "gitlab", Provider: "gitea", Target: "https://git.example.com", Operation: "whoami", Auth: relayprotocol.Auth{Mode: "token", Username: "oauth2", Secret: "fixture"}}
	if !ValidWorkspaceRequest(base) {
		t.Fatal("rejected gitea whoami")
	}
	for name, mutate := range map[string]func(*relayprotocol.Request){
		"personal login": func(r *relayprotocol.Request) { r.Auth.Mode = "personal"; r.Auth.Username = "reader" },
		"cached token":   func(r *relayprotocol.Request) { r.Auth.Token = "cached" },
		"activity": func(r *relayprotocol.Request) {
			r.Operation = "repository_activity"
			r.Repository = "team/project"
			r.ActivityPath = "/merge_requests/1/diffs?page=1&per_page=25"
		},
		"unknown provider": func(r *relayprotocol.Request) { r.Provider = "github" },
		"named user":       func(r *relayprotocol.Request) { r.Auth.Username = "reader" },
	} {
		r := base
		mutate(&r)
		if ValidWorkspaceRequest(r) {
			t.Error(name)
		}
	}
	gitlab := base
	gitlab.Provider = ""
	if !ValidWorkspaceRequest(gitlab) {
		t.Error("rejected gitlab token mode")
	}
}

func TestGiteaAccountUsesGitLabShapes(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/user":
			io.WriteString(w, `{"id":7,"login":"alice","full_name":"Alice","email":"alice@example.test"}`)
		case "/api/v1/repos/search":
			if r.URL.Query().Get("q") != "app" {
				t.Error("unexpected search")
			}
			io.WriteString(w, `{"ok":true,"data":[{"id":3,"full_name":"team/app"}]}`)
		default:
			t.Errorf("unexpected endpoint %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	instance, _ := url.Parse(server.URL)
	call := func(input Request, out any) {
		t.Helper()
		res, err := Perform(context.Background(), server.Client(), instance, input, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if err := json.NewDecoder(res.Body).Decode(out); err != nil {
			t.Fatal(err)
		}
	}
	var user struct {
		ID       int64  `json:"id"`
		Username string `json:"username"`
	}
	call(Request{Operation: WhoAmI, Provider: "gitea", Mode: "token", Secret: "fixture"}, &user)
	if user.ID != 7 || user.Username != "alice" {
		t.Fatalf("user = %+v", user)
	}
	var projects []struct {
		ID   int64  `json:"id"`
		Path string `json:"path_with_namespace"`
	}
	call(Request{Operation: ListProjects, Provider: "forgejo", Mode: "fixed", Secret: "fixture", Query: "app"}, &projects)
	if len(projects) != 1 || projects[0].ID != 3 || projects[0].Path != "team/app" {
		t.Fatalf("projects = %+v", projects)
	}
	if _, err := Perform(context.Background(), server.Client(), instance, Request{Operation: WhoAmI, Provider: "gitea", Mode: "personal", Username: "alice", Secret: "fixture"}, nil); err == nil {
		t.Fatal("accepted gitea password login")
	}
}
