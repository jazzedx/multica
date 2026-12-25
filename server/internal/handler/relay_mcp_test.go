package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/testutil"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestRelayIssuePrincipal(t *testing.T) {
	ctx := t.Context()
	agent, runtime, _ := createRuntimeGuardAgent(t, ctx)
	issue := dbfx.Issue(t, "relay issue", testutil.Cols{"assignee_type": "agent", "assignee_id": agent})
	comment := dbfx.Comment(t, issue, "please review")
	otherIssue := dbfx.Issue(t, "another issue")
	unrelated := dbfx.Comment(t, otherIssue, "another discussion")
	for _, tc := range []struct {
		name    string
		cols    testutil.Cols
		allowed bool
	}{
		{"member assignment", nil, true},
		{"creator alone", testutil.Cols{"initiator_user_id": nil}, false},
		{"different initiator", testutil.Cols{"initiator_user_id": uuid.NewString()}, false},
		{"trigger owner", testutil.Cols{"originator_source": "trigger_owner"}, false},
		{"delegated without evidence", testutil.Cols{"originator_source": "delegation", "delegated_from_task_id": uuid.NewString(), "initiator_user_id": nil, "trigger_evidence_kind": nil, "trigger_evidence_ref_id": nil}, false},
		{"delegated assignment", testutil.Cols{"originator_source": "delegation", "delegated_from_task_id": uuid.NewString(), "initiator_user_id": nil, "trigger_evidence_kind": "issue_assignment", "trigger_evidence_ref_id": issue}, true},
		{"rerun without issue evidence", testutil.Cols{"rerun_of_task_id": uuid.NewString(), "trigger_evidence_kind": nil, "trigger_evidence_ref_id": nil}, false},
		{"member issue rerun", testutil.Cols{"rerun_of_task_id": uuid.NewString(), "trigger_evidence_kind": "issue_assignment", "trigger_evidence_ref_id": issue}, true},
		{"member issue rerun from comment task", testutil.Cols{"rerun_of_task_id": uuid.NewString(), "trigger_evidence_kind": "issue_assignment", "trigger_evidence_ref_id": issue, "trigger_comment_id": comment}, true},
		{"member comment", testutil.Cols{"initiator_user_id": nil, "trigger_comment_id": comment, "trigger_evidence_kind": "comment", "trigger_evidence_ref_id": comment}, true},
		{"manual issue work", testutil.Cols{"initiator_user_id": nil, "trigger_evidence_kind": nil, "trigger_evidence_ref_id": nil, "trigger_comment_id": nil}, true},
		{"another issue comment", testutil.Cols{"trigger_comment_id": unrelated, "trigger_evidence_kind": "comment", "trigger_evidence_ref_id": unrelated}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cols := testutil.Cols{"runtime_id": runtime, "issue_id": issue, "status": "running", "dispatched_at": testutil.Raw("now()"), "originator_user_id": testUserID, "accountable_user_id": testUserID, "initiator_user_id": testUserID, "originator_source": "direct_human", "trigger_evidence_kind": "issue_assignment", "trigger_evidence_ref_id": issue}
			for k, v := range tc.cols {
				cols[k] = v
			}
			task := dbfx.Task(t, agent, cols)
			run, ok := testHandler.relayTaskPrincipal(ctx, task)
			if ok != tc.allowed || ok && (run.User != testUserID || run.Issue != issue) {
				t.Errorf("relay principal allowed = %v, want %v", ok, tc.allowed)
			}
		})
	}
}

const relayTestOrigin = "https://multica.example"

