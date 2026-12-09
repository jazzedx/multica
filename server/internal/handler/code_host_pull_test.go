package handler

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

// A fixed Gitea connection the runtime cannot reach is proxied by the API for
// Git and serves pull requests to the task's project repository only.
func TestCodeHostDirectGitAndPullRequests(t *testing.T) {
	if testPool == nil {
		t.Skip("database required")
	}
	ctx := t.Context()
	t.Setenv("JWT_SECRET", strings.Repeat("k", 40))
	gitea := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, _ := r.BasicAuth()
		switch {
		case r.URL.Path == "/team/repo.git/info/refs" && user == "bot" && pass == "fixture":
			w.Header().Set("Content-Type", "application/x-git-upload-pack-advertisement")
			io.WriteString(w, "001e# service=git-upload-pack\n0000")
		case r.URL.Path == "/api/v1/repos/team/repo/pulls" && r.Header.Get("Authorization") == "token fixture":
			io.WriteString(w, `[{"number":1,"title":"feature","state":"open","head":{"ref":"f"},"base":{"ref":"main"}}]`)
		case r.URL.Path == "/api/v1/repos/team/repo/pulls/9/merge":
			w.WriteHeader(405)
			io.WriteString(w, `{"message":"Please try again later"}`)
		default:
			w.WriteHeader(403)
		}
	}))
	t.Cleanup(gitea.Close)
	repoURL := gitea.URL + "/team/repo.git"
	ws := dbfx.Workspace(t, "Code host", "ch-"+uuid.NewString(), testutil.Cols{"repos": `[{"url":"` + repoURL + `"}]`})
	f := testutil.New(testPool, ws, dbfx.UserID)
	f.Member(t, ws, f.UserID, "owner")
	runtime := f.Runtime(t, "code host")
	agent := f.Agent(t, "code host", runtime)
	issue := f.Issue(t, "code host issue", testutil.Cols{"assignee_type": "agent", "assignee_id": agent})
	id := f.Task(t, agent, testutil.Cols{"issue_id": issue, "originator_source": "direct_human", "trigger_evidence_kind": "issue_assignment", "trigger_evidence_ref_id": issue, "runtime_id": runtime, "originator_user_id": f.UserID, "initiator_user_id": f.UserID, "accountable_user_id": f.UserID, "status": "running", "dispatched_at": testutil.Raw("now()")})
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := Handler{cfg: Config{PublicURL: "https://multica.example.test"}, DB: testPool, TxStarter: testPool, Queries: testHandler.Queries, Bus: testHandler.Bus, VCSSecretBox: box}
	secret, err := h.sealVCSSecret("fixture")
	if err != nil {
		t.Fatal(err)
	}
	conn := f.Insert(t, "vcs_connection", testutil.Cols{"id": uuid.NewString(), "workspace_id": ws, "provider": "gitea", "instance_url": gitea.URL, "account_login": "bot", "access_token_encrypted": secret, "webhook_secret_encrypted": secret, "auth_mode": "fixed"})
	f.Cleanup(t, "DELETE FROM vcs_connection WHERE id=$1", conn)

	task, err := h.Queries.GetAgentTask(ctx, parseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	run, ok := h.relayGitRun(ctx, id, false)
	if !ok {
		t.Fatal("no live task")
	}
	project, err := h.currentGitProject(ctx, run)
	if err != nil {
		t.Fatal(err)
	}
	resp := AgentTaskResponse{WorkspaceID: ws}
	if err := h.addRelayGitForClaim(ctx, task, project, &resp); err != nil {
		t.Fatal(err)
	}
	endpoint := "https://multica.example.test/api/relay/git/" + id + "/" + conn + "/team/repo.git"
	token := resp.RelayGitTokens[endpoint]
	if len(resp.Repos) != 1 || resp.Repos[0].URL != endpoint || token == "" || resp.RelayGitUpstreams[endpoint] != repoURL {
		t.Fatalf("direct repository was not proxied: %+v", resp.Repos)
	}

	r := httptest.NewRequest("GET", endpoint+"/info/refs?service=git-upload-pack", nil)
	route := chi.NewRouteContext()
	route.URLParams.Add("taskID", id)
	route.URLParams.Add("connectionId", conn)
	route.URLParams.Add("*", "team/repo.git/info/refs")
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	h.TaskRelayGit(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "service=git-upload-pack") || w.Header().Get("Content-Type") != "application/x-git-upload-pack-advertisement" {
		t.Fatalf("proxied fetch returned %d %q", w.Code, w.Body.String())
	}

	pull := func(body map[string]any) *httptest.ResponseRecorder {
		r := newRequest("POST", "/api/workspaces/"+ws+"/vcs/pull-requests", body)
		r.Header.Set("X-Workspace-ID", ws)
		route := chi.NewRouteContext()
		route.URLParams.Add("id", ws)
		r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route))
		w := httptest.NewRecorder()
		h.CodeHostPullRequest(w, r)
		return w
	}
	for _, repo := range []string{repoURL, endpoint} {
		w := pull(map[string]any{"repo_url": repo, "action": "list"})
		var pulls []struct{ Number int }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &pulls) != nil || len(pulls) != 1 || pulls[0].Number != 1 {
			t.Fatalf("list via %s returned %d %s", repo, w.Code, w.Body.String())
		}
	}
	if w := pull(map[string]any{"repo_url": repoURL, "action": "merge", "number": 9}); w.Code != 405 || !strings.Contains(w.Body.String(), "Please try again later") {
		t.Fatalf("merge failure returned %d %s", w.Code, w.Body.String())
	}
	if w := pull(map[string]any{"repo_url": "https://elsewhere.example/team/repo.git", "action": "list"}); w.Code != 404 {
		t.Fatalf("unconfigured host returned %d", w.Code)
	}
	if w := pull(map[string]any{"repo_url": repoURL, "action": "delete"}); w.Code != 400 {
		t.Fatalf("unknown action returned %d", w.Code)
	}
}
