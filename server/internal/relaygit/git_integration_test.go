package relaygit

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/cgi"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

type gitTestGrant struct {
	login, scope            string
	verified, used, revoked bool
}

func (s *gitTestUpstream) invalidate(login string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, g := range s.grants {
		if g.login == login {
			g.revoked = true
		}
	}
}

// The upstream resolves the Git principal from a PAT or a freshly issued OAuth token.
// Its repository policy is independent of the identity selected by the relay.
type gitTestUpstream struct {
	mu          sync.Mutex
	mode        string
	credentials map[string]string
	grants      map[string]*gitTestGrant
	seenGit     map[string]int
	deniedPush  map[string]int
	seenReaders map[string]bool
	bothReaders chan struct{}
	revokes     int
}

func (s *gitTestUpstream) oauth(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch r.URL.Path {
	case "/oauth/token":
		user, scope := r.PostFormValue("username"), r.PostFormValue("scope")
		secret, ok := s.credentials[user]
		if r.Method != "POST" || r.PostFormValue("grant_type") != "password" || !ok || r.PostFormValue("password") != secret {
			w.WriteHeader(401)
			return
		}
		if scope != personalScope {
			w.WriteHeader(400)
			return
		}
		token := rand.Text()
		s.grants[token] = &gitTestGrant{login: user, scope: scope}
		json.NewEncoder(w).Encode(map[string]string{"access_token": token})
	case "/api/v4/user":
		auth := r.Header.Get("Authorization")
		token, ok := strings.CutPrefix(auth, "Bearer ")
		g := s.grants[token]
		if r.Method != "GET" || !ok || g == nil || g.revoked {
			w.WriteHeader(401)
			return
		}
		g.verified = true
		json.NewEncoder(w).Encode(map[string]string{"username": g.login})
	case "/oauth/revoke":
		s.revokes++
		w.WriteHeader(200)
	}
}

func (s *gitTestUpstream) authorizeGit(token string, push bool) (string, int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var login string
	if g := s.grants[token]; g != nil {
		if g.revoked || !g.verified {
			return "", 401
		}
		if g.scope != personalScope {
			return "", 403
		}
		g.used = true
		login = g.login
	} else if s.mode == "fixed" {
		for user, secret := range s.credentials {
			if secret == token {
				login = user
				break
			}
		}
	}
	if login == "" {
		return "", 401
	}
	s.seenGit[login]++
	if push && login != "writer" {
		s.deniedPush[login]++
		return "", 403
	}
	return login, 200
}

// Hold both clone advertisements until two distinct upstream logins overlap.
func (s *gitTestUpstream) waitForClones(ctx context.Context, login string) bool {
	s.mu.Lock()
	s.seenReaders[login] = true
	if len(s.seenReaders) == 2 {
		select {
		case <-s.bothReaders:
		default:
			close(s.bothReaders)
		}
	}
	s.mu.Unlock()
	select {
	case <-s.bothReaders:
		return true
	case <-ctx.Done():
		return false
	case <-time.After(6 * time.Second):
		return false
	}
}

func TestSmartHTTPWithGitClient(t *testing.T) {
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git executable unavailable")
	}
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_COUNT", "0")
	t.Setenv("GIT_TERMINAL_PROMPT", "0")
	for _, mode := range []string{"fixed", "personal"} {
		t.Run(mode, func(t *testing.T) { testSmartHTTPMode(t, git, mode) })
	}
}

