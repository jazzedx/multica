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
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/multica-ai/multica/server/internal/connectedapps"
	"github.com/multica-ai/multica/server/internal/custom/welinkapp"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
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

	// trigger_owner uses the real trigger creator and says the card goes to them.
	apID := dbfx.Insert(t, "autopilot", testutil.Cols{
		"workspace_id": testWorkspaceID, "title": "WeLink automation",
		"description": "schedule", "assignee_type": "agent", "assignee_id": f.agentID,
		"status": "active", "execution_mode": "run_only",
		"created_by_type": "member", "created_by_id": testUserID,
	})
	triggerID := dbfx.Insert(t, "autopilot_trigger", testutil.Cols{
		"autopilot_id": apID, "kind": "schedule", "enabled": true,
		"cron_expression": "*/15 * * * *", "created_by_type": "member", "created_by_id": testUserID,
		"published_by_type": "member", "published_by_id": testUserID,
	})
	runID := dbfx.Insert(t, "autopilot_run", testutil.Cols{
		"autopilot_id": apID, "trigger_id": triggerID, "source": "schedule",
		"status": "running", "task_id": f.taskID,
	})
	t.Cleanup(func() {
		ctx := context.Background()
		testPool.Exec(ctx, `UPDATE agent_task_queue SET autopilot_run_id = NULL WHERE id = $1`, f.taskID)
		testPool.Exec(ctx, `DELETE FROM autopilot_run WHERE id = $1`, runID)
		testPool.Exec(ctx, `DELETE FROM autopilot_trigger WHERE id = $1`, triggerID)
		testPool.Exec(ctx, `DELETE FROM autopilot WHERE id = $1`, apID)
	})
	if _, err := testPool.Exec(context.Background(), `
		UPDATE agent_task_queue
		SET originator_user_id = $2, originator_source = 'trigger_owner',
		    autopilot_run_id = $3, trigger_evidence_kind = 'autopilot_run', trigger_evidence_ref_id = $3
		WHERE id = $1`, f.taskID, testUserID, runID); err != nil {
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

	// A trigger created by a different member is not proof of this originator.
	if _, err := testPool.Exec(context.Background(), `UPDATE autopilot_trigger SET created_by_id = $2 WHERE id = $1`, triggerID, f.member); err != nil {
		t.Fatal(err)
	}
	if text, isErr := f.weLinkSend(t, f.token(t), "automation-mismatch"); !isErr || !strings.Contains(text, "initiator_unverified") {
		t.Fatalf("trigger mismatch send = %v %s", isErr, text)
	}
	if _, err := testPool.Exec(context.Background(), `UPDATE autopilot_trigger SET created_by_id = $2 WHERE id = $1`, triggerID, testUserID); err != nil {
		t.Fatal(err)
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

func welinkAppLegacyCall(t *testing.T, f *appsFixture, token, tool string, args map[string]any) (bool, map[string]any) {
	t.Helper()
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": tool, "arguments": args},
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "https://multica.test/api/welink/mcp", bytes.NewReader(body))
	req.TLS = &tls.ConnectionState{}
	req.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	f.h.WelinkMCP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("legacy MCP %s: HTTP %d %s", tool, w.Code, w.Body.String())
	}
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	result, _ := out["result"].(map[string]any)
	structured, _ := result["structuredContent"].(map[string]any)
	isErr, _ := result["isError"].(bool)
	return isErr, structured
}

func TestWelinkApp_LegacyPathNeverReturnsAfterMigration(t *testing.T) {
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

	claimLegacyRemoved := func() {
		t.Helper()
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
			t.Fatalf("legacy entry still injected: %s", merged)
		}
	}
	claimLegacyRemoved()

	// Catalog disabled: no gateway tools and no legacy fallback.
	if _, err := testPool.Exec(context.Background(), `
		INSERT INTO workspace_app_setting (workspace_id, catalog_mode, allowed_toolkits)
		VALUES ($1, 'custom', '{}')
		ON CONFLICT (workspace_id) DO UPDATE SET catalog_mode = 'custom', allowed_toolkits = '{}'`, testWorkspaceID); err != nil {
		t.Fatal(err)
	}
	claimLegacyRemoved()
	if text, isErr := f.weLinkSend(t, f.token(t), "catalog-off"); !isErr || !strings.Contains(text, "does not belong") {
		t.Fatalf("catalog-off send = %v %s", isErr, text)
	}
	if _, err := testPool.Exec(context.Background(), `DELETE FROM workspace_app_setting WHERE workspace_id = $1`, testWorkspaceID); err != nil {
		t.Fatal(err)
	}

	// Revoked app: the migration marker keeps the legacy path off, and an
	// in-flight legacy credential is refused by the endpoint gate.
	f.putAgentApps(t, testUserID, []map[string]string{})
	claimLegacyRemoved()
	if _, err := testPool.Exec(context.Background(), `
		UPDATE issue SET assignee_type = 'agent', assignee_id = $2 WHERE id = $1`, f.issueID, f.agentID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(context.Background(), `
		UPDATE agent_task_queue
		SET dispatched_at = now(), initiator_user_id = $2,
		    trigger_evidence_kind = 'issue_assignment', trigger_evidence_ref_id = $3
		WHERE id = $1`, f.taskID, testUserID, f.issueID); err != nil {
		t.Fatal(err)
	}
	token := welinkMCPTokenForTask(t, f.taskID)
	if isErr, got := welinkAppLegacyCall(t, f, token, "welink_send_notification", map[string]any{"title": "revoked", "content": "x"}); !isErr || got["code"] != "welink_app_revoked" {
		t.Fatalf("legacy send after revoke = %v %v", isErr, got)
	}
	if isErr, got := welinkAppLegacyCall(t, f, token, "welink_get_delivery", map[string]any{"delivery_id": "11111111-2222-4333-8444-555555555551"}); !isErr || got["code"] != "welink_app_revoked" {
		t.Fatalf("legacy query after revoke = %v %v", isErr, got)
	}

	// Downgraded to read: legacy send is refused, query is allowed by the read gate.
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "read"}})
	claimLegacyRemoved()
	if isErr, got := welinkAppLegacyCall(t, f, token, "welink_send_notification", map[string]any{"title": "read", "content": "x"}); !isErr || got["code"] != "welink_read_only" {
		t.Fatalf("legacy send after downgrade = %v %v", isErr, got)
	}
	if _, got := welinkAppLegacyCall(t, f, token, "welink_get_delivery", map[string]any{"delivery_id": "11111111-2222-4333-8444-555555555551"}); got["code"] == "welink_read_only" || got["code"] == "welink_app_revoked" {
		t.Fatalf("legacy query after downgrade = %v", got)
	}

	// Legacy credential with an untrusted attribution source is refused (the
	// broker revalidation fails closed before the tool runs).
	if _, err := testPool.Exec(context.Background(), `UPDATE agent_task_queue SET originator_source = '' WHERE id = $1`, f.taskID); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": "welink_send_notification", "arguments": map[string]any{"title": "empty-source", "content": "x"}}})
	req := httptest.NewRequest(http.MethodPost, "https://multica.test/api/welink/mcp", bytes.NewReader(body))
	req.TLS = &tls.ConnectionState{}
	req.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	f.h.WelinkMCP(w, req)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "identity_unverified") {
		t.Fatalf("legacy send with empty source = %d %s", w.Code, w.Body.String())
	}
}

