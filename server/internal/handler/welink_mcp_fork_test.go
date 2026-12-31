package handler

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/welinklog"
	"github.com/multica-ai/multica/server/internal/custom/welinkmcp"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type welinkMCPFixture struct {
	wsID      string
	otherWSID string
	alice     string
	bob       string
	agent     string
	runtime   string
	issue     string
	aliceTask string
	bobTask   string
}

func newWelinkMCPFixture(t *testing.T, name string) welinkMCPFixture {
	t.Helper()
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	suffix := fmt.Sprintf("%s-%d", name, time.Now().UnixNano())
	f := welinkMCPFixture{}
	f.wsID = dbfx.Workspace(t, "Welink MCP "+name, "welink-mcp-"+suffix, testutil.Cols{"issue_prefix": "WLM"})
	f.otherWSID = dbfx.Workspace(t, "Welink MCP other "+name, "welink-mcp-other-"+suffix, testutil.Cols{"issue_prefix": "WLO"})
	f.alice = dbfx.User(t, "Welink MCP alice", fmt.Sprintf("welink-mcp-alice-%s@test", suffix))
	f.bob = dbfx.User(t, "Welink MCP bob", fmt.Sprintf("welink-mcp-bob-%s@test", suffix))
	dbfx.Member(t, f.wsID, f.alice, "owner")
	dbfx.Member(t, f.wsID, f.bob, "member")
	f.runtime = dbfx.Runtime(t, "welink-mcp-runtime", testutil.Cols{"workspace_id": f.wsID, "owner_id": f.alice})
	f.agent = dbfx.Agent(t, "WeLink assistant", f.runtime, testutil.Cols{
		"workspace_id": f.wsID, "owner_id": f.alice, "permission_mode": "public_to", "visibility": "workspace",
	})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{
		"agent_id": f.agent, "target_type": "workspace", "target_id": f.wsID, "created_by": f.alice,
	})
	f.issue = dbfx.Issue(t, "brief issue", testutil.Cols{
		"workspace_id": f.wsID, "creator_id": f.alice, "assignee_type": "agent", "assignee_id": f.agent,
	})
	makeTask := func(userID string) string {
		return dbfx.Task(t, f.agent, testutil.Cols{
			"runtime_id":              f.runtime,
			"issue_id":                f.issue,
			"status":                  "running",
			"dispatched_at":           testutil.Raw("now()"),
			"originator_user_id":      userID,
			"initiator_user_id":       userID,
			"accountable_user_id":     userID,
			"originator_source":       "direct_human",
			"trigger_evidence_kind":   "issue_assignment",
			"trigger_evidence_ref_id": f.issue,
		})
	}
	f.aliceTask = makeTask(f.alice)
	f.bobTask = makeTask(f.bob)
	t.Cleanup(func() {
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_delivery_log WHERE workspace_id = ANY($1::uuid[])`, []string{f.wsID, f.otherWSID})
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_push_queue WHERE workspace_id = ANY($1::uuid[])`, []string{f.wsID, f.otherWSID})
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_user_binding WHERE user_id = ANY($1::uuid[])`, []string{f.alice, f.bob})
	})
	return f
}

func (f welinkMCPFixture) bind(t *testing.T, userID, welinkUserID string) {
	t.Helper()
	if err := welink.UpsertBinding(context.Background(), testPool, userID, welinkUserID, "oauth", time.Now()); err != nil {
		t.Fatalf("bind weLink user: %v", err)
	}
}

func welinkMCPTokenForTask(t *testing.T, taskID string) string {
	t.Helper()
	run, ok := testHandler.relayPersonalPrincipalForBroker(context.Background(), taskID)
	if !ok {
		t.Fatalf("task %s has no trusted personal principal", taskID)
	}
	return welinkMCPTokenForRun(t, run)
}

func welinkMCPTokenForRun(t *testing.T, run poissonRun) string {
	t.Helper()
	key, err := welinkMCPKey()
	if err != nil {
		t.Fatal(err)
	}
	claims := welinkMCPClaims{Run: run, RegisteredClaims: jwt.RegisteredClaims{
		Issuer:    welinkMCPIssuer,
		Audience:  jwt.ClaimStrings{welinkMCPIssuer},
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
	}}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func welinkMCPPost(t *testing.T, token, method string, params any) (int, map[string]any) {
	t.Helper()
	body := map[string]any{"jsonrpc": "2.0", "id": 1, "method": method}
	if params != nil {
		body["params"] = params
	}
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "https://multica.test/api/welink/mcp", bytes.NewReader(raw))
	req.TLS = &tls.ConnectionState{}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	testHandler.WelinkMCP(w, req)
	var out map[string]any
	if w.Body.Len() > 0 {
		_ = json.Unmarshal(w.Body.Bytes(), &out)
	}
	return w.Code, out
}

func welinkMCPToolCall(t *testing.T, token, tool string, args map[string]any) (bool, map[string]any) {
	t.Helper()
	code, resp := welinkMCPPost(t, token, "tools/call", map[string]any{"name": tool, "arguments": args})
	if code != http.StatusOK {
		t.Fatalf("tools/call %s: HTTP %d %v", tool, code, resp)
	}
	result, ok := resp["result"].(map[string]any)
	if !ok {
		t.Fatalf("tools/call %s: missing result: %v", tool, resp)
	}
	structured, _ := result["structuredContent"].(map[string]any)
	isError, _ := result["isError"].(bool)
	return isError, structured
}

// welinkMCPToolCallSoft is the goroutine-safe variant of welinkMCPToolCall:
// it never touches *testing.T, so concurrent callers can collect results and
// let the test goroutine assert.
func welinkMCPToolCallSoft(token, tool string, args map[string]any) (bool, map[string]any, int) {
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": tool, "arguments": args},
	})
	if err != nil {
		return true, map[string]any{"code": "encode"}, 0
	}
	req := httptest.NewRequest(http.MethodPost, "https://multica.test/api/welink/mcp", bytes.NewReader(body))
	req.TLS = &tls.ConnectionState{}
	req.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	testHandler.WelinkMCP(w, req)
	var out map[string]any
	if w.Body.Len() > 0 {
		_ = json.Unmarshal(w.Body.Bytes(), &out)
	}
	result, _ := out["result"].(map[string]any)
	structured, _ := result["structuredContent"].(map[string]any)
	isError, _ := result["isError"].(bool)
	return isError, structured, w.Code
}

func (f welinkMCPFixture) queueCount(t *testing.T) int {
	t.Helper()
	var n int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_push_queue WHERE workspace_id = $1`, f.wsID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestWelinkMCP_SendToSelfQueryAndDeliver(t *testing.T) {
	f := newWelinkMCPFixture(t, "send")
	f.bind(t, f.alice, "wl-alice")
	previousAppURL := testHandler.cfg.AppURL
	testHandler.cfg.AppURL = "https://app.test"
	t.Cleanup(func() { testHandler.cfg.AppURL = previousAppURL })
	ctx := context.Background()
	token := welinkMCPTokenForTask(t, f.aliceTask)

	// initialize / tools/list
	code, resp := welinkMCPPost(t, token, "initialize", map[string]any{"protocolVersion": "2025-06-18"})
	if code != http.StatusOK || resp["result"] == nil {
		t.Fatalf("initialize = %d %v", code, resp)
	}
	code, resp = welinkMCPPost(t, token, "tools/list", nil)
	if code != http.StatusOK {
		t.Fatalf("tools/list = %d", code)
	}
	if tools := resp["result"].(map[string]any)["tools"].([]any); len(tools) != 2 {
		t.Fatalf("tools = %d, want 2", len(tools))
	}

	var issueNumber int32
	var issuePrefix string
	if err := testPool.QueryRow(ctx, `SELECT number, (SELECT issue_prefix FROM workspace WHERE id = $2) FROM issue WHERE id = $1`, f.issue, f.wsID).Scan(&issueNumber, &issuePrefix); err != nil {
		t.Fatal(err)
	}
	identifier := fmt.Sprintf("%s-%d", issuePrefix, issueNumber)
	args := map[string]any{
		"title":   "验收简报",
		"content": "3 项变更中，2 项通过，1 项待复核",
		"issue":   identifier,
	}
	isErr, sent := welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, args)
	if isErr {
		t.Fatalf("send rejected: %v", sent)
	}
	deliveryID, _ := sent["delivery_id"].(string)
	if deliveryID == "" || sent["status"] != "queued" || sent["duplicate"] != false || sent["simulated"] != true {
		t.Fatalf("send result = %v", sent)
	}

	var recipient, source, agentID, taskID, initiator, event string
	var payload []byte
	if err := testPool.QueryRow(ctx, `
		SELECT recipient_id, source, agent_id::text, task_id::text, initiator_user_id::text, event, payload
		FROM welink_push_queue WHERE id = $1`, deliveryID).Scan(&recipient, &source, &agentID, &taskID, &initiator, &event, &payload); err != nil {
		t.Fatal(err)
	}
	if recipient != f.alice || initiator != f.alice || source != "agent" || agentID != f.agent || taskID != f.aliceTask || event != welink.EventAgentNotification {
		t.Fatalf("queue row = recipient=%s initiator=%s source=%s agent=%s task=%s event=%s", recipient, initiator, source, agentID, taskID, event)
	}
	var card welink.Payload
	if err := json.Unmarshal(payload, &card); err != nil {
		t.Fatal(err)
	}
	if card.Title != "验收简报" || !strings.HasSuffix(card.URLPath, "/"+identifier) || !strings.Contains(card.URLPath, "/issues/") {
		t.Fatalf("payload = %+v", card)
	}

	// Repeating the same call reuses the delivery.
	isErr, again := welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, args)
	if isErr || again["duplicate"] != true || again["delivery_id"] != deliveryID {
		t.Fatalf("duplicate send = %v", again)
	}
	if n := f.queueCount(t); n != 1 {
		t.Fatalf("queue rows = %d, want 1", n)
	}

	// Delivery state before the worker runs.
	isErr, got := welinkMCPToolCall(t, token, welinkmcp.ToolGetDelivery, map[string]any{"delivery_id": deliveryID})
	if isErr || got["status"] != "queued" {
		t.Fatalf("queued query = %v", got)
	}

	// The existing worker delivers through the mock upstream.
	upstream := &welink.MockUpstream{}
	worker := &welink.Worker{DB: testPool, Sender: welink.NewSender(welink.DefaultConfig(), upstream)}
	if _, err := worker.Once(ctx); err != nil {
		t.Fatal(err)
	}
	calls := upstream.Calls()
	found := false
	for _, call := range calls {
		if len(call.ToUserList) == 1 && call.ToUserList[0] == "wl-alice" && call.MsgTitle == "验收简报" {
			found = true
		}
	}
	if !found {
		t.Fatalf("mock upstream calls = %+v", calls)
	}
	isErr, got = welinkMCPToolCall(t, token, welinkmcp.ToolGetDelivery, map[string]any{"delivery_id": deliveryID})
	if isErr || got["status"] != "simulated" || got["simulated"] != true || got["simulated_at"] == nil || got["note"] == nil {
		t.Fatalf("simulated query = %v", got)
	}
	if _, hasAccepted := got["accepted_at"]; hasAccepted {
		t.Fatalf("mock delivery must not report accepted_at: %v", got)
	}
	if _, hasReason := got["reason"]; hasReason {
		t.Fatalf("simulated delivery should not carry a reason: %v", got)
	}

	// The delivery log exposes the agent source.
	deliveries, err := welinklog.Recent(ctx, testPool, f.wsID)
	if err != nil {
		t.Fatal(err)
	}
	if len(deliveries) != 1 || deliveries[0].Source != "agent" || deliveries[0].AgentID != f.agent || deliveries[0].AgentName != "WeLink assistant" || deliveries[0].TaskID != f.aliceTask || deliveries[0].Status != welink.LogStatusSent {
		t.Fatalf("delivery log = %+v", deliveries)
	}
}

