package handler

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/pullrequest"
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
		case r.URL.Path == "/team/repo.git/git-upload-pack" && user == "bot" && pass == "fixture" && r.Header.Get("Content-Encoding") == "":
			body, _ := io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/x-git-upload-pack-result")
			w.Write(body)
		case r.URL.Path == "/api/v1/repos/team/repo/pulls" && r.Header.Get("Authorization") == "token fixture":
			io.WriteString(w, `[{"number":1,"title":"feature","state":"open","head":{"ref":"f"},"base":{"ref":"main"}}]`)
		case r.URL.Path == "/api/v1/repos/team/other/pulls" && r.Header.Get("Authorization") == "token fixture":
			io.WriteString(w, `[{"number":2,"title":"other","state":"open","head":{"ref":"o"},"base":{"ref":"main"}}]`)
		case r.URL.Path == "/api/v1/repos/team/repo/pulls/9/merge":
			w.WriteHeader(405)
			io.WriteString(w, `{"message":"Please try again later"}`)
		case r.URL.Path == "/api/v1/user/repos" && r.Header.Get("Authorization") == "token fixture":
			w.Header().Set("Link", `<`+r.Host+`/api/v1/user/repos?limit=2&page=2>; rel="next"`)
			w.Header().Set("X-Total-Count", "3")
			io.WriteString(w, `[{"full_name":"team/repo"},{"full_name":"team/other"}]`)
		case r.Method == "POST" && r.URL.Path == "/api/v1/repos/team/repo/issues" && r.Header.Get("Authorization") == "token fixture":
			body, _ := io.ReadAll(r.Body)
			w.WriteHeader(201)
			w.Write(body)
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
	run, live, ok := h.relayGitRun(ctx, id, false)
	if !ok {
		t.Fatal("no live task")
	}
	project, err := h.currentGitProject(ctx, run, live)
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
	prefetch := daemonWorkspaceReposResponse{WorkspaceID: ws, Repos: []RepoData{{URL: repoURL}, {URL: "https://github.com/example/direct"}}}
	if err := h.filterDaemonRelayRepos(ctx, &prefetch); err != nil || len(prefetch.Repos) != 1 || prefetch.Repos[0].URL != "https://github.com/example/direct" {
		t.Fatalf("daemon prefetches a proxied repository: %+v %v", prefetch.Repos, err)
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
	want := "0032want " + strings.Repeat("a", 40) + "\n" + strings.Repeat("0032have "+strings.Repeat("b", 40)+"\n", 40) + "0009done\n"
	var packed bytes.Buffer
	zw := gzip.NewWriter(&packed)
	io.WriteString(zw, want)
	zw.Close()
	r = httptest.NewRequest("POST", endpoint+"/git-upload-pack", &packed)
	route = chi.NewRouteContext()
	route.URLParams.Add("taskID", id)
	route.URLParams.Add("connectionId", conn)
	route.URLParams.Add("*", "team/repo.git/git-upload-pack")
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route))
	r.Header.Set("Authorization", "Bearer "+token)
	r.Header.Set("Content-Type", "application/x-git-upload-pack-request")
	r.Header.Set("Content-Encoding", "gzip")
	w = httptest.NewRecorder()
	h.TaskRelayGit(w, r)
	if w.Code != 200 || w.Body.String() != want {
		t.Fatalf("gzipped negotiation reached the code host as %d %q", w.Code, w.Body.String())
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

	api := func(body map[string]any, asTask bool) (int, pullrequest.APIResult, string) {
		r := newRequest("POST", "/api/workspaces/"+ws+"/vcs/api", body)
		r.Header.Set("X-Workspace-ID", ws)
		route := chi.NewRouteContext()
		route.URLParams.Add("id", ws)
		ctx := context.WithValue(r.Context(), chi.RouteCtxKey, route)
		if asTask {
			r.Header.Set("X-Actor-Source", "task_token")
			r.Header.Set("X-Task-ID", id)
			r.Header.Set("X-Agent-ID", agent)
			ctx = middleware.WithTaskRun(ctx, middleware.TaskRun{OriginatorID: parseUUID(f.UserID)})
		}
		w := httptest.NewRecorder()
		h.CodeHostAPI(w, r.WithContext(ctx))
		var out pullrequest.APIResult
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out, w.Body.String()
	}
	host := strings.TrimPrefix(gitea.URL, "http://")
	for _, body := range []map[string]any{
		{"method": "GET", "path": "user/repos"},
		{"host": host, "method": "GET", "path": "/user/repos"},
		{"repo_url": endpoint, "method": "GET", "path": "user/repos"},
	} {
		code, out, raw := api(body, false)
		if code != 200 || out.Status != 200 || out.Headers["x-total-count"] != "3" || !strings.Contains(out.Headers["link"], `rel="next"`) || !strings.Contains(string(out.Body), "team/other") {
			t.Fatalf("member API %v returned %d %s", body, code, raw)
		}
	}
	if code, _, raw := api(map[string]any{"method": "POST", "path": "user/keys", "body": map[string]any{"key": "ssh-ed25519 x"}}, false); code != 403 || !strings.Contains(raw, "credentials") {
		t.Fatalf("credential endpoint returned %d %s", code, raw)
	}
	if code, _, _ := api(map[string]any{"host": "elsewhere.example", "method": "GET", "path": "user/repos"}, false); code != 404 {
		t.Fatalf("unknown host returned %d", code)
	}
	if code, _, raw := api(map[string]any{"method": "GET", "path": "user/repos"}, true); code != 403 || !strings.Contains(raw, "shared token") {
		t.Fatalf("task outside project returned %d %s", code, raw)
	}
	if code, _, _ := api(map[string]any{"method": "GET", "path": "repos/team/other/issues"}, true); code != 403 {
		t.Fatalf("task on another repository returned %d", code)
	}
	code, out, raw := api(map[string]any{"method": "POST", "path": "repos/team/repo/issues", "body": map[string]any{"title": "from task"}}, true)
	if code != 200 || out.Status != 201 || !strings.Contains(string(out.Body), "from task") {
		t.Fatalf("task API in project returned %d %s", code, raw)
	}

	// A member without admin rights reads the workspace's repositories with the
	// shared token, but cannot write or reach anything else it can see.
	member := dbfx.User(t, "Code host member", "ch-member-"+uuid.NewString()+"@example.test")
	f.Member(t, ws, member, "member")
	asMember := func(body map[string]any) (int, string) {
		r := newRequestAs(member, "POST", "/api/workspaces/"+ws+"/vcs/api", body)
		r.Header.Set("X-Workspace-ID", ws)
		route := chi.NewRouteContext()
		route.URLParams.Add("id", ws)
		w := httptest.NewRecorder()
		h.CodeHostAPI(w, r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route)))
		return w.Code, w.Body.String()
	}
	for _, body := range []map[string]any{
		{"method": "GET", "path": "user/repos"},
		{"method": "GET", "path": "repos/team/other/issues"},
		{"method": "POST", "path": "repos/team/repo/issues", "body": map[string]any{"title": "from member"}},
		{"method": "DELETE", "path": "repos/team/repo"},
	} {
		if code, raw := asMember(body); code != 403 || !strings.Contains(raw, "shared token") {
			t.Fatalf("member call %v with the shared token returned %d %s", body, code, raw)
		}
	}
	if code, raw := asMember(map[string]any{"method": "GET", "path": "repos/team/repo/pulls"}); code != 200 || !strings.Contains(raw, "feature") {
		t.Fatalf("member read of a workspace repository returned %d %s", code, raw)
	}

	// Pull requests follow the same rule: with the shared token a member works
	// only on the workspace's repositories, where every action stays open;
	// admins are unrestricted.
	admin := dbfx.User(t, "Code host admin", "ch-admin-"+uuid.NewString()+"@example.test")
	f.Member(t, ws, admin, "admin")
	pullAs := func(userID string, body map[string]any) *httptest.ResponseRecorder {
		r := newRequestAs(userID, "POST", "/api/workspaces/"+ws+"/vcs/pull-requests", body)
		r.Header.Set("X-Workspace-ID", ws)
		route := chi.NewRouteContext()
		route.URLParams.Add("id", ws)
		w := httptest.NewRecorder()
		h.CodeHostPullRequest(w, r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route)))
		return w
	}
	otherRepo := gitea.URL + "/team/other.git"
	for _, body := range []map[string]any{
		{"repo_url": otherRepo, "action": "list"},
		{"repo_url": otherRepo, "action": "merge", "number": 9},
	} {
		if w := pullAs(member, body); w.Code != 403 || !strings.Contains(w.Body.String(), "shared token") {
			t.Fatalf("member pull request %v on an unregistered repository returned %d %s", body, w.Code, w.Body.String())
		}
	}
	if w := pullAs(member, map[string]any{"repo_url": repoURL, "action": "list"}); w.Code != 200 || !strings.Contains(w.Body.String(), "feature") {
		t.Fatalf("member list on a workspace repository returned %d %s", w.Code, w.Body.String())
	}
	if w := pullAs(member, map[string]any{"repo_url": repoURL, "action": "merge", "number": 9}); w.Code != 405 || !strings.Contains(w.Body.String(), "Please try again later") {
		t.Fatalf("member merge on a workspace repository was not forwarded: %d %s", w.Code, w.Body.String())
	}
	if w := pullAs(admin, map[string]any{"repo_url": otherRepo, "action": "list"}); w.Code != 200 || !strings.Contains(w.Body.String(), "other") {
		t.Fatalf("admin list on an unregistered repository returned %d %s", w.Code, w.Body.String())
	}
}
