package repocache

import (
	"context"
	"encoding/pem"
	"github.com/google/uuid"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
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

func TestWorkspaceRelayGitSubprocess(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	clearGitConfigEnv(t)
	var redirect atomic.Bool
	var authorized, unrelated, followed atomic.Int32
	root := "/api/relay/git/" + uuid.NewString() + "/" + uuid.NewString() + "/group/project.git"
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case root + "/info/refs":
			if r.Header.Get("Authorization") == "Bearer test-relay-value" {
				authorized.Add(1)
			}
			if redirect.Load() {
				http.Redirect(w, r, "/redirected", 302)
				return
			}
		case "/other.git/info/refs":
			if r.Header.Get("Authorization") != "" {
				unrelated.Add(1)
			}
		case "/redirected":
			followed.Add(1)
		}
		http.Error(w, "denied", 403)
	}))
	defer srv.Close()
	ca := filepath.Join(t.TempDir(), "root.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_SSL_CAINFO", ca)
	repo := srv.URL + root
	ctx := withGitHTTPAuth(t.Context(), repo, "Bearer test-relay-value")
	for _, raw := range []string{repo, srv.URL + "/other.git", repo} {
		if authorized.Load() > 0 {
			redirect.Store(true)
		}
		out, err := runGitCombinedOutputContext(ctx, "ls-remote", raw)
		if err == nil || strings.Contains(err.Error()+string(out), "test-relay-value") {
			t.Fatal("unexpected command result")
		}
	}
	if authorized.Load() != 2 || unrelated.Load() != 0 || followed.Load() != 0 {
		t.Fatalf("Git header or redirect scope mismatch: authorized=%d other=%d followed=%d", authorized.Load(), unrelated.Load(), followed.Load())
	}
}
