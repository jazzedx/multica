package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// Runs the platform starts by itself: sub-issues or blockers finished, a
// sub-issue got stuck, a check-in came due. They follow the same rule as the
// table in shared_agent_dispatch_matrix_fork_test.go.
func TestSharedAgentWakeMatrix(t *testing.T) {
	asLeader := matrixWant{onLeader: true, leaderRole: true}

	runSharedAgentMatrix(t, []matrixRow{
		{childDoneSquad, copyReady, asLeader},
		{childDoneSquad, deviceOffline, asLeader},
		{childDoneSquad, noCopy, matrixWant{}},
		{childDoneSquad, copyUnbound, matrixWant{}},
		{childDoneSquad, twoCopies, matrixWant{}},
		{childDoneSquad, grantRevoked, matrixWant{}},
		{childDoneSquad, definitionArchived, matrixWant{}},
		{childDoneSquadByOwner, copyReady, asLeader},
		{childDoneSquadByOwner, initiatorGuest, matrixWant{}},
		{childDoneOwnCopy, twoCopies, matrixWant{}},
		{childDoneOwnCopy, grantRevoked, matrixWant{}},
		{childDoneOwnCopy, definitionUnshared, matrixWant{}},
		{childDoneOwnCopy, definitionArchived, matrixWant{}},
		{childDoneOthersIssue, copyReady, matrixWant{onLeader: true}},
		{childDoneOthersIssue, grantRevoked, matrixWant{}},
		{childDoneOthersSquadIssue, copyReady, asLeader},
		{blockersDoneSquad, copyReady, asLeader},
		{blockersDoneSquad, noCopy, matrixWant{}},

		{childBlockedSquad, copyReady, asLeader},
		{childBlockedSquad, deviceOffline, asLeader},
		{childBlockedSquad, twoCopies, matrixWant{}},
		{childBlockedSquad, grantRevoked, matrixWant{}},
		{childBlockedOwnCopy, copyReady, matrixWant{onLeader: true}},
		{childBlockedOwnCopy, grantRevoked, matrixWant{}},
		{childBlockedOthersIssue, copyReady, matrixWant{onLeader: true}},
		{childBlockedOthersSquadIssue, copyReady, asLeader},
		{childBlockedByLeader, copyReady, matrixWant{}},

		{leaderCheckIn, copyReady, asLeader},
		{leaderCheckIn, deviceOffline, asLeader},
	})
}

var (
	leaderCheckIn = matrixEntry{"check-in set by the leader copy", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		if r := m.scheduleWakeup(t, m.leader); r.status != http.StatusCreated {
			t.Fatalf("schedule wakeup: %d", r.status)
		}
		return func() dispatchReply { m.tickWakeups(t); return dispatchReply{} }
	}}
	childDoneSquad = matrixEntry{"sub-issue done, parent assigned to squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		return m.childEvent(t, "squad", m.squad, "done")
	}}
	childDoneSquadByOwner = matrixEntry{"somebody else closes the sub-issue, parent assigned to squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		_, child := m.parentAndChild(t, "squad", m.squad)
		return func() dispatchReply {
			return m.send(t, testHandler.UpdateIssue, withURLParam(newRequest(http.MethodPut, "/api/issues/"+child, map[string]any{"status": "done"}), "id", child))
		}
	}}
	blockersDoneSquad = matrixEntry{"last blocker done, issue assigned to squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		blocker := m.createIssue(t, map[string]any{"title": "Blocker", "status": "todo"})
		waiting := m.createIssue(t, map[string]any{"title": "Waits", "status": "todo", "assignee_type": "squad", "assignee_id": m.squad, "blocked_by": []string{blocker.ID}})
		if waiting.status != http.StatusCreated {
			t.Fatalf("create waiting issue: %d", waiting.status)
		}
		return func() dispatchReply {
			reply := m.update(t, blocker.ID, map[string]any{"status": "done"})
			m.tickWakeups(t)
			return reply
		}
	}}
	childBlockedOwnCopy = matrixEntry{"sub-issue blocked, parent assigned to agent", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		escalationTestSetup(t)
		return m.childEvent(t, "agent", m.leader, "blocked")
	}}
	childDoneOthersIssue         = othersIssueEntry("sub-issue done, somebody else's parent assigned to agent", "agent", "done")
	childBlockedOthersIssue      = othersIssueEntry("sub-issue blocked, somebody else's parent assigned to agent", "agent", "blocked")
	childDoneOthersSquadIssue    = othersIssueEntry("sub-issue done, squad last ran for the initiator on somebody else's parent", "squad", "done")
	childBlockedOthersSquadIssue = othersIssueEntry("sub-issue blocked, squad last ran for the initiator on somebody else's parent", "squad", "blocked")
	// The leader that stops a sub-issue itself already knows.
	childBlockedByLeader = matrixEntry{"leader run blocks a sub-issue", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		escalationTestSetup(t)
		parent, child := m.parentAndChild(t, "squad", m.squad)
		run := m.seedRun(t, m.leader, parent, testutil.Cols{"is_leader_task": true, "squad_id": m.squad})
		return func() dispatchReply {
			reply := m.send(t, testHandler.UpdateIssue, asAgentRun(m.request(http.MethodPut, child, map[string]any{"status": "blocked"}), m.leader, run))
			if reply.status != http.StatusOK {
				t.Fatalf("block the sub-issue: %d (%s)", reply.status, reply.Code)
			}
			return reply
		}
	}}
)