func TestWelinkApp_NeedsFollowStateIsConsistent(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	if _, err := testPool.Exec(context.Background(), `UPDATE welink_user_binding SET status = 'needs_follow' WHERE user_id = $1`, testUserID); err != nil {
		t.Fatal(err)
	}
	_, text, _ := f.gateway(t, f.token(t), "apps_list", map[string]any{})
	var list struct {
		Apps []struct {
			App         string `json:"app"`
			Status      string `json:"status"`
			NeedsFollow bool   `json:"needs_follow"`
		} `json:"apps"`
	}
	if err := json.Unmarshal([]byte(text), &list); err != nil || len(list.Apps) != 1 || list.Apps[0].App != "welink" || list.Apps[0].Status != "not_connected" || !list.Apps[0].NeedsFollow {
		t.Fatalf("apps_list needs_follow = %v %s", err, text)
	}
	if text, isErr := f.weLinkSend(t, f.token(t), "needs-follow"); !isErr || !strings.Contains(text, "welink_needs_follow") {
		t.Fatalf("needs_follow send = %v %s", isErr, text)
	}
	// Query still lets the member inspect an existing delivery and reports the state.
	result, err := welink.EnqueueAgentNotification(context.Background(), testPool, welink.Config{UpstreamMode: welink.ModeMock}, welink.AgentNotificationInput{
		WorkspaceID: testWorkspaceID, RecipientUserID: testUserID, AgentID: f.agentID, TaskID: f.taskID,
		IdempotencyKey: "needs-follow-query", Message: welink.Message{Title: "t", Content: "c"},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, text, isErr := f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
		"tool": welinkapp.ToolGetDelivery, "arguments": map[string]any{"delivery_id": result.ID},
	})
	var view map[string]any
	_ = json.Unmarshal([]byte(text), &view)
	if isErr || view["binding_status"] != "needs_follow" || view["binding_note"] == nil {
		t.Fatalf("needs_follow query = %v %s", isErr, text)
	}
	// Reconnecting clears the state and restores sending.
	f.bindWelink(t, testUserID, "wl-owner")
	if text, isErr := f.weLinkSend(t, f.token(t), "after-reconnect"); isErr {
		t.Fatalf("send after reconnect = %v %s", isErr, text)
	}
}

