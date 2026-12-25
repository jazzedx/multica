package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// Stop sharing in the web clears the access list as well.
var definitionMadePrivate = matrixScenario{"sharing switched off, access withdrawn", func(t *testing.T, m *sharedAgentMatrix, source, personal string) {
	definitionUnshared.apply(t, m, source, personal)
	grantRevoked.apply(t, m, source, personal)
	dbfx.Exec(t, "UPDATE agent SET permission_mode='private' WHERE id=$1", source)
}}

// letAuthorIn lets the author see the private project of the fixture's issue,
// so that nothing but the rule under test keeps the author's agent from running.
func (m *sharedAgentMatrix) letAuthorIn(t *testing.T) {
	t.Helper()
	dbfx.Exec(t, `INSERT INTO project_member (workspace_id, project_id, user_id, added_by)
		SELECT i.workspace_id, i.project_id, a.owner_id, a.owner_id FROM issue i, agent a WHERE i.id=$1 AND a.id=$2 ON CONFLICT DO NOTHING`, m.issue, m.source)
}

// newRuns lists the runs that were not there before.
func (m *sharedAgentMatrix) newRuns(t *testing.T, before map[string]matrixRun) []matrixRun {
	t.Helper()
	var out []matrixRun
	for id, r := range m.runs(t) {
		if _, old := before[id]; !old {
			out = append(out, r)
		}
	}
	return out
}

func (r dispatchReply) outcome() (DispatchStatus, DispatchReasonCode) {
	if r.Outcome != nil {
		return r.Outcome.Status, r.Outcome.Reason
	}
	if len(r.Triggers) == 1 {
		return r.Triggers[0].Status, r.Triggers[0].ReasonCode
	}
	return "", DispatchReasonCode(r.Reason)
}

func (m *sharedAgentMatrix) systemComments(t *testing.T, issue string) int {
	t.Helper()
	return dbfx.Count(t, "SELECT count(*) FROM comment WHERE issue_id=$1 AND type='system'", issue)
}

// recoveryStops counts the explanations that automatic recovery stopped. The
// failure itself is a system comment too, so they are told apart by their start.
func (m *sharedAgentMatrix) recoveryStops(t *testing.T) int {
	t.Helper()
	return dbfx.Count(t, "SELECT count(*) FROM comment WHERE issue_id=$1 AND type='system' AND content LIKE 'Automatic recovery stopped%'", m.issue)
}

// Once sharing ends, the squad's leader starts for nobody who had a copy of it,
// whichever way the squad is started, and the answer says why.
func TestUnsharedLeaderStartsForNobodyWithACopy(t *testing.T) {
	quickAction := matrixEntry{"quick action on squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		qa := dbfx.Insert(t, "quick_action", testutil.Cols{"workspace_id": testWorkspaceID, "name": "Begin", "prompt": "Please begin", "assignee_type": "squad", "assignee_id": m.squad, "visibility": "private", "created_by_type": "member", "created_by_id": m.user})
		return func() dispatchReply {
			req := newRequestAs(m.user, http.MethodPost, "/api/issues/"+m.issue+"/quick-actions/"+qa+"/run", map[string]any{})
			return m.send(t, testHandler.RunQuickAction, withURLParams(req, "id", m.issue, "quickActionId", qa))
		}
	}}
	for _, tc := range []struct {
		entry  matrixEntry
		status int
		notice bool // the issue says why, for those who did not see the answer
	}{
		{assignSquad, http.StatusOK, true},
		{createForSquad, http.StatusCreated, true},
		{promoteParked, http.StatusOK, true},
		{workflowSquadStep, http.StatusOK, true},
		{rerunSquad, http.StatusForbidden, false},
		{quickCreateSquad, http.StatusForbidden, false},
		{quickAction, http.StatusForbidden, false},
	} {
		for _, scenario := range []matrixScenario{definitionUnshared, definitionUnsharedCopyArchived, definitionMadePrivate} {
			t.Run(tc.entry.name+"/"+scenario.name, func(t *testing.T) {
				m := newSharedAgentMatrix(t)
				m.letAuthorIn(t)
				start := tc.entry.prepare(t, m)
				scenario.apply(t, m, m.source, m.leader)
				before := m.runs(t)
				reply := start()
				if reply.status != tc.status {
					t.Errorf("response = %d (%q, %q), want %d", reply.status, reply.Code, reply.Reason, tc.status)
				}
				if _, reason := reply.outcome(); reason != ReasonSharedAgentUnavailable {
					t.Errorf("outcome %+v, reason %q; want %s", reply.Outcome, reply.Reason, ReasonSharedAgentUnavailable)
				}
				for _, r := range m.newRuns(t, before) {
					t.Errorf("a run was started on %s", m.name(r.agent))
				}
				issue := m.issue
				if tc.entry.name == createForSquad.name {
					issue = reply.ID
				}
				if tc.notice && m.systemComments(t, issue) != 1 {
					t.Error("the issue does not say why nothing started")
				}
			})
		}
	}
}

