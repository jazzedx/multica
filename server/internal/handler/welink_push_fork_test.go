package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/serverconn"
)

// welinkPushFixture builds a workspace, two members, their policies and
// bindings for the A-2 queue tests.
type welinkPushFixture struct {
	wsID   string
	admin  string
	userID string
	other  string
}

func newWelinkPushFixture(t *testing.T, name string) welinkPushFixture {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	suffix := fmt.Sprintf("%s-%d", name, time.Now().UnixNano())
	f := welinkPushFixture{
		wsID:   dbfx.Workspace(t, "Welink push "+name, "welink-push-"+suffix),
		userID: dbfx.User(t, "Welink push user", fmt.Sprintf("welink-push-%s@test", suffix)),
	}
	f.other = dbfx.User(t, "Welink push other", fmt.Sprintf("welink-push-other-%s@test", suffix))
	f.admin = dbfx.User(t, "Welink push admin", fmt.Sprintf("welink-push-admin-%s@test", suffix))
	dbfx.Member(t, f.wsID, f.admin, "owner")
	dbfx.Member(t, f.wsID, f.userID, "member")
	dbfx.Member(t, f.wsID, f.other, "member")
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_delivery_log WHERE workspace_id=$1`, f.wsID)
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_push_queue WHERE workspace_id=$1`, f.wsID)
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_notify_policy WHERE workspace_id=$1`, f.wsID)
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_notify_group WHERE workspace_id=$1`, f.wsID)
		_, _ = testPool.Exec(ctx, `DELETE FROM welink_user_binding WHERE user_id = ANY($1::uuid[])`, []string{f.userID, f.other, f.admin})
	})
	return f
}

func (f welinkPushFixture) bind(t *testing.T, userID, welinkUserID, status string) {
	t.Helper()
	if _, err := testPool.Exec(context.Background(), `
		INSERT INTO welink_user_binding (user_id, welink_user_id, source, status, bound_at, updated_at)
		VALUES ($1, $2, 'oauth', $3, now(), now())
		ON CONFLICT (user_id) DO UPDATE SET welink_user_id = EXCLUDED.welink_user_id, status = EXCLUDED.status, updated_at = now()`,
		userID, welinkUserID, status); err != nil {
		t.Fatalf("bind weLink user: %v", err)
	}
}

func (f welinkPushFixture) policy(t *testing.T, event string, minLevel any, recipients ...string) {
	t.Helper()
	raw, _ := json.Marshal(recipients)
	condition := `{}`
	if minLevel != nil {
		level, _ := minLevel.(string)
		encoded, _ := json.Marshal(map[string]any{"level": map[string]any{"op": ">=", "val": level}})
		condition = string(encoded)
	}
	if _, err := testPool.Exec(context.Background(), `
		DELETE FROM welink_notify_policy WHERE workspace_id = $1 AND event = $2`, f.wsID, event); err != nil {
		t.Fatalf("clear policy: %v", err)
	}
	if _, err := testPool.Exec(context.Background(), `
		INSERT INTO welink_notify_policy (workspace_id, event, condition, min_level, recipient_ids, channel)
		VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, 'notification_center')`,
		f.wsID, event, condition, minLevel, string(raw)); err != nil {
		t.Fatalf("insert policy: %v", err)
	}
}

func (f welinkPushFixture) count(t *testing.T, sql string) int {
	t.Helper()
	var n int
	if err := testPool.QueryRow(context.Background(), sql, f.wsID).Scan(&n); err != nil {
		t.Fatalf("count: %v", err)
	}
	return n
}