func TestRelayAdapterSupersedesPoissonTools(t *testing.T) {
	ctx := t.Context()
	agent, runtime, _ := createRuntimeGuardAgent(t, ctx)
	issue := dbfx.Issue(t, "aggregated tools")
	task := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "originator_user_id": testUserID, "accountable_user_id": testUserID, "originator_source": "direct_human", "status": "running", "dispatched_at": testutil.Raw("now()")})
	old := testHandler.poissonQuery
	t.Cleanup(func() { testHandler.poissonQuery = old })
	enableAgentSecretsForTest(t, 7)
	reads, calls := 0, 0
	gateway := &poissonQueryGateway{
		runtimeID: runtime, signingKey: []byte(strings.Repeat("t", 32)),
		getAccount: func(context.Context, string) (string, string, error) {
			reads++
			return "test-member", "test-value", nil
		},
		dispatch: func(context.Context, string, []byte) ([]byte, error) {
			calls++
			return []byte(`{"ok":true}`), nil
		},
	}
	testHandler.poissonQuery = gateway
	run, ok := testHandler.poissonRun(ctx, task)
	if !ok {
		t.Fatal("unknown run")
	}
	claims := poissonClaims{Run: run, RegisteredClaims: jwt.RegisteredClaims{Issuer: "multica-poisson-query", ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))}}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(gateway.signingKey)
	if err != nil {
		t.Fatal(err)
	}
	rpc := func(method, params string) string {
		t.Helper()
		req := httptest.NewRequest("POST", relayTestOrigin+poissonMCPPath, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+params+`}`))
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		testHandler.PoissonQueryMCP(w, req)
		if w.Code != 200 {
			t.Fatalf("%s status %d", method, w.Code)
		}
		return w.Body.String()
	}
	check := func(tool string, available bool) {
		t.Helper()
		list := rpc("tools/list", "{}")
		if strings.Contains(list, `"name":"`+tool+`"`) != available || !strings.Contains(list, `"name":"gitlab_whoami"`) {
			t.Errorf("wrong listing for %s (expected available=%t)", tool, available)
		}
		beforeReads, beforeCalls := reads, calls
		response := rpc("tools/call", `{"name":"`+tool+`","arguments":{}}`)
		if (reads == beforeReads+1) != available || (calls == beforeCalls+1) != available || strings.Contains(response, `"code":-32602`) == available {
			t.Errorf("wrong call result for %s (expected available=%t)", tool, available)
		}
	}
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "adapter station", "platform": "linux", "credential_hash": auth.HashToken(uuid.NewString())})
	for _, tc := range []struct{ adapter, tool string }{{"ones", "ones_search_tasks"}, {"ones-wiki", "wiki_tool_info"}, {"confluence", "confluence_search_pages"}, {"sonarqube", "sonarqube_search_projects"}} {
		check(tc.tool, true)
		config := `{"type":"relay-adapter","adapter":"` + tc.adapter + `"}`
		plain, sealed, err := testHandler.sealWorkspaceMcpServerConfig(parseUUID(testWorkspaceID), []byte(config))
		if err != nil || len(sealed) == 0 || plain != nil {
			t.Fatal("could not seal adapter config")
		}
		resource := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{"workspace_id": testWorkspaceID, "relay_id": station, "name": tc.adapter, "config": nil, "config_sealed": sealed})
		check(tc.tool, false)
		check("gitlab_whoami", true)
		dbfx.InsertNoID(t, "agent_mcp_server", testutil.Cols{"agent_id": agent, "server_id": resource, "enabled": false}, "agent_id=$1 AND server_id=$2", agent, resource)
		gateway.syncAgent = agent
		check(tc.tool, false)
		dbfx.Exec(t, `UPDATE workspace_relay SET revoked_at=now(), credential_hash=NULL WHERE id=$1`, station)
		check(tc.tool, false)
		dbfx.Exec(t, `UPDATE workspace_relay SET revoked_at=NULL WHERE id=$1`, station)
		dbfx.Exec(t, `DELETE FROM agent_mcp_server WHERE server_id=$1`, resource)
		second := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{"workspace_id": testWorkspaceID, "relay_id": station, "name": tc.adapter + "-second", "config": config})
		dbfx.Exec(t, `DELETE FROM workspace_mcp_server WHERE id=$1`, resource)
		check(tc.tool, false)
		dbfx.Exec(t, `DELETE FROM workspace_mcp_server WHERE id=$1`, second)
		gateway.syncAgent = ""
		check(tc.tool, true)
	}
}

