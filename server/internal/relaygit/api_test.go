package relaygit

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestPersonalProjectsVerifyLoginAndRevoke(t *testing.T) {
	for _, login := range []string{"Alice", "other"} {
		t.Run(login, func(t *testing.T) {
			var projects, revoked bool
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/oauth/token":
					if r.Method != "POST" || r.FormValue("username") != "alice" || r.FormValue("password") != "fixture" {
						t.Error("invalid token exchange")
					}
					io.WriteString(w, `{"access_token":"temporary"}`)
				case "/api/v4/user":
					if r.Header.Get("Authorization") != "Bearer temporary" {
						t.Error("unexpected user credential")
					}
					io.WriteString(w, `{"username":"`+login+`"}`)
				case "/api/v4/projects":
					projects = true
					if r.URL.Query().Get("search") != "x&y" || r.URL.Query().Get("membership") != "true" {
						t.Error("unexpected projects filter")
					}
					io.WriteString(w, `[]`)
				case "/oauth/revoke":
					revoked = r.Method == "POST" && r.FormValue("token") == "temporary"
				default:
					t.Error("unexpected endpoint")
					w.WriteHeader(404)
				}
			}))
			defer server.Close()
			instance, _ := url.Parse(server.URL)
			res, err := Perform(context.Background(), server.Client(), instance, Request{Operation: "list_projects", Mode: "personal", Username: "alice", Secret: "fixture", Query: "x&y"}, nil)
			if res != nil {
				res.Body.Close()
			}
			if (err == nil) != (login == "Alice") || projects != (login == "Alice") || !revoked {
				t.Fatalf("error=%v projects=%v revoked=%v", err, projects, revoked)
			}
		})
	}
}
