package runcheck

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// FirstTurnResume exercises both claims. Shared agents cannot resume from
// legacy records that lack proof of the original configuration.
func FirstTurnResume(t *testing.T, fx *testutil.Fixture, request func(string, bool) *http.Request, claim http.HandlerFunc) {
	t.Helper()
	runtime := fx.Runtime(t, "Shared runtime")
	agent := fx.Agent(t, "Shared agent", runtime, testutil.Cols{"visibility": "workspace", "permission_mode": "public_to"})
	issue := fx.Issue(t, "Continue from first turn", testutil.Cols{"assignee_type": "agent", "assignee_id": agent})
	type claimed struct {
		ID                     string          `json:"id"`
		FirstTurnIssue         json.RawMessage `json:"first_turn_issue"`
		PriorSessionID         string          `json:"prior_session_id"`
		PriorWorkDir           string          `json:"prior_work_dir"`
		RequireResumeDirectory bool            `json:"require_resume_directory"`
		ResumeDropReason       string          `json:"resume_drop_reason"`
	}
	next := func(source string) claimed {
		t.Helper()
		cols := testutil.Cols{"runtime_id": runtime, "issue_id": issue, "originator_user_id": fx.UserID, "accountable_user_id": fx.UserID}
		if source != "" {
			cols["rerun_of_task_id"] = source
		}
		id := fx.Task(t, agent, cols)
		var response struct {
			Task claimed `json:"task"`
		}
		testutil.Call(t, claim, request(runtime, true)).Want(http.StatusOK).JSON(&response)
		if response.Task.ID != id {
			t.Fatalf("expected claim for %s, got %s", id, response.Task.ID)
		}
		return response.Task
	}
	first := next("")
	if len(first.FirstTurnIssue) == 0 {
		t.Fatal("missing first-turn issue on a task without comments")
	}
	fx.Exec(t, `UPDATE agent_task_queue SET status='completed', started_at=now(), completed_at=now(),
		session_id='first-session', work_dir='/fixture/project' WHERE id=$1`, first.ID)
	second := next(first.ID)
	if second.PriorSessionID != "first-session" || second.PriorWorkDir != "/fixture/project" || !second.RequireResumeDirectory || second.ResumeDropReason != "" {
		t.Fatalf("same shared agent should receive the original session and directory with directory verification required, drop reason %q", second.ResumeDropReason)
	}
}