func TestWelinkApp_SameKeyRetryCountsCallsNotDeliveries(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})

	var deliveryID string
	for i := 0; i < 3; i++ {
		_, text, isErr := f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
			"tool": welinkapp.ToolSend,
			"arguments": map[string]any{
				"title": "同键重试", "content": "同一消息", "idempotency_key": "retry-key",
			},
		})
		if isErr {
			t.Fatalf("send %d: %s", i, text)
		}
		var sent map[string]any
		if err := json.Unmarshal([]byte(text), &sent); err != nil {
			t.Fatal(err)
		}
		id, _ := sent["delivery_id"].(string)
		if deliveryID == "" {
			deliveryID = id
		} else if id != deliveryID {
			t.Fatalf("delivery id changed on retry: %s != %s", id, deliveryID)
		}
		if i > 0 && sent["duplicate"] != true {
			t.Fatalf("retry %d duplicate = %v", i, sent["duplicate"])
		}
	}
	// A query is a call too, but adds no delivery.
	if _, text, isErr := f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
		"tool": welinkapp.ToolGetDelivery, "arguments": map[string]any{"delivery_id": deliveryID},
	}); isErr {
		t.Fatalf("query: %s", text)
	}
	var calls, queues, links int
	testPool.QueryRow(context.Background(), `SELECT count(*) FROM app_tool_call WHERE workspace_id = $1 AND toolkit_slug = 'welink'`, testWorkspaceID).Scan(&calls)
	testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_push_queue WHERE workspace_id = $1`, testWorkspaceID).Scan(&queues)
	testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_app_call_delivery WHERE workspace_id = $1`, testWorkspaceID).Scan(&links)
	if calls != 4 || queues != 1 || links != 3 {
		t.Fatalf("calls=%d queues=%d links=%d, want 4/1/3 (one link per send call, one delivery)", calls, queues, links)
	}
	w := httptest.NewRecorder()
	f.h.ListIssueAppCalls(w, appsReqAs(t, testUserID, http.MethodGet, "/api/app-calls?issue_id="+f.issueID, nil))
	var resp struct {
		Calls []IssueAppCallResponse `json:"calls"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	weLinkCalls := 0
	uniqueDeliveries := map[string]bool{}
	for _, call := range resp.Calls {
		if call.ToolkitSlug != "welink" {
			continue
		}
		weLinkCalls++
		if call.DeliveryID != nil {
			uniqueDeliveries[*call.DeliveryID] = true
		}
	}
	if weLinkCalls != 4 || len(uniqueDeliveries) != 1 {
		t.Fatalf("issue calls=%d unique deliveries=%d, want 4/1", weLinkCalls, len(uniqueDeliveries))
	}
}

func TestWelinkApp_LinkFailureDoesNotDuplicateSend(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	ctx := context.Background()
	if err := testutil.ExecDDL(ctx, testPool, `
		CREATE OR REPLACE FUNCTION test_fail_welink_link() RETURNS trigger AS $$
		BEGIN
			IF NEW.workspace_id::text = '`+testWorkspaceID+`' THEN
				RAISE EXCEPTION 'injected link failure';
			END IF;
			RETURN NEW;
		END $$ LANGUAGE plpgsql`); err != nil {
		t.Fatal(err)
	}
	if err := testutil.ExecDDL(ctx, testPool, `CREATE TRIGGER test_fail_welink_link BEFORE INSERT ON welink_app_call_delivery FOR EACH ROW EXECUTE FUNCTION test_fail_welink_link()`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		testutil.ExecDDL(context.Background(), testPool, `DROP TRIGGER IF EXISTS test_fail_welink_link ON welink_app_call_delivery`)
		testutil.ExecDDL(context.Background(), testPool, `DROP FUNCTION IF EXISTS test_fail_welink_link()`)
	})

	send := func() (string, bool) {
		_, text, isErr := f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
			"tool": welinkapp.ToolSend,
			"arguments": map[string]any{
				"title": "关联失败", "content": "不重复发送", "idempotency_key": "link-fail-key",
			},
		})
		return text, isErr
	}
	text, isErr := send()
	if isErr {
		t.Fatalf("send with link failure: %s", text)
	}
	var first map[string]any
	_ = json.Unmarshal([]byte(text), &first)
	deliveryID, _ := first["delivery_id"].(string)
	var queues, links, calls int
	testPool.QueryRow(ctx, `SELECT count(*) FROM welink_push_queue WHERE workspace_id = $1`, testWorkspaceID).Scan(&queues)
	testPool.QueryRow(ctx, `SELECT count(*) FROM welink_app_call_delivery WHERE workspace_id = $1`, testWorkspaceID).Scan(&links)
	testPool.QueryRow(ctx, `SELECT count(*) FROM app_tool_call WHERE workspace_id = $1 AND outcome = 'ok'`, testWorkspaceID).Scan(&calls)
	if queues != 1 || links != 0 || calls != 1 {
		t.Fatalf("after link failure queues=%d links=%d calls=%d, want 1/0/1", queues, links, calls)
	}
	// Drop the failure, retry the same key: no second delivery, and the new call links.
	if err := testutil.ExecDDL(ctx, testPool, `DROP TRIGGER test_fail_welink_link ON welink_app_call_delivery`); err != nil {
		t.Fatal(err)
	}
	text, isErr = send()
	if isErr {
		t.Fatalf("retry after link failure: %s", text)
	}
	var second map[string]any
	_ = json.Unmarshal([]byte(text), &second)
	if second["delivery_id"] != deliveryID || second["duplicate"] != true {
		t.Fatalf("retry result = %v, want duplicate of %s", second, deliveryID)
	}
	testPool.QueryRow(ctx, `SELECT count(*) FROM welink_push_queue WHERE workspace_id = $1`, testWorkspaceID).Scan(&queues)
	testPool.QueryRow(ctx, `SELECT count(*) FROM welink_app_call_delivery WHERE workspace_id = $1`, testWorkspaceID).Scan(&links)
	testPool.QueryRow(ctx, `SELECT count(*) FROM app_tool_call WHERE workspace_id = $1 AND outcome = 'ok'`, testWorkspaceID).Scan(&calls)
	if queues != 1 || links != 1 || calls != 2 {
		t.Fatalf("after retry queues=%d links=%d calls=%d, want 1/1/2", queues, links, calls)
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
	view, err := realService.Get(ctx, welinkapp.CallInput{WorkspaceID: testWorkspaceID, UserID: testUserID, TaskID: f.taskID}, result.ID)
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
	view, err = realService.Get(ctx, welinkapp.CallInput{WorkspaceID: testWorkspaceID, UserID: testUserID, TaskID: f.taskID}, result.ID)
	if err != nil {
		t.Fatal(err)
	}
	if view["status"] != "sent_unknown" || view["upstream_mode"] != "unknown" || view["simulated"] != false {
		t.Fatalf("historical unknown view = %v", view)
	}
}

func appsReqAsWS(t *testing.T, userID, workspaceID, method, path string, body any) *http.Request {
	t.Helper()
	req := newRequestAs(userID, method, path, body)
	member, err := testHandler.Queries.GetMemberByUserAndWorkspace(context.Background(), db.GetMemberByUserAndWorkspaceParams{
		UserID: util.MustParseUUID(userID), WorkspaceID: util.MustParseUUID(workspaceID),
	})
	if err != nil {
		t.Fatalf("load member %s in %s: %v", userID, workspaceID, err)
	}
	return req.WithContext(middleware.SetMemberContext(req.Context(), workspaceID, member))
}

func TestWelinkApp_TwoWorkspacesTwoUsers(t *testing.T) {
	f := newWelinkAppsFixture(t)
	otherWS := dbfx.Workspace(t, "WeLink other", "welink-other-"+fmt.Sprint(time.Now().UnixNano()), testutil.Cols{"issue_prefix": "WLO"})
	dbfx.Member(t, otherWS, testUserID, "owner")
	dbfx.Member(t, otherWS, f.member, "member")
	f.bindWelink(t, testUserID, "wl-owner")
	f.bindWelink(t, f.member, "wl-member")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})

	// Binding is user-scoped: the same member is connected in the other workspace without re-binding.
	w := httptest.NewRecorder()
	f.h.GetAppsOverview(w, appsReqAsWS(t, testUserID, otherWS, http.MethodGet, "/api/apps", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("other workspace overview = %d %s", w.Code, w.Body.String())
	}
	var overview AppsOverviewResponse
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
		t.Fatalf("other workspace does not reuse the binding: %+v", overview.Personal)
	}

	// Send in workspace A, then query from a run in workspace B: not found.
	text, isErr := f.weLinkSend(t, f.token(t), "workspace-a")
	if isErr {
		t.Fatalf("send in A: %s", text)
	}
	var sent map[string]any
	_ = json.Unmarshal([]byte(text), &sent)
	deliveryID, _ := sent["delivery_id"].(string)

	otherRuntime := dbfx.Runtime(t, "welink-other-runtime", testutil.Cols{"workspace_id": otherWS, "owner_id": testUserID})
	otherAgent := dbfx.Agent(t, "Other WeLink agent", otherRuntime, testutil.Cols{
		"workspace_id": otherWS, "owner_id": testUserID, "permission_mode": "public_to", "visibility": "workspace",
	})
	otherTask := dbfx.Task(t, otherAgent, testutil.Cols{
		"runtime_id": otherRuntime, "status": "running", "dispatched_at": testutil.Raw("now()"),
		"originator_user_id": testUserID, "initiator_user_id": testUserID, "accountable_user_id": testUserID,
		"originator_source": "direct_human",
	})
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM agent_task_queue WHERE id = $1`, otherTask)
		testPool.Exec(context.Background(), `DELETE FROM agent WHERE id = $1`, otherAgent)
		testPool.Exec(context.Background(), `DELETE FROM agent_runtime WHERE id = $1`, otherRuntime)
	})
	svc := welinkapp.New(welinkapp.Config{DB: testPool, Tx: testPool, SenderConfig: welink.Config{UpstreamMode: welink.ModeMock}, Issues: f.h})
	if _, err := svc.Get(context.Background(), welinkapp.CallInput{WorkspaceID: otherWS, UserID: testUserID, AgentID: otherAgent, TaskID: otherTask}, deliveryID); err == nil || !strings.Contains(err.Error(), "No delivery") {
		t.Fatalf("cross-workspace query = %v, want delivery_not_found", err)
	}
	// Another member in the same workspace also cannot read it.
	_, text, isErr = f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
		"tool": welinkapp.ToolGetDelivery, "arguments": map[string]any{"delivery_id": deliveryID},
	})
	if isErr {
		t.Fatalf("owner query: %s", text)
	}
}

