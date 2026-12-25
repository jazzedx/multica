package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

var (
	followUpLeaderMention = followUpEntry("leader mention", false, func(m *sharedAgentMatrix) string { return agentMention("Lead", m.source) + " begin" })
	followUpWorkerMention = followUpEntry("worker mention", true, func(m *sharedAgentMatrix) string { return agentMention("Web", m.workerSource) + " build it" })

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

	commentOnOwnCopy = matrixEntry{"plain comment on own copy's issue", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		setIssueAssigneeDirect(t, m.issue, "agent", m.leader)
		return func() dispatchReply { return m.comment(t, "Please begin", "") }
	}}
	followUpOnOwnCopy = matrixEntry{"follow-up in own thread on own copy's issue", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		setIssueAssigneeDirect(t, m.issue, "agent", m.leader)
		root := m.comment(t, "Please begin", "")
		m.finishRun(t, m.startRun(t))
		return func() dispatchReply { return m.comment(t, "And also this", root.ID) }
	}}
	replyToOwnCopy = matrixEntry{"reply to own copy's comment", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		setIssueAssigneeDirect(t, m.issue, "agent", m.leader)
		m.comment(t, "Please begin", "")
		run := m.startRun(t)
		answer := m.commentAsRun(t, m.leader, run, "Which one?", "")
		m.finishRun(t, run)
		return func() dispatchReply { return m.comment(t, "The first", answer.ID) }
	}}

	// The workspace owner opened the thread and holds their own copies.
	followUpInOthersThread = matrixEntry{"follow-up in somebody else's thread", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		root := m.othersComment(t, "Please begin")
		m.finishQueuedRuns(t, m.personal)
		return func() dispatchReply { return m.comment(t, "And also this", root) }
	}}
	followUpInOthersWorkerThread = matrixEntry{"follow-up in somebody else's worker thread", true, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		root := m.othersComment(t, agentMention("Web", m.workerSource)+" build it")
		m.finishQueuedRuns(t, m.agents[4])
		return func() dispatchReply { return m.comment(t, "And also this", root) }
	}}
	replyToOthersLeader = matrixEntry{"reply to somebody else's leader copy", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		m.othersComment(t, "Please begin")
		run := m.finishQueuedRuns(t, m.personal)
		answer := dbfx.Insert(t, "comment", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": m.issue, "author_type": "agent", "author_id": m.personal, "content": "Which one?", "type": "comment", "source_task_id": run})
		return func() dispatchReply { return m.comment(t, "The first", answer) }
	}}
	replyToOthersWorker = matrixEntry{"reply to somebody else's worker copy", true, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		m.othersComment(t, agentMention("Web", m.workerSource)+" build it")
		run := m.finishQueuedRuns(t, m.agents[4])
		answer := dbfx.Insert(t, "comment", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": m.issue, "author_type": "agent", "author_id": m.agents[4], "content": "Which one?", "type": "comment", "source_task_id": run})
		return func() dispatchReply { return m.comment(t, "The first", answer) }
	}}
)

func (m *sharedAgentMatrix) othersComment(t *testing.T, content string) string {
	t.Helper()
	req := withURLParam(newRequestAs(testUserID, http.MethodPost, "/api/issues/"+m.issue+"/comments", map[string]any{"content": content}), "id", m.issue)
	return m.send(t, testHandler.CreateComment, req).ID
}

// finishQueuedRuns completes the one run queued on somebody else's copy.
func (m *sharedAgentMatrix) finishQueuedRuns(t *testing.T, agent string) string {
	t.Helper()
	found := ""
	for id, run := range m.runs(t) {
		if run.agent != agent || found != "" {
			t.Fatalf("unexpected run on %s", m.name(run.agent))
		}
		found = id
	}
	if found == "" {
		t.Fatal("no run was queued for the thread's author")
	}
	m.finishRun(t, found)
	return found
}

