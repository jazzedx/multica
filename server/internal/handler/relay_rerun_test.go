package handler

import (
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// A manual rerun of an agent-comment-triggered issue run keeps the member's
// personal relay authorization: RerunIssue copies the source run's attribution,
// so the rerun may resolve the same member through the same evidence chain.
func TestRelayGitRunKeepsMemberAccessAcrossManualRerun(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := t.Context()
	agent, runtime, _ := createRuntimeGuardAgent(t, ctx)
	issue := dbfx.Issue(t, "rerun Git access", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   agent,
	})
	parent := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id":              runtime,
		"issue_id":                issue,
		"status":                  "completed",
		"originator_user_id":      testUserID,
		"accountable_user_id":     testUserID,
		"initiator_user_id":       testUserID,
		"originator_source":       "direct_human",
		"trigger_evidence_kind":   "issue_assignment",
		"trigger_evidence_ref_id": issue,
	})
	comment := dbfx.Comment(t, issue, "continue with the repository work", testutil.Cols{
		"author_type":    "agent",
		"author_id":      agent,
		"source_task_id": parent,
	})
	commentSource := func() string {
		return dbfx.Task(t, agent, testutil.Cols{
			"runtime_id":              runtime,
			"issue_id":                issue,
			"status":                  "completed",
			"originator_user_id":      testUserID,
			"accountable_user_id":     testUserID,
			"originator_source":       "comment_source",
			"delegated_from_task_id":  parent,
			"trigger_comment_id":      comment,
			"trigger_evidence_kind":   "comment",
			"trigger_evidence_ref_id": comment,
		})
	}
	source := commentSource()
	rerunCols := func(sourceID string) testutil.Cols {
		return testutil.Cols{
			"runtime_id":              runtime,
			"issue_id":                issue,
			"status":                  "running",
			"dispatched_at":           testutil.Raw("now()"),
			"originator_user_id":      testUserID,
			"accountable_user_id":     testUserID,
			"originator_source":       "comment_source",
			"delegated_from_task_id":  parent,
			"trigger_comment_id":      comment,
			"trigger_evidence_kind":   "comment",
			"trigger_evidence_ref_id": comment,
			"rerun_of_task_id":        sourceID,
		}
	}
	check := func(id string, wantUser bool) {
		t.Helper()
		task, err := testHandler.Queries.GetAgentTask(ctx, parseUUID(id))
		if err != nil {
			t.Fatal(err)
		}
		bound := poissonRun{Task: id, Workspace: testWorkspaceID, Agent: agent, Runtime: runtime, Dispatch: task.DispatchedAt.Time.UnixMicro()}
		run, ok := testHandler.relayTaskPrincipalForClaim(ctx, task, bound)
		if ok != wantUser || ok && (run.User != testUserID || run.Issue != issue || run.Task != id) {
			t.Fatalf("personal relay allowed=%v, want %v (user=%q issue=%q)", ok, wantUser, run.User, run.Issue)
		}
		gitRun, _, gitOK := testHandler.relayGitRunForOperation(ctx, id, true, "fetch")
		if gitOK != wantUser || gitOK && (gitRun.User != testUserID || gitRun.Issue != issue || gitRun.Task != id) {
			t.Fatalf("personal Git run allowed=%v, want %v (user=%q issue=%q)", gitOK, wantUser, gitRun.User, gitRun.Issue)
		}
	}

	rerun := dbfx.Task(t, agent, rerunCols(source))
	check(rerun, true)

	// A system retry never inherits personal relay.
	retry := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id":              runtime,
		"issue_id":                issue,
		"status":                  "running",
		"dispatched_at":           testutil.Raw("now()"),
		"originator_user_id":      testUserID,
		"accountable_user_id":     testUserID,
		"originator_source":       "comment_source",
		"delegated_from_task_id":  parent,
		"trigger_comment_id":      comment,
		"trigger_evidence_kind":   "comment",
		"trigger_evidence_ref_id": comment,
		"retry_of_task_id":        source,
	})
	check(retry, false)
	dbfx.Task(t, agent, testutil.Cols{
		"runtime_id":              runtime,
		"issue_id":                issue,
		"status":                  "running",
		"dispatched_at":           testutil.Raw("now()"),
		"originator_user_id":      testUserID,
		"accountable_user_id":     testUserID,
		"originator_source":       "comment_source",
		"delegated_from_task_id":  parent,
		"trigger_comment_id":      comment,
		"trigger_evidence_kind":   "comment",
		"trigger_evidence_ref_id": comment,
		"rerun_of_task_id":        source,
		"retry_of_task_id":        source,
	})
	// A rerun of a source run attributed to a different member must not borrow
	// that source's authority.
	otherMember := dbfx.User(t, "other member", uuid.NewString()+"@example.test")
	dbfx.Member(t, testWorkspaceID, otherMember, "member")
	dbfx.Exec(t, "UPDATE agent_task_queue SET originator_user_id=$2, accountable_user_id=$2 WHERE id=$1", source, otherMember)
	check(rerun, false)
	dbfx.Exec(t, "UPDATE agent_task_queue SET originator_user_id=$2, accountable_user_id=$2 WHERE id=$1", source, testUserID)
	check(rerun, true)

	// Delegation through an agent-authored comment keeps the same member
	// authority across a rerun as well.
	delegated := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id":              runtime,
		"issue_id":                issue,
		"status":                  "completed",
		"originator_user_id":      testUserID,
		"accountable_user_id":     testUserID,
		"originator_source":       "delegation",
		"delegated_from_task_id":  parent,
		"trigger_comment_id":      comment,
		"trigger_evidence_kind":   "comment",
		"trigger_evidence_ref_id": comment,
	})
	delegatedRerun := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id":              runtime,
		"issue_id":                issue,
		"status":                  "running",
		"dispatched_at":           testutil.Raw("now()"),
		"originator_user_id":      testUserID,
		"accountable_user_id":     testUserID,
		"originator_source":       "delegation",
		"delegated_from_task_id":  parent,
		"trigger_comment_id":      comment,
		"trigger_evidence_kind":   "comment",
		"trigger_evidence_ref_id": comment,
		"rerun_of_task_id":        delegated,
	})
	check(delegatedRerun, true)
	dbfx.Exec(t, "UPDATE comment SET deleted_at=now() WHERE id=$1", comment)
	check(delegatedRerun, false)
	check(rerun, false)
}