func TestWelinkMCP_TwoMembersSharedAssistantStayIsolated(t *testing.T) {
	f := newWelinkMCPFixture(t, "isolation")
	f.bind(t, f.alice, "wl-alice")
	f.bind(t, f.bob, "wl-bob")
	aliceToken := welinkMCPTokenForTask(t, f.aliceTask)
	bobToken := welinkMCPTokenForTask(t, f.bobTask)

	isErr, aliceSent := welinkMCPToolCall(t, aliceToken, welinkmcp.ToolSendNotification, map[string]any{
		"title": "给 Alice", "content": "只发给本人", "idempotency_key": "same-key",
	})
	if isErr {
		t.Fatalf("alice send = %v", aliceSent)
	}
	isErr, bobSent := welinkMCPToolCall(t, bobToken, welinkmcp.ToolSendNotification, map[string]any{
		"title": "给 Bob", "content": "只发给本人", "idempotency_key": "same-key",
	})
	if isErr {
		t.Fatalf("bob send = %v", bobSent)
	}
	if aliceSent["delivery_id"] == bobSent["delivery_id"] {
		t.Fatalf("two members shared one delivery: %v", aliceSent)
	}
	ctx := context.Background()
	for _, tc := range []struct{ delivery, recipient string }{
		{aliceSent["delivery_id"].(string), f.alice},
		{bobSent["delivery_id"].(string), f.bob},
	} {
		var recipient string
		if err := testPool.QueryRow(ctx, `SELECT recipient_id FROM welink_push_queue WHERE id = $1`, tc.delivery).Scan(&recipient); err != nil {
			t.Fatal(err)
		}
		if recipient != tc.recipient {
			t.Fatalf("delivery %s recipient = %s, want %s", tc.delivery, recipient, tc.recipient)
		}
	}
	// Bob cannot read Alice's delivery.
	isErr, foreign := welinkMCPToolCall(t, bobToken, welinkmcp.ToolGetDelivery, map[string]any{"delivery_id": aliceSent["delivery_id"]})
	if !isErr || foreign["code"] != "delivery_not_found" {
		t.Fatalf("foreign query = %v", foreign)
	}
	// Alice can read her own.
	isErr, own := welinkMCPToolCall(t, aliceToken, welinkmcp.ToolGetDelivery, map[string]any{"delivery_id": aliceSent["delivery_id"]})
	if isErr || own["status"] != "queued" {
		t.Fatalf("own query = %v", own)
	}
}