// The same entries start the leader itself, as before, for people the end of
// sharing did not take anything from.
func TestUnsharedLeaderStillStartsForOthers(t *testing.T) {
	neverHadACopy := matrixScenario{"person without a copy", func(t *testing.T, m *sharedAgentMatrix, source, personal string) {
		definitionUnshared.apply(t, m, source, personal)
		noCopy.apply(t, m, source, personal)
	}}
	neverShared := matrixScenario{"leader was never shared", func(t *testing.T, m *sharedAgentMatrix, source, personal string) {
		definitionUnshared.apply(t, m, source, personal)
		dbfx.Exec(t, "DELETE FROM agent WHERE definition_source_id=$1", source)
	}}
	owner := matrixScenario{"the leader's owner", func(t *testing.T, m *sharedAgentMatrix, source, personal string) {
		definitionUnshared.apply(t, m, source, personal)
		noCopy.apply(t, m, source, personal)
		dbfx.Exec(t, "UPDATE agent SET owner_id=$2, runtime_id=$3 WHERE id=$1", source, m.user, m.device)
		m.leader = dbfx.Agent(t, "Leftover copy", m.device, testutil.Cols{"owner_id": m.user, "definition_source_id": source})
	}}
	for _, entry := range []matrixEntry{assignSquad, createForSquad, promoteParked, workflowSquadStep, mentionSquad, mentionLeader, plainComment} {
		for _, scenario := range []matrixScenario{neverHadACopy, neverShared, owner} {
			t.Run(entry.name+"/"+scenario.name, func(t *testing.T) {
				m := newSharedAgentMatrix(t)
				m.letAuthorIn(t)
				start := entry.prepare(t, m)
				scenario.apply(t, m, m.source, m.leader)
				before := m.runs(t)
				reply := start()
				runs := m.newRuns(t, before)
				if len(runs) != 1 || runs[0].agent != m.source || !runs[0].leader || runs[0].originator != m.user {
					t.Fatalf("runs = %+v (response %d, outcome %+v, triggers %+v), want one leader run of the leader itself", runs, reply.status, reply.Outcome, reply.Triggers)
				}
			})
		}
	}
}

// Parking work on such a squad starts nothing for anybody, so it is reported as
// parked, not as refused.
func TestUnsharedLeaderParkedWriteIsDeferred(t *testing.T) {
	m := newSharedAgentMatrix(t)
	definitionMadePrivate.apply(t, m, m.source, m.leader)
	reply := m.createIssue(t, map[string]any{"title": "Later", "status": "backlog", "assignee_type": "squad", "assignee_id": m.squad})
	if status, reason := reply.outcome(); reply.status != http.StatusCreated || status != DispatchDeferred || reason != ReasonDeferred {
		t.Fatalf("create = %d %+v, want it parked", reply.status, reply.Outcome)
	}
	dbfx.Exec(t, "UPDATE issue SET project_id=NULL, status='backlog' WHERE id=$1", m.issue)
	reply = m.assign(t, "squad", m.squad)
	if status, reason := reply.outcome(); reply.status != http.StatusOK || status != DispatchDeferred || reason != ReasonDeferred {
		t.Fatalf("assign = %d %+v, want it parked", reply.status, reply.Outcome)
	}
}