type welinkEntryFixture struct {
	*autopilotAppsFixture
}

func newWelinkEntryFixture(t *testing.T) *welinkEntryFixture {
	t.Helper()
	f := newAutopilotAppsFixture(t)
	f.h.ConnectedApps.SetWeLink(welinkapp.New(welinkapp.Config{
		DB:           testPool,
		Tx:           testPool,
		SenderConfig: welink.Config{UpstreamMode: welink.ModeMock},
		Issues:       f.h,
	}))
	t.Cleanup(func() {
		ctx := context.Background()
		testPool.Exec(ctx, `DELETE FROM welink_app_call_delivery WHERE workspace_id = $1`, testWorkspaceID)
		testPool.Exec(ctx, `DELETE FROM welink_delivery_log WHERE workspace_id = $1`, testWorkspaceID)
		testPool.Exec(ctx, `DELETE FROM welink_push_queue WHERE workspace_id = $1`, testWorkspaceID)
		testPool.Exec(ctx, `DELETE FROM welink_user_binding WHERE user_id = ANY($1::uuid[])`, []string{testUserID, f.member})
		testPool.Exec(ctx, `DELETE FROM welink_agent_migration WHERE workspace_id = $1`, testWorkspaceID)
	})
	return &welinkEntryFixture{autopilotAppsFixture: f}
}