func TestWelinkPushQueue_PolicyLevelFilterAndPerRecipientRows(t *testing.T) {
	f := newWelinkPushFixture(t, "enqueue")
	f.policy(t, welink.EventOpsAlert, "warning", f.userID, f.other)
	ctx := context.Background()
	cfg := welink.DefaultConfig()

	ws := welink.Workspace{ID: f.wsID}
	// A warning alert passes the "warning and above" policy: one row per recipient.
	created, err := welink.Enqueue(ctx, testPool, cfg, ws, welink.EventInput{
		Event: welink.EventOpsAlert, EventRef: "evt-1", Fields: map[string]string{"level": welink.LevelWarning},
		Message: &welink.Message{Title: "CPU 告警", Content: "CPU 95%"}, TTL: time.Hour, Now: time.Now(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if created != 2 {
		t.Fatalf("rows = %d, want 2 (one per recipient)", created)
	}
	// An info alert is below the policy threshold.
	created, err = welink.Enqueue(ctx, testPool, cfg, ws, welink.EventInput{
		Event: welink.EventOpsAlert, EventRef: "evt-2", Fields: map[string]string{"level": welink.LevelInfo},
		Message: &welink.Message{Title: "info"}, TTL: time.Hour, Now: time.Now(),
	})
	if err != nil || created != 0 {
		t.Fatalf("below-threshold rows = %d, %v; want 0", created, err)
	}
	// The same event ref inside the policy's dedupe window does not enqueue twice.
	created, err = welink.Enqueue(ctx, testPool, cfg, ws, welink.EventInput{
		Event: welink.EventOpsAlert, EventRef: "evt-1", Fields: map[string]string{"level": welink.LevelWarning},
		Message: &welink.Message{Title: "CPU 告警"}, TTL: time.Hour, Now: time.Now(),
	})
	if err != nil || created != 0 {
		t.Fatalf("deduped rows = %d, %v; want 0", created, err)
	}
	_ = cfg
}

func TestWelinkPushWorker_RetryTTLAndUnbound(t *testing.T) {
	f := newWelinkPushFixture(t, "worker")
	f.policy(t, welink.EventBlockedTask, nil, f.userID, f.other)
	f.bind(t, f.userID, "wx-user", "bound")
	// f.other stays unbound: its row must fail independently.
	ctx := context.Background()
	now := time.Now().Add(-time.Minute)
	cfg0 := welink.DefaultConfig()
	if _, err := welink.Enqueue(ctx, testPool, cfg0, welink.Workspace{ID: f.wsID}, welink.EventInput{
		Event: welink.EventBlockedTask, EventRef: "issue:retry",
		Fields:  map[string]string{"任务号": "VTX-1", "标题": "任务被阻塞"},
		Message: &welink.Message{Title: "任务被阻塞", Content: "VTX-1 · xxx"}, TTL: time.Hour, Now: now,
	}); err != nil {
		t.Fatal(err)
	}

	// First attempt: 48503 → backoff retry for the bound recipient, unbound fails.
	up := &welink.MockUpstream{Respond: func(welink.NotificationRequest) (welink.Response, error) {
		return welink.Response{Code: "48503", ErrMsg: "frequency limit"}, nil
	}}
	cfg := welink.DefaultConfig()
	cfg.BackoffBase = 30 * time.Second
	sender := welink.NewSender(cfg, up)
	clock := now.Add(2 * time.Minute)
	w := &welink.Worker{DB: testPool, Sender: sender, Now: func() time.Time { return clock }}
	if _, err := w.Once(ctx); err != nil {
		t.Fatal(err)
	}
	if n := f.count(t, `SELECT count(*) FROM welink_delivery_log WHERE workspace_id=$1 AND status='retrying'`); n != 1 {
		t.Fatalf("retrying rows = %d, want 1", n)
	}
	if n := f.count(t, `SELECT count(*) FROM welink_delivery_log WHERE workspace_id=$1 AND status='failed' AND code='unbound'`); n != 1 {
		t.Fatalf("unbound failed rows = %d, want 1", n)
	}
	if n := f.count(t, `SELECT count(*) FROM welink_push_queue WHERE workspace_id=$1 AND status='pending'`); n != 1 {
		t.Fatalf("pending rows after backoff = %d, want 1", n)
	}

	// Before the backoff elapses the row is not due.
	clock = clock.Add(10 * time.Second)
	if n, err := w.Once(ctx); err != nil || n != 0 {
		t.Fatalf("early retry n=%d err=%v, want 0", n, err)
	}

	// After the backoff it retries and succeeds.
	up.Respond = nil
	clock = clock.Add(30 * time.Second)
	if _, err := w.Once(ctx); err != nil {
		t.Fatal(err)
	}
	if n := f.count(t, `SELECT count(*) FROM welink_delivery_log WHERE workspace_id=$1 AND status='sent'`); n != 1 {
		t.Fatalf("sent rows = %d, want 1", n)
	}
	if n := f.count(t, `SELECT count(*) FROM welink_push_queue WHERE workspace_id=$1 AND status='sent'`); n != 1 {
		t.Fatalf("sent queue rows = %d, want 1", n)
	}

	// TTL expiry: a pending row past its expires_at turns expired, never sent.
	// The blocked_task policy still has the bound recipient (other's row failed).
	if _, err := welink.Enqueue(ctx, testPool, cfg0, welink.Workspace{ID: f.wsID}, welink.EventInput{
		Event: welink.EventBlockedTask, EventRef: "issue:expire",
		Fields:  map[string]string{"标题": "expire me"},
		Message: &welink.Message{Title: "expire me"}, TTL: time.Minute, Now: clock,
	}); err != nil {
		t.Fatal(err)
	}
	clock = clock.Add(2 * time.Minute)
	if _, err := w.Once(ctx); err != nil {
		t.Fatal(err)
	}
	// Both policy recipients had a pending row when the TTL elapsed, so both
	// expire without an attempt (one expiring per recipient).
	if n := f.count(t, `SELECT count(*) FROM welink_delivery_log WHERE workspace_id=$1 AND status='expired'`); n != 2 {
		t.Fatalf("expired rows = %d, want 2", n)
	}
	if n := f.count(t, `SELECT count(*) FROM welink_push_queue WHERE workspace_id=$1 AND status='expired'`); n != 2 {
		t.Fatalf("expired queue rows = %d, want 2", n)
	}
}

// VTX-561: a recipient group configured with a group assistant webhook is
// enqueued as a group robot row and delivered through the webhook channel.
func TestWelinkPushWorker_GroupRobotWebhook(t *testing.T) {
	f := newWelinkPushFixture(t, "webhook")
	ctx := context.Background()
	webhook := "https://open.welink.huaweicloud.com/api/werobot/v1/webhook/send?token=group-token&channel=standard"
	var groupID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO welink_notify_group (workspace_id, name, member_ids, webhook_url, roster, at_accounts)
		VALUES ($1, '群机器人', '[]'::jsonb, $2, '[{"account":"acct-1","name":"杨荣锋"}]'::jsonb, '["acct-1"]'::jsonb)
		RETURNING group_id::text`, f.wsID, webhook).Scan(&groupID); err != nil {
		t.Fatalf("insert webhook group: %v", err)
	}
	rawGroups, _ := json.Marshal([]string{groupID})
	if _, err := testPool.Exec(ctx, `
		INSERT INTO welink_notify_policy (workspace_id, event, condition, recipient_group_ids, channel)
		VALUES ($1, $2, '{}'::jsonb, $3::jsonb, 'notification_center')`,
		f.wsID, welink.EventOpsAlert, string(rawGroups)); err != nil {
		t.Fatalf("insert policy: %v", err)
	}
	now := time.Now().Add(-time.Minute)
	created, err := welink.Enqueue(ctx, testPool, welink.DefaultConfig(), welink.Workspace{ID: f.wsID}, welink.EventInput{
		Event: welink.EventOpsAlert, EventRef: "evt-webhook", Fields: map[string]string{"level": welink.LevelWarning},
		Message: &welink.Message{Title: "CPU 告警", Content: "CPU 95%"}, TTL: time.Hour, Now: now,
	})
	if err != nil || created != 1 {
		t.Fatalf("enqueued = %d, %v; want 1 group robot row", created, err)
	}
	var kind, recipientID string
	if err := testPool.QueryRow(ctx, `
		SELECT recipient_kind, recipient_id FROM welink_push_queue WHERE workspace_id=$1`, f.wsID).Scan(&kind, &recipientID); err != nil {
		t.Fatal(err)
	}
	if kind != welink.RecipientKindGroup || recipientID != groupID {
		t.Fatalf("queue row kind=%q recipient=%q, want group/%s", kind, recipientID, groupID)
	}
	up := &welink.MockUpstream{}
	cfg := welink.DefaultConfig()
	cfg.WebhookEnabled = true
	w := &welink.Worker{DB: testPool, Sender: welink.NewSender(cfg, up), Now: func() time.Time { return now.Add(time.Minute) }}
	if _, err := w.Once(ctx); err != nil {
		t.Fatal(err)
	}
	if len(up.Webhooks) != 1 || !strings.Contains(up.Webhooks[0].Content.Text, "CPU 告警") {
		t.Fatalf("webhook calls = %+v, want one alert", up.Webhooks)
	}
	if !up.Webhooks[0].IsAt || len(up.Webhooks[0].AtAccounts) != 1 || up.Webhooks[0].AtAccounts[0] != "acct-1" {
		t.Fatalf("webhook mention = %+v, want acct-1", up.Webhooks[0])
	}
	if !strings.Contains(up.Webhooks[0].Content.Text, "@acct-1") {
		t.Fatalf("webhook text = %q, want @acct-1 mention", up.Webhooks[0].Content.Text)
	}
	if n := f.count(t, `SELECT count(*) FROM welink_delivery_log WHERE workspace_id=$1 AND status='sent' AND recipient_kind='group'`); n != 1 {
		t.Fatalf("sent group rows = %d, want 1", n)
	}
}

func TestWelinkPushWorker_51019MarksBindingNeedsFollow(t *testing.T) {
	f := newWelinkPushFixture(t, "follow")
	f.policy(t, welink.EventOpsAlert, "warning", f.userID)
	f.bind(t, f.userID, "wx-user", "bound")
	ctx := context.Background()
	now := time.Now().Add(-time.Minute)
	if _, err := welink.Enqueue(ctx, testPool, welink.DefaultConfig(), welink.Workspace{ID: f.wsID}, welink.EventInput{
		Event: welink.EventOpsAlert, EventRef: "evt-51019", Fields: map[string]string{"level": welink.LevelCritical},
		Message: &welink.Message{Title: "CPU 告警"}, TTL: time.Hour, Now: now,
	}); err != nil {
		t.Fatal(err)
	}
	up := &welink.MockUpstream{Respond: func(welink.NotificationRequest) (welink.Response, error) {
		return welink.Response{Code: "51019", ErrMsg: "recipient has not followed"}, nil
	}}
	w := &welink.Worker{DB: testPool, Sender: welink.NewSender(welink.DefaultConfig(), up), Now: func() time.Time { return now.Add(time.Minute) }}
	if _, err := w.Once(ctx); err != nil {
		t.Fatal(err)
	}
	if n := f.count(t, `SELECT count(*) FROM welink_delivery_log WHERE workspace_id=$1 AND status='failed' AND code='51019'`); n != 1 {
		t.Fatalf("51019 failed rows = %d, want 1", n)
	}
	var status string
	if err := testPool.QueryRow(ctx, `SELECT status FROM welink_user_binding WHERE user_id=$1`, f.userID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "needs_follow" {
		t.Fatalf("binding status = %q, want needs_follow", status)
	}
	// The settings page now reports the binding as needs_follow and the row as failed.
	testHandler.WelinkConfig = welink.Config{}
	w2 := httptest.NewRecorder()
	req := newRequestAs(f.admin, http.MethodGet, "/api/welink/notify/config?workspace_id="+f.wsID, nil)
	req.Header.Set("X-Workspace-ID", f.wsID)
	testHandler.GetWelinkNotifyConfig(w2, req)
	if w2.Code != http.StatusOK {
		t.Fatalf("config status = %d: %s", w2.Code, w2.Body.String())
	}
	var resp WelinkNotifyConfigResponse
	if err := json.Unmarshal(w2.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Installation.Sender != "mock" {
		t.Errorf("sender = %q, want mock (inert A-2 default)", resp.Installation.Sender)
	}
	foundFailed := false
	for _, d := range resp.Deliveries {
		if d.Status == "failed" && d.Code == "51019" && d.RecipientName != "" {
			foundFailed = true
		}
	}
	if !foundFailed {
		t.Errorf("deliveries = %+v, want a failed 51019 row with recipient_name", resp.Deliveries)
	}
	for _, m := range resp.Members {
		if m.UserID == f.userID && m.BindingStatus != "needs_follow" {
			t.Errorf("member binding = %q, want needs_follow", m.BindingStatus)
		}
	}
}

func TestWelinkOpsHook_EnqueuesAlertsAndDedupes(t *testing.T) {
	f := newWelinkPushFixture(t, "opshook")
	f.policy(t, welink.EventOpsAlert, "warning", f.userID)
	ctx := context.Background()
	cpu := 95.0
	s := savedServer{serverSummary: serverSummary{
		Workspace: f.wsID, ID: "srv-1", Target: serverconn.Target{Name: "d4-server"},
	}}
	sample := serverconn.Sample{Status: "available", CPU: &cpu, SampledAt: time.Now()}
	testHandler.WelinkConfig = welink.Config{}
	testHandler.welinkNotifyOpsSample(ctx, s, sample)
	if n := f.count(t, `SELECT count(*) FROM welink_push_queue WHERE workspace_id=$1 AND event='ops_alert'`); n != 1 {
		t.Fatalf("ops alert queue rows = %d, want 1", n)
	}
	var eventRef, recipient string
	if err := testPool.QueryRow(ctx, `SELECT event_ref, recipient_id FROM welink_push_queue WHERE workspace_id=$1`, f.wsID).Scan(&eventRef, &recipient); err != nil {
		t.Fatal(err)
	}
	if eventRef != "server:srv-1:cpu" || recipient != f.userID {
		t.Fatalf("event_ref=%q recipient=%q", eventRef, recipient)
	}
	// The next sample of the same condition is deduped within the alert TTL.
	testHandler.welinkNotifyOpsSample(ctx, s, sample)
	if n := f.count(t, `SELECT count(*) FROM welink_push_queue WHERE workspace_id=$1 AND event='ops_alert'`); n != 1 {
		t.Fatalf("ops alert queue rows after resample = %d, want 1", n)
	}
}

func TestWelinkBlockedHook_EnqueuesForPolicyRecipients(t *testing.T) {
	f := newWelinkPushFixture(t, "blockedhook")
	f.policy(t, welink.EventBlockedTask, nil, f.userID, f.other)
	ctx := context.Background()
	cfg := welink.DefaultConfig()
	created, err := welink.EnqueueBlockedTask(ctx, testPool, cfg, welink.Workspace{ID: f.wsID}, "issue-1", "VTX-1", "任务被阻塞", "", func(_ context.Context, userID string) (bool, error) {
		return userID == f.userID, nil
	}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if created != 1 {
		t.Fatalf("rows = %d, want 1 after the recipient filter", created)
	}
	var title, content string
	if err := testPool.QueryRow(ctx, `SELECT payload->>'title', payload->>'content' FROM welink_push_queue WHERE workspace_id=$1`, f.wsID).Scan(&title, &content); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(title, "阻塞任务") || !strings.Contains(content, "任务被阻塞") {
		t.Errorf("payload title = %q content = %q", title, content)
	}
}
