package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/attribution"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestEnqueueTaskForIssueAutopilotPreservesTriggerOwnerAfterRunCloses(t *testing.T) {
	for _, status := range []string{"issue_created", "running", "completed", "failed", "skipped"} {
		t.Run(status, func(t *testing.T) {
			fx, autopilotOwner := newPrincipalFixture(t)
			triggerOwner := fx.member(t, "handoff-trigger-owner")
			agentID := fx.privateAgentOwnedBy(t, triggerOwner, "handoff")
			autopilotID, triggerID := fx.autopilotWithTrigger(t, agentID, autopilotOwner, triggerOwner)
			fx.Insert(t, "autopilot_rule_version", testutil.Cols{
				"autopilot_id": autopilotID, "workspace_id": fx.WorkspaceID,
				"published_by_type": "member", "published_by_id": autopilotOwner,
			})
			issueID := fx.Issue(t, "autopilot handoff", testutil.Cols{
				"assignee_type": "agent", "assignee_id": agentID,
				"origin_type": "autopilot", "origin_id": autopilotID,
				"status": "in_review",
			})
			fx.Insert(t, "autopilot_run", testutil.Cols{
				"autopilot_id": autopilotID, "trigger_id": triggerID,
				"issue_id": issueID, "source": "schedule", "status": status,
			})
			ctx := context.Background()
			issue, err := fx.q.GetIssue(ctx, util.MustParseUUID(issueID))
			if err != nil {
				t.Fatal(err)
			}
			task, err := fx.svc.TaskSvc.EnqueueTaskForIssue(ctx, issue)
			if err != nil {
				t.Fatalf("enqueue handoff: %v", err)
			}
			fx.Cleanup(t, testutil.DeleteTaskByID, task.ID)
			stored, err := fx.q.GetAgentTask(ctx, task.ID)
			if err != nil {
				t.Fatal(err)
			}
			if stored.OriginatorSource.String != string(attribution.SourceTriggerOwner) {
				t.Errorf("source = %q, want trigger_owner", stored.OriginatorSource.String)
			}
			if got := util.UUIDToString(stored.OriginatorUserID); got != triggerOwner {
				t.Errorf("originator = %q, want trigger creator %q", got, triggerOwner)
			}
			if got := util.UUIDToString(stored.AccountableUserID); got != triggerOwner {
				t.Errorf("accountable = %q, want trigger creator %q", got, triggerOwner)
			}
			if status == "completed" || status == "failed" || status == "skipped" {
				if _, err := fx.q.GetAutopilotRunByIssue(ctx, issue.ID); !errors.Is(err, pgx.ErrNoRows) {
					t.Errorf("active-run lookup must exclude %s runs, got %v", status, err)
				}
			}
		})
	}
}

func TestAutopilotIssueAttributionUsesLatestMatchingRun(t *testing.T) {
	fx, owner := newPrincipalFixture(t)
	triggerOwner := fx.member(t, "latest-trigger-owner")
	agentID := fx.privateAgentOwnedBy(t, owner, "latest")
	autopilotID, oldTriggerID := fx.autopilotWithTrigger(t, agentID, owner, owner)
	triggerID := fx.trigger(t, autopilotID, "member", triggerOwner)
	issueID := fx.Issue(t, "latest autopilot run", testutil.Cols{
		"origin_type": "autopilot", "origin_id": autopilotID,
	})
	createdAt := time.Now().Add(-time.Hour)
	for i, id := range []string{oldTriggerID, triggerID} {
		fx.Insert(t, "autopilot_run", testutil.Cols{
			"autopilot_id": autopilotID, "trigger_id": id, "issue_id": issueID,
			"source": "schedule", "status": "completed",
			"created_at": createdAt.Add(time.Duration(i) * time.Minute),
		})
	}
	// A newer run from another autopilot must not supply this issue's principal.
	otherAutopilotID, otherTriggerID := fx.autopilotWithTrigger(t, agentID, owner, owner)
	fx.Insert(t, "autopilot_run", testutil.Cols{
		"autopilot_id": otherAutopilotID, "trigger_id": otherTriggerID, "issue_id": issueID,
		"source": "schedule", "status": "completed", "created_at": createdAt.Add(2 * time.Minute),
	})
	ctx := context.Background()
	issue, err := fx.q.GetIssue(ctx, util.MustParseUUID(issueID))
	if err != nil {
		t.Fatal(err)
	}
	got := fx.svc.TaskSvc.attributionForIssueTask(ctx, issue, pgtype.UUID{}, attribution.SourceCommentSource, pgtype.UUID{})
	if got.Source != attribution.SourceTriggerOwner || util.UUIDToString(got.UserID) != triggerOwner {
		t.Fatalf("attribution = %+v, want latest matching trigger owner %s", got, triggerOwner)
	}
	otherWorkspaceID := fx.Workspace(t, "foreign attribution workspace", "foreign-attribution-workspace")
	_, err = fx.q.GetLatestAutopilotRunForIssueAttribution(ctx, db.GetLatestAutopilotRunForIssueAttributionParams{
		IssueID: issue.ID, AutopilotID: issue.OriginID, WorkspaceID: util.MustParseUUID(otherWorkspaceID),
	})
	if !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("foreign workspace lookup = %v, want no rows", err)
	}
	fx.Exec(t, `DELETE FROM member WHERE workspace_id = $1 AND user_id = $2`, fx.WorkspaceID, triggerOwner)
	got = fx.svc.TaskSvc.attributionForIssueTask(ctx, issue, pgtype.UUID{}, attribution.SourceCommentSource, pgtype.UUID{})
	if got.UserID.Valid {
		t.Fatalf("removed trigger creator still authorizes handoff: %+v", got)
	}
	_, err = fx.q.GetLatestAutopilotRunForIssueAttribution(ctx, db.GetLatestAutopilotRunForIssueAttributionParams{
		IssueID: util.MustParseUUID(fx.Issue(t, "unlinked issue")), AutopilotID: issue.OriginID,
		WorkspaceID: issue.WorkspaceID,
	})
	if !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("unlinked issue lookup = %v, want no rows", err)
	}
}