func (f *welinkEntryFixture) assertGatewayOnly(t *testing.T, claimed AgentTaskResponse, expected string) string {
	t.Helper()
	var parsed struct {
		MCPServers map[string]json.RawMessage `json:"mcpServers"`
	}
	if err := json.Unmarshal(claimed.Agent.McpConfig, &parsed); err != nil {
		t.Fatalf("mcp_config: %v (%s)", err, claimed.Agent.McpConfig)
	}
	if _, ok := parsed.MCPServers[connectedapps.GatewayServerName]; !ok {
		t.Fatalf("mcp_config missing multica_apps: %s", claimed.Agent.McpConfig)
	}
	if _, legacy := parsed.MCPServers["welink-notify"]; legacy {
		t.Fatalf("legacy weLink server mounted alongside the gateway: %s", claimed.Agent.McpConfig)
	}
	app, ok := findClaimedApp(claimed.ConnectedApps, "welink")
	if !ok || app.AccountStatus != "connected" || app.Provider != connectedapps.Provider {
		t.Fatalf("claimed connected apps = %+v (found=%v), want connected welink via multica", claimed.ConnectedApps, ok)
	}
	if expected != "" && uuidToString(parseUUID(expected)) != expected {
		t.Fatalf("unexpected expected id %q", expected)
	}
	token := extractGatewayBearerToken(t, claimed.Agent.McpConfig)
	text, isErr := f.weLinkSend(t, token, "entry")
	if isErr {
		t.Fatalf("gateway send: %s", text)
	}
	var sent map[string]any
	_ = json.Unmarshal([]byte(text), &sent)
	deliveryID, _ := sent["delivery_id"].(string)
	if deliveryID == "" {
		t.Fatalf("send result = %s", text)
	}
	var source, recipient, initiator, agentID, taskID string
	if err := testPool.QueryRow(context.Background(), `
		SELECT source, recipient_id::text, initiator_user_id::text, agent_id::text, task_id::text
		FROM welink_push_queue WHERE id = $1`, deliveryID).Scan(&source, &recipient, &initiator, &agentID, &taskID); err != nil {
		t.Fatal(err)
	}
	if source != "agent" || recipient != expected || initiator != expected || agentID != f.agentID || taskID != claimed.ID {
		t.Fatalf("queue row = source=%s recipient=%s initiator=%s agent=%s task=%s", source, recipient, initiator, agentID, taskID)
	}
	var calls, links int
	testPool.QueryRow(context.Background(), `SELECT count(*) FROM app_tool_call WHERE task_id = $1 AND toolkit_slug = 'welink' AND outcome = 'ok'`, claimed.ID).Scan(&calls)
	testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_app_call_delivery WHERE delivery_id = $1`, deliveryID).Scan(&links)
	if calls != 1 || links != 1 {
		t.Fatalf("audit calls=%d links=%d, want 1/1", calls, links)
	}
	return deliveryID
}

func TestWelinkEntry_ChatTaskAutomationUseGateway(t *testing.T) {
	f := newWelinkEntryFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	ctx := context.Background()

	// Chat entry: a member's chat message enqueues the run.
	chatID := dbfx.Insert(t, "chat_session", testutil.Cols{
		"workspace_id": testWorkspaceID, "agent_id": f.agentID, "creator_id": testUserID,
		"title": "WeLink chat", "runtime_id": f.runtimeID,
	})
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM chat_message WHERE chat_session_id = $1`, chatID)
		testPool.Exec(context.Background(), testutil.DeleteTasksWhere(`chat_session_id = $1`), chatID)
		testPool.Exec(context.Background(), `DELETE FROM chat_session WHERE id = $1`, chatID)
	})
	session, err := f.h.Queries.GetChatSession(ctx, parseUUID(chatID))
	if err != nil {
		t.Fatal(err)
	}
	agent, err := f.h.Queries.GetAgent(ctx, parseUUID(f.agentID))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.h.TaskService.SendDirectChatMessage(ctx, session, agent, parseUUID(testUserID), "send my briefing", nil, "member", parseUUID(testUserID)); err != nil {
		t.Fatalf("SendDirectChatMessage: %v", err)
	}
	chatClaimed := f.claimNextTask(t)
	f.assertGatewayOnly(t, chatClaimed, testUserID)
	if _, err := testPool.Exec(ctx, `UPDATE agent_task_queue SET status = 'completed', completed_at = now() WHERE id = $1`, chatClaimed.ID); err != nil {
		t.Fatal(err)
	}

	// Task entry: an issue assigned to the agent, enqueued by a member actor.
	issue := dbfx.Issue(t, "WeLink task entry", testutil.Cols{
		"workspace_id": testWorkspaceID, "creator_id": testUserID, "assignee_type": "agent", "assignee_id": f.agentID,
	})
	t.Cleanup(func() {
		testPool.Exec(context.Background(), testutil.DeleteTasksWhere(`issue_id = $1`), issue)
		testPool.Exec(context.Background(), `DELETE FROM issue WHERE id = $1`, issue)
	})
	issueRow, err := f.h.Queries.GetIssue(ctx, parseUUID(issue))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.h.TaskService.EnqueueTaskForIssueByActor(ctx, issueRow, parseUUID(testUserID)); err != nil {
		t.Fatalf("EnqueueTaskForIssueByActor: %v", err)
	}
	taskClaimed := f.claimNextTask(t)
	f.assertGatewayOnly(t, taskClaimed, testUserID)
	if _, err := testPool.Exec(ctx, `UPDATE agent_task_queue SET status = 'completed', completed_at = now() WHERE id = $1`, taskClaimed.ID); err != nil {
		t.Fatal(err)
	}

	// Automation entry: a real schedule trigger created by the member.
	ap := f.createRunOnlyAutopilot(t, "WeLink automation", testUserID)
	triggerID := f.createTrigger(t, uuidToString(ap.ID), "schedule", testUserID)
	run, err := f.apSvc.DispatchAutopilot(ctx, ap, triggerID, "schedule", nil)
	if err != nil {
		t.Fatalf("DispatchAutopilot(schedule): %v", err)
	}
	autoClaimed := f.claimNextTask(t)
	if autoClaimed.ID != uuidToString(run.TaskID) {
		t.Fatalf("claimed task = %s, want %s", autoClaimed.ID, uuidToString(run.TaskID))
	}
	f.assertGatewayOnly(t, autoClaimed, testUserID)
	if _, err := testPool.Exec(ctx, `UPDATE agent_task_queue SET status = 'completed', completed_at = now() WHERE id = $1`, autoClaimed.ID); err != nil {
		t.Fatal(err)
	}

	// A trigger created by an unbound member sends only to that member, never to the autopilot creator.
	otherTrigger := f.createTrigger(t, uuidToString(ap.ID), "schedule", f.member)
	otherRun, err := f.apSvc.DispatchAutopilot(ctx, ap, otherTrigger, "schedule", nil)
	if err != nil {
		t.Fatalf("DispatchAutopilot(other): %v", err)
	}
	otherClaimed := f.claimNextTask(t)
	if otherClaimed.ID != uuidToString(otherRun.TaskID) {
		t.Fatalf("claimed other task = %s, want %s", otherClaimed.ID, uuidToString(otherRun.TaskID))
	}
	if app, ok := findClaimedApp(otherClaimed.ConnectedApps, "welink"); !ok || app.AccountStatus != "not_connected" {
		t.Fatalf("other trigger welink = %+v (found=%v), want not_connected", app, ok)
	}
	otherToken := extractGatewayBearerToken(t, otherClaimed.Agent.McpConfig)
	_, text, isErr := f.gateway(t, otherToken, "apps_run_tool", map[string]any{
		"tool":      welinkapp.ToolSend,
		"arguments": map[string]any{"title": "member trigger", "content": "x"},
	})
	if !isErr || !strings.Contains(text, "welink_not_bound") {
		t.Fatalf("other trigger send = %v %s", isErr, text)
	}
}

type welinkMarkerFaultDB struct {
	dbExecutor
	failRead  bool
	failWrite bool
}

type welinkErrRow struct{ err error }

func (r welinkErrRow) Scan(...any) error { return r.err }

func (d *welinkMarkerFaultDB) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	if d.failRead && strings.Contains(sql, "welink_agent_migration") {
		return welinkErrRow{err: fmt.Errorf("marker read failed")}
	}
	return d.dbExecutor.QueryRow(ctx, sql, args...)
}

func (d *welinkMarkerFaultDB) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	if d.failWrite && strings.Contains(sql, "INSERT INTO welink_agent_migration") {
		return pgconn.CommandTag{}, fmt.Errorf("marker write failed")
	}
	return d.dbExecutor.Exec(ctx, sql, args...)
}

