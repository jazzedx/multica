package handler

import (
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestSquadGitRequiresLiveMemberEvidence(t *testing.T) {
	ctx := t.Context()
	agent, runtime, _ := createRuntimeGuardAgent(t, ctx)
	squad := dbfx.Squad(t, "git team", agent)
	issue := dbfx.Issue(t, "team request", testutil.Cols{"assignee_type": "squad", "assignee_id": squad})
	comment := dbfx.Comment(t, issue, "please deliver")
	cols := testutil.Cols{"runtime_id": runtime, "issue_id": issue, "status": "running", "dispatched_at": testutil.Raw("now()"), "originator_user_id": testUserID, "accountable_user_id": testUserID, "initiator_user_id": testUserID, "originator_source": "direct_human", "trigger_evidence_kind": "comment", "trigger_evidence_ref_id": comment, "trigger_comment_id": comment, "squad_id": squad, "is_leader_task": true}
	id := dbfx.Task(t, agent, cols)
	check := func(id string, want bool) {
		t.Helper()
		got, _, ok := testHandler.relayGitRun(ctx, id, true)
		if ok != want || ok && (got.User != testUserID || got.Issue != issue) {
			t.Fatalf("personal Git allowed=%v, want %v, user=%s", ok, want, got.User)
		}
	}
	check(id, true)
	if _, ok := testHandler.relayPersonalPrincipalForBroker(ctx, id); ok {
		t.Fatal("Git permission leaked to other tools")
	}
	worker := dbfx.Agent(t, "worker", runtime)
	dbfx.SquadMember(t, squad, "agent", worker)
	next := dbfx.Comment(t, issue, "delegate", testutil.Cols{"author_type": "agent", "author_id": agent, "source_task_id": id})
	delegated := dbfx.Task(t, worker, testutil.Cols{"runtime_id": runtime, "issue_id": issue, "status": "running", "dispatched_at": testutil.Raw("now()"), "originator_user_id": testUserID, "accountable_user_id": testUserID, "originator_source": "delegation", "trigger_evidence_kind": "comment", "trigger_evidence_ref_id": next, "trigger_comment_id": next, "usage_squad_id": squad, "delegated_from_task_id": id})
	check(delegated, true)
	commentSource := dbfx.Comment(t, issue, "continue the squad work", testutil.Cols{
		"author_type":    "agent",
		"author_id":      agent,
		"source_task_id": id,
	})
	commentSourceTask := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id":              runtime,
		"issue_id":                issue,
		"status":                  "running",
		"dispatched_at":           testutil.Raw("now()"),
		"originator_user_id":      testUserID,
		"accountable_user_id":     testUserID,
		"originator_source":       "comment_source",
		"trigger_evidence_kind":   "comment",
		"trigger_evidence_ref_id": commentSource,
		"trigger_comment_id":      commentSource,
		"delegated_from_task_id":  id,
		"squad_id":                squad,
		"is_leader_task":          true,
	})
	check(commentSourceTask, true)
	dbfx.Exec(t, "UPDATE squad_member SET use_personal_runtime=true WHERE squad_id=$1 AND member_id=$2", squad, worker)
	check(delegated, false)
	dbfx.Exec(t, "UPDATE squad_member SET use_personal_runtime=false WHERE squad_id=$1 AND member_id=$2", squad, worker)
	dbfx.Exec(t, "UPDATE comment SET author_id=$2 WHERE id=$1", comment, uuid.NewString())
	check(id, false)
	check(delegated, false)
	dbfx.Exec(t, "UPDATE comment SET author_id=$2 WHERE id=$1", comment, testUserID)
	dbfx.Exec(t, "UPDATE comment SET deleted_at=now() WHERE id=$1", comment)
	check(id, false)
	check(delegated, false)
	dbfx.Exec(t, "UPDATE comment SET deleted_at=NULL WHERE id=$1", comment)
	dbfx.Exec(t, "UPDATE squad SET archived_at=now() WHERE id=$1", squad)
	check(id, false)
	check(delegated, false)
	dbfx.Exec(t, "UPDATE squad SET archived_at=NULL WHERE id=$1", squad)
	for _, change := range []testutil.Cols{
		{"originator_source": "trigger_owner"},
		{"initiator_user_id": uuid.NewString()},
		{"initiator_user_id": nil},
		{"retry_of_task_id": uuid.NewString()},
		{"squad_id": uuid.NewString()},
		{"is_leader_task": false},
		{"status": "completed"},
		{"trigger_evidence_ref_id": uuid.NewString()},
	} {
		c := testutil.Cols{}
		for k, v := range cols {
			c[k] = v
		}
		for k, v := range change {
			c[k] = v
		}
		check(dbfx.Task(t, agent, c), false)
	}
	dbfx.Exec(t, "UPDATE agent_task_queue SET trigger_comment_id=NULL,trigger_evidence_ref_id=issue_id,trigger_evidence_kind='issue_assignment' WHERE id=$1", id)
	check(id, true)
	dbfx.Exec(t, "UPDATE agent_task_queue SET initiator_user_id=NULL WHERE id=$1", id)
	check(id, true)
	dbfx.Exec(t, "UPDATE issue SET assignee_id=NULL,assignee_type=NULL WHERE id=$1", issue)
	check(id, false)
	check(delegated, false)
}

func TestRelayGitRunAllowsCommentSourceAttribution(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := t.Context()
	agent, runtime, _ := createRuntimeGuardAgent(t, ctx)
	issue := dbfx.Issue(t, "comment source Git access", testutil.Cols{
		"assignee_type": "agent",
		"assignee_id":   agent,
	})
	parent := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id":              runtime,
		"issue_id":                issue,
		"status":                  "running",
		"dispatched_at":           testutil.Raw("now()"),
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
	child := dbfx.Task(t, agent, testutil.Cols{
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
	})
	dbfx.Exec(t, "UPDATE agent_task_queue SET coalesced_comment_ids=ARRAY[$2::uuid] WHERE id=$1", child, comment)

	run, _, ok := testHandler.relayGitRun(ctx, child, true)
	if !ok || run.User != testUserID || run.Issue != issue {
		t.Fatalf("comment_source personal Git allowed=%v, user=%q, issue=%q", ok, run.User, run.Issue)
	}

	dbfx.Exec(t, "UPDATE comment SET deleted_at=now() WHERE id=$1", comment)
	if _, _, ok := testHandler.relayGitRun(ctx, child, true); ok {
		t.Fatal("deleted comment_source trigger must not authorize personal Git")
	}
}
