package repocache

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"
)

func TestGitHTTPAuthUsesCodeHostHeader(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	clearGitConfigEnv(t)
	var got string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Get("Authorization")
		http.Error(w, "unauthorized", http.StatusUnauthorized)
	}))
	defer srv.Close()

	ctx := withGitHTTPAuth(context.Background(), srv.URL+"/Vertex-Harness/ps-vertex-solution.git", "token test-token")
	out, err := runGitCombinedOutputContext(ctx, "ls-remote", srv.URL+"/Vertex-Harness/ps-vertex-solution.git")
	if err == nil {
		t.Fatal("expected git to reject the test server")
	}
	if got != "token test-token" {
		t.Fatalf("authorization = %q, git output: %s", got, out)
	}
	if strings.Contains(err.Error(), "test-token") {
		t.Fatalf("git error includes the credential: %s", err)
	}
}

func TestGitEnvWithoutAuthMatchesGitEnv(t *testing.T) {
	clearGitConfigEnv(t)
	plain := strings.Join(gitEnv(), "\n")
	with := strings.Join(gitEnvWithAuth(context.Background()), "\n")
	if plain != with {
		t.Fatal("missing auth changed the git environment")
	}
}

func TestScrubGitSecretsHidesAuthorization(t *testing.T) {
	got := scrubGitSecrets("fatal: Authorization: token super-secret denied")
	if strings.Contains(got, "super-secret") || !strings.Contains(got, "Authorization: [redacted]") {
		t.Fatalf("scrub = %q", got)
	}
}