func welinkMarkerFailureTrigger(t *testing.T, agentID string) (drop func()) {
	t.Helper()
	name := fmt.Sprintf("welink_marker_fail_%d", testSeq.Add(1))
	fn := name + "_fn"
	if err := testutil.ExecDDL(context.Background(), testPool, fmt.Sprintf(`
		CREATE FUNCTION %s() RETURNS trigger LANGUAGE plpgsql AS $fn$
		BEGIN
			IF NEW.agent_id = '%s'::uuid THEN
				RAISE EXCEPTION 'marker write failed';
			END IF;
			RETURN NEW;
		END
		$fn$`, fn, agentID)); err != nil {
		t.Fatalf("create marker failure function: %v", err)
	}
	if err := testutil.ExecDDL(context.Background(), testPool, fmt.Sprintf(`
		CREATE TRIGGER %s BEFORE INSERT ON welink_agent_migration
		FOR EACH ROW EXECUTE FUNCTION %s()`, name, fn)); err != nil {
		t.Fatalf("create marker failure trigger: %v", err)
	}
	drop = func() {
		testutil.ExecDDL(context.Background(), testPool, fmt.Sprintf(`DROP TRIGGER IF EXISTS %s ON welink_agent_migration`, name))
		testutil.ExecDDL(context.Background(), testPool, fmt.Sprintf(`DROP FUNCTION IF EXISTS %s()`, fn))
	}
	t.Cleanup(drop)
	return drop
}

func TestWelinkApp_MarkerWriteFailureRollsBackGrant(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM welink_agent_migration WHERE agent_id = $1`, f.agentID)
	})
	drop := welinkMarkerFailureTrigger(t, f.agentID)

	w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("marker write failure status = %d %s", w.Code, w.Body.String())
	}
	var apps, markers int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM agent_app WHERE agent_id = $1 AND toolkit_slug = 'welink'`, f.agentID).Scan(&apps); err != nil {
		t.Fatal(err)
	}
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_agent_migration WHERE agent_id = $1`, f.agentID).Scan(&markers); err != nil {
		t.Fatal(err)
	}
	if apps != 0 || markers != 0 {
		t.Fatalf("after failed marker write apps=%d markers=%d, want 0/0 (grant must roll back)", apps, markers)
	}

	// Once the marker can be written, the same grant commits with its marker.
	drop()
	if w := f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}}); w.Code != http.StatusOK {
		t.Fatalf("grant after marker recovery = %d %s", w.Code, w.Body.String())
	}
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_agent_migration WHERE agent_id = $1`, f.agentID).Scan(&markers); err != nil {
		t.Fatal(err)
	}
	if markers != 1 {
		t.Fatalf("markers after recovery = %d, want 1", markers)
	}
}

func TestWelinkApp_RequestApprovalMarkerFailureRollsBackGrant(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM welink_agent_migration WHERE agent_id = $1`, f.agentID)
	})
	drop := welinkMarkerFailureTrigger(t, f.agentID)
	var requestID string
	if err := testPool.QueryRow(context.Background(), `
		INSERT INTO app_action_request (workspace_id, kind, status, task_id, agent_id, issue_id, approver_user_id, account_scope, toolkit_slug, expires_at)
		VALUES ($1, 'connect', 'pending', $2, $3, $4, $5, 'personal', 'welink', now() + interval '1 hour')
		RETURNING id::text`, testWorkspaceID, f.taskID, f.agentID, f.issueID, testUserID).Scan(&requestID); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	f.h.ApproveAppRequest(w, withURLParam(appsReqAs(t, testUserID, http.MethodPost, "/api/app-requests/"+requestID+"/approve", nil), "id", requestID))
	if w.Code != http.StatusOK {
		t.Fatalf("approve marker failure status = %d %s", w.Code, w.Body.String())
	}
	var apps, markers int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM agent_app WHERE agent_id = $1 AND toolkit_slug = 'welink'`, f.agentID).Scan(&apps); err != nil {
		t.Fatal(err)
	}
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_agent_migration WHERE agent_id = $1`, f.agentID).Scan(&markers); err != nil {
		t.Fatal(err)
	}
	if apps != 0 || markers != 0 {
		t.Fatalf("approval with failed marker write apps=%d markers=%d, want 0/0", apps, markers)
	}
	var status string
	if err := testPool.QueryRow(context.Background(), `SELECT status FROM app_action_request WHERE id = $1`, requestID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "failed" {
		t.Fatalf("request status after marker failure = %q, want failed", status)
	}

	drop()
	requestID = ""
	if err := testPool.QueryRow(context.Background(), `
		INSERT INTO app_action_request (workspace_id, kind, status, task_id, agent_id, issue_id, approver_user_id, account_scope, toolkit_slug, expires_at)
		VALUES ($1, 'connect', 'pending', $2, $3, $4, $5, 'personal', 'welink', now() + interval '1 hour')
		RETURNING id::text`, testWorkspaceID, f.taskID, f.agentID, f.issueID, testUserID).Scan(&requestID); err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	f.h.ApproveAppRequest(w, withURLParam(appsReqAs(t, testUserID, http.MethodPost, "/api/app-requests/"+requestID+"/approve", nil), "id", requestID))
	if w.Code != http.StatusOK {
		t.Fatalf("approve after marker recovery status = %d %s", w.Code, w.Body.String())
	}
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM agent_app WHERE agent_id = $1 AND toolkit_slug = 'welink'`, f.agentID).Scan(&apps); err != nil {
		t.Fatal(err)
	}
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_agent_migration WHERE agent_id = $1`, f.agentID).Scan(&markers); err != nil {
		t.Fatal(err)
	}
	if apps != 1 || markers != 1 {
		t.Fatalf("approval after marker recovery apps=%d markers=%d, want 1/1", apps, markers)
	}
}

func setupWelinkLegacyMCP(t *testing.T, f *appsFixture) {
	t.Helper()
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
	if _, err := testPool.Exec(context.Background(), `
		UPDATE issue SET assignee_type = 'agent', assignee_id = $2 WHERE id = $1`, f.issueID, f.agentID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(context.Background(), `
		UPDATE agent_task_queue
		SET dispatched_at = now(), initiator_user_id = $2,
		    trigger_evidence_kind = 'issue_assignment', trigger_evidence_ref_id = $3
		WHERE id = $1`, f.taskID, testUserID, f.issueID); err != nil {
		t.Fatal(err)
	}
}

func claimLegacyRemoved(t *testing.T, f *appsFixture) {
	t.Helper()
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
		t.Fatalf("legacy entry still injected: %s", merged)
	}
}

func TestWelinkApp_MigrationReadFailureFailsClosed(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM welink_agent_migration WHERE agent_id = $1`, f.agentID)
	})
	setupWelinkLegacyMCP(t, f)
	token := welinkMCPTokenForTask(t, f.taskID)

	healthy := f.h.DB
	f.h.DB = &welinkMarkerFaultDB{dbExecutor: healthy, failRead: true}
	t.Cleanup(func() { f.h.DB = healthy })

	// Claim: migration state is unconfirmed, so the legacy entry is omitted
	// rather than injected alongside the Connected App.
	claimLegacyRemoved(t, f)

	// The old endpoint also fails closed instead of allowing a send/query.
	isErr, got := welinkAppLegacyCall(t, f, token, "welink_send_notification", map[string]any{"title": "unconfirmed", "content": "x"})
	if !isErr || got["code"] != "internal_error" {
		t.Fatalf("legacy send with unreadable migration state = %v %v, want internal_error", isErr, got)
	}
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_push_queue WHERE workspace_id = $1`, testWorkspaceID).Scan(new(int)); err != nil {
		t.Fatal(err)
	}
	var queued int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM welink_push_queue WHERE workspace_id = $1`, testWorkspaceID).Scan(&queued); err != nil {
		t.Fatal(err)
	}
	if queued != 0 {
		t.Fatalf("queued notifications with unreadable migration state = %d, want 0", queued)
	}
}

