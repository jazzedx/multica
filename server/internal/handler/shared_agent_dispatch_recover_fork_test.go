package handler

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/dispatch"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

// Rows of the shared-agent table for failure recovery, rerun and assignment
// while the computer is off.
func TestSharedAgentDispatchRecover(t *testing.T) {
	asLeader := matrixWant{onLeader: true, leaderRole: true}
	waiting := matrixWant{onLeader: true, leaderRole: true, outcome: DispatchQueued, reason: ReasonRuntimeOffline}
	setup := matrixWant{status: http.StatusConflict, code: "workflow_squad_setup"}
	blocked := func(reason DispatchReasonCode) matrixWant {
		return matrixWant{status: http.StatusOK, outcome: DispatchBlocked, reason: reason}
	}

	runSharedAgentMatrix(t, []matrixRow{
		{assignSquad, deviceOffline, waiting},
		{createForSquad, deviceOffline, waiting},

		{rerunSquad, copyReady, asLeader},
		{rerunSquad, deviceOffline, asLeader},
		{rerunSquad, noCopy, setup},
		{rerunSquad, copyUnbound, setup},
		{rerunSquad, twoCopies, setup},
		{rerunSquad, initiatorGuest, matrixWant{status: http.StatusForbidden, code: string(ReasonInvocationNotAllowed)}},
		{rerunSquadFromRun, copyReady, asLeader},
		{rerunSquadFromRunForSomebodyElse, copyReady, matrixWant{status: http.StatusForbidden, code: string(ReasonInvocationNotAllowed)}},

		{directRecovery, copyReady, asLeader},
		{directRecovery, deviceOffline, asLeader},
		{directRecovery, noCopy, matrixWant{}},
		{directRecovery, copyUnbound, matrixWant{}},
		{directRecovery, twoCopies, matrixWant{}},
		{directRecovery, grantRevoked, matrixWant{}},
		// The author's own access to the project is beside the point. It used to
		// decide between a run on the wrong agent and no run at all.
		{directRecoveryHiddenFromAuthor, copyReady, asLeader},

		{promoteParked, copyReady, asLeader},
		{promoteParked, deviceOffline, waiting},
		{promoteParked, noCopy, blocked(dispatch.ReasonSharedAgentSetupRequired)},
		{promoteParked, copyUnbound, blocked(dispatch.ReasonSharedAgentSetupRequired)},
		{promoteParked, twoCopies, blocked(dispatch.ReasonSharedAgentSetupRequired)},
		{promoteParked, grantRevoked, blocked(ReasonSharedAgentUnavailable)},
		{promoteParked, definitionArchived, blocked(ReasonSharedAgentUnavailable)},
		{promoteFromParentRun, copyArchived, blocked(dispatch.ReasonSharedAgentSetupRequired)},
		{promoteFromParentRun, twoCopies, blocked(dispatch.ReasonSharedAgentSetupRequired)},
		{promoteFromParentRun, copyUnbound, blocked(dispatch.ReasonSharedAgentSetupRequired)},
	})
}

