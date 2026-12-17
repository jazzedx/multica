package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// Closing an issue ends its wakeups in the status write's own transaction, not
// through a database trigger, on every writer that can close an issue.
func TestIssueCloseStopsWakeupsInApplication(t *testing.T) {
	if n := dbfx.Count(t, "SELECT count(*) FROM pg_trigger WHERE tgname='stop_issue_wakeups'"); n != 0 {
		t.Fatal("issue close still cascades through a database trigger")
	}
	ctx := context.Background()
	svc := service.IssueWakeupService{Tasks: testHandler.TaskService}
	agent := dbfx.Agent(t, "wake close", testRuntimeID)
	for _, tc := range []struct {
		name  string
		close func(t *testing.T, issue string)
	}{
		{"update", func(t *testing.T, issue string) {
			req := withURLParam(newRequest(http.MethodPut, "/api/issues/"+issue, map[string]any{"status": "done"}), "id", issue)
			testutil.Call(t, testHandler.UpdateIssue, req).Want(http.StatusOK)
		}},
		{"batch", func(t *testing.T, issue string) {
			req := newRequest(http.MethodPost, "/api/issues/batch-update", map[string]any{"issue_ids": []string{issue}, "updates": map[string]any{"status": "cancelled"}})
			testutil.Call(t, testHandler.BatchUpdateIssues, req).Want(http.StatusOK)
		}},
		{"merged pull request", func(t *testing.T, issue string) {
			linkMergedGitHubPRForTest(t, issue, "wake-close")
			testHandler.maybeAutoCompleteIssue(ctx, parseUUID(testWorkspaceID), parseUUID(issue), nil)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			issue := dbfx.Issue(t, "wake close "+tc.name)
			dbfx.Cleanup(t, "DELETE FROM issue_wakeup WHERE issue_id=$1", issue)
			dbfx.Cleanup(t, "DELETE FROM agent_task_queue WHERE issue_id=$1", issue)
			w, err := svc.Create(ctx, parseUUID(issue), parseUUID(testUserID), pgtype.UUID{}, service.WakeupInput{AgentID: agent, Kind: "at", AfterSeconds: 600, Instruction: "check"})
			if err != nil {
				t.Fatal(err)
			}
			pending := dbfx.Task(t, agent, testutil.Cols{"issue_id": issue, "runtime_id": testRuntimeID, "context": `{"wakeup_id":"` + uuidToString(w.ID) + `"}`})
			tc.close(t, issue)
			if n := dbfx.Count(t, "SELECT count(*) FROM issue_wakeup WHERE id=$1 AND NOT enabled AND disabled_at IS NOT NULL", w.ID); n != 1 {
				t.Fatal("closed issue kept its wakeup")
			}
			var status, reason string
			dbfx.QueryRow(t, "SELECT status,error FROM agent_task_queue WHERE id=$1", pending).Scan(&status, &reason)
			if status != "cancelled" || reason != "Issue closed; wakeup disabled" {
				t.Fatalf("unstarted wakeup run = %s (%s)", status, reason)
			}
		})
	}
}

// The delete response must not depend on a later scheduler pass. Retain the
// neighboring issue's rule and pending input even when deleting a workspace.
func TestDeleteRemovesWakeups(t *testing.T) {
	seed := func(ws string) string {
		issue := dbfx.Issue(t, "Reminder owner", testutil.Cols{"workspace_id": ws})
		dbfx.Cleanup(t, "DELETE FROM issue_wakeup WHERE issue_id=$1", issue)
		dbfx.Cleanup(t, "DELETE FROM issue_wakeup_receipt WHERE wakeup_id IN (SELECT id FROM issue_wakeup WHERE issue_id=$1)", issue)
		dbfx.Exec(t, `WITH rule AS (
   INSERT INTO issue_wakeup(id,workspace_id,issue_id,instruction,kind,mode,event_types,timezone,condition,system_rule)
   VALUES(gen_random_uuid(),$1,$2,'','event','continuous',ARRAY['issue.status_changed'],'UTC','{"type":"children_done"}','child_done') RETURNING id,revision
  ) INSERT INTO issue_wakeup_receipt(id,wakeup_id,revision,event_key,event_type,payload)
   SELECT gen_random_uuid(),id,revision,'pending','issue.status_changed','{}' FROM rule`, ws, issue)
		return issue
	}
	neighbor := seed(testWorkspaceID)
	check := func(issue string, del func()) {
		var id string
		dbfx.QueryRow(t, "SELECT id FROM issue_wakeup WHERE issue_id=$1", issue).Scan(&id)
		del()
		if dbfx.Count(t, "SELECT count(*) FROM issue_wakeup WHERE issue_id=$1", issue) != 0 || dbfx.Count(t, "SELECT count(*) FROM issue_wakeup_receipt WHERE wakeup_id=$1", id) != 0 {
			t.Fatal("deletion left a rule or a receipt")
		}
		if dbfx.Count(t, "SELECT count(*) FROM issue_wakeup w JOIN issue_wakeup_receipt r ON r.wakeup_id=w.id WHERE w.issue_id=$1 AND r.processed_at IS NULL", neighbor) != 1 {
			t.Fatal("neighboring issue lost its reminder")
		}
	}
	issue := seed(testWorkspaceID)
	check(issue, func() {
		testutil.Call(t, testHandler.DeleteIssue, withURLParam(newRequest(http.MethodDelete, "/api/issues/"+issue, nil), "id", issue)).Want(http.StatusNoContent)
	})
	ws := dbfx.Workspace(t, "Remove reminder", "remove-reminder-"+issue[:8])
	dbfx.Member(t, ws, testUserID, "owner")
	check(seed(ws), func() {
		testutil.Call(t, testHandler.DeleteWorkspace, withURLParam(newRequest(http.MethodDelete, "/api/workspaces/"+ws, nil), "id", ws)).Want(http.StatusNoContent)
	})
}