func TestWelinkMCP_RejectsUnverifiedIdentity(t *testing.T) {
	f := newWelinkMCPFixture(t, "identity")
	f.bind(t, f.alice, "wl-alice")

	// No token.
	if code, _ := welinkMCPPost(t, "", "tools/list", nil); code != http.StatusUnauthorized {
		t.Fatalf("no token = %d, want 401", code)
	}
	// Token signed with a different key.
	bad := jwt.NewWithClaims(jwt.SigningMethodHS256, welinkMCPClaims{Run: poissonRun{Task: f.aliceTask, User: f.alice, Workspace: f.wsID, Agent: f.agent, Runtime: f.runtime}, RegisteredClaims: jwt.RegisteredClaims{
		Issuer: welinkMCPIssuer, Audience: jwt.ClaimStrings{welinkMCPIssuer}, ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
	}})
	badToken, _ := bad.SignedString([]byte("not-the-key"))
	if code, _ := welinkMCPPost(t, badToken, "tools/list", nil); code != http.StatusUnauthorized {
		t.Fatalf("bad signature = %d, want 401", code)
	}

	// A task that is no longer active cannot send.
	ctx := context.Background()
	if _, err := testPool.Exec(ctx, `UPDATE agent_task_queue SET status = 'completed' WHERE id = $1`, f.aliceTask); err != nil {
		t.Fatal(err)
	}
	live, ok := testHandler.relayPersonalPrincipalForBroker(ctx, f.aliceTask)
	if ok {
		t.Fatalf("completed task still resolved a principal: %+v", live)
	}
	staleToken := welinkMCPTokenForRun(t, poissonRun{Task: f.aliceTask, User: f.alice, Workspace: f.wsID, Agent: f.agent, Runtime: f.runtime})
	if code, _ := welinkMCPPost(t, staleToken, "tools/list", nil); code != http.StatusForbidden {
		t.Fatalf("stale task = %d, want 403", code)
	}

	// A token naming a member who is not in the workspace is rejected.
	if _, err := testPool.Exec(ctx, `UPDATE agent_task_queue SET status = 'running' WHERE id = $1`, f.aliceTask); err != nil {
		t.Fatal(err)
	}
	run, ok := testHandler.relayPersonalPrincipalForBroker(ctx, f.aliceTask)
	if !ok {
		t.Fatal("fixture principal missing")
	}
	outsider := run
	outsider.User = f.otherWSID // any UUID that is not a member of this workspace
	if code, _ := welinkMCPPost(t, welinkMCPTokenForRun(t, outsider), "tools/list", nil); code != http.StatusForbidden {
		t.Fatalf("outsider = %d, want 403", code)
	}
}