var (
	promoteParked = matrixEntry{"member starts a parked issue of squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		dbfx.Exec(t, "UPDATE issue SET project_id=NULL, status='backlog' WHERE id=$1", m.issue)
		return func() dispatchReply { return m.update(t, m.issue, map[string]any{"status": "todo"}) }
	}}
	rerunSquadFromRun = matrixEntry{"agent run reruns the issue assigned to squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		run := m.seedRun(t, m.worker, m.issue)
		return func() dispatchReply { return m.rerunAsRun(t, m.worker, run) }
	}}
	rerunSquadFromRunForSomebodyElse = matrixEntry{"agent run reruns another member's issue assigned to squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		dbfx.Exec(t, "UPDATE issue SET creator_id=$2 WHERE id=$1", m.issue, testUserID)
		run := m.seedRun(t, m.worker, m.issue)
		return func() dispatchReply { return m.rerunAsRun(t, m.worker, run) }
	}}
	directRecovery = matrixEntry{"delegated recovery in a direct hand-off squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		// Let the author see the private project, so that a run on the wrong
		// agent is queued rather than held back by project access.
		dbfx.Exec(t, "INSERT INTO project_member (workspace_id, project_id, user_id, added_by) SELECT i.workspace_id, i.project_id, a.owner_id, a.owner_id FROM issue i, agent a WHERE i.id=$1 AND a.id=$2", m.issue, m.source)
		run := m.failingDirectHandoff(t)
		return func() dispatchReply { return m.fail(t, run, "agent_error.unknown") }
	}}
	directRecoveryHiddenFromAuthor = matrixEntry{"delegated recovery in a direct hand-off squad, project hidden from the author", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		run := m.failingDirectHandoff(t)
		return func() dispatchReply { return m.fail(t, run, "agent_error.unknown") }
	}}
)

func (m *sharedAgentMatrix) rerunAsRun(t *testing.T, agent, run string) dispatchReply {
	t.Helper()
	req := newRequestAs(m.user, http.MethodPost, "/api/issues/"+m.issue+"/rerun", map[string]any{})
	return m.send(t, testHandler.RerunIssue, withURLParam(asAgentRun(req, agent, run), "id", m.issue))
}

// failingDirectHandoff puts the squad in direct hand-off mode and lets the
// first shared worker hand the issue on to a second one. It returns the second
// worker's run, which has no retries left.
func (m *sharedAgentMatrix) failingDirectHandoff(t *testing.T) string {
	t.Helper()
	dbfx.Exec(t, "UPDATE squad SET handoff_mode='direct' WHERE id=$1", m.squad)
	apiSource, others := m.addWorker(t, "API")
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": apiSource, "target_type": "member", "target_id": m.user})
	api := dbfx.Agent(t, "Initiator api", m.device, testutil.Cols{"owner_id": m.user, "definition_source_id": apiSource})
	m.agents = append(m.agents, apiSource, others, api)
	dbfx.Cleanup(t, "DELETE FROM agent_task_queue WHERE agent_id = ANY($1::uuid[])", m.agents)
	first, delegation := m.delegateToWorker(t)
	m.commentAsRun(t, m.worker, first, agentMention("API", apiSource)+" your turn", delegation)
	m.finishRun(t, first)
	run := m.startRun(t)
	dbfx.Exec(t, "UPDATE agent_task_queue SET max_attempts=attempt WHERE id=$1", run)
	return run
}

func (m *sharedAgentMatrix) recoveryPending(t *testing.T) bool {
	t.Helper()
	pending, err := testHandler.Queries.ListPendingDelegatedFailureRecoveries(t.Context(), 1000)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range pending {
		if uuidToString(c.IssueID) == m.issue {
			return true
		}
	}
	return false
}

var copyArchived = matrixScenario{"copy archived", func(t *testing.T, _ *sharedAgentMatrix, _, personal string) {
	dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", personal)
}}