func (m *sharedAgentMatrix) parentAndChild(t *testing.T, assigneeType, assigneeID string) (parent, child string) {
	t.Helper()
	parent = m.createIssue(t, map[string]any{"title": "Parent", "status": "in_progress"}).ID
	child = m.createIssue(t, map[string]any{"title": "Child", "status": "in_progress", "parent_issue_id": parent}).ID
	setIssueAssigneeDirect(t, parent, assigneeType, assigneeID)
	return parent, child
}

// othersIssueEntry is a parent the workspace owner created, who holds a copy of
// the shared leader too, so choosing by the creator picks a wrong but existing
// agent. The initiator's squad run on it has ended.
func othersIssueEntry(name, assigneeType, status string) matrixEntry {
	return matrixEntry{name, false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		escalationTestSetup(t)
		assignee := m.leader
		if assigneeType == "squad" {
			assignee = m.squad
		}
		parent, child := m.parentAndChild(t, assigneeType, assignee)
		dbfx.Exec(t, "UPDATE issue SET creator_type='member', creator_id=$2 WHERE id=$1", parent, testUserID)
		if assigneeType == "squad" {
			m.finishRun(t, m.seedRun(t, m.leader, parent, testutil.Cols{"is_leader_task": true, "squad_id": m.squad}))
		}
		return func() dispatchReply { return m.update(t, child, map[string]any{"status": status}) }
	}}
}

// Nobody waits for the answer of a platform wakeup, so the issue's timeline
// says why no run started.
func TestSharedAgentWakeRecordsWhyNobodyWoke(t *testing.T) {
	for _, tc := range []struct {
		entry    matrixEntry
		scenario matrixScenario
		want     DispatchReasonCode
	}{
		{childDoneSquad, noCopy, ReasonAgentRuntimeRequired},
		{childDoneSquad, copyUnbound, ReasonAgentRuntimeRequired},
		{childDoneSquad, twoCopies, ReasonAgentRuntimeRequired},
		{childDoneSquad, grantRevoked, ReasonTargetUnavailable},
		{childDoneSquadByOwner, initiatorGuest, ReasonInvocationNotAllowed},
		{blockersDoneSquad, noCopy, ReasonAgentRuntimeRequired},
		{childDoneOwnCopy, copyUnbound, ReasonAgentRuntimeRequired},
		{childDoneOwnCopy, grantRevoked, ReasonTargetUnavailable},
	} {
		t.Run(tc.entry.name+"/"+tc.scenario.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			start := tc.entry.prepare(t, m)
			tc.scenario.apply(t, m, m.source, m.leader)
			if r := start(); r.status != http.StatusOK {
				t.Fatalf("move the sub-issue: %d", r.status)
			}
			var outcome, reason string
			dbfx.QueryRow(t, `SELECT a.details->>'outcome', COALESCE(a.details->>'reason','') FROM activity_log a JOIN issue i ON i.id=a.issue_id
				WHERE i.creator_id=$1 AND a.action='wakeup_triggered' ORDER BY a.created_at DESC LIMIT 1`, m.user).Scan(&outcome, &reason)
			if outcome != "none" || reason != string(tc.want) {
				t.Fatalf("recorded %q (%q), want none (%q)", outcome, reason, tc.want)
			}
		})
	}
}

