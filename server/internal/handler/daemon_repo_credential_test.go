package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestMatchingCodeHostUsesConnectedGiteaOnly(t *testing.T) {
	conns := []db.VcsConnection{{
		Provider:     "gitea",
		InstanceUrl:  "http://115.120.248.11:3300",
		AccountLogin: "vertex-agent",
	}}
	repo := "http://115.120.248.11:3300/Vertex-Harness/ps-vertex-solution.git"
	got, ok := matchingCodeHost(conns, repo)
	if !ok || got.AccountLogin != "vertex-agent" {
		t.Fatalf("gitea repo match = %+v ok=%v", got, ok)
	}
	if _, ok := matchingCodeHost(conns, "https://gl.poissonsoft.com/yf25006/ps-vertex-webs.git"); ok {
		t.Fatal("intranet GitLab matched the Gitea code host")
	}
	if _, ok := matchingCodeHost(conns, "git@115.120.248.11:Vertex-Harness/ps-vertex-solution.git"); ok {
		t.Fatal("ssh URL matched an http code host")
	}
}

func TestGitAuthorizationValue(t *testing.T) {
	if got := gitAuthorizationValue("gitea", "vertex-agent", "secret-token"); got != "token secret-token" {
		t.Fatalf("gitea authorization = %q", got)
	}
	basic := gitAuthorizationValue("gitlab", "yangrongfeng", "secret-token")
	if !strings.HasPrefix(basic, "Basic ") || strings.Contains(basic, "secret-token") {
		t.Fatalf("gitlab authorization = %q", basic)
	}
}

func TestDaemonRepoGitCredentialReturnsCodeHostToken(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	box := withVCSBox(t)
	seedVCSConnection(t, context.Background(), box, "gitea", "http://gitea.example.test")
	t.Cleanup(func() { cleanupVCS(context.Background(), "") })

	call := func(rawURL string) *httptest.ResponseRecorder {
		t.Helper()
		req := newDaemonTokenRequest(http.MethodPost, "/api/daemon/workspaces/"+testWorkspaceID+"/repo-credential", map[string]string{"url": rawURL}, testWorkspaceID, "test-daemon-mdt")
		req = withURLParam(req, "workspaceId", testWorkspaceID)
		w := httptest.NewRecorder()
		testHandler.DaemonRepoGitCredential(w, req)
		return w
	}

	matched := call("http://gitea.example.test/Vertex-Harness/ps-vertex-solution.git")
	if matched.Code != http.StatusOK {
		t.Fatalf("matching repo: %d %s", matched.Code, matched.Body.String())
	}
	if !strings.Contains(matched.Body.String(), `"authorization":"token tok"`) {
		t.Fatalf("credential body = %s", matched.Body.String())
	}
	if cache := matched.Header().Get("Cache-Control"); cache != "no-store" {
		t.Fatalf("cache-control = %q", cache)
	}

	other := call("https://gl.poissonsoft.com/yf25006/ps-vertex-webs.git")
	if other.Code != http.StatusNotFound {
		t.Fatalf("gitlab repo: %d %s", other.Code, other.Body.String())
	}
	if strings.Contains(other.Body.String(), "tok") {
		t.Fatalf("unmatched response leaked a credential: %s", other.Body.String())
	}
}