func TestSharedAgentCommentDispatch(t *testing.T) {
	asLeader := matrixWant{onLeader: true, leaderRole: true}
	onLeader := matrixWant{onLeader: true}
	onWorker := matrixWant{onWorker: true}
	blocked := func(reason DispatchReasonCode) matrixWant {
		return matrixWant{status: http.StatusCreated, outcome: DispatchBlocked, reason: reason}
	}
	setup := blocked(ReasonAgentRuntimeRequired)
	unavailable := blocked(ReasonSharedAgentUnavailable)

	runSharedAgentMatrix(t, []matrixRow{
		{followUpPlain, copyReady, asLeader},
		{followUpPlain, deviceOffline, asLeader},
		{followUpPlain, copyUnbound, setup},
		{followUpPlain, twoCopies, setup},
		{followUpPlain, definitionUnshared, unavailable},
		{followUpPlain, grantRevoked, unavailable},
		{followUpLeaderMention, copyReady, asLeader},
		{followUpLeaderMention, deviceOffline, asLeader},
		{followUpLeaderMention, noCopy, setup},
		{followUpLeaderMention, grantRevoked, unavailable},
		{followUpLeaderMention, definitionArchived, unavailable},
		{followUpWorkerMention, copyReady, onWorker},
		{followUpWorkerMention, deviceOffline, onWorker},
		{followUpWorkerMention, noCopy, setup},
		{followUpWorkerMention, grantRevoked, unavailable},
		{followUpWorkerMention, definitionUnshared, unavailable},
		{followUpWorkerMention, definitionArchived, unavailable},
		{followUpSquadMention, noCopy, setup},
		{followUpSquadMention, grantRevoked, unavailable},
		{followUpSquadMention, definitionUnshared, unavailable},
		{followUpLeaderMention, definitionUnshared, unavailable},
		{plainComment, definitionUnshared, unavailable},
		{mentionSquad, definitionUnshared, unavailable},
		{mentionLeader, definitionUnshared, unavailable},
		{followUpInOthersThread, copyReady, asLeader},
		{followUpInOthersThread, noCopy, setup},
		{followUpInOthersWorkerThread, copyReady, onWorker},
		{followUpInOthersWorkerThread, grantRevoked, unavailable},
		{replyToOthersLeader, copyReady, asLeader},
		{replyToOthersLeader, noCopy, setup},
		{replyToOthersLeader, copyUnbound, setup},
		{replyToOthersLeader, twoCopies, setup},
		{replyToOthersWorker, copyReady, onWorker},
		{replyToOthersWorker, noCopy, setup},
		{replyToOthersLeader, grantRevoked, unavailable},
		{replyToOthersLeader, definitionUnshared, unavailable},

		{assignSquadFromRunElsewhere, copyReady, asLeader},
		{assignSquadFromRunElsewhere, noCopy, matrixWant{status: http.StatusConflict}},
		{assignSquadFromRunElsewhere, grantRevoked, matrixWant{status: http.StatusForbidden}},
		{promoteFromParentRun, copyReady, asLeader},
		// Deleting the copy deletes the calling run, so the caller stands for
		// nobody. A run whose copy is archived, unbound or doubled is asked for
		// the setup: see TestSharedAgentDispatchRecover.
		{promoteFromParentRun, noCopy, matrixWant{outcome: DispatchBlocked, reason: ReasonInvocationNotAllowed}},

		{mentionSharedWorker, twoCopies, setup},
		{mentionSquad, noCopy, setup},
		{mentionSquad, copyUnbound, setup},
		{mentionSquad, twoCopies, setup},
		{mentionSquad, grantRevoked, blocked(ReasonInvocationNotAllowed)},
		{mentionLeader, noCopy, setup},
		{mentionLeader, copyUnbound, setup},
		{mentionLeader, twoCopies, setup},
		{workerReports, copyUnbound, setup},
		{plainComment, noCopy, setup},
		{plainComment, copyUnbound, setup},
		{plainComment, twoCopies, setup},
		{plainComment, grantRevoked, unavailable},
		{plainComment, definitionArchived, unavailable},

		{commentOnOwnCopy, copyReady, onLeader},
		{commentOnOwnCopy, grantRevoked, unavailable},
		{commentOnOwnCopy, definitionUnshared, unavailable},
		{commentOnOwnCopy, definitionArchived, unavailable},
		{followUpOnOwnCopy, copyReady, onLeader},
		{followUpOnOwnCopy, definitionUnshared, unavailable},
		{replyToOwnCopy, copyReady, onLeader},
		{replyToOwnCopy, definitionUnshared, unavailable},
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

// Only a mention sends the setup notice; an ordinary comment would repeat it.
func TestSharedAgentLeaderSetupNotice(t *testing.T) {
	for _, tc := range []struct {
		entry matrixEntry
		want  int
	}{{mentionSquad, 1}, {mentionLeader, 1}, {plainComment, 0}} {
		t.Run(tc.entry.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			start := tc.entry.prepare(t, m)
			noCopy.apply(t, m, m.source, m.leader)
			start()
			var got int
			dbfx.QueryRow(t, "SELECT count(*) FROM inbox_item WHERE issue_id=$1 AND recipient_id=$2 AND details->>'reason'='squad_definition_setup' AND details->>'definition_id'=$3", m.issue, m.user, m.source).Scan(&got)
			if got != tc.want {
				t.Fatalf("%d setup notices, want %d", got, tc.want)
			}
		})
	}
}

// Somebody else's copy is private: a comment on its issue explains nothing.
func TestSharedAgentRefusedCopyIsNotDisclosed(t *testing.T) {
	m := newSharedAgentMatrix(t)
	setIssueAssigneeDirect(t, m.issue, "agent", m.personal)
	definitionUnshared.apply(t, m, m.source, m.leader)
	if reply := m.comment(t, "Please begin", ""); reply.status != http.StatusCreated || len(reply.Triggers) != 0 {
		t.Fatalf("reply = %d %+v, want no outcome", reply.status, reply.Triggers)
	}
}

// A member who never set up a copy is told nothing about a shared agent they
// cannot use.
func TestSharedAgentRefusalSilentWithoutCopy(t *testing.T) {
	for _, entry := range []matrixEntry{plainComment, followUpLeaderMention, followUpWorkerMention, replyToOthersLeader} {
		t.Run(entry.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			start := entry.prepare(t, m)
			for source, personal := range map[string]string{m.source: m.leader, m.workerSource: m.worker} {
				noCopy.apply(t, m, source, personal)
				grantRevoked.apply(t, m, source, personal)
			}
			if reply := start(); reply.status != http.StatusCreated || len(reply.Triggers) != 0 {
				t.Fatalf("reply = %d %+v, want no outcome", reply.status, reply.Triggers)
			}
		})
	}
}

// The composer names the reason before the comment is sent.
func TestSharedAgentCommentPreviewExplainsRefusal(t *testing.T) {
	m := newSharedAgentMatrix(t)
	setIssueAssigneeDirect(t, m.issue, "agent", m.leader)
	definitionUnshared.apply(t, m, m.source, m.leader)
	var preview CommentTriggerPreviewResponse
	testutil.Call(t, testHandler.PreviewCommentTriggers, m.request(http.MethodPost, m.issue, map[string]any{"content": "Please begin"})).Want(http.StatusOK).JSON(&preview)
	if len(preview.Agents) != 0 || len(preview.Blocked) != 1 || preview.Blocked[0].TargetID != m.leader || preview.Blocked[0].ReasonCode != ReasonSharedAgentUnavailable {
		t.Fatalf("preview = %+v, want the member's copy blocked", preview)
	}
}

// In a guest squad the mention of the leader is refused, but the worker's reply
// reaches that leader anyway, and the outcome says so.
func TestSharedAgentGuestSquadReportNamesStartedLeader(t *testing.T) {
	for _, target := range []string{"agent", "squad"} {
		t.Run(target, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			root := m.comment(t, m.squadMention()+" begin", "").ID
			lead := m.startRun(t)
			delegation := m.commentAsRun(t, m.leader, lead, "Please build it", root).ID
			m.finishRun(t, lead)
			run := m.seedRun(t, m.worker, m.issue, testutil.Cols{"trigger_comment_id": delegation})
			before := m.runs(t)
			mention := agentMention("Lead", m.source)
			if target == "squad" {
				mention = m.squadMention()
			}
			reply := m.commentAsRun(t, m.worker, run, mention+" done", delegation)
			started := 0
			for id, r := range m.runs(t) {
				if _, old := before[id]; !old && r.agent == m.leader && r.leader {
					started++
				}
			}
			if started != 1 || len(reply.Triggers) != 1 || reply.Triggers[0].Status != DispatchQueued || reply.Triggers[0].ReasonCode != ReasonQueued {
				t.Fatalf("%d leader runs, outcomes %+v; want one run reported as queued", started, reply.Triggers)
			}
		})
	}
}

