package handler

import (
	"context"
	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRelayGitCacheScope(t *testing.T) {
	key := []byte("scope")
	conn := db.VcsConnection{InstanceUrl: "https://code.example.test", AuthMode: "personal"}
	claims := relayGitClaims{Run: poissonRun{Task: "first", Agent: "agent", Workspace: "ws", User: "member"}, Connection: "connection", Relay: "relay", Repository: "group/repo", Project: "project"}
	scope := relayGitCacheScope(key, claims, conn)
	claims.Run.Task, claims.Run.Agent, claims.Run.Dispatch = "second", "other", 100
	if scope == "" || relayGitCacheScope(key, claims, conn) != scope {
		t.Fatal("run-specific scope")
	}
	for _, field := range []*string{&claims.Run.Workspace, &claims.Run.User, &claims.Connection, &claims.Relay, &claims.Repository, &claims.Project, &conn.AuthMode, &conn.InstanceUrl} {
		before := *field
		*field = "changed"
		if relayGitCacheScope(key, claims, conn) == scope {
			t.Fatalf("scope did not isolate %s", before)
		}
		*field = before
	}
}

func TestWorkspaceRelayGitTaskScope(t *testing.T) {
	if testPool == nil {
		t.Skip("database required")
	}
	ctx := t.Context()
	t.Setenv("JWT_SECRET", strings.Repeat("k", 40))
	ws := dbfx.Workspace(t, "Relay Git", "rg-"+uuid.NewString(), testutil.Cols{"repos": `[{"url":"https://git.example.test/team/repo.git","ref":"release"}]`})
	f := testutil.New(testPool, ws, dbfx.UserID)
	f.Member(t, ws, f.UserID, "owner")
	runtime := f.Runtime(t, "relay git")
	agent := f.Agent(t, "relay git", runtime)
	issue := f.Issue(t, "relay git issue", testutil.Cols{"assignee_type": "agent", "assignee_id": agent})
	id := f.Task(t, agent, testutil.Cols{"issue_id": issue, "originator_source": "direct_human", "trigger_evidence_kind": "issue_assignment", "trigger_evidence_ref_id": issue, "runtime_id": runtime, "originator_user_id": f.UserID, "initiator_user_id": f.UserID, "accountable_user_id": f.UserID, "status": "running", "dispatched_at": testutil.Raw("now()")})
	station := f.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": ws, "name": "offline"})
	box, err := secretbox.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := Handler{cfg: Config{PublicURL: "https://multica.example.test", VCSIntegrationEnabled: true}, DB: testPool, TxStarter: testPool, Queries: testHandler.Queries, Bus: testHandler.Bus, VCSSecretBox: box, RelaySessions: relay.NewSessions(testPool)}
	secret, err := h.sealVCSSecret("fixture")
	if err != nil {
		t.Fatal(err)
	}
	settings := chi.NewRouter()
	settings.Route("/workspaces/{id}", func(r chi.Router) {
		r.Use(middleware.RequireWorkspaceRoleFromURL(h.Queries, "id", "owner", "admin"), RequireHumanActor)
		r.Post("/vcs/connections", h.ConnectVCS)
		r.Delete("/vcs/connections/{connectionId}", h.DeleteVCSConnection)
	})
	settingsPath := "/workspaces/" + ws + "/vcs/connections"
	settingsRequest := func(method, path string, body any) *http.Request {
		r := newRequest(method, path, body)
		r.Header.Set("X-Workspace-ID", ws)
		return r
	}
	create := func(accessToken string) string {
		t.Helper()
		body := map[string]string{"provider": "gitlab", "instance_url": "https://git.example.test", "relay_id": station, "auth_mode": "fixed", "access_token": accessToken}
		var created VCSConnectResponse
		testutil.Call(t, settings.ServeHTTP, settingsRequest("POST", settingsPath, body)).Want(200).JSON(&created)
		f.Cleanup(t, "DELETE FROM vcs_connection WHERE id=$1", created.ID)
		return created.ID
	}
	conn := create("original-fixture")
	task, err := h.Queries.GetAgentTask(ctx, parseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	run, ok := h.relayTaskPrincipal(ctx, id)
	if !ok {
		t.Fatal("no live task principal")
	}
	project, err := h.currentGitProject(ctx, run, task)
	if err != nil {
		t.Fatal(err)
	}
	resp := AgentTaskResponse{WorkspaceID: ws}
	if err := h.addRelayGitForClaim(ctx, task, project, &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Repos) != 1 || resp.Repos[0].Ref != "release" {
		t.Fatal("missing task repo or ref")
	}
	endpoint := "https://multica.example.test/api/relay/git/" + id + "/" + conn + "/team/repo.git"
	token := resp.RelayGitTokens[endpoint]
	scope := resp.RelayGitCacheScopes[endpoint]
	if token == "" || resp.Repos[0].URL != endpoint || scope == "" {
		t.Fatal("missing scoped checkout URL")
	}
	call := func(path, bearer string, want int) {
		t.Helper()
		r := httptest.NewRequest("GET", endpoint+"/info/refs?service=git-upload-pack", nil)
		route := chi.NewRouteContext()
		route.URLParams.Add("taskID", id)
		route.URLParams.Add("connectionId", conn)
		route.URLParams.Add("*", path+".git/info/refs")
		r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route))
		r.Header.Set("Authorization", "Bearer "+bearer)
		w := httptest.NewRecorder()
		h.TaskRelayGit(w, r)
		if w.Code != want {
			t.Fatalf("%s returned %d, want %d", path, w.Code, want)
		}
	}
	t.Run("fixed chat project", func(t *testing.T) {
		proj := f.Project(t, "Chat project")
		chat := f.ChatSession(t, agent, testutil.Cols{"project_id": proj})
		chatID := f.Task(t, agent, testutil.Cols{"chat_session_id": chat, "runtime_id": runtime, "status": "running", "dispatched_at": testutil.Raw("now()")})
		row, err := h.Queries.GetAgentTask(ctx, parseUUID(chatID))
		if err != nil {
			t.Fatal(err)
		}
		live, liveTask, ok := h.relayGitRun(ctx, chatID, false)
		if !ok {
			t.Fatal("missing fixed task")
		}
		f.Insert(t, "project_resource", testutil.Cols{"project_id": proj, "workspace_id": ws, "resource_type": "github_repo", "resource_ref": `{"url":"https://git.example.test/project/repo.git"}`, "position": 0})
		p, err := h.currentGitProject(ctx, live, liveTask)
		if err != nil || p.ProjectID != proj || len(p.Repos) != 1 {
			t.Fatal("missing chat project", err)
		}
		result := AgentTaskResponse{WorkspaceID: ws}
		if err := h.addRelayGitForClaim(ctx, row, p, &result); err != nil || len(result.RelayGitTokens) != 1 {
			t.Fatal("missing chat project credential", err)
		}
		f.Exec(t, "UPDATE chat_session SET project_id=NULL WHERE id=$1", chat)
		workspaceCtx, err := h.currentGitProject(ctx, live, liveTask)
		if err != nil || len(workspaceCtx.Repos) != 1 || workspaceCtx.Repos[0].URL != "https://git.example.test/team/repo.git" {
			t.Fatal("chat without project should fall back to workspace repos", err, workspaceCtx.Repos)
		}
		result = AgentTaskResponse{WorkspaceID: ws}
		if err := h.addRelayGitForClaim(ctx, row, workspaceCtx, &result); err != nil || len(result.Repos) != 1 || len(result.RelayGitTokens) != 1 {
			t.Fatal("chat without project should receive workspace relay checkout", err, len(result.Repos), len(result.RelayGitTokens))
		}
		if result.RelayGitCacheScopes[result.Repos[0].URL] != scope {
			t.Fatal("different cache scopes for the same workspace repository")
		}
	})
	call("team/repo", token, 502)
	testutil.Call(t, settings.ServeHTTP, settingsRequest("DELETE", settingsPath+"/"+conn, nil)).Want(204)
	call("team/repo", token, 403)
	replacement := create("fixture")
	if replacement == conn {
		t.Fatal("recreated GitLab connection reused the deleted ID")
	}
	call("team/repo", token, 403)
	conn = replacement
	resp = AgentTaskResponse{WorkspaceID: ws}
	if err := h.addRelayGitForClaim(ctx, task, project, &resp); err != nil {
		t.Fatal(err)
	}
	endpoint = "https://multica.example.test/api/relay/git/" + id + "/" + conn + "/team/repo.git"
	call("team/repo", token, 403)
	token = resp.RelayGitTokens[endpoint]
	if token == "" || resp.RelayGitCacheScopes[endpoint] == scope {
		t.Fatal("missing task token or stale scope for recreated GitLab connection")
	}
	t.Run("smart HTTP over station", func(t *testing.T) { testRelayGitHTTP(t, &h, ws, f.UserID, station, conn, id, token, "fixture") })
	if _, err = testPool.Exec(ctx, "UPDATE agent_task_queue SET dispatched_at=dispatched_at+interval '1 second' WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	call("team/repo", token, 403)
	if _, err = testPool.Exec(ctx, "UPDATE agent_task_queue SET dispatched_at=dispatched_at-interval '1 second' WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	project.Resources = []ProjectResourceData{{ResourceType: "github_repo", ResourceRef: []byte(`{"url":"https://git.example.test/team/repo.git","ref":"release"}`)}}
	project.Repos = append(project.Repos, RepoData{URL: "https://git.example.test/team/repo.git?key=ignored"})
	project.applyTo(&resp)
	if err := h.addRelayGitForClaim(ctx, task, project, &resp); err != nil || len(resp.Repos) != 1 || len(resp.ProjectResources) != 1 || !strings.Contains(string(resp.ProjectResources[0].ResourceRef), endpoint) {
		t.Fatal("incorrect project manifest", err)
	}
	call("team/other", token, 403)
	// A request without the run token is refused with 403, never 401: git
	// answers 401 by asking the machine's credential helper, which on Windows
	// is Git Credential Manager's popup dialog (VTX-108).
	call("team/repo", "mat_fixture", 403)
	claims := relayGitClaims{}
	key, _ := relayGitKey()
	_, err = jwt.ParseWithClaims(token, &claims, func(*jwt.Token) (any, error) { return key, nil })
	if err != nil {
		t.Fatal(err)
	}
	claims.Audience = jwt.ClaimStrings{relayMCPIssuer}
	wrong, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	call("team/repo", wrong, 403)
	// A fixed-mode token stays scoped to the live task after removal of its human attribution.
	f.Exec(t, "UPDATE agent_task_queue SET initiator_user_id=NULL WHERE id=$1", id)
	call("team/repo", token, 502)
	f.Exec(t, "UPDATE vcs_connection SET auth_mode='personal',access_token_encrypted='' WHERE id=$1", conn)
	call("team/repo", token, 403)
	checkPersonal := func(want bool) string {
		t.Helper()
		fresh := AgentTaskResponse{WorkspaceID: ws}
		if err := h.addRelayGitForClaim(ctx, task, project, &fresh); err != nil {
			t.Fatal(err)
		}
		bearer := fresh.RelayGitTokens[endpoint]
		if (bearer != "") != want {
			t.Fatalf("personal credential issued=%v, want %v", bearer != "", want)
		}
		return bearer
	}
	checkPersonal(false)
	f.Exec(t, "UPDATE agent_task_queue SET initiator_user_id=originator_user_id WHERE id=$1", id)
	personal := checkPersonal(true)
	f.Exec(t, "UPDATE agent_task_queue SET initiator_user_id=NULL WHERE id=$1", id)
	call("team/repo", personal, 403)
	t.Run("squad push uses only the verified member", func(t *testing.T) {
		t.Setenv("APP_ENV", "production")
		t.Setenv("FRONTEND_ORIGIN", h.cfg.PublicURL)
		t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
		t.Setenv("SMTP_HOST", "smtp.example.test")
		t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
		t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
		h.PoissonAccounts = poissonaccount.FromEnv(testPool, h.cfg.PublicURL, h.cfg.PublicURL)
		defer func() { h.PoissonAccounts = nil }()
		requester := f.User(t, "Requester", uuid.NewString()+"@example.test")
		f.Member(t, ws, requester, "member")
		f.Cleanup(t, "DELETE FROM user_code_host_token WHERE user_id=$1", requester)
		if err := h.PoissonAccounts.SetCodeHostToken(ctx, requester, "https://git.example.test", "gitlab", "requester", "requester-token"); err != nil {
			t.Fatal(err)
		}
		squad := f.Squad(t, "delivery", agent)
		f.Exec(t, "UPDATE agent SET permission_mode='public_to', visibility='workspace' WHERE id=$1", agent)
		f.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": agent, "target_type": "workspace", "target_id": ws})
		f.Exec(t, "UPDATE issue SET assignee_type='squad', assignee_id=$2 WHERE id=$1", issue, squad)
		comment := f.Comment(t, issue, "deliver", testutil.Cols{"author_id": requester})
		f.Exec(t, `UPDATE agent_task_queue SET squad_id=$2,is_leader_task=true,trigger_comment_id=$3,
			trigger_evidence_kind='comment',trigger_evidence_ref_id=$3,originator_user_id=$4,initiator_user_id=$4,accountable_user_id=$4 WHERE id=$1`, id, squad, comment, requester)
		task, err = h.Queries.GetAgentTask(ctx, parseUUID(id))
		if err != nil {
			t.Fatal(err)
		}
		bearer := checkPersonal(true)
		testRelayGitHTTP(t, &h, ws, requester, station, conn, id, bearer, "requester-token")
		f.Exec(t, "UPDATE comment SET deleted_at=now() WHERE id=$1", comment)
		call("team/repo", bearer, 403)
		checkPersonal(false)
	})
	f.Exec(t, "UPDATE vcs_connection SET auth_mode='fixed',access_token_encrypted=$2 WHERE id=$1", conn, secret)
	if _, err = testPool.Exec(ctx, "UPDATE workspace SET repos='[]' WHERE id=$1", ws); err != nil {
		t.Fatal(err)
	}
	call("team/repo", token, 403)
	if _, err = testPool.Exec(ctx, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	if _, ok = h.relayTaskPrincipal(ctx, id); ok {
		t.Fatal("completed task accepted")
	}
	call("team/repo", token, 403)
}

func testRelayGitHTTP(t *testing.T, h *Handler, ws, user, station, conn, task, token, expectedSecret string) {
	t.Helper()
	stationKey := newRelayToken(stationPrefix, parseUUID(station))
	if _, err := testPool.Exec(t.Context(), "UPDATE workspace_relay SET credential_hash=$2,platform='linux' WHERE id=$1", station, auth.HashToken(stationKey)); err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Get("/connect", h.RelaySocket)
	router.Get("/calls/{callID}", h.RelaySocket)
	router.HandleFunc("/api/relay/git/{taskID}/{connectionId}/*", h.TaskRelayGit)
	router.Group(func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				next.ServeHTTP(w, r.WithContext(middleware.SetMemberContext(r.Context(), ws, db.Member{UserID: parseUUID(user)})))
			})
		})
		r.HandleFunc("/workspaces/{id}/vcs/{connectionId}/projects", h.MemberRelayGit)
		r.HandleFunc("/workspaces/{id}/vcs/{connectionId}/git/*", h.MemberRelayGit)
	})
	server := httptest.NewTLSServer(router)
	defer server.Close()
	dial := func(path string) *websocket.Conn {
		t.Helper()
		d := websocket.Dialer{TLSClientConfig: server.Client().Transport.(*http.Transport).TLSClientConfig}
		c, _, err := d.Dial("wss"+strings.TrimPrefix(server.URL, "https")+path, http.Header{"Authorization": []string{"Bearer " + stationKey}})
		if err != nil {
			t.Fatal(err)
		}
		c.SetReadDeadline(time.Now().Add(5 * time.Second))
		return c
	}
	control := dial("/connect")
	defer control.Close()
	deadline := time.Now().Add(time.Second)
	for {
		var online bool
		if err := testPool.QueryRow(t.Context(), "SELECT session_id IS NOT NULL FROM workspace_relay WHERE id=$1", station).Scan(&online); err != nil {
			t.Fatal(err)
		}
		if online {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("station offline")
		}
		time.Sleep(5 * time.Millisecond)
	}
	member := "/workspaces/" + ws + "/vcs/" + conn
	taskPath := "/api/relay/git/" + task + "/" + conn + "/team/repo.git"
	memberPath := member + "/git/team/repo.git"
	type exchange struct {
		op, path, body, media string
		status                int
	}
	exchanges := []exchange{{"list_projects", member + "/projects?query=team&target=https%3A%2F%2Fother.example.test&operation=whoami", "", "application/json", 200}, {"discover_fetch", taskPath + "/info/refs?service=git-upload-pack", "", "application/x-git-upload-pack-advertisement", 200}, {"fetch", taskPath + "/git-upload-pack", "fetch-data", "application/x-git-upload-pack-result", 200}, {"discover_push", memberPath + "/info/refs?service=git-receive-pack", "", "application/x-git-receive-pack-advertisement", 200}, {"push", memberPath + "/git-receive-pack", "push-data", "application/x-git-receive-pack-result", 200}, {"fetch", taskPath + "/git-upload-pack", "fixture", "text/plain", 502}}
	if expectedSecret == "requester-token" {
		exchanges = []exchange{
			{"discover_push", taskPath + "/info/refs?service=git-receive-pack", "", "application/x-git-receive-pack-advertisement", 200},
			{"push", taskPath + "/git-receive-pack", "push-data", "application/x-git-receive-pack-result", 200},
		}
	}
	for _, x := range exchanges {
		method := "GET"
		if x.body != "" {
			method = "POST"
		}
		r, err := http.NewRequestWithContext(t.Context(), method, server.URL+x.path, strings.NewReader(x.body))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		if method == "POST" {
			service := "git-upload-pack"
			if x.op == "push" {
				service = "git-receive-pack"
			}
			r.Header.Set("Content-Type", "application/x-"+service+"-request")
		}
		type result struct {
			res *http.Response
			err error
		}
		done := make(chan result, 1)
		go func() { res, err := server.Client().Do(r); done <- result{res, err} }()
		var inv wire.Invoke
		if err := control.ReadJSON(&inv); err != nil || inv.ResourceID != conn || inv.Operation != x.op {
			t.Fatalf("control %s: %v", x.op, err)
		}
		c := dial("/calls/" + inv.ID)
		var request wire.Request
		if err := c.ReadJSON(&request); err != nil || request.Auth.Secret != expectedSecret || request.Target != "https://git.example.test" || request.Operation != x.op {
			t.Fatal("bad Git request metadata", err)
		}
		if x.op == "list_projects" {
			if request.Query != "team" {
				t.Fatal("lost search query")
			}
		} else if request.Repository != "team/repo" {
			t.Fatal("wrong Git repository")
		}
		var body strings.Builder
		for {
			typ, msg, err := c.ReadMessage()
			if err != nil {
				t.Fatal(err)
			}
			if typ == websocket.TextMessage {
				break
			}
			body.Write(msg)
		}
		if body.String() != x.body {
			t.Fatal("request body mismatch")
		}
		if err := c.WriteJSON(wire.Response{Type: "response", Status: 200, ContentType: x.media}); err != nil {
			t.Fatal(err)
		}
		if x.status == 200 {
			if err := c.WriteMessage(websocket.BinaryMessage, []byte("payload")); err != nil {
				t.Fatal(err)
			}
			if err := c.WriteJSON(wire.End{Type: "end"}); err != nil {
				t.Fatal(err)
			}
		}
		out := <-done
		if out.err != nil {
			t.Fatal(out.err)
		}
		data, err := io.ReadAll(out.res.Body)
		out.res.Body.Close()
		c.Close()
		if err != nil || out.res.StatusCode != x.status || x.status == 200 && (out.res.Header.Get("Content-Type") != x.media || string(data) != "payload") {
			t.Fatalf("unexpected %s response %d: %v", x.op, out.res.StatusCode, err)
		}
	}
}
