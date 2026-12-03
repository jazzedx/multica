package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestPoissonQueryConfiguration(t *testing.T) {
	h := &Handler{}
	token := strings.Repeat("31", 32)
	get := func(context.Context, string) (string, string, error) { return "", "", nil }
	for _, bad := range []struct{ public, endpoint, token string }{
		{"http://public", "https://broker/internal/query", token}, {"https://public", "http://broker/internal/query", token},
		{"https://public", "https://user:pass@broker/internal/query", token}, {"https://public", "https://broker/internal/query?q=x", token},
		{"https://public", "https://broker/different", token}, {"https://public", "https://broker/internal/query", "bad"},
	} {
		if h.ConfigurePoissonQuery(bad.public, bad.endpoint, bad.token, get) == nil || h.poissonQuery != nil {
			t.Fatal("invalid configuration enabled")
		}
	}
	if err := h.ConfigurePoissonQuery("", "", "", nil); err != nil {
		t.Fatal(err)
	}
	health := func(want int, configured bool) {
		w := httptest.NewRecorder()
		h.PoissonQueryHealth(w, httptest.NewRequest("GET", "/api/poisson/health", nil))
		if w.Code != want || !strings.Contains(w.Body.String(), fmt.Sprintf(`"configured":%t`, configured)) {
			t.Fatalf("health response %d %s", w.Code, w.Body.String())
		}
	}
	health(503, false)
	if err := h.ConfigurePoissonQuery("https://public/", "https://broker/internal/query", token, get); err != nil {
		t.Fatal(err)
	}
	health(200, true)
	if h.poissonQuery.client.Transport.(*http.Transport).Proxy != nil {
		t.Fatal("environment proxies enabled")
	}
	if h.poissonQuery.client.CheckRedirect(nil, nil) != http.ErrUseLastResponse {
		t.Fatal("redirects enabled")
	}
}

func TestPoissonQueryPrivateClaim(t *testing.T) {
	ctx := t.Context()
	agent, chat, runtime, _ := setupDirectChatSession(t, ctx, "personal queries")
	const account, password = "fake-alice", "fixture-password"
	token := strings.Repeat("ad", 32)
	var calls atomic.Int32
	var status atomic.Int32
	status.Store(200)
	broker := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var body map[string]json.RawMessage
		if r.Method != "POST" || r.URL.RequestURI() != "/internal/query" || r.Header.Get("Authorization") != "Bearer "+token || json.NewDecoder(r.Body).Decode(&body) != nil || len(body) != 4 || string(body["username"]) != `"fake-alice"` || string(body["password"]) != `"fixture-password"` || string(body["name"]) != `"ones_search_tasks"` || string(body["arguments"]) != `{"mine":true}` {
			t.Error("unexpected private broker request")
		}
		w.WriteHeader(int(status.Load()))
		if status.Load() != 200 {
			fmt.Fprint(w, password)
			return
		}
		fmt.Fprint(w, `{"tasks":["example"]}`)
	}))
	defer broker.Close()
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
	err := testHandler.ConfigurePoissonQuery("https://multica.example", broker.URL+"/internal/query", token, func(_ context.Context, user string) (string, string, error) {
		reads++
		if user != testUserID {
			t.Fatal("used wrong account owner")
		}
		return store.Get(ctx, user)
	})
	if err != nil {
		t.Fatal(err)
	}
	testHandler.poissonQuery.client.Transport.(*http.Transport).TLSClientConfig = broker.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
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
	req := withURLParam(newOwnerDaemonRequest("POST", origin+"/claim", nil), "runtimeId", runtime)
	w := httptest.NewRecorder()
	testHandler.ClaimTaskByRuntime(w, req)
	var claim struct {
		Task struct {
			ID    string `json:"id"`
			Agent struct {
				MCP struct {
					Servers map[string]struct {
						URL     string
						Headers map[string]string
					} `json:"mcpServers"`
				} `json:"mcp_config"`
			} `json:"agent"`
		} `json:"task"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &claim) != nil || claim.Task.ID != sent.TaskID {
		t.Fatalf("unexpected daemon claim status %d", w.Code)
	}
	transport := claim.Task.Agent.MCP.Servers["poisson-services"]
	bearer := transport.Headers["Authorization"]
	if transport.URL != "https://multica.example/api/poisson/mcp" || !strings.HasPrefix(bearer, "Bearer ") || strings.Contains(w.Body.String(), password) || strings.Contains(w.Body.String(), token) || reads != 0 {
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
	if testHandler.allowSync(ctx, run, syncPreview, args) {
		t.Fatal("sync permitted without a pinned daemon")
	}
	g.runtimeID = run.Runtime
	g.dispatch = func(context.Context, string, []byte) ([]byte, error) {
		t.Fatal("unexpected private runtime dispatch")
		return nil, nil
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
	g.syncAgent, g.dispatch = "", nil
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
		t.Fatal("broker failure returned success")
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
