package daemon

import (
	"net/http"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestDirectoryCheckout(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("git http-backend fixture uses CGI")
	}
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	root := t.TempDir()
	git := func(args ...string) string {
		t.Helper()
		out, err := exec.Command("git", args...).CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %s", args, out)
		}
		return strings.TrimSpace(string(out))
	}
	backend := filepath.Join(git("--exec-path"), "git-http-backend")
	if _, err := os.Stat(backend); err != nil {
		t.Skip("git-http-backend unavailable")
	}
	remote := filepath.Join(root, "group", "api.git")
	git("init", "-b", "dev", remote)
	commit := func() {
		git("-C", remote, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-m", "sample")
	}
	commit()
	handler := http.StripPrefix("/api/daemon/runtimes/rt/checkout/req", &cgi.Handler{Path: backend, Env: []string{"GIT_PROJECT_ROOT=" + root, "GIT_HTTP_EXPORT_ALL=1"}})
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture" || !strings.HasPrefix(r.URL.Path, "/api/daemon/runtimes/rt/checkout/req/group/api.git/") {
			t.Error("unexpected git request")
			http.NotFound(w, r)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer proxy.Close()
	c := NewClient(proxy.URL)
	c.SetToken("fixture")
	job := &directoryCheckout{Repository: "group/api", Remote: "https://git.example.test/group/api.git", Branch: "dev"}
	dir := t.TempDir()
	req := DirectoryListingRequest{ID: "req", Path: dir, Checkout: job}
	run := func(want string) {
		t.Helper()
		result := c.checkoutDirectory(t.Context(), "rt", req)
		if result.Listing == nil || result.Listing.Detail != want {
			t.Fatalf("want %s, got %+v %s", want, result.Listing, result.Error)
		}
	}
	run("cloned")
	dest := filepath.Join(dir, "group", "api")
	if origin := git("-C", dest, "config", "--get", "remote.origin.url"); origin != job.Remote {
		t.Fatalf("stored transient origin %s", origin)
	}
	run("already up to date")
	commit()
	run("updated")
	if err := os.WriteFile(filepath.Join(dest, "draft"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	run("local changes preserved")
	req.Path = "."
	if result := c.checkoutDirectory(t.Context(), "rt", req); result.Error == "" {
		t.Fatal("relative path accepted")
	}
}
