package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/custom/welinkapp"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func newWelinkAppsFixture(t *testing.T) *appsFixture {
	t.Helper()
	f := newAppsFixture(t, func(cfg *connectedapps.Config) {
		cfg.WeLink = welinkapp.New(welinkapp.Config{
			DB:           testPool,
			Tx:           testPool,
			SenderConfig: welink.Config{UpstreamMode: welink.ModeMock},
			Issues:       testHandler,
		})
	})
	t.Cleanup(func() {
		ctx := context.Background()
		testPool.Exec(ctx, `DELETE FROM welink_app_call_delivery WHERE workspace_id = $1`, testWorkspaceID)
		testPool.Exec(ctx, `DELETE FROM welink_delivery_log WHERE workspace_id = $1`, testWorkspaceID)
		testPool.Exec(ctx, `DELETE FROM welink_push_queue WHERE workspace_id = $1`, testWorkspaceID)
		testPool.Exec(ctx, `DELETE FROM welink_user_binding WHERE user_id = ANY($1::uuid[])`, []string{testUserID, f.member})
		testPool.Exec(ctx, `DELETE FROM app_action_rule WHERE workspace_id = $1 AND toolkit_slug = 'welink'`, testWorkspaceID)
		testPool.Exec(ctx, `DELETE FROM workspace_app_setting WHERE workspace_id = $1`, testWorkspaceID)
	})
	return f
}

func (f *appsFixture) bindWelink(t *testing.T, userID, welinkUserID string) {
	t.Helper()
	if err := welink.UpsertBinding(context.Background(), testPool, userID, welinkUserID, "oauth", time.Now()); err != nil {
		t.Fatalf("bind weLink user: %v", err)
	}
}

func (f *appsFixture) weLinkSend(t *testing.T, token, title string) (string, bool) {
	t.Helper()
	_, text, isErr := f.gateway(t, token, "apps_run_tool", map[string]any{
		"tool": welinkapp.ToolSend,
		"arguments": map[string]any{
			"title":   title,
			"content": "briefing body",
		},
	})
	return text, isErr
}