func TestWelinkMCP_RejectsUnboundRecipientForgedIssueAndRateLimit(t *testing.T) {
	f := newWelinkMCPFixture(t, "reject")
	token := welinkMCPTokenForTask(t, f.aliceTask)

	// Unbound initiator: nothing is queued.
	isErr, res := welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, map[string]any{"title": "t", "content": "c"})
	if !isErr || res["code"] != "welink_not_bound" {
		t.Fatalf("unbound send = %v", res)
	}
	if n := f.queueCount(t); n != 0 {
		t.Fatalf("unbound queued %d rows", n)
	}

	f.bind(t, f.alice, "wl-alice")

	// A caller-supplied recipient is rejected rather than silently ignored.
	isErr, res = welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, map[string]any{
		"title": "t", "content": "c", "recipient": f.bob,
	})
	if !isErr || res["code"] != "invalid_arguments" {
		t.Fatalf("recipient argument = %v", res)
	}

	// Issue in another workspace is rejected.
	otherIssue := dbfx.Issue(t, "other workspace issue", testutil.Cols{"workspace_id": f.otherWSID})
	isErr, res = welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, map[string]any{"title": "t", "content": "c", "issue": otherIssue})
	if !isErr || res["code"] != "issue_not_accessible" {
		t.Fatalf("cross-workspace issue = %v", res)
	}

	// Issue in a private project the initiator cannot see is rejected.
	project := dbfx.Project(t, "private project", testutil.Cols{"workspace_id": f.wsID, "visibility": "private"})
	hiddenIssue := dbfx.Issue(t, "hidden issue", testutil.Cols{"workspace_id": f.wsID, "project_id": project, "creator_id": f.alice})
	isErr, res = welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, map[string]any{"title": "t", "content": "c", "issue": hiddenIssue})
	if !isErr || res["code"] != "issue_not_accessible" {
		t.Fatalf("hidden project issue = %v", res)
	}
	if n := f.queueCount(t); n != 0 {
		t.Fatalf("rejected sends queued %d rows", n)
	}

	// Per-recipient rate limit: 20 distinct notifications pass, the 21st is refused.
	for i := 0; i < welink.AgentNotificationRatePerMinute; i++ {
		isErr, res = welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, map[string]any{
			"title": "限频", "content": fmt.Sprintf("第 %d 条", i),
		})
		if isErr {
			t.Fatalf("send %d = %v", i, res)
		}
	}
	isErr, res = welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, map[string]any{"title": "限频", "content": "超出"})
	if !isErr || res["code"] != "rate_limited" {
		t.Fatalf("rate limited send = %v", res)
	}
	if n := f.queueCount(t); n != welink.AgentNotificationRatePerMinute {
		t.Fatalf("queue rows = %d, want %d", n, welink.AgentNotificationRatePerMinute)
	}
}

