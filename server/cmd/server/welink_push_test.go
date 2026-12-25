package main

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/inbox"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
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
			_, err := welink.EnqueueBlockedTask(ctx, testPool, cfg, job.workspaceID, job.issueID, job.title, job.content, job.link, job.allow, time.Now())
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
