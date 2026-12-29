package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/internal/inbox"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// The blocked-task notification has a third channel after email and Lark
// (VTX-409 A-2): it writes the workspace's blocked_task WeLink queue rows for
// the policy recipients without depending on email/Lark preferences.
func TestBlockedNotifierQueuesWelinkThirdChannel(t *testing.T) {
	fx := workspaceFixture(t)
	recipient := fx.User(t, "Welink blocked recipient", "welink-blocked-recipient@example.test")
	memberID := fx.Member(t, testWorkspaceID, recipient, "member")
	issueID := fx.Issue(t, "Blocked for WeLink", testutil.Cols{"status": "blocked"})
	details, _ := json.Marshal(map[string]string{"from": "todo", "to": "blocked"})
	itemID := fx.Insert(t, "inbox_item", testutil.Cols{
		"workspace_id": testWorkspaceID, "recipient_type": "member", "recipient_id": recipient, "issue_id": issueID,
		"type": "status_changed", "severity": "info", "title": "Blocked for WeLink", "details": string(details),
	})
	fx.Cleanup(t, `DELETE FROM welink_push_queue WHERE workspace_id=$1`, testWorkspaceID)
	fx.Cleanup(t, `DELETE FROM welink_notify_policy WHERE workspace_id=$1`, testWorkspaceID)
	// Keep the recipient's email/Lark choices muted: the WeLink third channel
	// is policy-driven and must still enqueue.
	setNotificationPref(t, recipient, inbox.GroupStatusChanges, "muted")
	fx.Exec(t, `INSERT INTO welink_notify_policy (workspace_id, event, min_level, recipient_ids, channel)
		VALUES ($1, 'blocked_task', NULL, $2::jsonb, 'notification_center')`,
		testWorkspaceID, `["`+recipient+`"]`)

	cfg := welink.DefaultConfig()
	n := blockedNotifier{
		q:          db.New(testPool),
		appURL:     "https://app.example.test",
		retryDelay: time.Millisecond,
		welink: func(ctx context.Context, job welinkBlockedJob) error {
			_, err := welink.EnqueueBlockedTask(ctx, testPool, cfg, welink.Workspace{ID: job.workspaceID, Name: job.workspaceName}, job.issueID, job.identifier, job.title, job.link, job.allow, time.Now())
			return err
		},
	}
	job := db.GetInboxItemInWorkspaceParams{ID: util.MustParseUUID(itemID), WorkspaceID: util.MustParseUUID(testWorkspaceID)}
	if err := n.deliver(context.Background(), job); err != nil {
		t.Fatalf("deliver: %v", err)
	}
	var eventRef, recipientID, payload string
	if err := testPool.QueryRow(context.Background(), `
		SELECT event_ref, recipient_id, payload FROM welink_push_queue
		WHERE workspace_id=$1 AND event='blocked_task'`, testWorkspaceID).Scan(&eventRef, &recipientID, &payload); err != nil {
		t.Fatalf("weLink queue row missing: %v", err)
	}
	if eventRef != "issue:"+issueID || recipientID != recipient {
		t.Errorf("event_ref=%q recipient=%q, want issue:%s / %s", eventRef, recipientID, issueID, recipient)
	}
	if payload == "" {
		t.Error("empty payload")
	}
	_ = memberID
}

// The WeLink blocked_task channel follows the issue's status transition
// directly: the member who moves the issue to blocked (the actor, who gets no
// status_changed inbox item) still receives the card when the workspace's
// blocked_task policy names them.
func TestBlockedIssueTransitionQueuesWelinkForPolicyRecipient(t *testing.T) {
	fx := workspaceFixture(t)
	recipient := fx.User(t, "Welink blocked actor", "welink-blocked-actor@example.test")
	fx.Member(t, testWorkspaceID, recipient, "member")
	issueID := fx.Issue(t, "Blocked by the recipient", testutil.Cols{"status": "blocked"})
	fx.Cleanup(t, `DELETE FROM welink_push_queue WHERE workspace_id=$1`, testWorkspaceID)
	fx.Cleanup(t, `DELETE FROM welink_notify_policy WHERE workspace_id=$1`, testWorkspaceID)
	fx.Exec(t, `INSERT INTO welink_notify_policy (workspace_id, event, min_level, recipient_ids, channel)
		VALUES ($1, 'blocked_task', NULL, $2::jsonb, 'notification_center')`,
		testWorkspaceID, `["`+recipient+`"]`)

	bus := events.New()
	jobs := subscribeWelinkBlockedIssues(bus)
	bus.Publish(events.Event{
		Type:        protocol.EventIssueUpdated,
		WorkspaceID: testWorkspaceID,
		ActorType:   "member",
		ActorID:     recipient,
		Payload: map[string]any{
			"issue":          handler.IssueResponse{ID: issueID, WorkspaceID: testWorkspaceID, Title: "Blocked by the recipient", Status: issuestatus.Blocked},
			"status_changed": true,
			"prev_status":    issuestatus.InReview,
		},
	})
	var job welinkBlockedEvent
	select {
	case job = <-jobs:
	case <-time.After(2 * time.Second):
		t.Fatal("issue transition into blocked was not queued for WeLink")
	}

	cfg := welink.DefaultConfig()
	n := blockedNotifier{
		q:      db.New(testPool),
		appURL: "https://app.example.test",
		welink: func(ctx context.Context, job welinkBlockedJob) error {
			_, err := welink.EnqueueBlockedTask(ctx, testPool, cfg, welink.Workspace{ID: job.workspaceID, Name: job.workspaceName}, job.issueID, job.identifier, job.title, job.link, job.allow, time.Now())
			return err
		},
	}
	n.queueWelinkIssue(context.Background(), job)

	var title, content string
	if err := testPool.QueryRow(context.Background(), `
		SELECT payload->>'title', payload->>'content' FROM welink_push_queue
		WHERE workspace_id=$1 AND event='blocked_task' AND recipient_id=$2`, testWorkspaceID, recipient).Scan(&title, &content); err != nil {
		t.Fatalf("weLink queue row missing: %v", err)
	}
	if title != "【Multica通知】您有一条阻塞任务" {
		t.Errorf("title = %q", title)
	}
	if !strings.Contains(content, "Blocked by the recipient") {
		t.Errorf("content = %q, want the issue title", content)
	}
	if !strings.Contains(content, "详细请访问: https://app.example.test") {
		t.Errorf("content = %q, want the app home link", content)
	}
}