func TestWelinkApp_RevokeWithoutCallHistoryKeepsLegacyRetired(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM welink_agent_migration WHERE agent_id = $1`, f.agentID)
	})
	setupWelinkLegacyMCP(t, f)
	var calls int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM app_tool_call WHERE agent_id = $1`, f.agentID).Scan(&calls); err != nil {
		t.Fatal(err)
	}
	if calls != 0 {
		t.Fatalf("fixture already has %d tool calls", calls)
	}
	// Revoke before the agent ever used the native app: the marker written
	// with the grant must still keep the old path off.
	f.putAgentApps(t, testUserID, []map[string]string{})
	claimLegacyRemoved(t, f)
	token := welinkMCPTokenForTask(t, f.taskID)
	if isErr, got := welinkAppLegacyCall(t, f, token, "welink_send_notification", map[string]any{"title": "revoked-no-history", "content": "x"}); !isErr || got["code"] != "welink_app_revoked" {
		t.Fatalf("legacy send after revoke without history = %v %v", isErr, got)
	}
	if isErr, got := welinkAppLegacyCall(t, f, token, "welink_get_delivery", map[string]any{"delivery_id": "11111111-2222-4333-8444-555555555551"}); !isErr || got["code"] != "welink_app_revoked" {
		t.Fatalf("legacy query after revoke without history = %v %v", isErr, got)
	}
}