func TestSharedAgentEscalationAsksForSetup(t *testing.T) {
	for _, tc := range []struct {
		scenario matrixScenario
		parked   bool
		want     int
	}{{noCopy, false, 1}, {noCopy, true, 0}, {grantRevoked, false, 0}, {copyReady, false, 0}} {
		name := tc.scenario.name
		if tc.parked {
			name += ", parent parked"
		}
		t.Run(name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			escalationTestSetup(t)
			parent, child := m.parentAndChild(t, "squad", m.squad)
			if tc.parked {
				dbfx.Exec(t, "UPDATE issue SET status='backlog' WHERE id=$1", parent)
			}
			tc.scenario.apply(t, m, m.source, m.leader)
			m.update(t, child, map[string]any{"status": "blocked"})
			dbfx.Cleanup(t, "DELETE FROM inbox_item WHERE recipient_id=$1", m.user)
			var notices int
			dbfx.QueryRow(t, `SELECT count(*) FROM inbox_item WHERE recipient_id=$1 AND issue_id=$2 AND details->>'reason'='squad_definition_setup'`, m.user, parent).Scan(&notices)
			if notices != tc.want {
				t.Fatalf("%d setup notices, want %d", notices, tc.want)
			}
		})
	}
}

// The leader's scheduled run may read the squad's repositories only while it
// proves the leader role, which a personal copy holds like the original.
func TestSharedLeaderCheckInKeepsSquadGitRead(t *testing.T) {
	m := newSharedAgentMatrix(t)
	leaderCheckIn.prepare(t, m)()
	id, _ := m.claim(t)
	if id == "" {
		t.Fatal("the initiator's computer received no run")
	}
	task, err := testHandler.Queries.GetAgentTask(t.Context(), parseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	squad, err := testHandler.Queries.GetSquad(t.Context(), parseUUID(m.squad))
	if err != nil {
		t.Fatal(err)
	}
	proof := squadGitProof{h: testHandler, user: parseUUID(m.user), issue: parseUUID(m.issue), squad: squad, checkoutRead: true}
	if !proof.verify(t.Context(), task) {
		t.Fatal("the leader copy's check-in cannot read the squad's repositories")
	}
	grantRevoked.apply(t, m, m.source, m.leader)
	if proof.verify(t.Context(), task) {
		t.Fatal("the read outlived the grant")
	}
}

// A run of the copy that is already waiting takes the finished sub-issues
// along instead of being followed by a second run.
func TestSharedLeaderWaitingRunTakesTheWakeAlong(t *testing.T) {
	m := newSharedAgentMatrix(t)
	parent, child := m.parentAndChild(t, "squad", m.squad)
	waiting := m.seedRun(t, m.leader, parent, testutil.Cols{"status": "queued", "is_leader_task": true, "squad_id": m.squad})
	m.update(t, child, map[string]any{"status": "done"})
	if runs := m.runs(t); len(runs) != 1 {
		t.Fatalf("%d runs, want only the waiting one: %+v", len(runs), runs)
	}
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='dispatched', dispatched_at=now() WHERE id=$1", waiting)
	task, err := testHandler.Queries.GetAgentTask(t.Context(), parseUUID(waiting))
	if err != nil {
		t.Fatal(err)
	}
	joined, err := (&service.IssueWakeupService{Tasks: testHandler.TaskService}).JoinWaitingWakeups(t.Context(), task)
	if err != nil {
		t.Fatal(err)
	}
	if service.JoinedWakeupNotes(joined) == "" {
		t.Fatal("the waiting run did not take the finished sub-issue along")
	}
}