// A failure hands the work to nobody when the person lost the leader before it
// happened, and the issue says so in either hand-off mode.
func TestSharedAgentRecoveryExplainsLostLeader(t *testing.T) {
	for _, tc := range []struct {
		entry    matrixEntry
		scenario matrixScenario
	}{
		{directRecovery, copyArchived},
		{directRecovery, twoCopies},
		{directRecovery, grantRevoked},
		{directRecovery, definitionUnshared},
		{directRecovery, definitionUnsharedCopyArchived},
		{delegatedRecovery, definitionUnshared},
	} {
		t.Run(tc.entry.name+"/"+tc.scenario.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			if tc.entry.name != directRecovery.name {
				m.letAuthorIn(t)
			}
			start := tc.entry.prepare(t, m)
			tc.scenario.apply(t, m, m.source, m.leader)
			before := m.runs(t)
			start()
			for _, r := range m.newRuns(t, before) {
				t.Errorf("a run was started on %s", m.name(r.agent))
			}
			if got := m.recoveryStops(t); got != 1 {
				t.Errorf("%d explanations on the issue, want one", got)
			}
			if m.recoveryPending(t) {
				t.Error("the signal is still waiting for a leader")
			}
			if n := dbfx.Count(t, "SELECT count(*) FROM activity_log WHERE issue_id=$1 AND action=$2 AND details->>'reason'='run_failed'", m.issue, service.SquadHandoffAction); n != 0 {
				t.Errorf("%d timeline entries claim that the leader took over", n)
			}
		})
	}

	// The author's agent led while it was shared; the person has a copy now.
	t.Run("the author's own leader run", func(t *testing.T) {
		m := newSharedAgentMatrix(t)
		m.letAuthorIn(t)
		m.assignToSquad(t)
		lead := m.seedRun(t, m.source, m.issue, testutil.Cols{"status": "completed", "is_leader_task": true, "squad_id": m.squad})
		run := m.seedRun(t, m.worker, m.issue, testutil.Cols{"delegated_from_task_id": lead, "max_attempts": 1})
		definitionUnshared.apply(t, m, m.source, m.leader)
		before := m.runs(t)
		m.fail(t, run, "agent_error.unknown")
		if runs := m.newRuns(t, before); len(runs) != 0 {
			t.Fatalf("runs = %+v, want none", runs)
		}
		if m.recoveryStops(t) != 1 {
			t.Fatal("the issue does not say why recovery stopped")
		}
	})

	// On a parked issue the explanation waits, and the person is told then.
	t.Run("parked issue", func(t *testing.T) {
		m := newSharedAgentMatrix(t)
		run := m.failingDirectHandoff(t)
		dbfx.Exec(t, "UPDATE issue SET status='backlog' WHERE id=$1", m.issue)
		grantRevoked.apply(t, m, m.source, m.leader)
		m.fail(t, run, "agent_error.unknown")
		stops := m.recoveryStops(t)
		dbfx.Exec(t, "UPDATE issue SET status='todo' WHERE id=$1", m.issue)
		if stops != 0 || !m.recoveryPending(t) {
			t.Fatal("a parked issue only pauses the signal")
		}
		if _, err := testHandler.TaskService.RecoverPendingDelegatedFailures(t.Context(), 1000); err != nil {
			t.Fatal(err)
		}
		notices := dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE recipient_id=$1 AND details->>'stop_reason'='leader_unavailable'", m.user)
		if m.recoveryStops(t) != 1 || notices != 1 {
			t.Fatalf("%d explanations and %d notices, want one of each", m.recoveryStops(t), notices)
		}
	})
}