// A signal whose person has lost the leader copy is ended by the first sweep,
// so that it takes no place in the later ones.
func TestSharedAgentRecoveryWithoutLeaderIsSettled(t *testing.T) {
	for _, tc := range []struct {
		scenario matrixScenario
		stop     string
	}{
		{copyArchived, "leader_setup_required"},
		{twoCopies, "leader_setup_required"},
		{grantRevoked, "leader_unavailable"},
	} {
		t.Run(tc.scenario.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			run := m.failingDirectHandoff(t)
			dbfx.Exec(t, "UPDATE issue SET status='backlog' WHERE id=$1", m.issue)
			m.fail(t, run, "agent_error.unknown")
			before := m.runs(t)
			tc.scenario.apply(t, m, m.source, m.leader)

			sweep := func() service.DelegatedFailureRecoverySweepResult {
				t.Helper()
				result, err := testHandler.TaskService.RecoverPendingDelegatedFailures(t.Context(), 1000)
				if err != nil {
					t.Fatal(err)
				}
				return result
			}
			sweep()
			dbfx.Exec(t, "UPDATE issue SET status='todo' WHERE id=$1", m.issue)
			if !m.recoveryPending(t) {
				t.Fatal("the signal is gone, although a parked issue only pauses it")
			}
			for i, want := range []int{1, 0, 0} {
				if got := sweep(); got.Exhausted != want {
					t.Fatalf("sweep %d = %+v, want Exhausted=%d", i+1, got, want)
				}
				if m.recoveryPending(t) {
					t.Fatalf("the signal is still listed after sweep %d", i+1)
				}
			}
			if len(m.runs(t)) != len(before) {
				t.Fatal("a run was started")
			}
			var stops int
			dbfx.QueryRow(t, "SELECT count(*) FROM comment WHERE issue_id=$1 AND type='system' AND source_task_id=$2", m.issue, run).Scan(&stops)
			var notices int
			dbfx.QueryRow(t, "SELECT count(*) FROM inbox_item WHERE recipient_id=$1 AND details->>'stop_reason'=$2", m.user, tc.stop).Scan(&notices)
			if stops == 0 || notices != 1 {
				t.Fatalf("stop comments = %d, inbox notices with %s = %d; want the person told once", stops, tc.stop, notices)
			}
		})
	}
}

// A recovery that could not be dispatched at once is found again by the
// sweeper, whatever became of the worker copy that handed the work over and
// whether or not the author's own agent has a computer.
func TestSharedAgentDirectRecoverySweep(t *testing.T) {
	for _, tc := range []struct {
		name, change string
	}{
		{"worker copy archived", "UPDATE agent SET archived_at=now() WHERE id=$1"},
		{"worker copy unbound", "UPDATE agent SET runtime_id=NULL WHERE id=$1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			run := m.failingDirectHandoff(t)
			dbfx.Exec(t, "UPDATE issue SET status='backlog' WHERE id=$1", m.issue)
			before := m.runs(t)
			m.fail(t, run, "agent_error.unknown")
			if len(m.runs(t)) != len(before) {
				t.Fatal("a run was started on a parked issue")
			}
			var details []byte
			dbfx.QueryRow(t, "SELECT details FROM activity_log WHERE issue_id=$1 AND action=$2 AND details->>'reason'='run_failed'", m.issue, service.SquadHandoffAction).Scan(&details)
			var handoff map[string]string
			if json.Unmarshal(details, &handoff) != nil || handoff["to_id"] != m.leader {
				t.Fatalf("failure handoff = %s, want to_id %s", details, m.leader)
			}

			dbfx.Exec(t, tc.change, m.worker)
			dbfx.Exec(t, "UPDATE agent SET runtime_id=NULL WHERE id=$1", m.source)
			dbfx.Exec(t, "UPDATE issue SET status='todo' WHERE id=$1", m.issue)
			if !m.recoveryPending(t) {
				t.Fatal("the sweeper does not see the recovery signal")
			}
			if _, err := testHandler.TaskService.RecoverPendingDelegatedFailures(t.Context(), 1000); err != nil {
				t.Fatal(err)
			}
			var queued []matrixRun
			for id, r := range m.runs(t) {
				if _, old := before[id]; !old {
					queued = append(queued, r)
				}
			}
			if len(queued) != 1 || queued[0].agent != m.leader || !queued[0].leader || queued[0].originator != m.user {
				t.Fatalf("recovery runs = %+v, want one leader run on %s", queued, m.leader)
			}
			if m.recoveryPending(t) {
				t.Fatal("the signal is still listed while the copy's recovery run is queued")
			}
		})
	}
}