// A reply that only talks about somebody else's open question starts nothing,
// neither when it is written nor when the replier's own run ends and the
// comments that run did not see are replayed.
func TestSharedAgentQuestionDiscussionStaysQuietOnReplay(t *testing.T) {
	for _, tc := range []struct {
		name            string
		question, reply bool
		want            int
	}{
		{"discussion under an open question", true, true, 0},
		{"no reply", true, false, 0},
		{"reply to an ordinary comment", false, true, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newSharedAgentMatrix(t)
			m.assignToSquad(t)
			root := m.othersComment(t, "Please begin")
			asking := m.finishQueuedRuns(t, m.personal)
			cols := testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": m.issue, "author_type": "agent", "author_id": m.personal, "content": "Which format?", "type": "comment", "source_task_id": asking, "parent_id": root}
			if tc.question {
				cols["question"] = `{"questions":[{"id":"q1","text":"Which format?","options":[{"id":"a","label":"CSV"},{"id":"b","label":"JSON"}]}]}`
			}
			parent := dbfx.Insert(t, "comment", cols)

			m.comment(t, "And also this", root)
			run := m.startRun(t)
			if tc.question && tc.reply {
				if reply := m.comment(t, "Let me check with the team", parent); reply.status != http.StatusCreated || len(reply.Triggers) != 0 {
					t.Fatalf("reply = %d %+v, want it accepted without an outcome", reply.status, reply.Triggers)
				}
			} else if tc.reply {
				// Left without a run, as when its enqueue was lost.
				dbfx.Insert(t, "comment", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": m.issue, "author_type": "member", "author_id": m.user, "content": "CSV please", "type": "comment", "parent_id": parent})
			}
			before := m.runs(t)
			if reply := m.complete(t, run, "Done"); reply.status != http.StatusOK {
				t.Fatalf("complete: %d", reply.status)
			}
			after := m.runs(t)
			if got := len(after) - len(before); got != tc.want {
				t.Fatalf("%d runs were queued after the run ended, want %d", got, tc.want)
			}
			for id, r := range after {
				if _, old := before[id]; !old && (r.agent != m.leader || !r.leader) {
					t.Fatalf("the follow-up is on %s (leader %v), want the initiator's leader copy", m.name(r.agent), r.leader)
				}
			}
		})
	}
}