func TestWelinkApp_ReadOnlyAndLegacyConfirmNeverGrantSend(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "read"}})

	if text, isErr := f.weLinkSend(t, f.token(t), "read-only"); !isErr || !strings.Contains(text, "read-only") {
		t.Fatalf("read-only send = %v %s", isErr, text)
	}

	// A legacy confirm_writes grant must not silently become send.
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "confirm_writes"}})
	if text, isErr := f.weLinkSend(t, f.token(t), "legacy-level"); !isErr || !strings.Contains(text, "re-authorize") {
		t.Fatalf("legacy level send = %v %s", isErr, text)
	}

	// A legacy confirm rule has the same effect even with write.
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	if _, err := testPool.Exec(context.Background(), `
		INSERT INTO app_action_rule (workspace_id, owner_user_id, toolkit_slug, action_class, policy)
		VALUES ($1, $2, 'welink', 'send', 'confirm')`, testWorkspaceID, testUserID); err != nil {
		t.Fatal(err)
	}
	if text, isErr := f.weLinkSend(t, f.token(t), "legacy-rule"); !isErr || !strings.Contains(text, "re-authorize") {
		t.Fatalf("legacy rule send = %v %s", isErr, text)
	}

	// Explicit allow-send works and is audited with a delivery link.
	if _, err := testPool.Exec(context.Background(), `UPDATE app_action_rule SET policy = 'allow' WHERE workspace_id = $1 AND toolkit_slug = 'welink'`, testWorkspaceID); err != nil {
		t.Fatal(err)
	}
	text, isErr := f.weLinkSend(t, f.token(t), "explicit-send")
	if isErr {
		t.Fatalf("explicit send rejected: %s", text)
	}
	var sent map[string]any
	if err := json.Unmarshal([]byte(text), &sent); err != nil {
		t.Fatalf("decode send result %q: %v", text, err)
	}
	deliveryID, _ := sent["delivery_id"].(string)
	if deliveryID == "" || sent["status"] != "queued" || sent["upstream_mode"] != "mock" || sent["simulated"] != true {
		t.Fatalf("send result = %v", sent)
	}
	var calls, links int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM app_tool_call WHERE workspace_id = $1 AND toolkit_slug = 'welink' AND outcome = 'ok'`, testWorkspaceID).Scan(&calls); err != nil {
		t.Fatal(err)
	}
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_app_call_delivery WHERE workspace_id = $1 AND delivery_id = $2`, testWorkspaceID, deliveryID).Scan(&links); err != nil {
		t.Fatal(err)
	}
	if calls != 1 || links != 1 {
		t.Fatalf("audit calls=%d links=%d, want 1/1", calls, links)
	}

	// A second message in the same run gets its own delivery and link.
	secondText, secondErr := f.weLinkSend(t, f.token(t), "second-message")
	if secondErr {
		t.Fatalf("second send rejected: %s", secondText)
	}
	var second map[string]any
	_ = json.Unmarshal([]byte(secondText), &second)
	secondDelivery, _ := second["delivery_id"].(string)
	if secondDelivery == "" || secondDelivery == deliveryID {
		t.Fatalf("second delivery = %v (first %s)", second, deliveryID)
	}
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_app_call_delivery WHERE workspace_id = $1 AND delivery_id = ANY($2::uuid[])`, testWorkspaceID, []string{deliveryID, secondDelivery}).Scan(&links); err != nil {
		t.Fatal(err)
	}
	if links != 2 {
		t.Fatalf("links for two messages = %d, want 2", links)
	}

	// The task Apps view exposes the delivery state, then simulated after the worker runs.
	issueCalls := func() IssueAppCallResponse {
		w := appsReqAs(t, testUserID, "GET", "/api/app-calls?issue_id="+f.issueID, nil)
		rec := testutil.Call(t, f.h.ListIssueAppCalls, w)
		var resp struct {
			Calls []IssueAppCallResponse `json:"calls"`
		}
		rec.Want(200).JSON(&resp)
		for _, call := range resp.Calls {
			if call.ToolkitSlug == "welink" && call.DeliveryID != nil && *call.DeliveryID == deliveryID {
				return call
			}
		}
		t.Fatalf("weLink call with delivery %s not found in %+v", deliveryID, resp.Calls)
		return IssueAppCallResponse{}
	}
	if got := issueCalls(); got.DeliveryStatus != "queued" {
		t.Fatalf("issue call delivery status = %q, want queued", got.DeliveryStatus)
	}
	upstream := &welink.MockUpstream{}
	worker := &welink.Worker{DB: testPool, Sender: welink.NewSender(welink.DefaultConfig(), upstream)}
	if _, err := worker.Once(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := issueCalls(); got.DeliveryStatus != "simulated" || got.UpstreamMode != "mock" {
		t.Fatalf("issue call after worker = %+v", got)
	}
}

func TestWelinkApp_TrustedInitiatorAndUnbound(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})

	// Unbound initiator is refused with the binding reason.
	if text, isErr := f.weLinkSend(t, f.token(t), "unbound"); !isErr || !strings.Contains(text, "welink_not_bound") {
		t.Fatalf("unbound send = %v %s", isErr, text)
	}

	f.bindWelink(t, testUserID, "wl-owner")

	// No authorizing human: rule_owner / owner_fallback.
	for _, source := range []string{"rule_owner", "owner_fallback", "unattributed"} {
		if _, err := testPool.Exec(context.Background(), `UPDATE agent_task_queue SET originator_user_id = NULL, originator_source = $2 WHERE id = $1`, f.taskID, source); err != nil {
			t.Fatal(err)
		}
		if text, isErr := f.weLinkSend(t, f.token(t), source); !isErr || !strings.Contains(text, "initiator_unverified") {
			t.Fatalf("%s send = %v %s", source, isErr, text)
		}
	}

	// trigger_owner uses the trigger creator and says the card goes to them.
	if _, err := testPool.Exec(context.Background(), `UPDATE agent_task_queue SET originator_user_id = $2, originator_source = 'trigger_owner' WHERE id = $1`, f.taskID, testUserID); err != nil {
		t.Fatal(err)
	}
	text, isErr := f.weLinkSend(t, f.token(t), "automation")
	if isErr {
		t.Fatalf("trigger_owner send rejected: %s", text)
	}
	var sent map[string]any
	_ = json.Unmarshal([]byte(text), &sent)
	if sent["recipient_basis"] != "automation_trigger_creator" || sent["note"] == nil {
		t.Fatalf("trigger_owner result = %v", sent)
	}

	// Query refuses without a trusted initiator too.
	deliveryID, _ := sent["delivery_id"].(string)
	if _, err := testPool.Exec(context.Background(), `UPDATE agent_task_queue SET originator_user_id = NULL, originator_source = 'owner_fallback' WHERE id = $1`, f.taskID); err != nil {
		t.Fatal(err)
	}
	_, text, isErr = f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
		"tool":      welinkapp.ToolGetDelivery,
		"arguments": map[string]any{"delivery_id": deliveryID},
	})
	if !isErr || !strings.Contains(text, "initiator_unverified") {
		t.Fatalf("untrusted query = %v %s", isErr, text)
	}
}

func TestWelinkApp_CatalogDisableBlocksDiscoveryAndCall(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	if _, err := testPool.Exec(context.Background(), `
		INSERT INTO workspace_app_setting (workspace_id, catalog_mode, allowed_toolkits)
		VALUES ($1, 'custom', '{}')
		ON CONFLICT (workspace_id) DO UPDATE SET catalog_mode = 'custom', allowed_toolkits = '{}'`, testWorkspaceID); err != nil {
		t.Fatal(err)
	}
	_, text, isErr := f.gateway(t, f.token(t), "apps_list", map[string]any{})
	if isErr || strings.Contains(text, `"app":"welink"`) {
		t.Fatalf("apps_list with catalog disabled = %v %s", isErr, text)
	}
	_, text, isErr = f.gateway(t, f.token(t), "apps_search_tools", map[string]any{"app": "welink"})
	if !isErr || !strings.Contains(text, "not available") {
		t.Fatalf("search with catalog disabled = %v %s", isErr, text)
	}
	if text, isErr := f.weLinkSend(t, f.token(t), "disabled"); !isErr || !strings.Contains(text, "does not belong") {
		t.Fatalf("call with catalog disabled = %v %s", isErr, text)
	}
}

func TestWelinkApp_IsolationBetweenMembers(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.bindWelink(t, f.member, "wl-member")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})

	// A second task for the same shared agent, initiated by the other member.
	var agentRuntime string
	if err := testPool.QueryRow(context.Background(), `SELECT runtime_id::text FROM agent WHERE id = $1`, f.agentID).Scan(&agentRuntime); err != nil {
		t.Fatal(err)
	}
	memberTask := dbfx.Task(t, f.agentID, testutil.Cols{
		"runtime_id":              agentRuntime,
		"issue_id":                f.issueID,
		"status":                  "running",
		"dispatched_at":           testutil.Raw("now()"),
		"originator_user_id":      f.member,
		"initiator_user_id":       f.member,
		"accountable_user_id":     f.member,
		"originator_source":       "direct_human",
		"trigger_evidence_kind":   "issue_assignment",
		"trigger_evidence_ref_id": f.issueID,
	})
	t.Cleanup(func() { testPool.Exec(context.Background(), `DELETE FROM agent_task_queue WHERE id = $1`, memberTask) })

	ownerText, isErr := f.weLinkSend(t, f.token(t), "owner-card")
	if isErr {
		t.Fatalf("owner send: %s", ownerText)
	}
	memberToken, err := connectedapps.SignTaskToken(connectedapps.DeriveTokenSecret([]byte("apps-test-secret")), memberTask, time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	memberText, isErr := f.weLinkSend(t, memberToken, "member-card")
	if isErr {
		t.Fatalf("member send: %s", memberText)
	}
	var ownerSent, memberSent map[string]any
	_ = json.Unmarshal([]byte(ownerText), &ownerSent)
	_ = json.Unmarshal([]byte(memberText), &memberSent)
	ownerDelivery, _ := ownerSent["delivery_id"].(string)
	memberDelivery, _ := memberSent["delivery_id"].(string)
	if ownerDelivery == "" || memberDelivery == "" || ownerDelivery == memberDelivery {
		t.Fatalf("deliveries owner=%s member=%s", ownerDelivery, memberDelivery)
	}
	for _, tc := range []struct{ user, delivery string }{{testUserID, ownerDelivery}, {f.member, memberDelivery}} {
		var recipient string
		if err := testPool.QueryRow(context.Background(), `SELECT recipient_id::text FROM welink_push_queue WHERE id = $1`, tc.delivery).Scan(&recipient); err != nil {
			t.Fatal(err)
		}
		if recipient != tc.user {
			t.Fatalf("delivery %s recipient=%s want %s", tc.delivery, recipient, tc.user)
		}
	}
	// The owner cannot read the member's delivery, and vice versa.
	_, text, isErr := f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
		"tool":      welinkapp.ToolGetDelivery,
		"arguments": map[string]any{"delivery_id": memberDelivery},
	})
	if !isErr || !strings.Contains(text, "delivery_not_found") {
		t.Fatalf("cross-member query = %v %s", isErr, text)
	}
	_, text, isErr = f.gateway(t, memberToken, "apps_run_tool", map[string]any{
		"tool":      welinkapp.ToolGetDelivery,
		"arguments": map[string]any{"delivery_id": ownerDelivery},
	})
	if !isErr || !strings.Contains(text, "delivery_not_found") {
		t.Fatalf("reverse cross-member query = %v %s", isErr, text)
	}
}

func TestWelinkApp_DefaultReadCatalogAndOverview(t *testing.T) {
	f := newWelinkAppsFixture(t)

	// New authorization defaults to read-only when no level is supplied.
	if w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal"}}); w.Code != http.StatusOK {
		t.Fatalf("add welink = %d %s", w.Code, w.Body.String())
	}
	var level string
	if err := testPool.QueryRow(context.Background(), `SELECT level FROM agent_app WHERE agent_id = $1 AND toolkit_slug = 'welink'`, f.agentID).Scan(&level); err != nil {
		t.Fatal(err)
	}
	if level != "read" {
		t.Fatalf("default level = %q, want read", level)
	}
	// Team scope is rejected for WeLink.
	if w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "team", "level": "read"}}); w.Code != http.StatusBadRequest {
		t.Fatalf("team scope = %d %s", w.Code, w.Body.String())
	}
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "read"}})

	w := httptest.NewRecorder()
	f.h.ListAppCatalog(w, appsReqAs(t, testUserID, http.MethodGet, "/api/apps/catalog", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"slug":"welink"`) || !strings.Contains(w.Body.String(), `"provider":"multica_native"`) {
		t.Fatalf("catalog = %d %s", w.Code, w.Body.String())
	}

	// Bound identity shows as an active personal account; unbinding hides it.
	f.bindWelink(t, testUserID, "wl-owner")
	w = httptest.NewRecorder()
	f.h.GetAppsOverview(w, appsReqAs(t, testUserID, http.MethodGet, "/api/apps", nil))
	var overview AppsOverviewResponse
	if w.Code != http.StatusOK {
		t.Fatalf("overview = %d %s", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &overview); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, row := range overview.Personal {
		if row.ToolkitSlug == "welink" && row.Status == "active" {
			found = true
		}
	}
	if !found {
		t.Fatalf("overview personal rows missing active welink: %+v", overview.Personal)
	}
	if err := welink.UnbindUser(context.Background(), testPool, testUserID, time.Now()); err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	f.h.GetAppsOverview(w, appsReqAs(t, testUserID, http.MethodGet, "/api/apps", nil))
	var afterUnbind AppsOverviewResponse
	if err := json.Unmarshal(w.Body.Bytes(), &afterUnbind); err != nil {
		t.Fatal(err)
	}
	for _, row := range afterUnbind.Personal {
		if row.ToolkitSlug == "welink" {
			t.Fatalf("unbound overview still lists welink personal account: %+v", afterUnbind.Personal)
		}
	}
}