func TestWelinkMCP_RetryTimeoutFailureAndExpiry(t *testing.T) {
	f := newWelinkMCPFixture(t, "retry")
	f.bind(t, f.alice, "wl-alice")
	ctx := context.Background()
	token := welinkMCPTokenForTask(t, f.aliceTask)

	isErr, sent := welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, map[string]any{"title": "重试", "content": "上游超时"})
	if isErr {
		t.Fatalf("send = %v", sent)
	}
	deliveryID := sent["delivery_id"].(string)

	// Upstream timeout: the row stays pending with a backoff, and the query reports retrying.
	timeout := &welink.MockUpstream{Respond: func(welink.NotificationRequest) (welink.Response, error) {
		return welink.Response{}, context.DeadlineExceeded
	}}
	worker := &welink.Worker{DB: testPool, Sender: welink.NewSender(welink.DefaultConfig(), timeout)}
	if _, err := worker.Once(ctx); err != nil {
		t.Fatal(err)
	}
	isErr, got := welinkMCPToolCall(t, token, welinkmcp.ToolGetDelivery, map[string]any{"delivery_id": deliveryID})
	if isErr || got["status"] != "retrying" || got["next_attempt_at"] == nil {
		t.Fatalf("retrying query = %v", got)
	}
	if reason, _ := got["reason"].(string); !strings.Contains(reason, "retry scheduled") {
		t.Fatalf("retry reason = %v", got)
	}

	// Next attempt: the recipient has not followed the app → permanent failure.
	notFollowed := &welink.MockUpstream{Respond: func(welink.NotificationRequest) (welink.Response, error) {
		return welink.Response{Code: welink.CodeNotFollowed, ErrMsg: "https://internal.example/secret"}, nil
	}}
	worker = &welink.Worker{DB: testPool, Sender: welink.NewSender(welink.DefaultConfig(), notFollowed), Now: func() time.Time { return time.Now().Add(2 * time.Minute) }}
	if _, err := worker.Once(ctx); err != nil {
		t.Fatal(err)
	}
	isErr, got = welinkMCPToolCall(t, token, welinkmcp.ToolGetDelivery, map[string]any{"delivery_id": deliveryID})
	if isErr || got["status"] != "failed" || got["reason_code"] != welink.CodeNotFollowed {
		t.Fatalf("failed query = %v", got)
	}
	if strings.Contains(fmt.Sprint(got), "internal.example") {
		t.Fatalf("raw upstream error leaked: %v", got)
	}
	var bindingStatus string
	if err := testPool.QueryRow(ctx, `SELECT status FROM welink_user_binding WHERE user_id = $1`, f.alice).Scan(&bindingStatus); err != nil {
		t.Fatal(err)
	}
	if bindingStatus != welink.BindingStatusNeedsFollow {
		t.Fatalf("binding status = %s, want needs_follow", bindingStatus)
	}
	// needs_follow refuses send with recovery guidance; the query still shows the failed delivery.
	if isErr, got = welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, map[string]any{"title": "需关注", "content": "先恢复绑定"}); !isErr || got["code"] != "welink_needs_follow" {
		t.Fatalf("needs_follow send = %v %v", isErr, got)
	}
	if err := welink.UpsertBinding(ctx, testPool, f.alice, "wl-alice", "oauth", time.Now()); err != nil {
		t.Fatal(err)
	}

	// A later notification expires when its TTL passes without delivery.
	isErr, sent = welinkMCPToolCall(t, token, welinkmcp.ToolSendNotification, map[string]any{"title": "过期", "content": "等待过期"})
	if isErr {
		t.Fatalf("send = %v", sent)
	}
	expiredID := sent["delivery_id"].(string)
	worker = &welink.Worker{DB: testPool, Sender: welink.NewSender(welink.DefaultConfig(), &welink.MockUpstream{}), Now: func() time.Time { return time.Now().Add(3 * time.Hour) }}
	if _, err := worker.Once(ctx); err != nil {
		t.Fatal(err)
	}
	isErr, got = welinkMCPToolCall(t, token, welinkmcp.ToolGetDelivery, map[string]any{"delivery_id": expiredID})
	if isErr || got["status"] != "expired" {
		t.Fatalf("expired query = %v", got)
	}
}