// A thread belongs to the agent that answered it. An agent mentioned outside a
// squad keeps it when the issue later goes to the squad it leads; the leader's
// own threads end with the sharing.
func TestUnsharedLeaderThreads(t *testing.T) {
	for _, hasCopy := range []bool{true, false} {
		name := "without a copy"
		if hasCopy {
			name = "with a copy"
		}
		setup := func(t *testing.T) *sharedAgentMatrix {
			m := newSharedAgentMatrix(t)
			m.letAuthorIn(t)
			definitionUnshared.apply(t, m, m.source, m.leader)
			if !hasCopy {
				noCopy.apply(t, m, m.source, m.leader)
			}
			return m
		}
		t.Run("direct mention/"+name, func(t *testing.T) {
			m := setup(t)
			root := m.comment(t, agentMention("Lead", m.source)+" please look", "")
			m.finishQueuedRuns(t, m.source)
			m.assignToSquad(t)
			before := m.runs(t)
			reply := m.comment(t, "And also this", root.ID)
			runs := m.newRuns(t, before)
			if len(runs) != 1 || runs[0].agent != m.source || runs[0].leader {
				t.Fatalf("runs = %+v, outcomes %+v; want the agent that answered to continue", runs, reply.Triggers)
			}
		})
		for role, left := range map[string]bool{"squad role": false, "squad role, issue left the squad": true} {
			t.Run(role+"/"+name, func(t *testing.T) {
				m := setup(t)
				m.assignToSquad(t)
				root := dbfx.Comment(t, m.issue, agentMention("Lead", m.source)+" begin", testutil.Cols{"author_type": "member", "author_id": m.user})
				m.finishRun(t, m.seedRun(t, m.source, m.issue, testutil.Cols{"trigger_comment_id": root, "is_leader_task": true, "squad_id": m.squad}))
				if left {
					dbfx.Exec(t, "UPDATE issue SET assignee_type='member', assignee_id=$2 WHERE id=$1", m.issue, m.user)
				}
				before := m.runs(t)
				reply := m.comment(t, "And also this", root)
				runs := m.newRuns(t, before)
				if !hasCopy {
					if len(runs) != 1 || runs[0].agent != m.source {
						t.Fatalf("runs = %+v, want the ordinary leader", runs)
					}
					return
				}
				if status, reason := reply.outcome(); len(runs) != 0 || status != DispatchBlocked || reason != ReasonSharedAgentUnavailable {
					t.Fatalf("runs = %+v, outcomes %+v; want the agent reported as unavailable", runs, reply.Triggers)
				}
			})
		}
	}
}

// Whoever archived the copy that stopped working is told just the same.
func TestUnsharedLeaderCommentsWithArchivedCopy(t *testing.T) {
	for _, entry := range []matrixEntry{plainComment, followUpPlain, followUpLeaderMention, followUpSquadMention, replyToOthersLeader, mentionSquad, mentionLeader} {
		t.Run(entry.name, func(t *testing.T) {
			matrixRow{entry, definitionUnsharedCopyArchived, matrixWant{status: http.StatusCreated, outcome: DispatchBlocked, reason: ReasonSharedAgentUnavailable}}.run(t)
		})
	}
}