func TestRelayMCPPrivateClaim(t *testing.T) {
	ctx := t.Context()
	agent, chat, runtime, daemon := setupDirectChatSession(t, context.WithoutCancel(ctx), "relay tools")
	oldQuery, oldPublic, oldSessions, oldAccounts := testHandler.poissonQuery, testHandler.cfg.PublicURL, testHandler.RelaySessions, testHandler.PoissonAccounts
	t.Cleanup(func() {
		testHandler.poissonQuery, testHandler.cfg.PublicURL, testHandler.RelaySessions, testHandler.PoissonAccounts = oldQuery, oldPublic, oldSessions, oldAccounts
	})
	testHandler.poissonQuery = nil
	testHandler.cfg.PublicURL = relayTestOrigin
	testHandler.RelaySessions = relay.NewSessions(testPool)
	t.Setenv("JWT_SECRET", strings.Repeat("s", 32))
	t.Setenv("APP_ENV", "production")
	t.Setenv("FRONTEND_ORIGIN", relayTestOrigin)
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("SMTP_HOST", "smtp.example.test")
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY", strings.Repeat("ab", 32))
	t.Setenv("MULTICA_POISSON_ACCOUNT_KEY_FILE", "")
	testHandler.PoissonAccounts = poissonaccount.FromEnv(testPool, relayTestOrigin, relayTestOrigin)
	hash := auth.HashToken(uuid.NewString())
	station := dbfx.Insert(t, "workspace_relay", testutil.Cols{"id": uuid.NewString(), "workspace_id": testWorkspaceID, "name": "station", "platform": "linux", "credential_hash": hash})
	const target = "https://tools.example.test/mcp"
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"`+station+`":["`+target+`","adapter:ones"]}`)
	bind := func(name string, personal bool) string {
		config := `{"type":"http","url":"` + target + `"}`
		if !personal {
			config = `{"type":"http","url":"` + target + `","headers":{"X-Fixture":"fixed-value"}}`
		}
		id := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{"workspace_id": testWorkspaceID, "relay_id": station, "name": name, "config": config, "personal_auth": personal})
		dbfx.InsertNoID(t, "agent_mcp_server", testutil.Cols{"agent_id": agent, "server_id": id}, "agent_id=$1 AND server_id=$2", agent, id)
		return id
	}
	personal, fixed := bind("personal", true), bind("fixed", false)
	adapter := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{"workspace_id": testWorkspaceID, "relay_id": station, "name": "adapter", "config": `{"type":"relay-adapter","adapter":"ones"}`, "personal_auth": true})
	dbfx.InsertNoID(t, "agent_mcp_server", testutil.Cols{"agent_id": agent, "server_id": adapter}, "agent_id=$1 AND server_id=$2", agent, adapter)
	user, err := testHandler.Queries.GetUser(ctx, parseUUID(testUserID))
	if err != nil {
		t.Fatal(err)
	}
	login, err := testHandler.issueJWT(user, true)
	if err != nil {
		t.Fatal(err)
	}
	cookies := httptest.NewRecorder()
	if err := auth.SetAuthCookies(cookies, login); err != nil {
		t.Fatal(err)
	}
	send := func(csrf bool) string {
		req := withURLParam(withChatTestWorkspaceCtx(t, newRequest("POST", relayTestOrigin+"/messages", map[string]any{"content": "list tools"})), "sessionId", chat)
		for _, c := range cookies.Result().Cookies() {
			req.AddCookie(c)
			if csrf && c.Name == auth.SessionCSRFCookieName {
				req.Header.Set(auth.CSRFHeaderName, c.Value)
			}
		}
		var sent SendChatMessageResponse
		testutil.Call(t, testHandler.SendChatMessage, req).Want(201).JSON(&sent)
		return sent.TaskID
	}
	unstamped := send(false)
	var stamped bool
	dbfx.QueryRow(t, `SELECT context ? 'private_query_sender' FROM agent_task_queue WHERE id=$1`, unstamped).Scan(&stamped)
	if stamped {
		t.Fatal("private sender stamp requires valid CSRF")
	}
	dbfx.Exec(t, `UPDATE agent_task_queue SET status='completed' WHERE id=$1`, unstamped)
	task := send(true)
	type transport struct {
		URL     string
		Headers map[string]string
	}
	claim := func(taskID string, expected map[string]string) map[string]transport {
		t.Helper()
		req := newOwnerDaemonRequest("GET", relayTestOrigin+"/api/daemon/ws", nil)
		identity, ok := testHandler.buildDaemonWebSocketIdentity(httptest.NewRecorder(), req, []string{runtime}, testUserID)
		if !ok {
			t.Fatal("daemon identity")
		}
		identity.PersonalVerified = true
		body, err := json.Marshal(map[string]any{"daemon_id": daemon, "runtime_ids": []string{runtime}, "max_tasks": 1})
		if err != nil {
			t.Fatal(err)
		}
		code, raw, err := testHandler.DaemonRPCHandler(ctx, identity, "tasks.claim", body)
		var result struct {
			Tasks []struct {
				ID    string
				Agent struct {
					Instructions string
					MCP          struct {
						Servers map[string]transport `json:"mcpServers"`
					} `json:"mcp_config"`
				}
			}
		}
		decoded := json.Unmarshal(raw, &result) == nil
		expectedTask := len(result.Tasks) == 1 && result.Tasks[0].ID == taskID
		if err != nil || code != 200 || !decoded || !expectedTask {
			t.Fatalf("claim status=%d rpc_ok=%t decoded=%t tasks=%d expected_task=%t", code, err == nil, decoded, len(result.Tasks), expectedTask)
		}
		// Only the two private process environment entries may carry the
		// initiating member's secret. Check the entire wire response.
		sanitized := raw
		for _, key := range []string{poissonDomainPasswordEnv, poissonDomainPassEnv} {
			sanitized = bytes.Replace(sanitized, []byte(`"`+key+`":"fixture-secret"`), nil, 1)
		}
		if bytes.Contains(raw, []byte("fixed-value")) || bytes.Contains(sanitized, []byte("fixture-secret")) {
			t.Fatal("claim included upstream credentials outside the private environment")
		}
		if taskID == task && expected["fixed"] != "" && len(expected) == 1 && !strings.Contains(result.Tasks[0].Agent.Instructions, "personal account") {
			t.Error("missing actionable account notice")
		}
		servers := result.Tasks[0].Agent.MCP.Servers
		for name, id := range expected {
			parsed, err := url.Parse(servers[name].URL)
			if err != nil || parsed.Path != "/api/relay/mcp/"+id || parsed.Query().Get("task") != taskID || !strings.HasPrefix(servers[name].Headers["Authorization"], "Bearer ") {
				t.Fatalf("missing %s relay transport", name)
			}
		}
		return servers
	}
	without := claim(task, map[string]string{"fixed": fixed})
	if len(without) != 1 {
		t.Error("unbound member received personal tools")
	}
	if err := testHandler.PoissonAccounts.Set(ctx, testUserID, "test-member", "fixture-secret"); err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, "DELETE FROM user_poisson_account WHERE user_id=$1", testUserID)
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='queued', dispatched_at=NULL WHERE id=$1", task)
	servers := claim(task, map[string]string{"personal": personal, "fixed": fixed, "adapter": adapter})
	if err := testHandler.PoissonAccounts.Delete(ctx, testUserID); err != nil {
		t.Fatal(err)
	}
	post := func(id, bearer string, want int, reason string) {
		t.Helper()
		w := postTestRelayMCP(id, bearer)
		var response struct{ Error string }
		_ = json.Unmarshal(w.Body.Bytes(), &response)
		if w.Code != want || response.Error != reason {
			t.Errorf("broker status %d, expected %d and %q (reason matched: %v)", w.Code, want, reason, response.Error == reason)
		}
	}
	personalAuth, fixedAuth := servers["personal"].Headers["Authorization"], servers["fixed"].Headers["Authorization"]
	privateProject := dbfx.Project(t, "newly private", testutil.Cols{"visibility": "private"})
	dbfx.Exec(t, `UPDATE chat_session SET project_id=$1 WHERE id=$2`, privateProject, chat)
	post(personal, personalAuth, 403, "relay access denied")
	dbfx.Exec(t, `UPDATE chat_session SET project_id=NULL WHERE id=$1`, chat)

	post(fixed, personalAuth, 401, "invalid relay credential")
	post(personal, personalAuth, 403, "personal account required")
	if err := testHandler.PoissonAccounts.Set(ctx, testUserID, "test-member", "fixture-secret"); err != nil {
		t.Fatal(err)
	}
	dbfx.Cleanup(t, `DELETE FROM user_poisson_account WHERE user_id=$1`, testUserID)
	post(personal, personalAuth, 502, "relay upstream unavailable")
	for _, method := range []string{"initialize", "notifications/initialized", "tools/list"} {
		w := postTestRelayMethod(adapter, servers["adapter"].Headers["Authorization"], method)
		if w.Code < 200 || w.Code >= 300 || (method == "tools/list" && !strings.Contains(w.Body.String(), `"tools":[]`)) {
			t.Errorf("offline discovery %s failed with %d", method, w.Code)
		}
		if w := postTestRelayMethod(personal, fixedAuth, method); w.Code != 401 {
			t.Fatal("bad credential bypassed auth")
		}
	}
	t.Run("station responses", func(t *testing.T) {
		exchange := relayTestExchange(t, station, hash)
		for _, tc := range []struct {
			upstream, expected int
			reason             string
		}{{200, 200, ""}, {401, 401, "relay upstream access denied"}, {403, 403, "relay upstream access denied"}, {500, 502, "relay upstream unavailable"}} {
			w, req := exchange(personal, personalAuth, tc.upstream)
			if req.Auth.Mode != "personal" || req.Auth.Username != "test-member" || req.Auth.Secret != "fixture-secret" || len(req.Auth.Headers) != 0 {
				t.Fatal("incorrect personal identity")
			}
			var body struct{ Error string }
			if w.Code != tc.expected || json.Unmarshal(w.Body.Bytes(), &body) != nil || body.Error != tc.reason || strings.Contains(w.Body.String(), "fixture-secret") || (tc.expected == 200 && w.Body.String() != `{"tools":[]}`) {
				t.Fatalf("unexpected broker reply to upstream status %d", tc.upstream)
			}
		}
		w, req := exchange(fixed, fixedAuth, 200)
		if w.Code != 200 || req.Auth.Mode != "fixed" || req.Auth.Username != "" || req.Auth.Secret != "" || req.Auth.Headers["X-Fixture"] != "fixed-value" {
			t.Fatal("incorrect fixed identity")
		}
		if w, _ := exchange(fixed, fixedAuth, 200, "station-token"); w.Code != 502 {
			t.Fatalf("token issued on a fixed call returned %d", w.Code)
		}

		dbfx.Cleanup(t, `DELETE FROM user_poisson_service_token WHERE user_id=$1`, testUserID)
		adapterAuth := servers["adapter"].Headers["Authorization"]
		cached := func() int {
			return dbfx.Count(t, `SELECT count(*) FROM user_poisson_service_token WHERE user_id=$1`, testUserID)
		}
		if w, req := exchange(adapter, adapterAuth, 200, "station-token"); w.Code != 200 || req.Auth.Token != "" || cached() != 1 {
			t.Fatalf("first adapter call: status %d, sent token %t, cached %d", w.Code, req.Auth.Token != "", cached())
		}
		var sealed []byte
		dbfx.QueryRow(t, `SELECT sealed_token FROM user_poisson_service_token WHERE user_id=$1`, testUserID).Scan(&sealed)
		if bytes.Contains(sealed, []byte("station-token")) {
			t.Fatal("service token stored in plaintext")
		}
		if _, req := exchange(adapter, adapterAuth, 200); req.Auth.Token != "station-token" {
			t.Fatal("cached service token not reused")
		}
		if _, req := exchange(personal, personalAuth, 200); req.Auth.Token != "" {
			t.Fatal("service token sent to a non-adapter resource")
		}
		service := onesService(station, adapter)
		if testHandler.PoissonAccounts.BindToken(ctx, testUserID, service, "test-member", "old-secret", "stale") == nil {
			t.Fatal("saved a grant for a stale account")
		}
		if err := testHandler.PoissonAccounts.BindToken(ctx, testUserID, service, "test-member", "fixture-secret", "member-grant"); err != nil {
			t.Fatal(err)
		}
		if w, req := exchange(adapter, adapterAuth, 200); w.Code != 200 || req.Auth.PAT != "member-grant" || req.Auth.Token != "" || req.Auth.Secret != "" || req.Auth.Username != "" {
			t.Fatal("expected an isolated personal grant")
		}
		for _, other := range []string{onesService(uuid.NewString(), adapter), onesService(station, uuid.NewString())} {
			if token, err := testHandler.PoissonAccounts.Token(ctx, testUserID, other, "test-member"); err != nil || token != "" {
				t.Fatal("grant escaped its station or resource")
			}
		}
		if token, err := testHandler.PoissonAccounts.Token(ctx, uuid.NewString(), service, "test-member"); err != nil || token != "" {
			t.Fatal("grant escaped its owner")
		}
		if err := testHandler.PoissonAccounts.DeleteToken(ctx, testUserID, service); err != nil {
			t.Fatal(err)
		}
		if _, req := exchange(adapter, adapterAuth, 200); req.Auth.PAT != "" || req.Auth.Token != "station-token" {
			t.Fatal("revocation affected the wrong grant")
		}
		if err := testHandler.PoissonAccounts.Set(ctx, testUserID, "test-member", "fixture-secret"); err != nil {
			t.Fatal(err)
		}
		if _, req := exchange(adapter, adapterAuth, 200); req.Auth.Token != "" || cached() != 0 {
			t.Fatal("rebinding the account kept its service tokens")
		}
	})
	t.Run("routed personal calls", func(t *testing.T) {
		testMCPRelayFallback(t, station, hash, adapter, servers["adapter"].Headers["Authorization"])
	})
	if err := testHandler.PoissonAccounts.Delete(ctx, testUserID); err != nil {
		t.Fatal(err)
	}
	post(personal, personalAuth, 403, "personal account required")
	post(fixed, fixedAuth, 502, "relay upstream unavailable")
	issue := dbfx.Issue(t, "assigned issue", testutil.Cols{"assignee_type": "agent", "assignee_id": agent})
	assignment := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "accountable_user_id": testUserID, "initiator_user_id": testUserID, "originator_user_id": testUserID, "originator_source": "direct_human", "trigger_evidence_kind": "issue_assignment", "trigger_evidence_ref_id": issue, "status": "queued"})
	if err := testHandler.PoissonAccounts.Set(ctx, testUserID, "test-member", "fixture-secret"); err != nil {
		t.Fatal(err)
	}
	assigned := claim(assignment, map[string]string{"personal": personal})["personal"].Headers["Authorization"]
	post(personal, assigned, 502, "relay upstream unavailable")
	dbfx.Exec(t, `UPDATE issue SET assignee_type=NULL, assignee_id=NULL WHERE id=$1`, issue)
	post(personal, assigned, 403, "relay access denied")
	dbfx.Exec(t, `UPDATE agent_task_queue SET status='completed' WHERE id=$1`, assignment)
	comment := dbfx.Comment(t, issue, "request review")
	commented := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "accountable_user_id": testUserID, "originator_user_id": testUserID, "originator_source": "direct_human", "trigger_evidence_kind": "comment", "trigger_comment_id": comment, "trigger_evidence_ref_id": comment, "status": "queued"})
	mentioned := claim(commented, map[string]string{"personal": personal})["personal"].Headers["Authorization"]
	post(personal, mentioned, 502, "relay upstream unavailable")
	dbfx.Exec(t, `UPDATE issue SET project_id=$1 WHERE id=$2`, privateProject, issue)
	post(personal, mentioned, 403, "relay access denied")
	dbfx.Exec(t, `UPDATE agent_task_queue SET status='completed' WHERE id=$1`, commented)
	automatic := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": dbfx.Issue(t, "scheduled issue"), "originator_source": "trigger_owner", "accountable_user_id": testUserID, "status": "queued"})
	automaticServers := claim(automatic, map[string]string{"fixed": fixed})
	if _, ok := automaticServers["personal"]; ok {
		t.Fatal("automatic task received a personal resource")
	}
	post(fixed, automaticServers["fixed"].Headers["Authorization"], 502, "relay upstream unavailable")
	dbfx.Exec(t, `DELETE FROM agent_mcp_server WHERE agent_id=$1 AND server_id=$2`, agent, fixed)
	post(fixed, fixedAuth, 403, "relay access denied")
	dbfx.Exec(t, `UPDATE agent_task_queue SET status='queued', dispatched_at=NULL WHERE id=$1`, task)
	next := claim(task, map[string]string{"personal": personal})
	post(personal, personalAuth, 403, "relay access denied")
	dbfx.Cleanup(t, `INSERT INTO member (workspace_id,user_id,role) VALUES ($1,$2,'owner') ON CONFLICT DO NOTHING`, testWorkspaceID, testUserID)
	dbfx.Exec(t, `DELETE FROM member WHERE workspace_id=$1 AND user_id=$2`, testWorkspaceID, testUserID)
	post(personal, next["personal"].Headers["Authorization"], 403, "relay access denied")
}

func postTestRelayMCP(id, bearer string) *httptest.ResponseRecorder {
	return postTestRelayMethod(id, bearer, "tools/call")
}

func postTestRelayMethod(id, bearer, method string) *httptest.ResponseRecorder {
	req := withURLParam(httptest.NewRequest("POST", relayTestOrigin+"/api/relay/mcp/"+id, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"`+method+`"}`)), "resourceID", id)
	req.Header.Set("Authorization", bearer)
	w := httptest.NewRecorder()
	testHandler.RelayMCP(w, req)
	return w
}