func TestWelinkApp_ClaimSkipsLegacyEntryWhenConnectedAppAttached(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})

	serverID := dbfx.Insert(t, "workspace_mcp_server", testutil.Cols{
		"workspace_id": testWorkspaceID, "name": "welink-notify", "config": `{"type":"welink"}`,
	})
	dbfx.Exec(t, `INSERT INTO agent_mcp_server (agent_id, server_id) VALUES ($1, $2)`, f.agentID, serverID)
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM agent_mcp_server WHERE agent_id = $1`, f.agentID)
		testPool.Exec(context.Background(), `DELETE FROM workspace_mcp_server WHERE id = $1`, serverID)
	})

	previous := f.h.cfg.PublicURL
	f.h.cfg.PublicURL = "https://multica.test"
	t.Cleanup(func() { f.h.cfg.PublicURL = previous })
	task, err := f.h.Queries.GetAgentTask(context.Background(), parseUUID(f.taskID))
	if err != nil {
		t.Fatal(err)
	}
	base := json.RawMessage(`{"mcpServers":{"welink-notify":{"type":"welink"}}}`)
	merged := f.h.addWelinkMCPForClaim(context.Background(), task, base)
	var doc struct {
		McpServers map[string]json.RawMessage `json:"mcpServers"`
	}
	if err := json.Unmarshal(merged, &doc); err != nil {
		t.Fatal(err)
	}
	if _, ok := doc.McpServers["welink-notify"]; ok {
		t.Fatalf("legacy entry still exposed alongside the Connected App: %s", merged)
	}
}

func TestWelinkApp_RevocationAndDowngradeRecheckMidRun(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})

	// Downgrade to read mid-run: send is blocked, query still allowed.
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "read"}})
	if text, isErr := f.weLinkSend(t, f.token(t), "after-downgrade"); !isErr || !strings.Contains(text, "read-only") {
		t.Fatalf("after downgrade send = %v %s", isErr, text)
	}
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	text, isErr := f.weLinkSend(t, f.token(t), "before-revoke")
	if isErr {
		t.Fatalf("send before revoke: %s", text)
	}
	var sent map[string]any
	_ = json.Unmarshal([]byte(text), &sent)
	deliveryID, _ := sent["delivery_id"].(string)

	// Remove the agent's grant mid-run: both tools disappear.
	f.putAgentApps(t, testUserID, []map[string]string{})
	if text, isErr := f.weLinkSend(t, f.token(t), "after-revoke"); !isErr || !strings.Contains(text, "does not belong") {
		t.Fatalf("after revoke send = %v %s", isErr, text)
	}
	_, text, isErr = f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
		"tool":      welinkapp.ToolGetDelivery,
		"arguments": map[string]any{"delivery_id": deliveryID},
	})
	if !isErr || !strings.Contains(text, "does not belong") {
		t.Fatalf("after revoke query = %v %s", isErr, text)
	}

	// Unbinding mid-run refuses both send and query with welink_not_bound.
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	if err := welink.UnbindUser(context.Background(), testPool, testUserID, time.Now()); err != nil {
		t.Fatal(err)
	}
	if text, isErr := f.weLinkSend(t, f.token(t), "after-unbind"); !isErr || !strings.Contains(text, "welink_not_bound") {
		t.Fatalf("after unbind send = %v %s", isErr, text)
	}
	_, text, isErr = f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
		"tool":      welinkapp.ToolGetDelivery,
		"arguments": map[string]any{"delivery_id": deliveryID},
	})
	if !isErr || !strings.Contains(text, "welink_not_bound") {
		t.Fatalf("after unbind query = %v %s", isErr, text)
	}
}

func TestWelinkApp_PersistedModeSurvivesConfigSwitch(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	// Enqueue under mock, deliver under mock.
	ctx := context.Background()
	result, err := welink.EnqueueAgentNotification(ctx, testPool, welink.Config{UpstreamMode: welink.ModeMock}, welink.AgentNotificationInput{
		WorkspaceID: testWorkspaceID, RecipientUserID: testUserID, AgentID: f.agentID, TaskID: f.taskID,
		IdempotencyKey: "mode-switch", Message: welink.Message{Title: "t", Content: "c"},
	})
	if err != nil {
		t.Fatal(err)
	}
	upstream := &welink.MockUpstream{}
	worker := &welink.Worker{DB: testPool, Sender: welink.NewSender(welink.Config{UpstreamMode: welink.ModeMock}, upstream)}
	if _, err := worker.Once(ctx); err != nil {
		t.Fatal(err)
	}
	// Reading under a real-configured service still reports the persisted mock mode.
	realService := welinkapp.New(welinkapp.Config{
		DB: testPool, Tx: testPool,
		SenderConfig: welink.Config{UpstreamMode: welink.ModeReal},
		Issues:       testHandler,
	})
	view, err := realService.Get(ctx, welinkapp.CallInput{WorkspaceID: testWorkspaceID, UserID: testUserID, OriginatorSource: "direct_human"}, result.ID)
	if err != nil {
		t.Fatal(err)
	}
	if view["status"] != "simulated" || view["upstream_mode"] != "mock" {
		t.Fatalf("persisted mode view = %v", view)
	}
	// A historical row with no recorded mode is unknown, never inferred.
	if _, err := testPool.Exec(ctx, `UPDATE welink_push_queue SET upstream_mode = NULL WHERE id = $1`, result.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx, `UPDATE welink_delivery_log SET upstream_mode = NULL WHERE queue_id = $1`, result.ID); err != nil {
		t.Fatal(err)
	}
	view, err = realService.Get(ctx, welinkapp.CallInput{WorkspaceID: testWorkspaceID, UserID: testUserID, OriginatorSource: "direct_human"}, result.ID)
	if err != nil {
		t.Fatal(err)
	}
	if view["status"] != "sent_unknown" || view["upstream_mode"] != "unknown" || view["simulated"] != false {
		t.Fatalf("historical unknown view = %v", view)
	}
}
