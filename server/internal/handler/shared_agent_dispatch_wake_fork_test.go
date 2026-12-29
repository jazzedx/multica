package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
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
		{childDoneSquad, definitionUnshared, matrixWant{}},
		{childDoneSquad, definitionUnsharedCopyArchived, matrixWant{}},
		// Closing another member's sub-issue is allowed. Having access to
		// the shared leader does not let the closer run that member's copy.
		{childDoneSquadByOwner, copyReady, matrixWant{status: http.StatusOK}},
		{childDoneSquadByOwner, initiatorGuest, matrixWant{status: http.StatusOK}},
		{childDoneOwnCopy, twoCopies, matrixWant{}},
		{childDoneOwnCopy, grantRevoked, matrixWant{}},
		{childDoneOwnCopy, definitionUnshared, matrixWant{}},
		{childDoneOwnCopy, definitionArchived, matrixWant{}},
		{childDoneOthersIssue, copyReady, matrixWant{onLeader: true}},
		{childDoneOthersIssue, grantRevoked, matrixWant{}},
		{childDoneOthersSquadIssue, copyReady, asLeader},
		{blockersDoneSquad, copyReady, asLeader},
		{blockersDoneSquad, noCopy, matrixWant{}},
		{blockersDoneSquad, definitionUnshared, matrixWant{}},

		{childBlockedSquad, copyReady, asLeader},
		{childBlockedSquad, deviceOffline, asLeader},
		{childBlockedSquad, twoCopies, matrixWant{}},
		{childBlockedSquad, definitionUnshared, matrixWant{}},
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

// A member who archives the copy that stopped working is not handed the
// author's agent in return.
var definitionUnsharedCopyArchived = matrixScenario{"sharing switched off, copy archived", func(t *testing.T, m *sharedAgentMatrix, source, personal string) {
	definitionUnshared.apply(t, m, source, personal)
	dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", personal)
}}

var deviceNeedsRepair = matrixScenario{"computer needs a repair", func(t *testing.T, m *sharedAgentMatrix, _, _ string) {
	dbfx.Exec(t, `UPDATE agent_runtime SET status='offline', metadata='{"offline_reason":{"code":"not_executable","detail":"agent CLI is not executable"}}' WHERE id=$1`, m.device)
}}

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
		{childDoneSquad, definitionUnshared, ReasonTargetUnavailable},
		{childDoneSquadByOwner, initiatorGuest, ReasonInvocationNotAllowed},
		{blockersDoneSquad, noCopy, ReasonAgentRuntimeRequired},
		{childDoneOwnCopy, copyUnbound, ReasonAgentRuntimeRequired},
		{childDoneOwnCopy, grantRevoked, ReasonTargetUnavailable},
		{childBlockedSquad, noCopy, ReasonAgentRuntimeRequired},
		{childBlockedSquad, twoCopies, ReasonAgentRuntimeRequired},
		{childBlockedSquad, grantRevoked, ReasonTargetUnavailable},
		{childBlockedSquad, definitionUnshared, ReasonTargetUnavailable},
		{childBlockedSquad, deviceNeedsRepair, ReasonRuntimeUnusable},
		{childBlockedOwnCopy, copyUnbound, ReasonAgentRuntimeRequired},
		{childBlockedOwnCopy, grantRevoked, ReasonTargetUnavailable},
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

// A change may wake a private leader only if the person making that
// change can invoke the copy chosen for this stage.
func closeSharedLeaderStageAs(t *testing.T, user, child string) {
	t.Helper()
	req := newRequestAs(user, http.MethodPut, "/api/issues/"+child, map[string]any{"status": "done"})
	testutil.Call(t, testHandler.UpdateIssue, withURLParam(req, "id", child)).Want(http.StatusOK)
}

