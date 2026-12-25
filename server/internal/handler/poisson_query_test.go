package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/daemonws"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestPoissonQueryConfiguration(t *testing.T) {
	h := &Handler{}
	secret := []byte(strings.Repeat("s", 32))
	runtime := uuid.NewString()
	get := func(context.Context, string) (string, string, error) { return "", "", nil }
	dispatch := func(context.Context, string, []byte) ([]byte, error) { return nil, nil }
	for _, bad := range []struct {
		origin, runtime string
		secret          []byte
	}{
		{"http://public", runtime, secret}, {"https://public/route", runtime, secret},
		{"https://public", "invalid", secret}, {"https://public", runtime, nil},
	} {
		if h.ConfigurePoissonRuntimeQuery(bad.origin, bad.runtime, bad.secret, get, dispatch) == nil || h.poissonQuery != nil {
			t.Fatal("invalid configuration enabled")
		}
	}
	health := func(want int, configured bool) {
		w := httptest.NewRecorder()
		h.PoissonQueryHealth(w, httptest.NewRequest("GET", "/api/poisson/health", nil))
		if w.Code != want || !strings.Contains(w.Body.String(), fmt.Sprintf(`"configured":%t`, configured)) {
			t.Fatalf("health response %d %s", w.Code, w.Body.String())
		}
	}
	health(503, false)
	if err := h.ConfigurePoissonRuntimeQuery("https://public", runtime, secret, get, dispatch); err != nil {
		t.Fatal(err)
	}
	health(200, true)
}