// Answering one's own shared worker directly keeps its place in the squad, just
// like answering in the thread: its result still reaches the leader.
func TestSharedAgentReplyToOwnWorkerKeepsRole(t *testing.T) {
	m := newSharedAgentMatrix(t)
	run, delegation := m.delegateToWorker(t)
	question := m.commentAsRun(t, m.worker, run, "Which format?", delegation).ID
	m.finishRun(t, run)
	// The worker's question also wakes the leader; that run is not under test.
	for id := range m.runs(t) {
		m.finishRun(t, id)
	}
	before := m.runs(t)
	reply := m.comment(t, "CSV please", question)
	var answer matrixRun
	for id, r := range m.runs(t) {
		if _, old := before[id]; !old {
			if answer.id != "" {
				t.Fatal("the reply started more than one run")
			}
			answer = r
		}
	}
	if reply.status != http.StatusCreated || answer.agent != m.worker || answer.squad != m.squad || answer.leader {
		t.Fatalf("reply = %d, run %+v; want one worker run of the squad", reply.status, answer)
	}
	var definition string
	dbfx.QueryRow(t, "SELECT COALESCE(context->>'squad_definition_id','') FROM agent_task_queue WHERE id=$1", answer.id).Scan(&definition)
	if definition != m.workerSource {
		t.Fatalf("squad_definition_id = %q, want the shared worker", definition)
	}

	if id := m.startRun(t); id != answer.id {
		t.Fatalf("claimed %s, want the worker's run", id)
	}
	before = m.runs(t)
	report := m.commentAsRun(t, m.worker, answer.id, agentMention("Lead", m.source)+" done", reply.ID)
	leaders := 0
	for id, r := range m.runs(t) {
		if _, old := before[id]; !old && r.agent == m.leader && r.leader && r.squad == m.squad {
			leaders++
		}
	}
	if leaders != 1 || len(report.Triggers) != 1 || report.Triggers[0].Status != DispatchQueued {
		t.Fatalf("%d leader runs, outcomes %+v; want the report (%d) queued on the leader", leaders, report.Triggers, report.status)
	}
}

