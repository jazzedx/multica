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

func TestPersonalAPIUsesNarrowScopeAndRevokes(t *testing.T) {
	for _, tc := range []struct{ method, scope string }{{"GET", "read_api"}, {"PUT", "api"}} {
		t.Run(tc.method, func(t *testing.T) {
			var called, revoked bool
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/oauth/token":
					if r.FormValue("scope") != tc.scope {
						t.Errorf("scope = %q, want %q", r.FormValue("scope"), tc.scope)
					}
					io.WriteString(w, `{"access_token":"temporary"}`)
				case "/api/v4/user":
					io.WriteString(w, `{"username":"alice"}`)
				case "/api/v4/projects/group/app/issues/3":
					called = r.Method == tc.method && r.Header.Get("Authorization") == "Bearer temporary" && r.URL.EscapedPath() == "/api/v4/projects/group%2Fapp/issues/3"
					w.Header().Set("X-Total", "1")
					io.WriteString(w, `{"iid":3}`)
				case "/oauth/revoke":
					revoked = r.FormValue("token") == "temporary"
				default:
					t.Errorf("unexpected endpoint %s", r.URL.Path)
					w.WriteHeader(404)
				}
			}))
			defer server.Close()
			instance, _ := url.Parse(server.URL)
			body := `{"method":"` + tc.method + `","path":"projects/group%2Fapp/issues/3"}`
			res, err := Perform(context.Background(), server.Client(), instance, Request{Operation: API, Mode: "personal", Username: "alice", Secret: "fixture", ContentLength: int64(len(body))}, strings.NewReader(body))
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			data, _ := io.ReadAll(res.Body)
			if res.StatusCode != 200 || !called || !revoked || string(data) != `{"status":200,"headers":{"x-total":"1"},"body":{"iid":3}}` {
				t.Fatalf("status=%d called=%v revoked=%v body=%s", res.StatusCode, called, revoked, data)
			}
		})
	}
}

func TestAPIRefusesCredentialEndpointBeforeLogin(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("no request expected, got %s", r.URL.Path)
	}))
	defer server.Close()
	instance, _ := url.Parse(server.URL)
	body := `{"method":"POST","path":"user/personal_access_tokens"}`
	res, err := Perform(context.Background(), server.Client(), instance, Request{Operation: API, Mode: "personal", Username: "alice", Secret: "fixture", ContentLength: int64(len(body))}, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	if res.StatusCode != 400 || !strings.Contains(string(data), "credentials") {
		t.Fatalf("status=%d body=%s", res.StatusCode, data)
	}
}
