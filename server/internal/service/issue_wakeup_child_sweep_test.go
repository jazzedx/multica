package service

import (
	"context"
	"testing"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A status write outside the HTTP handlers still records the child's change
// in its own transaction; the sweep turns it into the parent's wake exactly once.
func TestChildDoneRecordedByAnyWriterAndSweptOnce(t *testing.T) {
	// The sweep scans every workspace, so other packages' sweeps and stale
	// parents must not consume this test's events or fill its bounded batch.
	pool := testutil.IsolatedDB(t, sharedTestPool(t).Config().ConnString())
	ctx := context.Background()
	q := db.New(pool)
	fx := testutil.New(pool, "", "")
	fx.UserID = fx.User(t, "Child sweep owner", "child-sweep@example.com")
	fx.WorkspaceID = fx.Workspace(t, "Child sweep", "child-sweep")
	fx.Member(t, fx.WorkspaceID, fx.UserID, "owner")
	if err := q.SeedIssueStatusEntries(ctx, parseTestUUID(t, fx.WorkspaceID)); err != nil {
		t.Fatal(err)
	}
	parentID := fx.Issue(t, "Parent", testutil.Cols{"status": "in_progress"})
	childID := fx.Issue(t, "Child", testutil.Cols{"status": "in_progress", "parent_issue_id": parentID})
	svc := &IssueWakeupService{Tasks: NewTaskService(q, pool, nil, events.New())}
	entries := func() int {
		t.Helper()
		return fx.Count(t, `SELECT count(*) FROM activity_log
   WHERE issue_id=$1 AND action='wakeup_triggered' AND details->>'rule'='child_done'`, parentID)
	}
	sweep := func() {
		t.Helper()
		if err := svc.SweepChildEvents(ctx); err != nil {
			t.Fatal(err)
		}
	}
	fx.Exec(t, "UPDATE issue SET status='done' WHERE id=$1", childID)
	if n := fx.Count(t, "SELECT count(*) FROM issue_child_event WHERE parent_id=$1 AND child_id=$2 AND kind='closed' AND processed_at IS NULL", parentID, childID); n != 1 {
		t.Fatalf("recorded closings = %d, want 1", n)
	}
	// Moving between closed statuses is not a change the rule cares about.
	fx.Exec(t, "UPDATE issue SET status='cancelled' WHERE id=$1", childID)
	if n := fx.Count(t, "SELECT count(*) FROM issue_child_event WHERE parent_id=$1 AND kind IN ('closed','reopened')", parentID); n != 1 {
		t.Fatalf("closed-to-closed recorded %d changes, want 1", n)
	}
	// Fresh rows belong to the request that wrote them; the sweep waits.
	sweep()
	if got := entries(); got != 0 {
		t.Fatalf("sweep took a fresh change: %d entries", got)
	}
	fx.Exec(t, "UPDATE issue_child_event SET created_at=created_at-interval '1 minute' WHERE parent_id=$1", parentID)
	sweep()
	sweep()
	if got := entries(); got != 1 {
		t.Fatalf("swept change fired %d entries, want 1", got)
	}
	if n := fx.Count(t, "SELECT count(*) FROM issue_child_event WHERE parent_id=$1 AND processed_at IS NULL", parentID); n != 0 {
		t.Fatalf("%d changes left pending", n)
	}
}

func TestWakeupStaleChildBackfill(t *testing.T) {
	f, s, id, _ := wakeFixture(t)
	// A backfill can read a parent just before its deletion commits.
	parent, err := f.q.GetIssue(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	f.Exec(t, "DELETE FROM issue WHERE id=$1", id)
	if err = s.ensureRule(t.Context(), parent); err != nil {
		t.Fatal(err)
	}
	if f.Count(t, "SELECT count(*) FROM issue_wakeup WHERE issue_id=$1", id) != 0 {
		t.Fatal("backfill resurrected a deleted parent's rule")
	}
}

func TestWakeupSweepsOrphans(t *testing.T) {
	pool := testutil.IsolatedDB(t, sharedTestPool(t).Config().ConnString())
	f := testutil.New(pool, "", "")
	f.UserID = f.User(t, "Wakeup owner", "owner@example.test")
	f.WorkspaceID = f.Workspace(t, "Cleanup", "cleanup")
	f.Member(t, f.WorkspaceID, f.UserID, "owner")
	svc := &IssueWakeupService{Tasks: NewTaskService(db.New(pool), pool, nil, events.New())}
	live := f.Issue(t, "Keep", testutil.Cols{"status": "done"})
	dead := f.Issue(t, "Remove")
	f.Exec(t, `INSERT INTO issue_wakeup(id,workspace_id,issue_id,instruction,kind,mode,event_types,timezone,condition,system_rule,enabled)
 SELECT gen_random_uuid(),workspace_id,id,'','event','continuous',ARRAY['issue.status_changed'],'UTC','{"type":"children_done"}','child_done',false
 FROM issue WHERE workspace_id=$1`, f.WorkspaceID)
	f.Exec(t, `INSERT INTO issue_wakeup_receipt(id,wakeup_id,revision,event_key,event_type,payload,processed_at)
 SELECT gen_random_uuid(),id,revision,'closed','issue.status_changed','{}',now() FROM issue_wakeup WHERE workspace_id=$1`, f.WorkspaceID)
	var id string
	f.QueryRow(t, "SELECT id FROM issue_wakeup WHERE issue_id=$1", dead).Scan(&id)
	// More than a page of each kind. Cleanup has to advance past healthy
	// rows, wrap around, and find a deletion behind its scan position.
	f.Exec(t, `INSERT INTO issue_wakeup(id,workspace_id,issue_id,instruction,kind,mode,enabled)
		SELECT gen_random_uuid(),$1,$2,'','event','once',false FROM generate_series(1,520)`, f.WorkspaceID, dead)
	f.Exec(t, "DELETE FROM issue WHERE id=$1", dead)
	f.Exec(t, `INSERT INTO issue_wakeup_receipt(id,wakeup_id,revision,event_key,event_type,payload)
		SELECT gen_random_uuid(),gen_random_uuid(),1,'lost','issue.status_changed','{}' FROM generate_series(1,1030)`)
	tick := func() {
		t.Helper()
		if err := svc.SweepOrphans(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	tick()
	if f.Count(t, "SELECT count(*) FROM issue_wakeup WHERE issue_id=$1", dead) == 0 {
		t.Fatal("one pass scanned more than its rule budget")
	}
	tick()
	if f.Count(t, "SELECT count(*) FROM issue_wakeup WHERE issue_id=$1", dead) != 0 ||
		f.Count(t, "SELECT count(*) FROM issue_wakeup_receipt r LEFT JOIN issue_wakeup w ON w.id=r.wakeup_id WHERE w.id IS NULL OR r.wakeup_id=$1", id) != 0 {
		t.Fatal("dormant rules or receipts outlived their owners")
	}
	if f.Count(t, "SELECT count(*) FROM issue_wakeup w JOIN issue_wakeup_receipt r ON r.wakeup_id=w.id WHERE w.issue_id=$1", live) != 1 {
		t.Fatal("lost the disabled rule of a closed issue")
	}
	f.Exec(t, "DELETE FROM workspace WHERE id=$1", f.WorkspaceID)
	tick()
	if f.Count(t, "SELECT count(*) FROM issue_wakeup WHERE issue_id=$1", live) != 0 {
		t.Fatal("did not revisit deleted workspace on the next scan")
	}
}