// Once sharing stops, a squad's leader is the author's agent again. It does not
// take over for a member whose copy led before; others get the ordinary leader.
func TestSharedAgentUnsharedLeaderDoesNotTakeOver(t *testing.T) {
	replyToAuthor := matrixEntry{"reply to the author's leader run", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		run := m.seedRun(t, m.source, m.issue, testutil.Cols{"squad_id": m.squad, "is_leader_task": true, "status": "completed"})
		answer := dbfx.Insert(t, "comment", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": m.issue, "author_type": "agent", "author_id": m.source, "content": "Which one?", "type": "comment", "source_task_id": run})
		return func() dispatchReply { return m.comment(t, "The first", answer) }
	}}
	for _, entry := range []matrixEntry{plainComment, followUpPlain, followUpLeaderMention, followUpSquadMention, followUpWorkerMention, replyToOthersLeader, replyToAuthor, mentionSquad, mentionLeader, workerReports} {
		for _, hasCopy := range []bool{true, false} {
			name := entry.name + "/without a copy"
			if hasCopy {
				name = entry.name + "/with a copy"
			} else if entry.worker || entry.name == replyToOthersLeader.name || entry.name == followUpPlain.name || entry.name == workerReports.name {
				continue // no ordinary leader to compare with
			}
			t.Run(name, func(t *testing.T) {
				m := newSharedAgentMatrix(t)
				// The author's agent may work in the project, so nothing but the
				// rule under test keeps it from starting.
				dbfx.Exec(t, `INSERT INTO project_member (workspace_id, project_id, user_id, added_by)
					SELECT i.workspace_id, i.project_id, a.owner_id, a.owner_id FROM issue i, agent a WHERE i.id=$1 AND a.id=$2 ON CONFLICT DO NOTHING`, m.issue, m.source)
				start := entry.prepare(t, m)
				source, personal := m.source, m.leader
				if entry.worker {
					source, personal = m.workerSource, m.worker
				}
				definitionUnshared.apply(t, m, source, personal)
				if !hasCopy {
					noCopy.apply(t, m, source, personal)
				}
				before := m.runs(t)
				reply := start()
				started := 0
				for id, r := range m.runs(t) {
					if _, old := before[id]; !old {
						if started++; r.agent != m.source {
							t.Errorf("a run was started on %s", m.name(r.agent))
						}
					}
				}
				if !hasCopy {
					if started != 1 {
						t.Fatalf("%d runs were started, want the ordinary leader's (outcomes %+v)", started, reply.Triggers)
					}
					return
				}
				if started != 0 {
					t.Errorf("the author's agent was started")
				}
				if len(reply.Triggers) != 1 || reply.Triggers[0].Status != DispatchBlocked || reply.Triggers[0].ReasonCode != ReasonSharedAgentUnavailable {
					t.Errorf("outcomes = %+v, want the shared agent reported as unavailable", reply.Triggers)
				}
			})
		}
	}
}