func TestWelinkMCP_ClaimOverlayMintsPerRunToken(t *testing.T) {
	f := newWelinkMCPFixture(t, "claim")
	f.bind(t, f.alice, "wl-alice")
	ctx := context.Background()

	serverID := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{
		"workspace_id": f.wsID, "name": "welink-notify", "config": `{"type":"welink"}`,
	})
	dbfx.Exec(t, `INSERT INTO agent_mcp_server (agent_id, server_id) VALUES ($1, $2)`, f.agent, serverID)

	previous := testHandler.cfg.PublicURL
	testHandler.cfg.PublicURL = "https://multica.test"
	t.Cleanup(func() { testHandler.cfg.PublicURL = previous })

	task, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(f.aliceTask))
	if err != nil {
		t.Fatal(err)
	}
	merged := testHandler.addWelinkMCPForClaim(ctx, task, nil)
	var doc struct {
		McpServers map[string]struct {
			Type    string            `json:"type"`
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(merged, &doc); err != nil {
		t.Fatalf("overlay decode: %v (%s)", err, merged)
	}
	entry, ok := doc.McpServers["welink-notify"]
	if !ok || entry.Type != "http" || entry.URL != "https://multica.test/api/welink/mcp" {
		t.Fatalf("overlay = %s", merged)
	}
	bearer := strings.TrimPrefix(entry.Headers["Authorization"], "Bearer ")
	if bearer == "" || bearer == entry.Headers["Authorization"] {
		t.Fatalf("overlay missing bearer: %s", merged)
	}
	// The minted token works against the endpoint.
	code, resp := welinkMCPPost(t, bearer, "tools/list", nil)
	if code != http.StatusOK || resp["result"] == nil {
		t.Fatalf("minted token rejected: %d %v", code, resp)
	}

	// An unverified run still gets the endpoint but no token, so calls fail closed.
	unverified := dbfx.Task(t, f.agent, testutil.Cols{
		"runtime_id": f.runtime, "issue_id": f.issue, "status": "running", "dispatched_at": testutil.Raw("now()"),
	})
	task, err = testHandler.Queries.GetAgentTask(ctx, parseUUID(unverified))
	if err != nil {
		t.Fatal(err)
	}
	merged = testHandler.addWelinkMCPForClaim(ctx, task, nil)
	doc.McpServers = nil
	if err := json.Unmarshal(merged, &doc); err != nil {
		t.Fatalf("unverified overlay decode: %v", err)
	}
	if entry, ok := doc.McpServers["welink-notify"]; !ok || entry.URL == "" || entry.Headers["Authorization"] != "" {
		t.Fatalf("unverified overlay = %s", merged)
	}
}

func TestWelinkMCPConfigValidation(t *testing.T) {
	for _, tc := range []struct {
		name   string
		config string
		relay  bool
	}{
		{"plain", `{"type":"welink"}`, false},
		{"with relay", `{"type":"welink"}`, true},
		{"with personal", `{"type":"welink"}`, false},
		{"with url", `{"type":"welink","url":"https://example.test"}`, false},
		{"upper case type", `{"type":"WeLink"}`, false},
	} {
		w := httptest.NewRecorder()
		relayID := pgtype.UUID{}
		if tc.relay {
			relayID = parseUUID(testWorkspaceID)
		}
		ok := checkRelayMCPConfig(w, json.RawMessage(tc.config), relayID, tc.name == "with personal")
		if ok {
			t.Errorf("%s: expected rejection", tc.name)
		}
		if !strings.Contains(w.Body.String(), "can no longer be created") {
			t.Errorf("%s: message = %s", tc.name, w.Body.String())
		}
	}
}

func TestWelinkMCP_BuiltinServerSettingsIntegration(t *testing.T) {
	f := newWelinkMCPFixture(t, "settings")
	ctx := context.Background()
	serverID := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{
		"workspace_id": f.wsID, "name": "welink-notify", "config": `{"type":"welink"}`,
	})
	server, err := testHandler.Queries.GetWorkspaceMcpServer(ctx, db.GetWorkspaceMcpServerParams{ID: parseUUID(serverID), WorkspaceID: parseUUID(f.wsID)})
	if err != nil {
		t.Fatal(err)
	}
	if transport, _ := testHandler.workspaceMcpServerLabels(server); transport != "welink" {
		t.Fatalf("transport = %q, want welink", transport)
	}
	// The built-in entry is a legacy JSON config now: the generic probe/tool
	// listing does not special-case it, and no UI option offers it.
	if _, err := testHandler.probeWorkspaceMcpServer(ctx, nil, server, []byte(`{"type":"welink"}`)); err == nil {
		t.Fatal("legacy welink config should not be probed as a generic HTTP server")
	}
}