func TestWelinkApp_OldLegacyCredentialRecheckedAfterMigration(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM welink_agent_migration WHERE agent_id = $1`, f.agentID)
	})
	setupWelinkLegacyMCP(t, f)
	// A credential minted before the agent moved to the Connected App still
	// works on the confirmed-unmigrated legacy path.
	token := welinkMCPTokenForTask(t, f.taskID)
	if isErr, got := welinkAppLegacyCall(t, f, token, "welink_get_delivery", map[string]any{"delivery_id": "11111111-2222-4333-8444-555555555551"}); !isErr || got["code"] != "delivery_not_found" {
		t.Fatalf("unmigrated legacy query = %v %v, want delivery_not_found", isErr, got)
	}

	// After migration the same old credential is checked against the new
	// grant: read-only refuses send.
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "read"}})
	if isErr, got := welinkAppLegacyCall(t, f, token, "welink_send_notification", map[string]any{"title": "old-token-read", "content": "x"}); !isErr || got["code"] != "welink_read_only" {
		t.Fatalf("old legacy credential after read-only migration = %v %v", isErr, got)
	}

	// Catalog disabled refuses both send and query for the old credential.
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	if _, err := testPool.Exec(context.Background(), `
		INSERT INTO workspace_app_setting (workspace_id, catalog_mode, allowed_toolkits)
		VALUES ($1, 'custom', '{}')
		ON CONFLICT (workspace_id) DO UPDATE SET catalog_mode = 'custom', allowed_toolkits = '{}'`, testWorkspaceID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		testPool.Exec(context.Background(), `DELETE FROM workspace_app_setting WHERE workspace_id = $1`, testWorkspaceID)
	})
	if isErr, got := welinkAppLegacyCall(t, f, token, "welink_send_notification", map[string]any{"title": "old-token-off", "content": "x"}); !isErr || got["code"] != "welink_app_disabled" {
		t.Fatalf("old legacy credential with catalog disabled send = %v %v", isErr, got)
	}
	if isErr, got := welinkAppLegacyCall(t, f, token, "welink_get_delivery", map[string]any{"delivery_id": "11111111-2222-4333-8444-555555555551"}); !isErr || got["code"] != "welink_app_disabled" {
		t.Fatalf("old legacy credential with catalog disabled query = %v %v", isErr, got)
	}
}

func TestWelinkApp_AuditLinkFailureKeepsCallAndDeliveryRecoverable(t *testing.T) {
	f := newWelinkAppsFixture(t)
	f.bindWelink(t, testUserID, "wl-owner")
	f.putAgentApps(t, testUserID, []map[string]string{{"toolkit_slug": "welink", "account_scope": "personal", "level": "write"}})
	ctx := context.Background()
	fn := fmt.Sprintf("welink_link_fail_%d", testSeq.Add(1))
	trg := fn + "_trg"
	if err := testutil.ExecDDL(ctx, testPool, fmt.Sprintf(`
		CREATE FUNCTION %s() RETURNS trigger AS $$
		BEGIN
			IF NEW.workspace_id::text = '%s' THEN
				RAISE EXCEPTION 'injected sustained link failure';
			END IF;
			RETURN NEW;
		END $$ LANGUAGE plpgsql`, fn, testWorkspaceID)); err != nil {
		t.Fatal(err)
	}
	if err := testutil.ExecDDL(ctx, testPool, fmt.Sprintf(`
		CREATE TRIGGER %s BEFORE INSERT ON welink_app_call_delivery
		FOR EACH ROW EXECUTE FUNCTION %s()`, trg, fn)); err != nil {
		t.Fatal(err)
	}
	drop := func() {
		testutil.ExecDDL(context.Background(), testPool, fmt.Sprintf(`DROP TRIGGER IF EXISTS %s ON welink_app_call_delivery`, trg))
		testutil.ExecDDL(context.Background(), testPool, fmt.Sprintf(`DROP FUNCTION IF EXISTS %s()`, fn))
	}
	t.Cleanup(drop)

	send := func(title string) map[string]any {
		t.Helper()
		_, text, isErr := f.gateway(t, f.token(t), "apps_run_tool", map[string]any{
			"tool": welinkapp.ToolSend,
			"arguments": map[string]any{
				"title": title, "content": "private body content", "idempotency_key": "link-recovery-key",
			},
		})
		if isErr {
			t.Fatalf("send with link failure: %s", text)
		}
		if strings.Contains(text, "private body content") || strings.Contains(text, title) {
			t.Fatalf("tool result leaked message body: %s", text)
		}
		var out map[string]any
		if err := json.Unmarshal([]byte(text), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	first := send("first title")
	deliveryID, _ := first["delivery_id"].(string)
	callID, _ := first["call_id"].(string)
	if deliveryID == "" || callID == "" {
		t.Fatalf("tool result must expose traceable call_id and delivery_id: %v", first)
	}
	var resultRef, errText *string
	if err := testPool.QueryRow(ctx, `SELECT result_ref, error FROM app_tool_call WHERE id = $1`, callID).Scan(&resultRef, &errText); err != nil {
		t.Fatal(err)
	}
	if resultRef == nil || *resultRef != deliveryID || errText != nil {
		t.Fatalf("call row result_ref=%v error=%v, want delivery id %s and no error", resultRef, errText, deliveryID)
	}

	issueCalls := func() []IssueAppCallResponse {
		t.Helper()
		w := appsReqAs(t, testUserID, "GET", "/api/app-calls?issue_id="+f.issueID, nil)
		rec := testutil.Call(t, f.h.ListIssueAppCalls, w)
		var resp struct {
			Calls []IssueAppCallResponse `json:"calls"`
		}
		rec.Want(200).JSON(&resp)
		return resp.Calls
	}
	findCall := func(calls []IssueAppCallResponse, id string) IssueAppCallResponse {
		for _, c := range calls {
			if c.ID == id {
				return c
			}
		}
		t.Fatalf("call %s not found", id)
		return IssueAppCallResponse{}
	}
	// While the link table still rejects writes, the task view resolves the
	// delivery through result_ref and shows its queued status.
	got := findCall(issueCalls(), callID)
	if got.DeliveryID == nil || *got.DeliveryID != deliveryID || got.DeliveryStatus != "queued" {
		t.Fatalf("call while link failing = %+v, want delivery %s queued", got, deliveryID)
	}
	var links int
	testPool.QueryRow(ctx, `SELECT count(*) FROM welink_app_call_delivery WHERE workspace_id = $1`, testWorkspaceID).Scan(&links)
	if links != 0 {
		t.Fatalf("links while write fails = %d, want 0", links)
	}

	// The worker updates the delivery; the fallback reflects the new status.
	upstream := &welink.MockUpstream{}
	worker := &welink.Worker{DB: testPool, Sender: welink.NewSender(welink.DefaultConfig(), upstream)}
	if _, err := worker.Once(ctx); err != nil {
		t.Fatal(err)
	}
	got = findCall(issueCalls(), callID)
	if got.DeliveryStatus != "simulated" || got.UpstreamMode != "mock" {
		t.Fatalf("call after worker = %+v, want simulated/mock", got)
	}

	// A duplicate retry with the same key creates no second delivery and no
	// second queue row; both calls point at the one delivery.
	second := send("second title")
	if second["delivery_id"] != deliveryID || second["duplicate"] != true {
		t.Fatalf("duplicate retry = %v, want duplicate of %s", second, deliveryID)
	}
	secondCallID, _ := second["call_id"].(string)
	if secondCallID == "" || secondCallID == callID {
		t.Fatalf("duplicate retry call id = %q (first %s)", secondCallID, callID)
	}
	var queues int
	testPool.QueryRow(ctx, `SELECT count(*) FROM welink_push_queue WHERE workspace_id = $1`, testWorkspaceID).Scan(&queues)
	if queues != 1 {
		t.Fatalf("queue rows after duplicate = %d, want 1", queues)
	}
	calls := issueCalls()
	firstCall, secondCall := findCall(calls, callID), findCall(calls, secondCallID)
	if firstCall.DeliveryID == nil || secondCall.DeliveryID == nil || *firstCall.DeliveryID != deliveryID || *secondCall.DeliveryID != deliveryID {
		t.Fatalf("duplicate calls delivery ids = %v / %v, want %s", firstCall.DeliveryID, secondCall.DeliveryID, deliveryID)
	}
	if firstCall.DeliveryStatus != "simulated" || secondCall.DeliveryStatus != "simulated" {
		t.Fatalf("duplicate call statuses = %s / %s, want simulated", firstCall.DeliveryStatus, secondCall.DeliveryStatus)
	}

	// Once link writes recover, the next refresh self-heals the relation for
	// every call and the status stays current.
	drop()
	got = findCall(issueCalls(), callID)
	if got.DeliveryStatus != "simulated" || got.DeliveryID == nil || *got.DeliveryID != deliveryID {
		t.Fatalf("call after recovery = %+v, want simulated delivery %s", got, deliveryID)
	}
	testPool.QueryRow(ctx, `SELECT count(*) FROM welink_app_call_delivery WHERE workspace_id = $1 AND delivery_id = $2`, testWorkspaceID, deliveryID).Scan(&links)
	if links != 2 {
		t.Fatalf("links after recovery = %d, want 2 (one per call, one delivery)", links)
	}
}