func TestScheduledCommentOnMemberSquadIssuePreservesRequesterWithoutAuthority(t *testing.T) {
	f, owner := newPrincipalFixture(t)
	requester := f.member(t, "requester")
	monitor := f.privateAgentOwnedBy(t, owner, "monitor")
	leader := f.privateAgentOwnedBy(t, owner, "leader")
	worker := f.privateAgentOwnedBy(t, owner, "worker")
	squad := f.Squad(t, "review", leader)
	id := f.Issue(t, "member request", testutil.Cols{"creator_id": requester, "assignee_type": "squad", "assignee_id": squad})
	ctx := t.Context()
	issue, err := f.q.GetIssue(ctx, util.MustParseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	rule, trigger := f.autopilotWithTrigger(t, monitor, owner, owner)
	run := f.Insert(t, "autopilot_run", testutil.Cols{"autopilot_id": rule, "trigger_id": trigger, "source": "schedule", "status": "running"})
	monitorAgent, err := f.q.GetAgent(ctx, util.MustParseUUID(monitor))
	if err != nil {
		t.Fatal(err)
	}
	parent := f.Task(t, monitor, testutil.Cols{"runtime_id": monitorAgent.RuntimeID, "status": "completed", "autopilot_run_id": run, "originator_source": "trigger_owner", "originator_user_id": owner, "accountable_user_id": owner, "trigger_evidence_kind": "autopilot_run", "trigger_evidence_ref_id": run})
	comment := f.Comment(t, id, "resume", testutil.Cols{"author_type": "agent", "author_id": monitor, "source_task_id": parent})
	s := f.svc.TaskSvc
	check := func(task db.AgentTaskQueue, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		f.Cleanup(t, "DELETE FROM agent_task_queue WHERE id=$1", task.ID)
		if task.OriginatorUserID.Valid || task.InitiatorUserID.Valid || task.AccountableUserID != util.MustParseUUID(requester) || task.OriginatorSource.String != "delegation" {
			t.Fatalf("expected requester credit only, got originator %v accountable %v source %s", task.OriginatorUserID, task.AccountableUserID, task.OriginatorSource.String)
		}
	}
	first, err := s.EnqueueTaskForSquadLeader(ctx, issue, util.MustParseUUID(leader), util.MustParseUUID(squad), util.MustParseUUID(comment), OriginNamed)
	check(first, err)
	next := f.Comment(t, id, "delegate", testutil.Cols{"author_type": "agent", "author_id": leader, "source_task_id": first.ID})
	check(s.EnqueueTaskForMention(ctx, issue, util.MustParseUUID(worker), util.MustParseUUID(next), OriginNamed))
	human := f.Comment(t, id, "my request")
	attr := s.attributionFromTriggerComment(ctx, issue.WorkspaceID, util.MustParseUUID(human), attribution.SourceDelegation)
	if attr.UserID != util.MustParseUUID(owner) || !attr.HumanAction {
		t.Fatal("member action must keep its own identity")
	}
}

// The accepted-comment delivery path (MUL-9560) bypassed the monitor handoff
// rule that lived only in attributionFromComment, so a scheduled monitor's
// comment on a member-created squad issue attributed the delegated run (and
// every later commit) to the autopilot trigger owner instead of the issue
// creator. Both paths must preserve the requester's credit.
func TestAcceptedScheduledCommentOnMemberSquadIssuePreservesRequester(t *testing.T) {
	f, owner := newPrincipalFixture(t)
	requester := f.member(t, "requester")
	monitor := f.privateAgentOwnedBy(t, owner, "monitor")
	leader := f.privateAgentOwnedBy(t, owner, "leader")
	worker := f.privateAgentOwnedBy(t, owner, "worker")
	for _, agentID := range []string{leader, worker} {
		f.Exec(t, "UPDATE agent SET permission_mode='public_to' WHERE id=$1", agentID)
		f.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": agentID, "target_type": "workspace", "target_id": f.WorkspaceID})
	}
	squad := f.Squad(t, "review", leader)
	id := f.Issue(t, "member request", testutil.Cols{"creator_id": requester, "assignee_type": "squad", "assignee_id": squad})
	ctx := t.Context()
	issue, err := f.q.GetIssue(ctx, util.MustParseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	rule, trigger := f.autopilotWithTrigger(t, monitor, owner, owner)
	run := f.Insert(t, "autopilot_run", testutil.Cols{"autopilot_id": rule, "trigger_id": trigger, "source": "schedule", "status": "running"})
	monitorAgent, err := f.q.GetAgent(ctx, util.MustParseUUID(monitor))
	if err != nil {
		t.Fatal(err)
	}
	parent := f.Task(t, monitor, testutil.Cols{"runtime_id": monitorAgent.RuntimeID, "status": "completed", "autopilot_run_id": run, "originator_source": "trigger_owner", "originator_user_id": owner, "accountable_user_id": owner, "trigger_evidence_kind": "autopilot_run", "trigger_evidence_ref_id": run})
	commentID := f.Comment(t, id, "resume", testutil.Cols{"author_type": "agent", "author_id": monitor, "source_task_id": parent})
	comment, err := f.q.GetComment(ctx, util.MustParseUUID(commentID))
	if err != nil {
		t.Fatal(err)
	}
	s := f.svc.TaskSvc
	check := func(task db.AgentTaskQueue, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		f.Cleanup(t, "DELETE FROM agent_task_queue WHERE id=$1", task.ID)
		if task.OriginatorUserID.Valid || task.InitiatorUserID.Valid || task.AccountableUserID != util.MustParseUUID(requester) || task.OriginatorSource.String != "delegation" {
			t.Fatalf("expected requester credit only, got originator %v accountable %v source %s", task.OriginatorUserID, task.AccountableUserID, task.OriginatorSource.String)
		}
	}
	claim := func(comment db.Comment, agentID, originator, authoringTask pgtype.UUID) db.CommentDeliveryObligation {
		t.Helper()
		f.InsertNoID(t, "comment_delivery_obligation", testutil.Cols{
			"workspace_id": issue.WorkspaceID, "issue_id": issue.ID, "comment_id": comment.ID, "agent_id": agentID,
			"comment_revision": comment.Revision, "comment_content": comment.Content, "input_updated_at": comment.CreatedAt,
			"actor_type": comment.AuthorType, "actor_id": comment.AuthorID, "originator_user_id": originator,
			"authoring_task_id": authoringTask, "lease_until": time.Now().Add(time.Minute),
		}, "comment_id=$1 AND agent_id=$2", comment.ID, agentID)
		obligation, err := f.q.GetCommentDeliveryObligation(ctx, db.GetCommentDeliveryObligationParams{
			WorkspaceID: issue.WorkspaceID, CommentID: comment.ID, AgentID: agentID,
		})
		if err != nil {
			t.Fatal(err)
		}
		return obligation
	}
	first, err := s.EnqueueAcceptedComment(ctx, issue, claim(comment, util.MustParseUUID(worker), util.MustParseUUID(owner), util.MustParseUUID(parent)), false, pgtype.UUID{}, OriginNamed)
	check(first, err)
	nextID := f.Comment(t, id, "delegate", testutil.Cols{"author_type": "agent", "author_id": worker, "source_task_id": first.ID})
	next, err := f.q.GetComment(ctx, util.MustParseUUID(nextID))
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.EnqueueAcceptedComment(ctx, issue, claim(next, util.MustParseUUID(leader), pgtype.UUID{}, first.ID), false, pgtype.UUID{}, OriginNamed)
	check(second, err)
}