func TestWelinkMCPDeliveryStatusMarksMock(t *testing.T) {
	if got := welinkMCPDeliveryStatus(welink.QueueStatusSent, 1, "", false); got != "accepted" {
		t.Fatalf("real sent status = %q, want accepted", got)
	}
	if got := welinkMCPDeliveryStatus(welink.QueueStatusSent, 1, "", true); got != "simulated" {
		t.Fatalf("mock sent status = %q, want simulated", got)
	}
	if got := welinkMCPDeliveryStatus(welink.QueueStatusPending, 1, "timeout", true); got != "retrying" {
		t.Fatalf("retrying status = %q, want retrying", got)
	}
}

func TestWelinkMCP_ConcurrentDistinctKeysRespectRateLimit(t *testing.T) {
	f := newWelinkMCPFixture(t, "concurrent-rate")
	f.bind(t, f.alice, "wl-alice")
	token := welinkMCPTokenForTask(t, f.aliceTask)

	const total = welink.AgentNotificationRatePerMinute + 10
	var wg sync.WaitGroup
	results := make([]map[string]any, total)
	errs := make([]bool, total)
	for i := 0; i < total; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			isErr, structured, code := welinkMCPToolCallSoft(token, welinkmcp.ToolSendNotification, map[string]any{
				"title": "并发限频", "content": fmt.Sprintf("消息 %d", index), "idempotency_key": fmt.Sprintf("key-%d", index),
			})
			if code != http.StatusOK {
				structured = map[string]any{"code": fmt.Sprintf("http_%d", code)}
			}
			errs[index], results[index] = isErr, structured
		}(i)
	}
	wg.Wait()
	created, limited := 0, 0
	for i := 0; i < total; i++ {
		if errs[i] {
			if results[i]["code"] == "rate_limited" {
				limited++
				continue
			}
			t.Fatalf("unexpected error: %v", results[i])
		}
		created++
	}
	if created != welink.AgentNotificationRatePerMinute || limited != 10 {
		t.Fatalf("created=%d limited=%d, want %d/%d", created, limited, welink.AgentNotificationRatePerMinute, 10)
	}
	if n := f.queueCount(t); n != welink.AgentNotificationRatePerMinute {
		t.Fatalf("queue rows = %d, want %d", n, welink.AgentNotificationRatePerMinute)
	}
}

func TestWelinkMCP_ConcurrentSameKeyDeduplicates(t *testing.T) {
	f := newWelinkMCPFixture(t, "concurrent-same")
	f.bind(t, f.alice, "wl-alice")
	token := welinkMCPTokenForTask(t, f.aliceTask)

	const total = 8
	var wg sync.WaitGroup
	ids := make([]string, total)
	errs := make([]bool, total)
	for i := 0; i < total; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			isErr, res, code := welinkMCPToolCallSoft(token, welinkmcp.ToolSendNotification, map[string]any{
				"title": "同键重试", "content": "只应有一条", "idempotency_key": "same-concurrent-key",
			})
			if code != http.StatusOK {
				isErr = true
			}
			id, _ := res["delivery_id"].(string)
			errs[index], ids[index] = isErr, id
		}(i)
	}
	wg.Wait()
	for i := 0; i < total; i++ {
		if errs[i] || ids[i] == "" {
			t.Fatalf("call %d failed", i)
		}
		if ids[i] != ids[0] {
			t.Fatalf("same key returned different deliveries: %v", ids)
		}
	}
	if n := f.queueCount(t); n != 1 {
		t.Fatalf("queue rows = %d, want 1", n)
	}
}