// Exercise the broker and both station sockets with an in-process upstream.
func relayTestExchange(t *testing.T, station, hash string) func(string, string, int, ...string) (*httptest.ResponseRecorder, wire.Request) {
	t.Helper()
	exchange := relayTestCall(t, station, hash)
	return func(resource, bearer string, status int, issued ...string) (*httptest.ResponseRecorder, wire.Request) {
		payload := `{"tools":[]}`
		if status != 200 {
			payload = `{"internal":"fixture-secret"}`
		}
		return exchange(resource, func() *httptest.ResponseRecorder { return postTestRelayMCP(resource, bearer) }, status, payload, issued...)
	}
}

func relayTestCall(t *testing.T, station, hash string) func(string, func() *httptest.ResponseRecorder, int, string, ...string) (*httptest.ResponseRecorder, wire.Request) {
	t.Helper()
	sessions := testHandler.RelaySessions
	ws, id := parseUUID(testWorkspaceID), parseUUID(station)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/control" {
			sessions.Connect(w, r, ws, id, hash)
			return
		}
		sessions.AcceptCall(w, r, ws, id, strings.TrimPrefix(r.URL.Path, "/call/"))
	}))
	t.Cleanup(server.Close)
	dial := func(path string) *websocket.Conn {
		t.Helper()
		d := websocket.Dialer{TLSClientConfig: server.Client().Transport.(*http.Transport).TLSClientConfig}
		c, res, err := d.Dial("wss"+strings.TrimPrefix(server.URL, "https")+path, nil)
		if res != nil {
			res.Body.Close()
		}
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	control := dial("/control")
	t.Cleanup(func() { control.Close() })
	deadline := time.Now().Add(3 * time.Second)
	for dbfx.Count(t, `SELECT count(*) FROM workspace_relay WHERE id=$1 AND session_id IS NOT NULL`, station) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("station registration timed out")
		}
		time.Sleep(5 * time.Millisecond)
	}
	return func(resource string, call func() *httptest.ResponseRecorder, status int, payload string, issued ...string) (*httptest.ResponseRecorder, wire.Request) {
		t.Helper()
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- call() }()
		var invoke wire.Invoke
		control.SetReadDeadline(time.Now().Add(3 * time.Second))
		if err := control.ReadJSON(&invoke); err != nil {
			t.Fatal(err)
		}
		data := dial("/call/" + invoke.ID)
		defer data.Close()
		data.SetReadDeadline(time.Now().Add(3 * time.Second))
		var meta wire.Request
		// A new site connection generates its resource ID at sign-in.
		if err := data.ReadJSON(&meta); err != nil || (resource != "" && meta.ResourceID != resource) ||
			(resource == "" && uuid.Validate(meta.ResourceID) != nil) {
			t.Fatal("missing station request", err)
		}
		kind, _, err := data.ReadMessage()
		if err != nil || kind != websocket.BinaryMessage {
			t.Fatal("missing RPC body", err)
		}
		var end wire.End
		if err := data.ReadJSON(&end); err != nil || end.Type != "end" {
			t.Fatal("missing request boundary", err)
		}
		response := wire.Response{Type: "response", Status: status, ContentType: "application/json"}
		if len(issued) > 0 {
			response.Token = issued[0]
		}
		if err := data.WriteJSON(response); err != nil {
			t.Fatal(err)
		}
		// The broker can close a denied exchange as soon as it receives its status.
		_ = data.WriteMessage(websocket.BinaryMessage, []byte(payload))
		_ = data.WriteJSON(wire.End{Type: "end"})
		select {
		case w := <-done:
			return w, meta
		case <-time.After(3 * time.Second):
			t.Fatal("broker response timed out")
			return nil, meta
		}
	}
}

func TestRelayDiscoveryRetry(t *testing.T) {
	for _, tc := range []struct {
		method       string
		status, want int
	}{
		{"tools/list", 503, 2}, {"tools/list", 403, 1}, {"tools/call", 503, 1}, {"initialize", 503, 1},
	} {
		calls := 0
		res, err := dispatchRelayMCP(t.Context(), tc.method, func() (*http.Response, error) {
			calls++
			status := tc.status
			if calls > 1 {
				status = 200
			}
			return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(""))}, nil
		})
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if calls != tc.want || (tc.want > 1 && res.StatusCode != 200) {
			t.Errorf("%s %d: got %d attempts, final status %d", tc.method, tc.status, calls, res.StatusCode)
		}
	}
}