// A squad led by somebody's personal copy has one leader, whoever asks.
func TestSquadLedByPersonalCopy(t *testing.T) {
	led := func(t *testing.T) *sharedAgentMatrix {
		m := newSharedAgentMatrix(t)
		dbfx.Exec(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", m.squad, m.leader)
		dbfx.Cleanup(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", m.squad, m.source)
		return m
	}
	wantLeaderRun := func(t *testing.T, m *sharedAgentMatrix, before map[string]matrixRun, reply dispatchReply) {
		t.Helper()
		runs := m.newRuns(t, before)
		if len(runs) != 1 || runs[0].agent != m.leader || !runs[0].leader || runs[0].squad != m.squad {
			t.Fatalf("runs = %+v, outcomes %+v; want one leader run on the named copy", runs, reply.Triggers)
		}
	}
	mentions := map[string]func(m *sharedAgentMatrix) string{
		"mention squad":  func(m *sharedAgentMatrix) string { return m.squadMention() + " begin" },
		"mention leader": func(m *sharedAgentMatrix) string { return agentMention("My lead", m.leader) + " begin" },
	}
	for name, content := range mentions {
		for _, scenario := range []matrixScenario{copyReady, twoCopies} {
			t.Run(name+"/"+scenario.name, func(t *testing.T) {
				m := led(t)
				m.assignToSquad(t)
				scenario.apply(t, m, m.source, m.leader)
				before := m.runs(t)
				wantLeaderRun(t, m, before, m.comment(t, content(m), ""))
			})
		}
		t.Run(name+"/by a colleague", func(t *testing.T) {
			m := led(t)
			m.assignToSquad(t)
			req := withURLParam(newRequestAs(testUserID, http.MethodPost, "/api/issues/"+m.issue+"/comments", map[string]any{"content": content(m)}), "id", m.issue)
			reply := m.send(t, testHandler.CreateComment, req)
			if status, reason := reply.outcome(); len(m.runs(t)) != 0 || status != DispatchBlocked || reason != ReasonInvocationNotAllowed {
				t.Fatalf("runs %+v, outcomes %+v; want it refused as not allowed", m.runs(t), reply.Triggers)
			}
		})
		t.Run(name+"/copy on somebody else's computer", func(t *testing.T) {
			m := led(t)
			m.assignToSquad(t)
			dbfx.Exec(t, "UPDATE agent SET runtime_id=$2 WHERE id=$1", m.leader, m.runtime)
			reply := m.comment(t, content(m), "")
			if status, reason := reply.outcome(); len(m.runs(t)) != 0 || status != DispatchBlocked || reason != ReasonRuntimeAccessDenied {
				t.Fatalf("runs %+v, outcomes %+v; want the computer refused", m.runs(t), reply.Triggers)
			}
		})
	}
	// Its waiting run belongs to the named leader, not to somebody's copy of a
	// shared one, so it stays with the issue like any other leader's.
	t.Run("waiting run/reassigned", func(t *testing.T) {
		m := led(t)
		dbfx.Exec(t, "UPDATE issue SET project_id=NULL WHERE id=$1", m.issue)
		deviceOffline.apply(t, m, m.source, m.leader)
		run := m.seedRun(t, m.leader, m.issue, testutil.Cols{"status": "queued", "is_leader_task": true, "squad_id": m.squad})
		m.assignToSquad(t)
		if r := m.assign(t, "member", m.user); r.status != http.StatusOK {
			t.Fatalf("reassign: %d", r.status)
		}
		if got := m.runs(t)[run]; got.status != "queued" {
			t.Fatalf("the waiting run is %s, want it kept", got.status)
		}
	})
	// The shared agent on the roster is another role: a colleague's copy of it
	// does not continue the named leader's thread.
	t.Run("colleague replies after the issue left", func(t *testing.T) {
		m := led(t)
		m.assignToSquad(t)
		root := m.comment(t, agentMention("My lead", m.leader)+" begin", "")
		m.finishRun(t, m.startRun(t))
		dbfx.Exec(t, "UPDATE issue SET assignee_type='member', assignee_id=$2 WHERE id=$1", m.issue, m.user)
		before := m.runs(t)
		req := withURLParam(newRequestAs(testUserID, http.MethodPost, "/api/issues/"+m.issue+"/comments", map[string]any{"content": "And also this", "parent_id": root.ID}), "id", m.issue)
		reply := m.send(t, testHandler.CreateComment, req)
		if runs := m.newRuns(t, before); len(runs) != 0 || len(reply.Triggers) != 0 {
			t.Fatalf("runs = %+v, outcomes %+v; want nothing started", runs, reply.Triggers)
		}
	})
	for _, entry := range []matrixEntry{plainComment, assignSquad, createForSquad} {
		t.Run(entry.name+"/two copies", func(t *testing.T) {
			m := led(t)
			start := entry.prepare(t, m)
			twoCopies.apply(t, m, m.source, m.leader)
			before := m.runs(t)
			wantLeaderRun(t, m, before, start())
		})
	}
}

// A run the platform queued while the computer was off goes away with the
// issue, like one an assignment queued. A check-in somebody set stays.
func TestSharedAgentWaitingWakeFollowsReassignment(t *testing.T) {
	for _, tc := range []struct {
		status string
		moved  bool
	}{{"done", true}, {"done", false}, {"blocked", true}, {"blocked", false}} {
		name := "sub-issue " + tc.status + "/stays with the squad"
		if tc.moved {
			name = "sub-issue " + tc.status + "/reassigned"
		}
		t.Run(name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			escalationTestSetup(t)
			parent, child := m.parentAndChild(t, "squad", m.squad)
			deviceOffline.apply(t, m, m.source, m.leader)
			m.update(t, child, map[string]any{"status": tc.status})
			if runs := m.runs(t); len(runs) != 1 {
				t.Fatalf("runs = %+v, want one waiting for the computer", runs)
			}
			if tc.moved {
				if r := m.update(t, parent, map[string]any{"assignee_type": "member", "assignee_id": m.user}); r.status != http.StatusOK {
					t.Fatalf("reassign: %d", r.status)
				}
			}
			dbfx.Exec(t, "UPDATE agent_runtime SET status='online' WHERE id=$1", m.device)
			if id, _ := m.claim(t); (id == "") != tc.moved {
				t.Fatalf("handed out run %q after the computer came back (reassigned %v)", id, tc.moved)
			}
		})
	}
	t.Run("check-in", func(t *testing.T) {
		m := newSharedAgentMatrix(t)
		start := leaderCheckIn.prepare(t, m)
		dbfx.Exec(t, "UPDATE issue SET project_id=NULL WHERE id=$1", m.issue)
		start()
		if r := m.assign(t, "member", m.user); r.status != http.StatusOK {
			t.Fatalf("reassign: %d", r.status)
		}
		for _, run := range m.runs(t) {
			if run.status != "queued" {
				t.Fatalf("the check-in is %s, want it kept", run.status)
			}
		}
	})
}

// A waiting run of the second person takes the next stage along, although a run
// of the same rule still waits for the first person's computer.
func TestSharedLeaderWaitingRunTakesItsPersonsStage(t *testing.T) {
	m := newSharedAgentMatrix(t)
	deviceOffline.apply(t, m, m.source, m.leader)
	parent := m.createIssue(t, map[string]any{"title": "Parent", "status": "in_progress"}).ID
	setIssueAssigneeDirect(t, parent, "squad", m.squad)
	var children []string
	for stage, title := range []string{"One", "Two", "Three"} {
		status := "backlog"
		if stage == 0 {
			status = "in_progress"
		}
		children = append(children, m.createIssue(t, map[string]any{"title": title, "status": status, "parent_issue_id": parent, "stage": stage + 1}).ID)
	}
	m.update(t, children[0], map[string]any{"status": "done"})
	waiting := dbfx.Task(t, m.personal, testutil.Cols{"issue_id": parent, "runtime_id": m.runtime, "status": "queued", "is_leader_task": true, "squad_id": m.squad,
		"originator_user_id": testUserID, "accountable_user_id": testUserID, "created_at": testutil.Raw("now()+interval '1 second'")})
	m.update(t, children[1], map[string]any{"status": "done"})
	if runs := m.runs(t); len(runs) != 2 {
		t.Fatalf("runs = %+v, want one waiting for each person", runs)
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
		t.Fatal("the second person's run did not take the closed stage along")
	}
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='running', started_at=now() WHERE id=$1", waiting)
	m.tickWakeups(t)
	if runs := m.runs(t); len(runs) != 2 {
		t.Fatalf("runs = %+v, want no second run for the same stage", runs)
	}
}

// The leader that stops a sub-issue itself needs no wake, so one that could not
// have come is neither recorded nor asked about.
func TestSharedLeaderStoppingItsSubIssueIsNotExplained(t *testing.T) {
	for _, scenario := range []matrixScenario{copyReady, twoCopies, copyUnbound, definitionUnshared} {
		t.Run(scenario.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			start := childBlockedByLeader.prepare(t, m)
			scenario.apply(t, m, m.source, m.leader)
			before := m.runs(t)
			start()
			entries := dbfx.Count(t, "SELECT count(*) FROM activity_log a JOIN issue i ON i.id=a.issue_id WHERE i.creator_id=$1 AND a.action='wakeup_triggered'", m.user)
			notices := dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE recipient_id=$1 AND details->>'reason'='squad_definition_setup'", m.user)
			if runs := m.newRuns(t, before); len(runs) != 0 || entries != 0 || notices != 0 {
				t.Fatalf("%d runs, %d timeline entries, %d notices; want none", len(runs), entries, notices)
			}
		})
	}
}