func TestWelinkMCP_LegacySharedEntryClosedToNewWrites(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}

	// 1. Creating the old built-in type through the API is rejected.
	code, _, raw := createWorkspaceMcpServerViaAPI(t, map[string]any{
		"name":   "welink-new",
		"config": json.RawMessage(`{"type":"welink"}`),
	}, nil)
	if code != http.StatusBadRequest || !strings.Contains(raw, "can no longer be created") {
		t.Fatalf("create legacy = %d %s", code, raw)
	}

	// 2. Converting a generic server to the legacy type is rejected.
	code, generic, raw := createWorkspaceMcpServerViaAPI(t, map[string]any{
		"name":   "generic-http",
		"config": json.RawMessage(`{"type":"http","url":"https://example.test"}`),
	}, nil)
	if code != http.StatusCreated {
		t.Fatalf("create generic = %d %s", code, raw)
	}
	updateReq := func(serverID string, body any) *httptest.ResponseRecorder {
		t.Helper()
		req := newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/mcp-servers/"+serverID, body)
		req = withURLParams(req, "id", testWorkspaceID, "serverId", serverID)
		w := httptest.NewRecorder()
		testHandler.UpdateWorkspaceMcpServer(w, req)
		return w
	}
	for _, cfg := range []string{`{"type":"welink"}`, `{"type":"welink","url":"https://example.test"}`} {
		w := updateReq(generic.ID, map[string]any{"config": json.RawMessage(cfg)})
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "can no longer be created") {
			t.Fatalf("convert generic to legacy %s = %d %s", cfg, w.Code, w.Body.String())
		}
	}

	// 3. A historical row inserted directly (as deployed data would be) stays
	// readable, renameable, unbindable and deletable, but its config cannot be
	// replaced through the update path.
	legacyID := createWorkspaceMcpServerForTest(t, "legacy-welink", `{"type":"welink"}`)
	agentID := createHandlerTestAgent(t, "legacy-welink-agent", nil)
	addAgentMcpServerForTest(t, agentID, legacyID)

	req := newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/mcp-servers", nil)
	req = withURLParam(req, "id", testWorkspaceID)
	w := httptest.NewRecorder()
	testHandler.ListWorkspaceMcpServers(w, req)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), legacyID) || !strings.Contains(w.Body.String(), `"transport":"welink"`) {
		t.Fatalf("legacy list = %d %s", w.Code, w.Body.String())
	}

	// Rename only is allowed and keeps the binding.
	rename := func(name string) *httptest.ResponseRecorder {
		t.Helper()
		req := newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/mcp-servers/"+legacyID, map[string]any{"name": name})
		req = withURLParams(req, "id", testWorkspaceID, "serverId", legacyID)
		w := httptest.NewRecorder()
		testHandler.UpdateWorkspaceMcpServer(w, req)
		return w
	}
	if w := rename("legacy-welink-renamed"); w.Code != http.StatusOK {
		t.Fatalf("legacy rename = %d %s", w.Code, w.Body.String())
	}
	if servers := listAgentMcpServersForTest(t, agentID); len(servers) != 1 || servers[0].Name != "legacy-welink-renamed" {
		t.Fatalf("legacy rename lost binding: %+v", servers)
	}
	for _, cfg := range []string{`{"type":"welink"}`, `{"type":"welink","url":"https://example.test"}`, `{"type":"http","url":"https://example.test"}`} {
		req := newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/mcp-servers/"+legacyID, map[string]any{"config": json.RawMessage(cfg)})
		req = withURLParams(req, "id", testWorkspaceID, "serverId", legacyID)
		w := httptest.NewRecorder()
		testHandler.UpdateWorkspaceMcpServer(w, req)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "can only be renamed") {
			t.Fatalf("legacy config replace %s = %d %s", cfg, w.Code, w.Body.String())
		}
	}

	// Unbind keeps the library row; delete removes both.
	req = newRequest(http.MethodDelete, "/api/agents/"+agentID+"/mcp-servers/"+legacyID, nil)
	req = withURLParams(req, "id", agentID, "serverId", legacyID)
	w = httptest.NewRecorder()
	testHandler.RemoveAgentMcpServer(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("legacy unbind = %d %s", w.Code, w.Body.String())
	}
	if servers := listAgentMcpServersForTest(t, agentID); len(servers) != 0 {
		t.Fatalf("legacy unbind left binding: %+v", servers)
	}
	req = newRequest(http.MethodDelete, "/api/workspaces/"+testWorkspaceID+"/mcp-servers/"+legacyID, nil)
	req = withURLParams(req, "id", testWorkspaceID, "serverId", legacyID)
	w = httptest.NewRecorder()
	testHandler.DeleteWorkspaceMcpServer(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("legacy delete = %d %s", w.Code, w.Body.String())
	}
}
