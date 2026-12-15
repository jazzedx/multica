package relaygit

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestPersonalProjectsVerifyLoginAndIssueToken(t *testing.T) {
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
			issued := ""
			if res != nil {
				issued = res.Header.Get(relayprotocol.IssuedTokenHeader)
				res.Body.Close()
			}
			if (err == nil) != (login == "Alice") || projects != (login == "Alice") || revoked || (issued == "temporary") != (login == "Alice") {
				t.Fatalf("error=%v projects=%v revoked=%v issued=%q", err, projects, revoked, issued)
			}
		})
	}
}

func TestPersonalTokenIsReusedUntilRejected(t *testing.T) {
	for _, tc := range []struct{ name, cached, use, issued string }{
		{"reuses the cached token", "kept", "kept", ""},
		{"reissues a rejected token", "expired", "fresh", "fresh"},
		{"issues the first token", "", "fresh", "fresh"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var steps []string
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				steps = append(steps, r.URL.Path)
				switch r.URL.Path {
				case "/oauth/token":
					if r.FormValue("scope") != "api" || r.FormValue("password") != "fixture" {
						t.Errorf("unexpected grant %v", r.PostForm)
					}
					io.WriteString(w, `{"access_token":"fresh"}`)
				case "/api/v4/user":
					if r.Header.Get("Authorization") == "Bearer expired" {
						w.WriteHeader(401)
						return
					}
					io.WriteString(w, `{"username":"alice"}`)
				case "/api/v4/projects/group/app/issues/3":
					if r.Method != "PUT" || r.Header.Get("Authorization") != "Bearer "+tc.use || r.URL.EscapedPath() != "/api/v4/projects/group%2Fapp/issues/3" {
						t.Errorf("issue call %s with %q", r.Method, r.Header.Get("Authorization"))
					}
					w.Header().Set("X-Total", "1")
					io.WriteString(w, `{"iid":3}`)
				default:
					t.Errorf("unexpected endpoint %s", r.URL.Path)
					w.WriteHeader(404)
				}
			}))
			defer server.Close()
			instance, _ := url.Parse(server.URL)
			body := `{"method":"PUT","path":"projects/group%2Fapp/issues/3"}`
			res, err := Perform(context.Background(), server.Client(), instance, Request{Operation: API, Mode: "personal", Username: "alice", Secret: "fixture", Token: tc.cached, ContentLength: int64(len(body))}, strings.NewReader(body))
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			data, _ := io.ReadAll(res.Body)
			if res.StatusCode != 200 || string(data) != `{"status":200,"headers":{"x-total":"1"},"body":{"iid":3}}` || res.Header.Get(relayprotocol.IssuedTokenHeader) != tc.issued {
				t.Fatalf("status=%d issued=%q body=%s", res.StatusCode, res.Header.Get(relayprotocol.IssuedTokenHeader), data)
			}
			if tc.issued == "" && slices.Contains(steps, "/oauth/token") {
				t.Fatalf("a valid cached token was replaced: %v", steps)
			}
		})
	}
}

func TestPersonalTokenFailureOtherThanRejectionIsReported(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v4/user" {
			t.Errorf("unexpected endpoint %s", r.URL.Path)
		}
		w.WriteHeader(503)
	}))
	defer server.Close()
	instance, _ := url.Parse(server.URL)
	_, err := Perform(context.Background(), server.Client(), instance, Request{Operation: WhoAmI, Mode: "personal", Username: "alice", Secret: "fixture", Token: "kept"}, nil)
	var upstream *UpstreamError
	if !errors.As(err, &upstream) || upstream.Status != 503 {
		t.Fatalf("err = %v", err)
	}
	if _, err := Perform(context.Background(), server.Client(), instance, Request{Operation: WhoAmI, Mode: "fixed", Secret: "pat", Token: "kept"}, nil); err == nil {
		t.Fatal("fixed mode accepted a personal token")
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