// A reply that only discussed a question stays quiet on replay when the question
// has been deleted since.
func TestSharedAgentDeletedQuestionDiscussionStaysQuiet(t *testing.T) {
	m := newSharedAgentMatrix(t)
	m.assignToSquad(t)
	root := m.othersComment(t, "Please begin")
	asking := m.finishQueuedRuns(t, m.personal)
	question := dbfx.Insert(t, "comment", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": m.issue, "author_type": "agent", "author_id": m.personal, "content": "Which format?", "type": "comment", "source_task_id": asking, "parent_id": root,
		"question": `{"questions":[{"id":"q1","text":"Which format?","options":[{"id":"a","label":"CSV"},{"id":"b","label":"JSON"}]}]}`})
	m.comment(t, "And also this", root)
	run := m.startRun(t)
	if reply := m.comment(t, "Let me check with the team", question); reply.status != http.StatusCreated || len(reply.Triggers) != 0 {
		t.Fatalf("reply = %d %+v, want it accepted without an outcome", reply.status, reply.Triggers)
	}
	dbfx.Exec(t, "UPDATE comment SET content='', question=NULL, deleted_at=now() WHERE id=$1", question)
	before := m.runs(t)
	if reply := m.complete(t, run, "Done"); reply.status != http.StatusOK {
		t.Fatalf("complete: %d", reply.status)
	}
	if runs := m.newRuns(t, before); len(runs) != 0 {
		t.Fatalf("runs = %+v, want none for a reply that asked for nothing", runs)
	}
}