func TestSharedAgentWakeNotifiesCopyOwnerWhenCloserCannotInvoke(t *testing.T) {
	m := newSharedAgentMatrix(t)
	parent, child := m.parentAndChild(t, "squad", m.squad)
	dbfx.Cleanup(t, "DELETE FROM inbox_item WHERE issue_id=$1", parent)
	closeSharedLeaderStageAs(t, testUserID, child)
	if n := dbfx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1", parent); n != 0 {
		t.Fatalf("a different member's action started %d private runs", n)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM inbox_item WHERE issue_id=$1 AND recipient_id=$2 AND recipient_type='member'
		AND details->>'outcome'='notified' AND details->>'reason'=$3`, parent, m.user, string(ReasonInvocationNotAllowed)); n != 1 {
		t.Fatalf("the member whose private copy could not run got %d explanations, want one", n)
	}
}

func TestSharedAgentEscalationAsksForSetup(t *testing.T) {
	for _, tc := range []struct {
		scenario matrixScenario
		parked   bool
		want     int
	}{{noCopy, false, 1}, {twoCopies, false, 1}, {noCopy, true, 0}, {grantRevoked, false, 0}, {copyReady, false, 0}} {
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
			if tc.parked && dbfx.Count(t, "SELECT count(*) FROM activity_log WHERE issue_id=$1 AND action='wakeup_triggered'", parent) != 0 {
				t.Fatal("a parked parent explains a run it would not have started")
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

// A member who never had a copy is not affected by the end of sharing: the
// leader is an ordinary agent for them.
func TestUnsharedLeaderStaysAnOrdinaryLeader(t *testing.T) {
	m := newSharedAgentMatrix(t)
	start := childDoneSquad.prepare(t, m)
	definitionUnshared.apply(t, m, m.source, m.leader)
	noCopy.apply(t, m, m.source, m.leader)
	start()
	runs := m.runs(t)
	if len(runs) != 1 {
		t.Fatalf("%d runs, want one: %+v", len(runs), runs)
	}
	for _, run := range runs {
		if run.agent != m.source || !run.leader || run.originator != m.user {
			t.Fatalf("run = %+v on %s, want the leader itself for the initiator", run, m.name(run.agent))
		}
	}
}

// The original assigned directly runs for its author, whoever created the
// issue, as long as the author may still see it.
func TestSharedAgentWakesItsAuthor(t *testing.T) {
	for _, status := range []string{"done", "blocked"} {
		for _, tc := range []struct {
			name   string
			change func(t *testing.T, m *sharedAgentMatrix, author, parent string)
			reason DispatchReasonCode // empty when the author's agent runs
		}{
			{"somebody else's issue", func(*testing.T, *sharedAgentMatrix, string, string) {}, ""},
			{"author is a guest", func(t *testing.T, _ *sharedAgentMatrix, author, _ string) {
				dbfx.Exec(t, "UPDATE member SET role='guest' WHERE user_id=$1 AND workspace_id=$2", author, testWorkspaceID)
			}, ReasonInvocationNotAllowed},
			{"author cannot see the project", func(t *testing.T, m *sharedAgentMatrix, author, parent string) {
				dbfx.Exec(t, "UPDATE issue SET project_id=(SELECT project_id FROM issue WHERE id=$2) WHERE id=$1", parent, m.issue)
				dbfx.Exec(t, "DELETE FROM project_member WHERE user_id=$1", author)
			}, ReasonInvocationNotAllowed},
			{"archived", func(t *testing.T, m *sharedAgentMatrix, _, _ string) {
				dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", m.source)
			}, ReasonTargetUnavailable},
			{"no computer", func(t *testing.T, m *sharedAgentMatrix, _, _ string) {
				dbfx.Exec(t, "UPDATE agent SET runtime_id=NULL WHERE id=$1", m.source)
			}, ReasonAgentRuntimeRequired},
		} {
			t.Run(status+"/"+tc.name, func(t *testing.T) {
				m := newSharedAgentMatrix(t)
				escalationTestSetup(t)
				var author, device string
				dbfx.QueryRow(t, "SELECT owner_id::text, runtime_id::text FROM agent WHERE id=$1", m.source).Scan(&author, &device)
				parent, child := m.parentAndChild(t, "agent", m.source)
				tc.change(t, m, author, parent)
				if r := m.update(t, child, map[string]any{"status": status}); r.status != http.StatusOK {
					t.Fatalf("move the sub-issue: %d", r.status)
				}
				runs := m.runs(t)
				if tc.reason != "" {
					if outcome, reason := wakeOutcome(t, parent); len(runs) != 0 || outcome != "none" || reason != string(tc.reason) {
						t.Fatalf("%d runs, recorded %q (%q), want none (%q)", len(runs), outcome, reason, tc.reason)
					}
					return
				}
				if len(runs) != 1 {
					t.Fatalf("%d runs, want one: %+v", len(runs), runs)
				}
				for _, run := range runs {
					if run.agent != m.source || run.originator != author || run.leader {
						t.Fatalf("run = %+v on %s, want the author's agent for the author", run, m.name(run.agent))
					}
				}
				req := withURLParam(newRequestAs(author, http.MethodPost, "/api/daemon/runtimes/"+device+"/tasks/claim", nil), "runtimeId", device)
				req.Header.Set("X-Client-Capabilities", protocol.DaemonCapabilityWorkflowStatusRulesV1)
				var resp struct {
					Task *AgentTaskResponse `json:"task"`
				}
				testutil.Call(t, testHandler.ClaimTaskByRuntime, req).Want(http.StatusOK).JSON(&resp)
				if resp.Task == nil {
					t.Fatal("the author's computer did not receive the run")
				}
			})
		}
	}
}

func wakeOutcome(t *testing.T, issue string) (outcome, reason string) {
	t.Helper()
	dbfx.QueryRow(t, `SELECT COALESCE(max(details->>'outcome'),''), COALESCE(max(details->>'reason'),'')
		FROM activity_log WHERE issue_id=$1 AND action='wakeup_triggered'`, issue).Scan(&outcome, &reason)
	return outcome, reason
}

// A stage that closes for one person does not ride on a run that still waits
// for another person's computer, and each later one joins its own person's.
func TestSharedLeaderWakeStaysWithItsPerson(t *testing.T) {
	m := newSharedAgentMatrix(t)
	deviceOffline.apply(t, m, m.source, m.leader)
	parent := m.createIssue(t, map[string]any{"title": "Parent", "status": "in_progress"}).ID
	setIssueAssigneeDirect(t, parent, "squad", m.squad)
	var children []string
	for stage, title := range []string{"One", "Two", "Three", "Four"} {
		status := "backlog"
		if stage == 0 {
			status = "in_progress"
		}
		children = append(children, m.createIssue(t, map[string]any{"title": title, "status": status, "parent_issue_id": parent, "stage": stage + 1}).ID)
	}
	facts := func(agent string) int {
		t.Helper()
		var n int
		dbfx.QueryRow(t, `SELECT COALESCE(sum(jsonb_array_length(context->'wakeup_evidence'->'facts')),0) FROM agent_task_queue
			WHERE agent_id=$1 AND issue_id=$2 AND status='queued'`, agent, parent).Scan(&n)
		return n
	}

	closeSharedLeaderStageAs(t, m.user, children[0])
	if got := facts(m.leader); got != 1 {
		t.Fatalf("stage 1: %d facts on the initiator's run, want 1", got)
	}
	// The workspace owner's leader run on the issue makes the next event theirs.
	dbfx.Task(t, m.personal, testutil.Cols{"issue_id": parent, "runtime_id": m.runtime, "status": "completed", "is_leader_task": true, "squad_id": m.squad,
		"originator_user_id": testUserID, "accountable_user_id": testUserID, "completed_at": testutil.Raw("now()"), "created_at": testutil.Raw("now()+interval '1 second'")})
	closeSharedLeaderStageAs(t, testUserID, children[1])
	if mine, theirs := facts(m.leader), facts(m.personal); mine != 1 || theirs != 1 {
		t.Fatalf("stage 2: %d facts on the initiator's run and %d on the owner's, want 1 and 1", mine, theirs)
	}
	closeSharedLeaderStageAs(t, testUserID, children[2])
	if mine, theirs := facts(m.leader), facts(m.personal); mine != 1 || theirs != 2 {
		t.Fatalf("stage 3: %d facts on the initiator's run and %d on the owner's, want 1 and 2", mine, theirs)
	}
	for _, run := range m.runs(t) {
		if run.status == "queued" && (run.originator == m.user) != (run.agent == m.leader) {
			t.Fatalf("run %+v mixes person and copy", run)
		}
	}
}