// A run waiting for an offline computer goes away with the issue.
func TestSharedAgentWaitingRunFollowsReassignment(t *testing.T) {
	other, _ := addWorkflowTestMember(t, "takes over")
	for _, tc := range []struct {
		name string
		body func(m *sharedAgentMatrix) map[string]any
		kept bool
	}{
		{"to a member", func(*sharedAgentMatrix) map[string]any {
			return map[string]any{"assignee_type": "member", "assignee_id": other}
		}, false},
		{"to nobody", func(*sharedAgentMatrix) map[string]any {
			return map[string]any{"assignee_type": nil, "assignee_id": nil}
		}, false},
		{"another status", func(*sharedAgentMatrix) map[string]any { return map[string]any{"status": "blocked"} }, true},
		{"to the same squad", func(m *sharedAgentMatrix) map[string]any {
			return map[string]any{"assignee_type": "squad", "assignee_id": m.squad}
		}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			dbfx.Exec(t, "UPDATE issue SET project_id=NULL WHERE id=$1", m.issue)
			deviceOffline.apply(t, m, m.source, m.leader)
			if r := m.assign(t, "squad", m.squad); r.status != http.StatusOK || r.Outcome == nil || r.Outcome.Reason != ReasonRuntimeOffline {
				t.Fatalf("assign squad: %d %+v", r.status, r.Outcome)
			}
			if r := m.update(t, m.issue, tc.body(m)); r.status != http.StatusOK {
				t.Fatalf("second write: %d", r.status)
			}
			dbfx.Exec(t, "UPDATE agent_runtime SET status='online' WHERE id=$1", m.device)
			if id, _ := m.claim(t); (id != "") != tc.kept {
				t.Fatalf("handed out run %q after the computer came back, want kept=%v", id, tc.kept)
			}
			for _, run := range m.runs(t) {
				if !tc.kept && run.status != "cancelled" {
					t.Fatalf("run is %s, want cancelled", run.status)
				}
			}
		})
	}
}

// Only what the squad's shared leader has not started is withdrawn: a run a
// daemon holds, an answer to a comment and an ordinary squad's leader stay.
func TestSharedAgentReassignmentKeepsOtherRuns(t *testing.T) {
	m := newSharedAgentMatrix(t)
	m.assignToSquad(t)
	dbfx.Exec(t, "UPDATE issue SET project_id=NULL WHERE id=$1", m.issue)
	leaderRun := testutil.Cols{"is_leader_task": true, "squad_id": m.squad}
	with := func(over testutil.Cols) testutil.Cols {
		cols := testutil.Cols{}
		for _, c := range []testutil.Cols{leaderRun, over} {
			for k, v := range c {
				cols[k] = v
			}
		}
		return cols
	}
	comment := dbfx.Comment(t, m.issue, "please look")
	running := m.seedRun(t, m.leader, m.issue, leaderRun)
	answer := m.seedRun(t, m.leader, m.issue, with(testutil.Cols{"status": "queued", "trigger_comment_id": comment, "comment_thread_id": comment}))
	worker := m.seedRun(t, m.worker, m.issue, testutil.Cols{"status": "queued", "squad_id": m.squad})
	original := m.seedRun(t, m.source, m.issue, with(testutil.Cols{"status": "queued"}))
	retry := m.seedRun(t, m.leader, m.issue, with(testutil.Cols{"status": "deferred"}))

	if r := m.assign(t, "member", m.user); r.status != http.StatusOK {
		t.Fatalf("reassign: %d", r.status)
	}
	wantRunStatus(t, "running leader run", running, "running")
	wantRunStatus(t, "leader run answering a comment", answer, "queued")
	wantRunStatus(t, "worker run", worker, "queued")
	wantRunStatus(t, "run of the original leader", original, "queued")
	wantRunStatus(t, "waiting retry of the leader copy", retry, "cancelled")
}