// Answering one's own leader copy directly continues the leader's work, on the
// computer the copy is bound to now.
func TestSharedAgentReplyToOwnLeaderKeepsRole(t *testing.T) {
	answered := func(t *testing.T) (m *sharedAgentMatrix, answer string) {
		// The issue is not the squad's, so only the run says which role it filled.
		m = newSharedAgentMatrix(t)
		root := m.comment(t, m.squadMention()+" please begin", "").ID
		run := m.startRun(t)
		reply := m.commentAsRun(t, m.leader, run, "Which one?", root)
		if answer = reply.ID; answer == "" {
			t.Fatalf("the leader could not answer: %d %q", reply.status, reply.Code)
		}
		m.finishRun(t, run)
		return m, answer
	}
	t.Run("moved to another computer", func(t *testing.T) {
		m, answer := answered(t)
		m.device = dbfx.Runtime(t, "Second computer", testutil.Cols{"owner_id": m.user})
		dbfx.Exec(t, "UPDATE agent SET runtime_id=$2 WHERE id=$1", m.leader, m.device)
		before := m.runs(t)
		reply := m.comment(t, "The first", answer)
		runs := m.newRuns(t, before)
		if len(runs) != 1 || runs[0].agent != m.leader || !runs[0].leader || runs[0].squad != m.squad || runs[0].runtime != m.device {
			t.Fatalf("runs = %+v, outcomes %+v; want the leader to continue on the new computer", runs, reply.Triggers)
		}
		if id, _ := m.claim(t); id != runs[0].id {
			t.Fatal("the new computer did not receive the run")
		}
	})
	t.Run("two copies", func(t *testing.T) {
		m, answer := answered(t)
		twoCopies.apply(t, m, m.source, m.leader)
		before := m.runs(t)
		reply := m.comment(t, "The first", answer)
		if status, reason := reply.outcome(); len(m.newRuns(t, before)) != 0 || status != DispatchBlocked || reason != ReasonAgentRuntimeRequired {
			t.Fatalf("runs = %+v, outcomes %+v; want to be asked for one computer", m.newRuns(t, before), reply.Triggers)
		}
	})
}
