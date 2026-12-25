package handler

import (
	"maps"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// sharingAuthor makes the initiator the author of the agent, which stays
// shared. An author holds no copy of their own agent.
var sharingAuthor = matrixScenario{"author of a shared agent", func(t *testing.T, m *sharedAgentMatrix, source, personal string) {
	dbfx.Exec(t, "UPDATE agent SET owner_id=$2, runtime_id=$3 WHERE id=$1", source, m.user, m.device)
	noCopy.apply(t, m, source, personal)
}}

// Once the squad of a thread is archived it decides nothing about an agent that
// is still shared: the thread goes on as if no squad had been involved.
func TestSharedAgentThreadsAfterTheSquadWasArchived(t *testing.T) {
	type fixture struct {
		name           string
		source, answer func(m *sharedAgentMatrix) string
		leader         bool
	}
	leader := fixture{"leader", func(m *sharedAgentMatrix) string { return m.source }, func(m *sharedAgentMatrix) string { return m.leader }, true}
	worker := fixture{"worker", func(m *sharedAgentMatrix) string { return m.workerSource }, func(m *sharedAgentMatrix) string { return m.worker }, false}
	// reply opens a thread the agent answers for the squad, archives the squad,
	// hands the issue to the agent and replies.
	reply := func(t *testing.T, f fixture, scenario matrixScenario, byCopy bool) (*sharedAgentMatrix, []matrixRun, dispatchReply) {
		m := newSharedAgentMatrix(t)
		m.letAuthorIn(t)
		source, personal := f.source(m), f.answer(m)
		root := dbfx.Comment(t, m.issue, agentMention("Agent", source)+" begin", testutil.Cols{"author_type": "member", "author_id": m.user})
		answered := source
		if byCopy {
			answered = personal
		}
		m.seedRun(t, answered, m.issue, testutil.Cols{"status": "completed", "trigger_comment_id": root, "is_leader_task": f.leader, "squad_id": m.squad})
		scenario.apply(t, m, source, personal)
		dbfx.Exec(t, "UPDATE squad SET archived_at=now() WHERE id=$1", m.squad)
		dbfx.Exec(t, "UPDATE issue SET assignee_type='agent', assignee_id=$2 WHERE id=$1", m.issue, source)
		before := m.runs(t)
		r := m.comment(t, "And also this", root)
		return m, m.newRuns(t, before), r
	}
	for _, f := range []fixture{leader, worker} {
		t.Run(f.name+"/"+sharingAuthor.name, func(t *testing.T) {
			m, runs, r := reply(t, f, sharingAuthor, false)
			if len(runs) != 1 || runs[0].agent != f.source(m) || runs[0].leader || runs[0].squad != "" || runs[0].originator != m.user {
				t.Fatalf("runs = %+v, outcomes %+v; want one plain run of the author's agent", runs, r.Triggers)
			}
		})
		t.Run(f.name+"/member with a copy", func(t *testing.T) {
			_, runs, r := reply(t, f, copyReady, true)
			if len(runs) != 0 || len(r.Triggers) != 0 {
				t.Fatalf("runs = %+v, outcomes %+v; want nothing started on the author's agent", runs, r.Triggers)
			}
		})
	}
	for _, scenario := range []matrixScenario{definitionUnshared, definitionUnsharedCopyArchived, grantRevoked, definitionArchived} {
		t.Run("leader/"+scenario.name, func(t *testing.T) {
			_, runs, r := reply(t, leader, scenario, true)
			if status, reason := r.outcome(); len(runs) != 0 || status != DispatchBlocked || reason != ReasonSharedAgentUnavailable {
				t.Fatalf("runs = %+v, outcomes %+v; want the agent reported as unavailable", runs, r.Triggers)
			}
		})
	}
	// The issue's present squad takes over from the archived one.
	t.Run("leader/issue went to another squad of the leader", func(t *testing.T) {
		m := newSharedAgentMatrix(t)
		root := dbfx.Comment(t, m.issue, agentMention("Lead", m.source)+" begin", testutil.Cols{"author_type": "member", "author_id": m.user})
		m.seedRun(t, m.leader, m.issue, testutil.Cols{"status": "completed", "trigger_comment_id": root, "is_leader_task": true, "squad_id": m.squad})
		next := dbfx.Squad(t, "Next", m.source)
		dbfx.Exec(t, "UPDATE squad SET archived_at=now() WHERE id=$1", m.squad)
		dbfx.Exec(t, "UPDATE issue SET assignee_type='squad', assignee_id=$2 WHERE id=$1", m.issue, next)
		before := m.runs(t)
		r := m.comment(t, "And also this", root)
		if runs := m.newRuns(t, before); len(runs) != 1 || runs[0].agent != m.leader || !runs[0].leader || runs[0].squad != next {
			t.Fatalf("runs = %+v, outcomes %+v; want the member's copy leading for the other squad", runs, r.Triggers)
		}
	})
}

// A waiting run of a leader copy goes with the issue, also when the squad has
// been given another leader since.
func TestSharedLeaderWaitingRunAfterTheLeaderWasReplaced(t *testing.T) {
	m := newSharedAgentMatrix(t)
	dbfx.Exec(t, "UPDATE issue SET project_id=NULL WHERE id=$1", m.issue)
	deviceOffline.apply(t, m, m.source, m.leader)
	m.assignToSquad(t)
	run := m.seedRun(t, m.leader, m.issue, testutil.Cols{"status": "queued", "is_leader_task": true, "squad_id": m.squad})
	m.replaceLeader(t)
	if r := m.assign(t, "member", m.user); r.status != http.StatusOK {
		t.Fatalf("reassign: %d", r.status)
	}
	if got := m.runs(t)[run]; got.status != "cancelled" {
		t.Fatalf("the waiting run is %s, want it withdrawn", got.status)
	}
}

// replaceLeader gives the squad an ordinary leader in place of the shared one.
func (m *sharedAgentMatrix) replaceLeader(t *testing.T) {
	t.Helper()
	next := dbfx.Agent(t, "Next lead", m.runtime)
	dbfx.Exec(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", m.squad, next)
	dbfx.Cleanup(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", m.squad, m.source)
}

// A retry of a named run answers for the agent that run used, whatever has
// happened to the squad since, and says when the shared agent is the reason.
func TestSharedAgentRerunOfNamedRunSaysWhy(t *testing.T) {
	setup := func(t *testing.T) *sharedAgentMatrix {
		m := newSharedAgentMatrix(t)
		m.letAuthorIn(t)
		m.assignToSquad(t)
		return m
	}
	leaderRun := func(t *testing.T, m *sharedAgentMatrix, agent string) string {
		return m.seedRun(t, agent, m.issue, testutil.Cols{"status": "failed", "is_leader_task": true, "squad_id": m.squad})
	}
	wantRefused := func(t *testing.T, m *sharedAgentMatrix, body map[string]any, reason DispatchReasonCode) {
		t.Helper()
		before := m.runs(t)
		reply := m.rerun(t, body)
		if reply.status != http.StatusForbidden || reply.Reason != string(reason) {
			t.Errorf("response = %d %q, want %d %q", reply.status, reply.Reason, http.StatusForbidden, reason)
		}
		if after := m.runs(t); !maps.Equal(before, after) {
			t.Errorf("runs changed from %+v to %+v", before, after)
		}
	}

	for _, scenario := range []matrixScenario{definitionUnshared, definitionUnsharedCopyArchived, definitionMadePrivate} {
		for _, ownRun := range []bool{false, true} {
			name := "leader replaced/the author's run/"
			if ownRun {
				name = "leader replaced/the member's own run/"
			}
			t.Run(name+scenario.name, func(t *testing.T) {
				m := setup(t)
				agent := m.source
				if ownRun {
					agent = m.leader
				}
				run := leaderRun(t, m, agent)
				scenario.apply(t, m, m.source, m.leader)
				m.replaceLeader(t)
				wantRefused(t, m, map[string]any{"task_id": run}, ReasonSharedAgentUnavailable)
			})
		}
	}
	for _, scenario := range []matrixScenario{unsharedNoCopy, leaderNeverShared, leadersOwner} {
		t.Run("leader replaced/the author's run/"+scenario.name, func(t *testing.T) {
			m := setup(t)
			run := leaderRun(t, m, m.source)
			scenario.apply(t, m, m.source, m.leader)
			m.replaceLeader(t)
			before := m.runs(t)
			reply := m.rerun(t, map[string]any{"task_id": run})
			if runs := m.newRuns(t, before); reply.status != http.StatusAccepted || len(runs) != 1 || runs[0].agent != m.source {
				t.Fatalf("response %d %q, runs %+v; want one run of the agent itself", reply.status, reply.Reason, runs)
			}
		})
	}

	for _, scenario := range []matrixScenario{grantRevoked, definitionArchived} {
		t.Run("own leader run/"+scenario.name, func(t *testing.T) {
			m := setup(t)
			run := leaderRun(t, m, m.leader)
			scenario.apply(t, m, m.source, m.leader)
			wantRefused(t, m, map[string]any{"task_id": run}, ReasonSharedAgentUnavailable)
			// The same without naming a run.
			wantRefused(t, m, map[string]any{}, ReasonSharedAgentUnavailable)
		})
	}
	for _, scenario := range []matrixScenario{definitionUnshared, definitionUnsharedCopyArchived, grantRevoked} {
		t.Run("own roster run/"+scenario.name, func(t *testing.T) {
			m := setup(t)
			run := m.seedRun(t, m.worker, m.issue, testutil.Cols{"status": "failed", "squad_id": m.squad})
			scenario.apply(t, m, m.workerSource, m.worker)
			wantRefused(t, m, map[string]any{"task_id": run}, ReasonSharedAgentUnavailable)
		})
	}

	// Everybody the shared agent took nothing from keeps the old answer.
	t.Run("a colleague's run/still shared", func(t *testing.T) {
		m := setup(t)
		wantRefused(t, m, map[string]any{"task_id": leaderRun(t, m, m.personal)}, ReasonInvocationNotAllowed)
	})
	t.Run("a colleague's run/still shared, leader replaced", func(t *testing.T) {
		m := setup(t)
		run := leaderRun(t, m, m.personal)
		m.replaceLeader(t)
		wantRefused(t, m, map[string]any{"task_id": run}, ReasonInvocationNotAllowed)
	})
	t.Run("the author's run/access withdrawn", func(t *testing.T) {
		m := setup(t)
		run := leaderRun(t, m, m.source)
		grantRevoked.apply(t, m, m.source, m.leader)
		wantRefused(t, m, map[string]any{"task_id": run}, ReasonInvocationNotAllowed)
	})
	t.Run("own leader run/guest", func(t *testing.T) {
		m := setup(t)
		run := leaderRun(t, m, m.leader)
		initiatorGuest.apply(t, m, m.source, m.leader)
		wantRefused(t, m, map[string]any{"task_id": run}, ReasonInvocationNotAllowed)
	})
	t.Run("no named run/never had a copy or access", func(t *testing.T) {
		m := setup(t)
		noCopy.apply(t, m, m.source, m.leader)
		grantRevoked.apply(t, m, m.source, m.leader)
		wantRefused(t, m, map[string]any{}, ReasonInvocationNotAllowed)
	})
	t.Run("own run of a squad led by the copy", func(t *testing.T) {
		m := setup(t)
		dbfx.Exec(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", m.squad, m.leader)
		dbfx.Cleanup(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", m.squad, m.source)
		run := leaderRun(t, m, m.leader)
		definitionUnshared.apply(t, m, m.source, m.leader)
		wantRefused(t, m, map[string]any{"task_id": run}, ReasonInvocationNotAllowed)
	})
}