// Archiving a squad hands each issue to the copy of the person it is for, and
// leaves it unassigned when that person has none.
func TestSharedAgentSquadArchiveHandsIssuesToCopies(t *testing.T) {
	m := newSharedAgentMatrix(t)
	var author string
	dbfx.QueryRow(t, "SELECT owner_id::text FROM agent WHERE id=$1", m.source).Scan(&author)
	without, _ := addWorkflowTestMember(t, "without-copy")
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": m.source, "target_type": "member", "target_id": without})
	outsider, _ := addWorkflowTestMember(t, "no-grant")

	issue := func(creator string, over ...testutil.Cols) string {
		cols := testutil.Cols{"creator_id": creator, "assignee_type": "squad", "assignee_id": m.squad}
		for _, o := range over {
			for k, v := range o {
				cols[k] = v
			}
		}
		return dbfx.Issue(t, "Squad work", cols)
	}
	var project string
	dbfx.QueryRow(t, "SELECT project_id::text FROM issue WHERE id=$1", m.issue).Scan(&project)
	taken := issue(without)
	m.seedRun(t, m.leader, taken, testutil.Cols{"status": "completed", "is_leader_task": true, "squad_id": m.squad})

	cases := []struct {
		name, issue, agent string
	}{
		{"member with a copy", issue(m.user), m.leader},
		{"closed issue", issue(m.user, testutil.Cols{"status": "done"}), m.leader},
		{"requester with a copy", issue(without, testutil.Cols{"requester_user_id": m.user}), m.leader},
		{"latest leader run was for a member with a copy", taken, m.leader},
		{"workspace owner with a copy", issue(testUserID), m.personal},
		{"author", issue(author), m.source},
		{"member without a copy", issue(without), ""},
		{"member without access", issue(outsider), ""},
		{"private project the author cannot see", issue(author, testutil.Cols{"project_id": project}), ""},
	}
	var revision int
	dbfx.QueryRow(t, "SELECT revision FROM issue WHERE id=$1", cases[0].issue).Scan(&revision)
	req := squadScopeReq(testUserID, http.MethodDelete, "/api/squads/"+m.squad, nil, map[string]string{"id": m.squad})
	testutil.Call(t, testHandler.DeleteSquad, req).Want(http.StatusNoContent)

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var kind, id string
			dbfx.QueryRow(t, "SELECT COALESCE(assignee_type,''), COALESCE(assignee_id::text,'') FROM issue WHERE id=$1", tc.issue).Scan(&kind, &id)
			wantKind := "agent"
			if tc.agent == "" {
				wantKind = ""
			}
			if kind != wantKind || id != tc.agent {
				t.Fatalf("assignee = %q %q, want %q %q", kind, id, wantKind, tc.agent)
			}
		})
	}
	var after int
	dbfx.QueryRow(t, "SELECT revision FROM issue WHERE id=$1", cases[0].issue).Scan(&after)
	if after != revision+1 {
		t.Fatalf("revision went from %d to %d, want one step", revision, after)
	}
}