func TestPoissonQueryPrivateClaim(t *testing.T) {
	ctx := t.Context()
	agent, chat, runtime, daemon := setupDirectChatSession(t, ctx, "personal queries")
	const account, password = "fake-alice", "fixture-password"
	token := strings.Repeat("ad", 32)
	var calls atomic.Int32
	var status atomic.Int32
	status.Store(200)
	dispatch := func(_ context.Context, target string, payload []byte) ([]byte, error) {
		calls.Add(1)
		var body map[string]json.RawMessage
		if target != runtime || json.Unmarshal(payload, &body) != nil || len(body) != 4 || string(body["username"]) != `"fake-alice"` || string(body["password"]) != `"fixture-password"` || string(body["name"]) != `"ones_search_tasks"` || string(body["arguments"]) != `{"mine":true}` {
			t.Error("unexpected private runtime request")
		}
		if status.Load() != 200 {
			return nil, fmt.Errorf("upstream: %s", password)
		}
		return []byte(`{"tasks":["example"]}`), nil
	}
	old := testHandler.poissonQuery
	t.Cleanup(func() { testHandler.poissonQuery = old })
	const origin = "https://multica.example"
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	store := poissonaccount.FromEnv(testPool, origin, origin)
	if err := store.Set(ctx, testUserID, account, password); err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, `DELETE FROM user_poisson_account WHERE user_id=$1`, testUserID)
	reads := 0
	err := testHandler.ConfigurePoissonRuntimeQuery(origin, runtime, []byte(token), func(_ context.Context, user string) (string, string, error) {
		reads++
		if user != testUserID {
			t.Fatal("used wrong account owner")
		}
		return store.Get(ctx, user)
	}, dispatch)
	if err != nil {
		t.Fatal(err)
	}
	user, err := testHandler.Queries.GetUser(ctx, parseUUID(testUserID))
	if err != nil {
		t.Fatal(err)
	}
	send := func(verified, https, rawBearer bool) SendChatMessageResponse {
		t.Helper()
		login, err := testHandler.issueJWT(user, verified)
		if err != nil {
			t.Fatal(err)
		}
		url := "http://multica.example/messages"
		if https {
			url = origin + "/messages"
		}
		r := withURLParam(withChatTestWorkspaceCtx(t, newRequest("POST", url, map[string]any{"content": "CONFIRM GITLAB SYNC " + strings.Repeat("a", 64)})), "sessionId", chat)
		cookies := httptest.NewRecorder()
		if err := auth.SetAuthCookies(cookies, login); err != nil {
			t.Fatal(err)
		}
		for _, cookie := range cookies.Result().Cookies() {
			r.AddCookie(cookie)
			if cookie.Name == auth.SessionCSRFCookieName {
				r.Header.Set(auth.CSRFHeaderName, cookie.Value)
			}
		}
		if rawBearer {
			r.Header.Set("Authorization", "Bearer "+login)
		}
		var sent SendChatMessageResponse
		testutil.Call(t, testHandler.SendChatMessage, r).Want(201).JSON(&sent)
		return sent
	}
	for _, c := range []struct{ verified, https, bearer bool }{{false, true, false}, {true, false, false}, {true, true, true}} {
		rejected := send(c.verified, c.https, c.bearer)
		var stamp bool
		dbfx.QueryRow(t, `SELECT context ? 'private_query_sender' OR context ? 'gitlab_sync_digest' FROM agent_task_queue WHERE id=$1`, rejected.TaskID).Scan(&stamp)
		if stamp {
			t.Fatal("unverified chat acquired a personal query stamp")
		}
		dbfx.Exec(t, `UPDATE agent_task_queue SET status='completed' WHERE id=$1`, rejected.TaskID)
	}
	sent := send(true, true, false)
	req := newOwnerDaemonRequest("GET", origin+"/api/daemon/ws", nil)
	identity, ok := testHandler.buildDaemonWebSocketIdentity(httptest.NewRecorder(), req, []string{runtime}, testUserID)
	if !ok {
		t.Fatal("daemon subscription rejected")
	}
	identity.PersonalVerified = true // The hub verifies the handshake before dispatching tasks.claim.
	body, err := json.Marshal(map[string]any{"daemon_id": daemon, "runtime_ids": []string{runtime}, "max_tasks": 1})
	if err != nil {
		t.Fatal(err)
	}
	code, raw, err := testHandler.DaemonRPCHandler(ctx, identity, "tasks.claim", body)
	var claim struct {
		Tasks []struct {
			ID    string `json:"id"`
			Agent struct {
				MCP struct {
					Servers map[string]struct {
						URL     string
						Headers map[string]string
					} `json:"mcpServers"`
				} `json:"mcp_config"`
			} `json:"agent"`
		} `json:"tasks"`
	}
	if err != nil || code != 200 || json.Unmarshal(raw, &claim) != nil || len(claim.Tasks) != 1 || claim.Tasks[0].ID != sent.TaskID {
		t.Fatalf("unexpected daemon claim status %d", code)
	}
	transport := claim.Tasks[0].Agent.MCP.Servers["poisson-services"]
	bearer := transport.Headers["Authorization"]
	if transport.URL != "https://multica.example/api/poisson/mcp" || !strings.HasPrefix(bearer, "Bearer ") || strings.Contains(string(raw), password) || strings.Contains(string(raw), token) || reads != 0 {
		t.Fatal("invalid tool configuration or credential exposure in claim")
	}
	var persisted bool
	dbfx.QueryRow(t, `SELECT position($2 IN concat(t.context,t.runtime_mcp_overlay,a.mcp_config))>0 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id WHERE t.id=$1`, sent.TaskID, bearer).Scan(&persisted)
	if persisted {
		t.Fatal("run bearer persisted")
	}
	rpc := func(auth, method, params string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest("POST", origin+poissonMCPPath, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+params+`}`))
		req.Header.Set("Authorization", auth)
		w := httptest.NewRecorder()
		testHandler.PoissonQueryMCP(w, req)
		if w.Code != want || strings.Contains(w.Body.String(), password) || strings.Contains(w.Body.String(), token) || strings.Contains(w.Body.String(), bearer) {
			t.Fatalf("unexpected %s response status %d", method, w.Code)
		}
		return w
	}
	cleartext := httptest.NewRequest("POST", poissonMCPPath, nil)
	cleartext.Header.Set("Authorization", bearer)
	cleartext.Header.Set("X-Forwarded-Proto", "https")
	denied := httptest.NewRecorder()
	testHandler.PoissonQueryMCP(denied, cleartext)
	if denied.Code != 503 {
		t.Fatal("accepted plain HTTP MCP")
	}
	rpc("Bearer "+token, "tools/list", "{}", 401)
	run, ok := testHandler.poissonRun(ctx, sent.TaskID)
	if !ok {
		t.Fatal("missing test run")
	}
	g := testHandler.poissonQuery
	args := map[string]json.RawMessage{}
	for key, value := range map[string]string{"component": "ps-vertex-webs", "pr": "7", "before": strings.Repeat("b", 40), "merge": strings.Repeat("c", 40), "ticket": "VERT-7", "reviewers": "alice", "test_evidence": "passed"} {
		args[key], _ = json.Marshal(value)
	}
	if h := rpc(bearer, "tools/list", "{}", 200); strings.Contains(h.Body.String(), syncPreview) || testHandler.allowSync(ctx, run, syncPreview, args) {
		t.Fatal("sync available on unconfigured agent")
	}
	g.syncAgent = run.Agent
	wrong := run
	wrong.Runtime = uuid.NewString()
	if testHandler.allowSync(ctx, wrong, syncPreview, args) {
		t.Fatal("sync permitted on another runtime")
	}
	if _, success := g.call(ctx, wrong, "ones_search_tasks", nil); success || reads != 0 || calls.Load() != 0 {
		t.Fatal("wrong runtime reached member credentials")
	}
	if !strings.Contains(rpc(bearer, "tools/list", "{}", 200).Body.String(), syncPublish) || !testHandler.allowSync(ctx, run, syncPreview, args) {
		t.Fatal("sync preview unavailable")
	}
	args["digest"], _ = json.Marshal(strings.Repeat("f", 64))
	if testHandler.allowSync(ctx, run, syncPublish, args) {
		t.Fatal("wrong digest accepted")
	}
	args["digest"], _ = json.Marshal(strings.Repeat("a", 64))
	if !testHandler.allowSync(ctx, run, syncPublish, args) || testHandler.allowSync(ctx, run, syncPublish, args) {
		t.Fatal("browser confirmation must authorize exactly once")
	}
	g.syncAgent = ""
	sign := func(run poissonRun, expiry time.Time) string {
		t.Helper()
		claims := poissonClaims{Run: run, RegisteredClaims: jwt.RegisteredClaims{Issuer: "multica-poisson-query", ExpiresAt: jwt.NewNumericDate(expiry)}}
		signed, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(testHandler.poissonQuery.signingKey)
		if err != nil {
			t.Fatal(err)
		}
		return "Bearer " + signed
	}
	rpc(sign(run, time.Now().Add(-time.Minute)), "tools/list", "{}", 401)
	for _, delta := range []int64{-1, 1} {
		rounded := run
		rounded.Dispatch += delta
		rpc(sign(rounded, time.Now().Add(time.Hour)), "ping", "{}", 200)
	}
	// A direct grant minted before the host registration was recorded keeps
	// working until it expires; a partial or secondary one does not.
	if run.Egress != "" {
		t.Fatal("fixture must be a direct run")
	}
	legacy := run
	legacy.RuntimeOwner, legacy.Daemon = "", ""
	rpc(sign(legacy, time.Now().Add(time.Hour)), "ping", "{}", 200)
	for _, change := range []func(*poissonRun){
		func(r *poissonRun) { r.RuntimeOwner = "" },
		func(r *poissonRun) { r.Daemon = "" },
		func(r *poissonRun) { r.RuntimeOwner, r.Daemon, r.Egress = "", "", uuid.NewString() },
		func(r *poissonRun) { r.Chat = uuid.NewString() },
		func(r *poissonRun) { r.Egress = uuid.NewString() },
		func(r *poissonRun) { r.RuntimeOwner = uuid.NewString() },
		func(r *poissonRun) { r.Daemon = uuid.NewString() },
	} {
		stale := run
		change(&stale)
		rpc(sign(stale, time.Now().Add(time.Hour)), "tools/list", "{}", 403)
	}
	dbfx.Exec(t, `UPDATE agent_runtime SET daemon_id=$2 WHERE id=$1`, runtime, uuid.NewString())
	rpc(bearer, "tools/list", "{}", 403)
	dbfx.Exec(t, `UPDATE agent_runtime SET daemon_id=$2 WHERE id=$1`, runtime, daemon)
	run.User = uuid.NewString()
	rpc(sign(run, time.Now().Add(time.Hour)), "tools/list", "{}", 403)
	rpc(bearer, "initialize", `{"protocolVersion":"2025-11-25"}`, 200)
	if !strings.Contains(rpc(bearer, "tools/list", "{}", 200).Body.String(), "confluence_get_page") {
		t.Fatal("missing discovery")
	}
	for _, bad := range []string{`{"name":"arbitrary"}`, `{"name":"ones_search_tasks","url":"https://other"}`, `{"name":"ones_search_tasks","arguments":{"username":"other"}}`, `{"name":"confluence_get_page"}`, `{"name":"confluence_get_page","arguments":{"page_id":"foo"}}`} {
		if !strings.Contains(rpc(bearer, "tools/call", bad, 200).Body.String(), "-32602") {
			t.Fatal("accepted invalid tool call")
		}
	}
	if reads != 0 {
		t.Fatal("discovery or rejected call read credentials")
	}
	const valid = `{"name":"ones_search_tasks","arguments":{"mine":true}}`
	if !strings.Contains(rpc(bearer, "tools/call", valid, 200).Body.String(), "example") {
		t.Fatal("missing service result")
	}
	status.Store(500)
	if !strings.Contains(rpc(bearer, "tools/call", valid, 200).Body.String(), `"isError":true`) {
		t.Fatal("runtime failure returned success")
	}
	if err := store.Delete(ctx, testUserID); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(rpc(bearer, "tools/call", valid, 200).Body.String(), "Personal account unavailable") {
		t.Fatal("deleted credential still in use")
	}
	var role string
	dbfx.QueryRow(t, `SELECT role FROM member WHERE user_id=$1 AND workspace_id=$2`, testUserID, testWorkspaceID).Scan(&role)
	dbfx.Exec(t, `UPDATE member SET role='guest' WHERE user_id=$1 AND workspace_id=$2`, testUserID, testWorkspaceID)
	t.Cleanup(func() {
		dbfx.Exec(t, `UPDATE member SET role=$3 WHERE user_id=$1 AND workspace_id=$2`, testUserID, testWorkspaceID, role)
	})
	rpc(bearer, "tools/call", valid, 403)
	dbfx.Exec(t, `UPDATE member SET role=$3 WHERE user_id=$1 AND workspace_id=$2`, testUserID, testWorkspaceID, role)
	other := dbfx.User(t, "Other", "poisson-"+uuid.NewString()+"@example.test")
	dbfx.Exec(t, `UPDATE chat_session SET creator_id=$1 WHERE id=$2`, other, chat)
	rpc(bearer, "tools/call", valid, 403)
	dbfx.Exec(t, `UPDATE chat_session SET creator_id=$1 WHERE id=$2`, testUserID, chat)
	for _, change := range []struct{ set, undo string }{
		{`status='completed'`, `status='running'`}, {`delegated_from_task_id=id`, `delegated_from_task_id=NULL`}, {`context=context-'private_query_sender'`, `context=jsonb_set(context,'{private_query_sender}',to_jsonb(originator_user_id::text))`}, {`context=jsonb_set(context,'{chat_input_actor_type}','"agent"')`, `context=jsonb_set(context,'{chat_input_actor_type}','"member"')`},
	} {
		dbfx.Exec(t, `UPDATE agent_task_queue SET `+change.set+` WHERE id=$1`, sent.TaskID)
		rpc(bearer, "tools/call", valid, 403)
		dbfx.Exec(t, `UPDATE agent_task_queue SET `+change.undo+` WHERE id=$1`, sent.TaskID)
	}
	bindChatSessionToChannel(t, agent, chat, "room-"+uuid.NewString())
	rpc(bearer, "tools/call", valid, 403)
	dbfx.Exec(t, `UPDATE channel_chat_session_binding SET retired_at=now() WHERE chat_session_id=$1`, chat)
	rpc(bearer, "tools/call", valid, 403)
	dbfx.Exec(t, `DELETE FROM channel_chat_session_binding WHERE chat_session_id=$1`, chat)
	rpc(bearer, "ping", "{}", 200)
	dbfx.Exec(t, `UPDATE agent_task_queue SET dispatched_at=dispatched_at+interval '1 second' WHERE id=$1`, sent.TaskID)
	rpc(bearer, "tools/call", valid, 403)
	if calls.Load() != 2 || reads != 3 {
		t.Fatal("unauthorized call reached personal credentials")
	}
}

