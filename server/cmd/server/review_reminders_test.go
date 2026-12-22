package main

import (
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/handler"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestReviewReminders(t *testing.T) {
	f := workspaceFixture(t)
	ws := f.Workspace(t, "Review", "review-"+uuid.NewString())
	fx := testutil.New(testPool, ws, testUserID)
	fx.Member(t, ws, testUserID, "owner")
	member := fx.User(t, "Reviewer", uuid.NewString()+"@example.com")
	guest := fx.User(t, "Guest", uuid.NewString()+"@example.com")
	fx.Member(t, ws, member, "member")
	fx.Member(t, ws, guest, "guest")
	old := testutil.Raw("now()-interval '49 hours'")
	assigned := fx.Issue(t, "Assigned", testutil.Cols{"status": "in_review", "last_activity_at": old, "assignee_type": "member", "assignee_id": member})
	fallback := fx.Issue(t, "Guest", testutil.Cols{"status": "in_review", "requester_user_id": guest})
	// A recent comment or reassignment must not restart the review clock.
	fx.Insert(t, "activity_log", testutil.Cols{"workspace_id": ws, "issue_id": fallback, "action": "status_changed", "created_at": old, "details": "{}"})
	fx.Issue(t, "Recent", testutil.Cols{"status": "in_review"})
	fx.Issue(t, "Done", testutil.Cols{"status": "done", "last_activity_at": old})
	for _, opts := range []testutil.Cols{{"visibility": "private"}, {"archived_at": old}} {
		p := fx.Project(t, "Hidden", opts)
		fx.Issue(t, "Project", testutil.Cols{"status": "in_review", "last_activity_at": old, "project_id": p})
	}
	fx.Cleanup(t, "DELETE FROM inbox_item WHERE workspace_id=$1", ws)
	bus := events.New()
	registerNotificationListeners(bus, testPool)
	sweep := func(want int) {
		t.Helper()
		got, err := sweepReviewReminders(t.Context(), testPool, bus, parseUUID(ws))
		if err != nil || got != want {
			t.Fatalf("sweep = %d, %v, want %d", got, err, want)
		}
	}
	sweep(2)
	for issue, uid := range map[string]string{assigned: member, fallback: testUserID} {
		if fx.Count(t, "SELECT count(*) FROM inbox_item WHERE workspace_id=$1 AND issue_id=$2 AND recipient_id=$3 AND type='review_requested' AND NOT archived", ws, issue, uid) != 1 {
			t.Fatal("missing reminder for eligible reviewer")
		}
	}
	fx.Exec(t, "UPDATE inbox_item SET read=true WHERE workspace_id=$1", ws)
	sweep(0)
	fx.Exec(t, "UPDATE issue SET status='done' WHERE id=$1", assigned)
	bus.Publish(events.Event{
		Type: protocol.EventIssueUpdated, WorkspaceID: ws, ActorType: "member", ActorID: testUserID,
		Payload: map[string]any{
			"issue":          handler.IssueResponse{ID: assigned, Status: "done"},
			"status_changed": true, "prev_status": "in_review",
		},
	})
	if fx.Count(t, "SELECT count(*) FROM inbox_item WHERE workspace_id=$1 AND issue_id=$2 AND type='review_requested' AND NOT archived", ws, assigned) != 0 {
		t.Fatal("reminder still active after review")
	}
	fx.Insert(t, "notification_preference", testutil.Cols{"workspace_id": ws, "user_id": member, "preferences": `{"assignments":"muted"}`})
	fx.Issue(t, "Muted", testutil.Cols{"status": "in_review", "last_activity_at": old, "requester_user_id": member})
	sweep(0)
}

func TestReviewReminderWorkspaces(t *testing.T) {
	a, b := uuid.NewString(), uuid.NewString()
	for raw, want := range map[string][]string{
		"":                           nil,
		" , ":                        nil,
		a:                            {a},
		" " + a + " , " + b + ",":    {a, b},
		a + ",not-a-workspace," + b:  {a, b},
		a + "," + strings.ToUpper(a): {a},
		"not-a-workspace":            nil,
	} {
		var got []string
		for _, id := range reviewReminderWorkspaces(raw) {
			got = append(got, util.UUIDToString(id))
		}
		if !slices.Equal(got, want) {
			t.Errorf("%q = %v, want %v", raw, got, want)
		}
	}
}

func TestReviewRemindersCoverEveryListedWorkspace(t *testing.T) {
	f := workspaceFixture(t)
	overdue := func(name string) string {
		t.Helper()
		ws := f.Workspace(t, name, "review-list-"+uuid.NewString())
		fx := testutil.New(testPool, ws, testUserID)
		fx.Member(t, ws, testUserID, "owner")
		fx.Issue(t, "Waiting", testutil.Cols{"status": "in_review", "last_activity_at": testutil.Raw("now()-interval '49 hours'")})
		fx.Cleanup(t, "DELETE FROM inbox_item WHERE workspace_id=$1", ws)
		return ws
	}
	first, second, unlisted := overdue("First"), overdue("Second"), overdue("Unlisted")
	bus := events.New()
	registerNotificationListeners(bus, testPool)
	got, err := sweepReviewReminderWorkspaces(t.Context(), testPool, bus, reviewReminderWorkspaces(first+","+second))
	if err != nil || got != 2 {
		t.Fatalf("sweep = %d, %v, want 2", got, err)
	}
	for ws, want := range map[string]int{first: 1, second: 1, unlisted: 0} {
		if n := f.Count(t, "SELECT count(*) FROM inbox_item WHERE workspace_id=$1 AND type='review_requested'", ws); n != want {
			t.Errorf("workspace %s has %d reminders, want %d", ws, n, want)
		}
	}
}