// Naming a shared-leader squad needs no copy as long as nothing is to run.
func TestSharedAgentParkedAssignmentNeedsNoCopy(t *testing.T) {
	create := func(m *sharedAgentMatrix, body map[string]any) func(*testing.T) dispatchReply {
		body["title"], body["assignee_type"], body["assignee_id"] = "For the squad", "squad", m.squad
		return func(t *testing.T) dispatchReply { return m.createIssue(t, body) }
	}
	assign := func(m *sharedAgentMatrix, body map[string]any) func(*testing.T) dispatchReply {
		body["assignee_type"], body["assignee_id"] = "squad", m.squad
		return func(t *testing.T) dispatchReply { return m.update(t, m.issue, body) }
	}
	for _, tc := range []struct {
		name   string
		write  func(m *sharedAgentMatrix) func(*testing.T) dispatchReply
		stored string // the issue's status beforehand, for an assignment
		status int
		reason DispatchReasonCode
	}{
		{"assign without starting", func(m *sharedAgentMatrix) func(*testing.T) dispatchReply {
			return assign(m, map[string]any{"suppress_run": true})
		}, "todo", http.StatusOK, ReasonRunSuppressed},
		{"assign a parked issue", func(m *sharedAgentMatrix) func(*testing.T) dispatchReply { return assign(m, map[string]any{}) }, "backlog", http.StatusOK, ReasonDeferred},
		{"assign and park", func(m *sharedAgentMatrix) func(*testing.T) dispatchReply {
			return assign(m, map[string]any{"status": "backlog"})
		}, "todo", http.StatusOK, ReasonDeferred},
		{"assign a finished issue", func(m *sharedAgentMatrix) func(*testing.T) dispatchReply { return assign(m, map[string]any{}) }, "done", http.StatusOK, ""},
		{"create without starting", func(m *sharedAgentMatrix) func(*testing.T) dispatchReply {
			return create(m, map[string]any{"suppress_run": true})
		}, "", http.StatusCreated, ReasonRunSuppressed},
		{"create parked", func(m *sharedAgentMatrix) func(*testing.T) dispatchReply {
			return create(m, map[string]any{"status": "backlog"})
		}, "", http.StatusCreated, ReasonDeferred},

		{"assign and start", func(m *sharedAgentMatrix) func(*testing.T) dispatchReply { return assign(m, map[string]any{}) }, "todo", http.StatusConflict, ""},
		{"assign and promote", func(m *sharedAgentMatrix) func(*testing.T) dispatchReply {
			return assign(m, map[string]any{"status": "todo"})
		}, "backlog", http.StatusConflict, ""},
		{"create and start", func(m *sharedAgentMatrix) func(*testing.T) dispatchReply { return create(m, map[string]any{}) }, "", http.StatusConflict, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, scenario := range []matrixScenario{noCopy, grantRevoked} {
				t.Run(scenario.name, func(t *testing.T) {
					m := newSharedAgentMatrix(t)
					if tc.stored != "" {
						dbfx.Exec(t, "UPDATE issue SET status=$2 WHERE id=$1", m.issue, tc.stored)
					}
					scenario.apply(t, m, m.source, m.leader)
					reply := tc.write(m)(t)
					want := tc.status
					if scenario.name == grantRevoked.name {
						want = http.StatusForbidden
					}
					if reply.status != want {
						t.Fatalf("response = %d (%q), want %d", reply.status, reply.Code, want)
					}
					if len(m.runs(t)) != 0 {
						t.Fatal("a run was started")
					}
					if want >= 300 || tc.reason == "" {
						return
					}
					if reply.Outcome == nil || reply.Outcome.Status != DispatchDeferred || reply.Outcome.Reason != tc.reason {
						t.Fatalf("outcome = %+v, want deferred/%s", reply.Outcome, tc.reason)
					}
				})
			}
		})
	}
}

func TestSharedAgentParkedBatchAssignmentNeedsNoCopy(t *testing.T) {
	m := newSharedAgentMatrix(t)
	noCopy.apply(t, m, m.source, m.leader)
	for _, suppress := range []bool{false, true} {
		req := newRequestAs(m.user, http.MethodPost, "/api/issues/batch-update", map[string]any{
			"issue_ids": []string{m.issue},
			"updates":   map[string]any{"assignee_type": "squad", "assignee_id": m.squad, "suppress_run": suppress},
		})
		var resp struct {
			Updated int `json:"updated"`
		}
		testutil.Call(t, testHandler.BatchUpdateIssues, req).Want(http.StatusOK).JSON(&resp)
		if (resp.Updated == 1) != suppress {
			t.Fatalf("suppress_run=%v updated %d issues", suppress, resp.Updated)
		}
	}
	if runs := m.runs(t); len(runs) != 0 {
		t.Fatalf("runs were started: %+v", runs)
	}
}

