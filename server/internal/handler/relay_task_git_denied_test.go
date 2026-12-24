package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// TestTaskRelayGitRefusesWithoutCredentialChallenge guards the reason the
// endpoint answers 403 rather than 401: git answers a 401 by asking the
// machine's credential helper, which on Windows opens Git Credential Manager's
// popup for a host no password can satisfy (VTX-108).
func TestTaskRelayGitRefusesWithoutCredentialChallenge(t *testing.T) {
	t.Setenv("JWT_SECRET", strings.Repeat("k", 40))
	h := Handler{}
	for _, tc := range []struct {
		name   string
		bearer string
		auth   bool
	}{
		{name: "no credentials"},
		{name: "unrelated token", bearer: "mat_not_a_task_token", auth: true},
		{name: "expired or malformed task token", bearer: "eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjF9.invalid", auth: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "https://multica.example.test/api/relay/git/task/conn/team/repo.git/info/refs?service=git-upload-pack", nil)
			route := chi.NewRouteContext()
			route.URLParams.Add("taskID", "task")
			route.URLParams.Add("connectionId", "conn")
			route.URLParams.Add("*", "team/repo.git/info/refs")
			r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route))
			if tc.auth {
				r.Header.Set("Authorization", "Bearer "+tc.bearer)
			}
			w := httptest.NewRecorder()
			h.TaskRelayGit(w, r)
			if w.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want %d", w.Code, http.StatusForbidden)
			}
			if got := w.Header().Get("WWW-Authenticate"); got != "" {
				t.Fatalf("WWW-Authenticate = %q, want no challenge", got)
			}
			if got := w.Header().Get(relayprotocol.GitDeniedStageHeader); got != relayprotocol.GitDeniedCredential {
				t.Fatalf("denied stage = %q, want %q", got, relayprotocol.GitDeniedCredential)
			}
		})
	}
}
