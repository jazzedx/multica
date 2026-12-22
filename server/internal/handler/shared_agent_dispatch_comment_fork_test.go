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
	onWorker := matrixWant{onWorker: true}
	created := matrixWant{status: http.StatusCreated}
	blocked := func(reason DispatchReasonCode) matrixWant {
		return matrixWant{status: http.StatusCreated, outcome: DispatchBlocked, reason: reason}
	}
	setup := blocked(ReasonAgentRuntimeRequired)

	runSharedAgentMatrix(t, []matrixRow{
		{followUpPlain, copyReady, asLeader},
		{followUpPlain, deviceOffline, asLeader},
		{followUpPlain, copyUnbound, created},
		{followUpPlain, twoCopies, created},
		{followUpPlain, definitionUnshared, created},
		{followUpPlain, grantRevoked, created},
		{followUpLeaderMention, copyReady, asLeader},
		{followUpLeaderMention, deviceOffline, asLeader},
		{followUpLeaderMention, noCopy, created},
		{followUpLeaderMention, grantRevoked, created},
		{followUpWorkerMention, copyReady, onWorker},
		{followUpWorkerMention, deviceOffline, onWorker},
		{followUpWorkerMention, noCopy, created},
		{followUpWorkerMention, grantRevoked, created},
		{followUpInOthersThread, copyReady, asLeader},
		{followUpInOthersThread, noCopy, created},
		{followUpInOthersWorkerThread, copyReady, onWorker},
		{followUpInOthersWorkerThread, grantRevoked, created},
		{replyToOthersLeader, copyReady, asLeader},
		{replyToOthersLeader, noCopy, created},

		{assignSquadFromRunElsewhere, copyReady, asLeader},
		{assignSquadFromRunElsewhere, noCopy, matrixWant{status: http.StatusConflict}},
		{assignSquadFromRunElsewhere, grantRevoked, matrixWant{status: http.StatusForbidden}},
		{promoteFromParentRun, copyReady, asLeader},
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