// systemNotices returns the platform's comments on the issue.
func (m *sharedAgentMatrix) systemNotices(t *testing.T, issue string) []string {
	t.Helper()
	rows, err := testPool.Query(t.Context(), "SELECT content FROM comment WHERE issue_id=$1 AND author_type='system' AND type='system' ORDER BY created_at", issue)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var content string
		if err := rows.Scan(&content); err != nil {
			t.Fatal(err)
		}
		out = append(out, content)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// What the issue says when nobody could be started fits the reason, for one
// issue and for a batch.
func TestSharedAgentPromotionNotice(t *testing.T) {
	for _, tc := range []struct {
		scenario matrixScenario
		reason   DispatchReasonCode
		notice   string
	}{
		{noCopy, dispatch.ReasonSharedAgentSetupRequired, sharedLeaderSetupNotice},
		{grantRevoked, ReasonSharedAgentUnavailable, sharedLeaderUnavailableNotice},
	} {
		t.Run(tc.scenario.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			start := promoteParked.prepare(t, m)
			tc.scenario.apply(t, m, m.source, m.leader)
			start()
			if got := m.systemNotices(t, m.issue); len(got) != 1 || got[0] != tc.notice {
				t.Fatalf("notices = %q, want %q", got, tc.notice)
			}
		})
		t.Run(tc.scenario.name+"/batch", func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			promoteParked.prepare(t, m)
			tc.scenario.apply(t, m, m.source, m.leader)
			var resp struct {
				Results []batchIssueResult `json:"results"`
			}
			testutil.Call(t, testHandler.BatchUpdateIssues, newRequestAs(m.user, http.MethodPost, "/api/issues/batch-update", map[string]any{
				"issue_ids": []string{m.issue}, "updates": map[string]any{"status": "todo"},
			})).Want(http.StatusOK).JSON(&resp)
			if len(resp.Results) != 1 || resp.Results[0].RunOutcome == nil || resp.Results[0].RunOutcome.Status != DispatchBlocked || resp.Results[0].RunOutcome.ReasonCode != tc.reason {
				t.Fatalf("results = %+v, want blocked/%s", resp.Results, tc.reason)
			}
			if got := m.systemNotices(t, m.issue); len(got) != 1 || got[0] != tc.notice {
				t.Fatalf("notices = %q, want %q", got, tc.notice)
			}
		})
	}
}

// Starting nothing on purpose leaves no notice, copy or not.
func TestSharedAgentPromotionWithoutStarting(t *testing.T) {
	m := newSharedAgentMatrix(t)
	promoteParked.prepare(t, m)
	noCopy.apply(t, m, m.source, m.leader)
	reply := m.update(t, m.issue, map[string]any{"status": "todo", "suppress_run": true})
	if reply.Outcome == nil || reply.Outcome.Status != DispatchDeferred || reply.Outcome.Reason != ReasonRunSuppressed {
		t.Fatalf("outcome = %+v, want deferred/%s", reply.Outcome, ReasonRunSuppressed)
	}
	if got := m.systemNotices(t, m.issue); len(got) != 0 {
		t.Fatalf("notices = %q, want none", got)
	}
}

// The person behind a leader run does not see its response, so they get the
// setup notice in their inbox.
func TestSharedAgentPromotionFromRunNotifiesPerson(t *testing.T) {
	m := newSharedAgentMatrix(t)
	start := promoteFromParentRun.prepare(t, m)
	copyUnbound.apply(t, m, m.source, m.leader)
	start()
	var definition string
	dbfx.QueryRow(t, "SELECT COALESCE(min(details->>'definition_id'),'') FROM inbox_item WHERE recipient_id=$1 AND details->>'reason'='squad_definition_setup'", m.user).Scan(&definition)
	if definition != m.source {
		t.Fatalf("setup notice names %q, want the shared agent %s", definition, m.source)
	}
}