func TestPoissonQueryIssueClaim(t *testing.T) {
	ctx := t.Context()
	agent, runtime, daemon := createRuntimeGuardAgent(t, ctx)
	issue := dbfx.Issue(t, "ones issue")
	taskID := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id":          runtime,
		"issue_id":            issue,
		"status":              "running",
		"originator_user_id":  testUserID,
		"accountable_user_id": testUserID,
		"dispatched_at":       testutil.Raw("now()"),
	})
	const origin = "https://multica.example"
	old := testHandler.poissonQuery
	t.Cleanup(func() { testHandler.poissonQuery = old })
	if err := testHandler.ConfigurePoissonRuntimeQuery(origin, runtime, []byte(strings.Repeat("ad", 32)), func(context.Context, string) (string, string, error) {
		return "", "", nil
	}, func(context.Context, string, []byte) ([]byte, error) {
		return nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	task, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(taskID))
	if err != nil {
		t.Fatal(err)
	}
	overlay := testHandler.addPoissonQueryForClaim(ctx, task, nil, daemonws.ClientIdentity{
		RuntimeIDs:       []string{runtime},
		PersonalVerified: true,
		DaemonID:         daemon,
	})
	if !strings.Contains(string(overlay), "poisson-services") || !strings.Contains(string(overlay), "/api/poisson/mcp") {
		t.Fatalf("issue claim missing poisson-services: %s", overlay)
	}
	run, ok := testHandler.poissonRun(ctx, taskID)
	if !ok || run.Issue != issue || run.Chat != "" || run.User != testUserID {
		t.Fatalf("issue run = %+v ok=%v", run, ok)
	}
	dbfx.Exec(t, `UPDATE agent_task_queue SET originator_user_id=NULL WHERE id=$1`, taskID)
	if _, ok := testHandler.poissonRun(ctx, taskID); ok {
		t.Fatal("issue task without an originator was authorized")
	}
}

