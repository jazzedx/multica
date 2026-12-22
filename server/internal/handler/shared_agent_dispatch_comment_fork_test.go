package handler

import (
	"net/http"
	"testing"
)

var (
	assignSquadFromRunElsewhere = matrixEntry{"agent run assigns another issue to squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		other := m.createIssue(t, map[string]any{"title": "Origin of the run", "status": "todo"})
		run := m.seedRun(t, m.worker, other.ID)
		return func() dispatchReply {
			return m.send(t, testHandler.UpdateIssue, asAgentRun(m.request(http.MethodPut, m.issue, map[string]any{"assignee_type": "squad", "assignee_id": m.squad}), m.worker, run))
		}
	}}
	promoteFromParentRun = matrixEntry{"leader run promotes a parked sub-issue of squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		parent := m.createIssue(t, map[string]any{"title": "Parent", "status": "todo", "assignee_type": "squad", "assignee_id": m.squad})
		run := m.startRun(t)
		child := m.createIssue(t, map[string]any{"title": "Stage two", "status": "backlog", "parent_issue_id": parent.ID, "assignee_type": "squad", "assignee_id": m.squad})
		return func() dispatchReply {
			return m.send(t, testHandler.UpdateIssue, asAgentRun(m.request(http.MethodPut, child.ID, map[string]any{"status": "todo"}), m.leader, run))
		}
	}}
)

func TestSharedAgentCommentDispatch(t *testing.T) {
	asLeader := matrixWant{onLeader: true, leaderRole: true}

	runSharedAgentMatrix(t, []matrixRow{
		{assignSquadFromRunElsewhere, copyReady, asLeader},
		{assignSquadFromRunElsewhere, noCopy, matrixWant{status: http.StatusConflict}},
		{assignSquadFromRunElsewhere, grantRevoked, matrixWant{status: http.StatusForbidden}},
		{promoteFromParentRun, copyReady, asLeader},
		{promoteFromParentRun, noCopy, matrixWant{outcome: DispatchBlocked, reason: ReasonInvocationNotAllowed}},
	})
}

// A run that has ended speaks for nobody any more.
func TestSharedAgentEndedRunCannotStartSquad(t *testing.T) {
	m := newSharedAgentMatrix(t)
	other := m.createIssue(t, map[string]any{"title": "Origin of the run", "status": "todo"})
	run := m.seedRun(t, m.worker, other.ID)
	m.finishRun(t, run)
	before := len(m.runs(t))
	m.send(t, testHandler.UpdateIssue, asAgentRun(m.request(http.MethodPut, m.issue, map[string]any{"assignee_type": "squad", "assignee_id": m.squad}), m.worker, run))
	if got := len(m.runs(t)); got != before {
		t.Fatalf("%d runs were started for an ended run, want none", got-before)
	}
}

// Issue runs are for the issue's creator. When that is not the owner of the
// copy an agent run assigns, the refusal comes now and not at the claim.
func TestSharedAgentCopyNotQueuedForSomebodyElse(t *testing.T) {
	for _, kind := range []string{"agent", "squad"} {
		t.Run(kind, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			dbfx.Exec(t, "UPDATE issue SET creator_id=$2 WHERE id=$1", m.issue, testUserID)
			run := m.seedRun(t, m.worker, m.issue)
			target, reason := m.leader, ReasonAttributionBlocked
			if kind == "squad" {
				target, reason = m.squad, ReasonInvocationNotAllowed
			}
			before := len(m.runs(t))
			reply := m.send(t, testHandler.UpdateIssue, asAgentRun(m.request(http.MethodPut, m.issue, map[string]any{"assignee_type": kind, "assignee_id": target}), m.worker, run))
			if reply.status != http.StatusOK || reply.Outcome == nil || reply.Outcome.Status != DispatchBlocked || reply.Outcome.Reason != reason {
				t.Fatalf("reply = %d %+v, want a blocked outcome (%s)", reply.status, reply.Outcome, reason)
			}
			if got := len(m.runs(t)); got != before {
				t.Fatalf("%d runs were queued, want none", got-before)
			}
		})
	}
}