func testSmartHTTPMode(t *testing.T, git, mode string) {
	cmd := func(args ...string) ([]byte, error) {
		return exec.CommandContext(t.Context(), git, args...).CombinedOutput()
	}
	run := func(args ...string) string {
		t.Helper()
		out, err := cmd(args...)
		if err != nil {
			t.Fatalf("git command: %v: %s", err, out)
		}
		return strings.TrimSpace(string(out))
	}
	backend := filepath.Join(run("--exec-path"), "git-http-backend")
	if _, err := os.Stat(backend); err != nil {
		t.Skip("git-http-backend unavailable")
	}
	root := t.TempDir()
	repo := filepath.Join(root, "team", "project.git")
	run("init", "--bare", "--template=", "--initial-branch=main", repo)
	upstream := &gitTestUpstream{
		mode: mode, credentials: map[string]string{"writer": rand.Text(), "reader": rand.Text()},
		grants: make(map[string]*gitTestGrant), seenGit: make(map[string]int), deniedPush: make(map[string]int),
		seenReaders: make(map[string]bool), bothReaders: make(chan struct{}),
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v4/user", "/oauth/token", "/oauth/revoke":
			upstream.oauth(w, r)
			return
		}
		user, token, ok := r.BasicAuth()
		if !ok || user != "oauth2" {
			w.WriteHeader(401)
			return
		}
		push := r.URL.Query().Get("service") == "git-receive-pack" || strings.HasSuffix(r.URL.Path, "/git-receive-pack")
		login, status := upstream.authorizeGit(token, push)
		if status != 200 {
			w.WriteHeader(status)
			return
		}
		if r.URL.Query().Get("service") == "git-upload-pack" && !upstream.waitForClones(r.Context(), login) {
			w.WriteHeader(503)
			return
		}
		h := cgi.Handler{Path: backend, Env: []string{"GIT_PROJECT_ROOT=" + root, "GIT_HTTP_EXPORT_ALL=1", "REMOTE_USER=" + login}}
		h.ServeHTTP(w, r)
	}))
	defer server.Close()
	instance, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	var bindingsMu sync.RWMutex
	var deniedStatus atomic.Int32
	bindings := map[string]string{"writer": upstream.credentials["writer"], "reader": upstream.credentials["reader"]}
	// The server's per-member token cache.
	tokens := map[string]string{}
	station := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// This synthetic member header selects a local binding only on the loopback fixture.
		member := r.Header.Get("X-Fixture-Member")
		bindingsMu.RLock()
		secret, ok := bindings[member]
		token := tokens[member]
		bindingsMu.RUnlock()
		if !ok {
			w.WriteHeader(403)
			return
		}
		in := Request{Mode: mode, Repository: "team/project", Secret: secret, ContentLength: r.ContentLength}
		if mode == "personal" {
			in.Username, in.Token = member, token
		}
		var body io.Reader
		switch r.URL.Path {
		case "/repo/info/refs":
			if r.URL.Query().Get("service") == "git-receive-pack" {
				in.Operation = DiscoverPush
			} else {
				in.Operation = DiscoverFetch
			}
		case "/repo/git-upload-pack":
			in.Operation, body = Fetch, r.Body
		case "/repo/git-receive-pack":
			in.Operation, body = Push, r.Body
		default:
			http.NotFound(w, r)
			return
		}
		res, err := Perform(r.Context(), server.Client(), instance, in, body)
		if err != nil {
			var ue *UpstreamError
			if errors.As(err, &ue) {
				deniedStatus.Store(int32(ue.Status))
				w.WriteHeader(ue.Status)
			} else {
				w.WriteHeader(502)
			}
			return
		}
		defer res.Body.Close()
		if issued := res.Header.Get(relayprotocol.IssuedTokenHeader); issued != "" {
			bindingsMu.Lock()
			tokens[member] = issued
			bindingsMu.Unlock()
		}
		w.Header().Set("Content-Type", res.Header.Get("Content-Type"))
		io.Copy(w, res.Body)
	}))
	defer station.Close()
	remote := station.URL + "/repo"
	as := func(user string, args ...string) []string {
		return append([]string{"-c", "http.extraHeader=X-Fixture-Member: " + user}, args...)
	}
	work := filepath.Join(root, "work")
	run("init", "--template=", "--initial-branch=main", work)
	commit := func() {
		run("-C", work, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "fixture")
	}
	commit()
	run(as("writer", "-C", work, "push", remote, "main")...)
	type result struct {
		out []byte
		err error
	}
	results := make(chan result, 2)
	for _, member := range []string{"writer", "reader"} {
		go func() {
			out, err := cmd(as(member, "clone", remote, filepath.Join(root, member))...)
			results <- result{out, err}
		}()
	}
	for range 2 {
		r := <-results
		if r.err != nil {
			t.Errorf("concurrent clone: %v: %s", r.err, r.out)
		}
	}
	if t.Failed() {
		return
	}
	deny := func(user string, status int32, args ...string) {
		t.Helper()
		deniedStatus.Store(0)
		out, err := cmd(as(user, args...)...)
		if err == nil || deniedStatus.Load() != status {
			t.Fatalf("expected Git denial with HTTP %d, got %d: %s", status, deniedStatus.Load(), out)
		}
	}
	replacement := rand.Text()
	upstream.mu.Lock()
	upstream.credentials["writer"] = replacement
	upstream.mu.Unlock()
	// The password change also ends the writer's existing GitLab tokens.
	upstream.invalidate("writer")
	previous := run("--git-dir", repo, "rev-parse", "refs/heads/main")
	commit()
	deny("writer", 401, "-C", work, "push", remote, "main")
	if head := run("--git-dir", repo, "rev-parse", "refs/heads/main"); head != previous {
		t.Fatal("push with stale credentials changed main")
	}
	bindingsMu.Lock()
	bindings["writer"] = replacement
	// Rebinding the account drops its cached tokens.
	delete(tokens, "writer")
	bindingsMu.Unlock()
	run(as("writer", "-C", work, "push", remote, "main")...)
	clone := filepath.Join(root, "reader")
	run(as("reader", "-C", clone, "pull", "--ff-only")...)
	if run("-C", work, "rev-parse", "HEAD") != run("-C", clone, "rev-parse", "HEAD") {
		t.Fatal("pull did not fetch rotated writer's commit")
	}
	deny("reader", 403, "-C", clone, "push", remote, "HEAD:refs/heads/denied")
	if refs := run("--git-dir", repo, "for-each-ref", "--format=%(refname)", "refs/heads"); refs != "refs/heads/main" {
		t.Fatalf("unexpected bare refs: %s", refs)
	}
	station.Close()
	// All station handlers and their deferred response-body closes have completed.
	if upstream.seenGit["writer"] == 0 || upstream.seenGit["reader"] == 0 || upstream.deniedPush["reader"] == 0 || len(upstream.seenReaders) != 2 {
		t.Fatal("missing distinct authenticated upstream operations")
	}
	if (len(upstream.grants) > 0) != (mode == "personal") || upstream.revokes != 0 {
		t.Fatal("unexpected OAuth flow")
	}
	// One token per reader, one per writer binding: every other call reused them.
	if mode == "personal" && len(upstream.grants) != 3 {
		t.Fatalf("issued %d tokens, want 3", len(upstream.grants))
	}
	for _, g := range upstream.grants {
		if !g.verified || !g.used {
			t.Fatal("personal grant missing identity verification or Git use")
		}
	}
}