func TestPoissonQueryIssueClaimWithoutLocalPoissonRuntime(t *testing.T) {
	ctx := t.Context()
	agent, taskRuntime, daemon := createRuntimeGuardAgent(t, ctx)
	poissonRuntime := dbfx.Runtime(t, "poisson-query-host", testutil.Cols{"provider": "dsh", "daemon_id": daemon})
	issue := dbfx.Issue(t, "gitlab projects")
	taskID := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id":          taskRuntime,
		"issue_id":            issue,
		"status":              "running",
		"originator_user_id":  testUserID,
		"accountable_user_id": testUserID,
		"dispatched_at":       testutil.Raw("now()"),
	})
	const origin = "https://multica.example"
	old := testHandler.poissonQuery
	t.Cleanup(func() { testHandler.poissonQuery = old })
	if err := testHandler.ConfigurePoissonRuntimeQuery(origin, poissonRuntime, []byte(strings.Repeat("bd", 32)), func(context.Context, string) (string, string, error) {
		return "", "", nil
	}, func(context.Context, string, []byte) ([]byte, error) {
		return nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	task, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(taskID))
	if err != nil {
		t.Fatal(err)
	}
	overlay := testHandler.addPoissonQueryForClaim(ctx, task, nil, daemonws.ClientIdentity{
		RuntimeIDs:       []string{taskRuntime},
		PersonalVerified: true,
		DaemonID:         daemon,
	})
	if !strings.Contains(string(overlay), "poisson-services") {
		t.Fatalf("expected poisson-services on task runtime without local poisson runtime: %s", overlay)
	}
}
