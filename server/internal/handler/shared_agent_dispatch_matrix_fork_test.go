package handler

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/agent"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

// The rule under test: a shared agent is a definition. Whoever starts work with
// it runs their own personal copy, on the computer that copy is bound to. The
// author's agent never runs for somebody else.
//
// Every row of the table names an entry (how the work is started) and a
// scenario (the state of the initiator's copy, computer and grant), and asserts
// the run that is queued: its agent, its runtime, its originator and its role.
//
// The table holds only what the server does today. Some entries appear with
// refusals but no working row (rerun of a squad issue, for one): there the
// initiator's copy is not started yet, and the working row is still to come.
//
// The initiator is an ordinary member. The fixture also holds the author's own
// agents and the workspace owner's copies of the same definitions, so a run
// that lands on anybody else's agent fails the row.
type sharedAgentMatrix struct {
	sharedLeaderFlow // source and squad; personal and runtime are the workspace owner's

	user         string // the initiator
	device       string // the initiator's computer
	leader       string // the initiator's copy of the shared leader (source)
	workerSource string // a shared worker on the squad's roster
	worker       string // the initiator's copy of that worker

	agents []string // every agent of the fixture, to catch a run on the wrong one
}

func newSharedAgentMatrix(t *testing.T) *sharedAgentMatrix {
	t.Helper()
	if testHandler == nil {
		t.Skip("database not available")
	}
	m := &sharedAgentMatrix{sharedLeaderFlow: newSharedLeaderFlow(t)}
	var othersWorker string
	m.workerSource, othersWorker = m.addWorker(t, "Web")

	m.user, _ = addWorkflowTestMember(t, "initiator")
	m.device = dbfx.Runtime(t, "Initiator computer", testutil.Cols{"owner_id": m.user})
	for _, source := range []string{m.source, m.workerSource} {
		dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "member", "target_id": m.user})
	}
	m.leader = dbfx.Agent(t, "Initiator lead", m.device, testutil.Cols{"owner_id": m.user, "definition_source_id": m.source})
	m.worker = dbfx.Agent(t, "Initiator web", m.device, testutil.Cols{"owner_id": m.user, "definition_source_id": m.workerSource})
	dbfx.Exec(t, "INSERT INTO project_member (workspace_id, project_id, user_id, added_by) SELECT workspace_id, project_id, $2, $2 FROM issue WHERE id=$1", m.issue, m.user)
	dbfx.Exec(t, "UPDATE issue SET creator_id=$2, assignee_id=$2 WHERE id=$1", m.issue, m.user)
	m.agents = []string{m.source, m.personal, m.leader, m.workerSource, othersWorker, m.worker}
	dbfx.Cleanup(t, "DELETE FROM agent_task_queue WHERE agent_id = ANY($1::uuid[])", m.agents)
	return m
}

func (m *sharedAgentMatrix) assignToSquad(t *testing.T) {
	t.Helper()
	dbfx.Exec(t, "UPDATE issue SET assignee_type='squad', assignee_id=$2 WHERE id=$1", m.issue, m.squad)
}

func (m *sharedAgentMatrix) squadMention() string {
	return "[@Delivery](mention://squad/" + m.squad + ")"
}

// dispatchReply is the structured part of the responses the entries return.
type dispatchReply struct {
	status  int
	ID      string `json:"id"`
	Code    string `json:"code"`
	Reason  string `json:"reason_code"`
	Outcome *struct {
		Status DispatchStatus     `json:"status"`
		Reason DispatchReasonCode `json:"reason_code"`
	} `json:"run_outcome"`
	Triggers []CommentTriggerOutcome `json:"trigger_outcomes"`
}

func (m *sharedAgentMatrix) send(t *testing.T, handle http.HandlerFunc, req *http.Request) dispatchReply {
	t.Helper()
	resp := testutil.Call(t, handle, req)
	reply := dispatchReply{}
	if err := json.Unmarshal(resp.Body.Bytes(), &reply); err != nil {
		t.Fatalf("decode response %d: %v", resp.Code, err)
	}
	reply.status = resp.Code
	return reply
}

func (m *sharedAgentMatrix) request(method, issue string, body any) *http.Request {
	return withURLParam(newRequestAs(m.user, method, "/api/issues/"+issue, body), "id", issue)
}

// asAgentRun turns a request of the initiator into one made by an agent run.
func asAgentRun(req *http.Request, agent, run string) *http.Request {
	req.Header.Set("X-Actor-Source", "task_token")
	req.Header.Set("X-Agent-ID", agent)
	req.Header.Set("X-Task-ID", run)
	return req
}

func (m *sharedAgentMatrix) update(t *testing.T, issue string, body map[string]any) dispatchReply {
	t.Helper()
	return m.send(t, testHandler.UpdateIssue, m.request(http.MethodPut, issue, body))
}

func (m *sharedAgentMatrix) assign(t *testing.T, kind, id string) dispatchReply {
	t.Helper()
	return m.update(t, m.issue, map[string]any{"assignee_type": kind, "assignee_id": id})
}

func (m *sharedAgentMatrix) comment(t *testing.T, content string, parent string) dispatchReply {
	t.Helper()
	body := map[string]any{"content": content}
	if parent != "" {
		body["parent_id"] = parent
	}
	return m.send(t, testHandler.CreateComment, m.request(http.MethodPost, m.issue, body))
}

func (m *sharedAgentMatrix) commentAsRun(t *testing.T, agent, run, content, parent string) dispatchReply {
	t.Helper()
	body := map[string]any{"content": content}
	if parent != "" {
		body["parent_id"] = parent
	}
	return m.send(t, testHandler.CreateComment, asAgentRun(m.request(http.MethodPost, m.issue, body), agent, run))
}

func (m *sharedAgentMatrix) createIssue(t *testing.T, body map[string]any) dispatchReply {
	t.Helper()
	return m.createIssueWith(t, newRequestAs(m.user, http.MethodPost, "/api/issues?workspace_id="+testWorkspaceID, body))
}

func (m *sharedAgentMatrix) createIssueWith(t *testing.T, req *http.Request) dispatchReply {
	t.Helper()
	reply := m.send(t, testHandler.CreateIssue, req)
	if reply.ID != "" {
		t.Cleanup(func() { cleanupChildDoneIssue(reply.ID) })
	}
	return reply
}

type matrixRun struct {
	id, agent, runtime, originator, status, squad string
	leader                                        bool
}

// runs lists every run on any agent of the fixture, so a run on the wrong agent
// is seen as well.
func (m *sharedAgentMatrix) runs(t *testing.T) map[string]matrixRun {
	t.Helper()
	rows, err := testPool.Query(t.Context(), `
		SELECT id::text, agent_id::text, COALESCE(runtime_id::text,''), COALESCE(originator_user_id::text,''),
		       status, COALESCE(squad_id::text,''), COALESCE(is_leader_task,false)
		FROM agent_task_queue WHERE agent_id = ANY($1::uuid[])`, m.agents)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := map[string]matrixRun{}
	for rows.Next() {
		var r matrixRun
		if err := rows.Scan(&r.id, &r.agent, &r.runtime, &r.originator, &r.status, &r.squad, &r.leader); err != nil {
			t.Fatal(err)
		}
		out[r.id] = r
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func (m *sharedAgentMatrix) name(agent string) string {
	switch agent {
	case m.source, m.workerSource:
		return "the author's agent"
	case m.leader:
		return "the initiator's leader copy"
	case m.worker:
		return "the initiator's worker copy"
	}
	return "somebody else's copy"
}

// claim asks for work as the initiator's computer. It returns "" when nothing
// was handed out.
func (m *sharedAgentMatrix) claim(t *testing.T) (task, agent string) {
	t.Helper()
	req := withURLParam(newRequestAs(m.user, http.MethodPost, "/api/daemon/runtimes/"+m.device+"/tasks/claim", nil), "runtimeId", m.device)
	req.Header.Set("X-Client-Capabilities", protocol.DaemonCapabilityWorkflowStatusRulesV1)
	var resp struct {
		Task *AgentTaskResponse `json:"task"`
	}
	testutil.Call(t, testHandler.ClaimTaskByRuntime, req).Want(http.StatusOK).JSON(&resp)
	if resp.Task == nil || resp.Task.Agent == nil {
		return "", ""
	}
	return resp.Task.ID, resp.Task.Agent.ID
}

// startRun claims the queued run and marks it running.
func (m *sharedAgentMatrix) startRun(t *testing.T) string {
	t.Helper()
	id, _ := m.claim(t)
	if id == "" {
		t.Fatal("the initiator's computer received no run")
	}
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='running', started_at=now() WHERE id=$1", id)
	return id
}

func (m *sharedAgentMatrix) finishRun(t *testing.T, id string) {
	t.Helper()
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed', started_at=COALESCE(started_at,now()), completed_at=now() WHERE id=$1", id)
}

// delegateToWorker lets the initiator's leader run hand work to the shared
// worker, and returns the worker's running run and the delegating comment.
func (m *sharedAgentMatrix) delegateToWorker(t *testing.T) (run, delegation string) {
	t.Helper()
	if r := m.assign(t, "squad", m.squad); r.status != http.StatusOK {
		t.Fatalf("assign squad: %d", r.status)
	}
	lead := m.startRun(t)
	reply := m.commentAsRun(t, m.leader, lead, agentMention("Web", m.workerSource)+" build it", "")
	m.finishRun(t, lead)
	run = m.startRun(t)
	return run, reply.ID
}

// withMember loads the initiator's member row the way the route middleware does.
func (m *sharedAgentMatrix) withMember(t *testing.T, req *http.Request) *http.Request {
	t.Helper()
	member, err := testHandler.Queries.GetMemberByUserAndWorkspace(t.Context(), db.GetMemberByUserAndWorkspaceParams{UserID: parseUUID(m.user), WorkspaceID: parseUUID(testWorkspaceID)})
	if err != nil {
		t.Fatal(err)
	}
	return req.WithContext(middleware.SetMemberContext(req.Context(), testWorkspaceID, member))
}

func (m *sharedAgentMatrix) sendChat(t *testing.T, session string) dispatchReply {
	t.Helper()
	req := withURLParam(newRequestAs(m.user, http.MethodPost, "/api/chat/sessions/"+session+"/messages", map[string]any{"content": "Please begin"}), "sessionId", session)
	return m.send(t, testHandler.SendChatMessage, m.withMember(t, req))
}

func (m *sharedAgentMatrix) tickWakeups(t *testing.T) {
	t.Helper()
	svc := service.IssueWakeupService{Tasks: testHandler.TaskService}
	if err := svc.TickWorkspaces(t.Context(), parseUUID(testWorkspaceID)); err != nil {
		t.Fatal(err)
	}
}

// scheduleWakeup creates a check-in through the API and leaves it due.
func (m *sharedAgentMatrix) scheduleWakeup(t *testing.T, agent string) dispatchReply {
	t.Helper()
	dbfx.Cleanup(t, "DELETE FROM issue_wakeup WHERE issue_id=$1", m.issue)
	dbfx.Cleanup(t, "DELETE FROM issue_wakeup_receipt WHERE wakeup_id IN (SELECT id FROM issue_wakeup WHERE issue_id=$1)", m.issue)
	reply := m.send(t, testHandler.CreateIssueWakeup, m.request(http.MethodPost, m.issue, map[string]any{
		"agent_id": agent, "kind": "at", "after_seconds": 600, "instruction": "Check progress",
	}))
	dbfx.Exec(t, "UPDATE issue_wakeup SET next_fire_at=now()-interval '1 second' WHERE issue_id=$1", m.issue)
	return reply
}

// A scenario changes the initiator's side of one shared definition.
type matrixScenario struct {
	name  string
	apply func(t *testing.T, m *sharedAgentMatrix, source, personal string)
}

var (
	copyReady = matrixScenario{"copy bound and online", func(*testing.T, *sharedAgentMatrix, string, string) {}}
	noCopy    = matrixScenario{"no copy yet", func(t *testing.T, _ *sharedAgentMatrix, _, personal string) {
		dbfx.Exec(t, "DELETE FROM agent WHERE id=$1", personal)
	}}
	copyUnbound = matrixScenario{"copy without a computer", func(t *testing.T, _ *sharedAgentMatrix, _, personal string) {
		dbfx.Exec(t, "UPDATE agent SET runtime_id=NULL WHERE id=$1", personal)
	}}
	twoCopies = matrixScenario{"two copies", func(t *testing.T, m *sharedAgentMatrix, source, _ string) {
		m.agents = append(m.agents, dbfx.Agent(t, "Second copy", m.device, testutil.Cols{"owner_id": m.user, "definition_source_id": source}))
	}}
	deviceOffline = matrixScenario{"computer offline", func(t *testing.T, m *sharedAgentMatrix, _, _ string) {
		dbfx.Exec(t, "UPDATE agent_runtime SET status='offline' WHERE id=$1", m.device)
	}}
	grantRevoked = matrixScenario{"grant withdrawn", func(t *testing.T, _ *sharedAgentMatrix, source, _ string) {
		dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", source)
	}}
	initiatorGuest = matrixScenario{"initiator is a guest", func(t *testing.T, m *sharedAgentMatrix, _, _ string) {
		dbfx.Exec(t, "UPDATE member SET role='guest' WHERE user_id=$1 AND workspace_id=$2", m.user, testWorkspaceID)
	}}
	initiatorService = matrixScenario{"initiator is the service account", func(t *testing.T, m *sharedAgentMatrix, _, personal string) {
		// The service account can hold a grant, but it never owns a copy.
		dbfx.Exec(t, `UPDATE "user" SET kind='service' WHERE id=$1`, m.user)
		dbfx.Exec(t, "DELETE FROM agent WHERE id=$1", personal)
	}}
	definitionUnshared = matrixScenario{"sharing switched off", func(t *testing.T, _ *sharedAgentMatrix, source, _ string) {
		dbfx.Exec(t, "UPDATE agent SET share_definition=false WHERE id=$1", source)
	}}
	definitionArchived = matrixScenario{"definition archived", func(t *testing.T, _ *sharedAgentMatrix, source, _ string) {
		dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", source)
	}}
)

// An entry prepares its history with everything ready and returns the action
// that starts the work. The scenario is applied between the two.
type matrixEntry struct {
	name    string
	worker  bool // the entry addresses the shared worker, not the shared leader
	prepare func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply
}

func directEntry(name string, worker bool, start func(t *testing.T, m *sharedAgentMatrix) dispatchReply) matrixEntry {
	return matrixEntry{name, worker, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		return func() dispatchReply { return start(t, m) }
	}}
}

// matrixWant is what the rule demands. A zero field is not asserted, except the
// run: without onLeader or onWorker no run may be queued anywhere.
type matrixWant struct {
	onLeader, onWorker bool // the initiator's copy that must hold the run
	leaderRole         bool
	runStatus          string // "queued" unless set

	status  int    // response code
	code    string // structured error code
	outcome DispatchStatus
	reason  DispatchReasonCode
}

type matrixRow struct {
	entry    matrixEntry
	scenario matrixScenario
	want     matrixWant
}

func (row matrixRow) run(t *testing.T) {
	m := newSharedAgentMatrix(t)
	source, personal := m.source, m.leader
	if row.entry.worker {
		source, personal = m.workerSource, m.worker
	}
	start := row.entry.prepare(t, m)
	row.scenario.apply(t, m, source, personal)
	before := m.runs(t)
	reply := start()

	if row.want.status != 0 && reply.status != row.want.status {
		t.Errorf("response = %d (code %q, reason %q), want %d", reply.status, reply.Code, reply.Reason, row.want.status)
	}
	if row.want.code != "" && reply.Code != row.want.code && reply.Reason != row.want.code {
		t.Errorf("error code = %q / %q, want %q", reply.Code, reply.Reason, row.want.code)
	}
	if row.want.outcome != "" {
		var status DispatchStatus
		var reason DispatchReasonCode
		if reply.Outcome != nil {
			status, reason = reply.Outcome.Status, reply.Outcome.Reason
		} else if len(reply.Triggers) == 1 {
			status, reason = reply.Triggers[0].Status, reply.Triggers[0].ReasonCode
		}
		if status != row.want.outcome || (row.want.reason != "" && reason != row.want.reason) {
			t.Errorf("outcome = %q/%q, want %q/%q", status, reason, row.want.outcome, row.want.reason)
		}
	}

	var queued []matrixRun
	for id, run := range m.runs(t) {
		if _, old := before[id]; !old {
			queued = append(queued, run)
		}
	}
	wantAgent := ""
	if row.want.onLeader {
		wantAgent = m.leader
	} else if row.want.onWorker {
		wantAgent = m.worker
	}
	if wantAgent == "" {
		for _, run := range queued {
			t.Errorf("a run was started on %s (status %s), want none", m.name(run.agent), run.status)
		}
		return
	}
	if len(queued) != 1 {
		t.Fatalf("%d runs were started, want one on %s: %+v", len(queued), m.name(wantAgent), queued)
	}
	got := queued[0]
	wantStatus := row.want.runStatus
	if wantStatus == "" {
		wantStatus = "queued"
	}
	if got.agent != wantAgent {
		t.Fatalf("the run is on %s, want %s", m.name(got.agent), m.name(wantAgent))
	}
	if got.runtime != m.device || got.originator != m.user || got.status != wantStatus || got.leader != row.want.leaderRole {
		t.Fatalf("run on initiator's computer=%v, for the initiator=%v, status=%s, leader=%v; want true, true, %s, %v",
			got.runtime == m.device, got.originator == m.user, got.status, got.leader, wantStatus, row.want.leaderRole)
	}
	if got.leader && got.squad != m.squad {
		t.Fatalf("leader run carries squad %q, want %q", got.squad, m.squad)
	}

	// An online computer must also be handed the run: a run that is refused at
	// claim never started.
	if row.scenario.name == deviceOffline.name || wantStatus != "queued" {
		return
	}
	for id := range before {
		m.finishRun(t, id)
	}
	if id, agent := m.claim(t); id != got.id || agent != wantAgent {
		t.Fatalf("the initiator's computer did not receive the run (got run %q)", id)
	}
}

func runSharedAgentMatrix(t *testing.T, rows []matrixRow) {
	t.Helper()
	for _, row := range rows {
		t.Run(row.entry.name+"/"+row.scenario.name, row.run)
	}
}

var (
	assignSharedAgent = directEntry("assign the shared agent itself", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.assign(t, "agent", m.source)
	})
	assignOwnCopy = directEntry("assign to agent", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.assign(t, "agent", m.leader)
	})
	assignOthersCopy = directEntry("assign somebody else's copy", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.assign(t, "agent", m.personal)
	})
	assignSquad = directEntry("assign to squad", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.assign(t, "squad", m.squad)
	})
	assignSquadFromRunOnIssue = matrixEntry{"agent run assigns its own issue to squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		run := m.seedRun(t, m.worker, m.issue)
		return func() dispatchReply {
			return m.send(t, testHandler.UpdateIssue, asAgentRun(m.request(http.MethodPut, m.issue, map[string]any{"assignee_type": "squad", "assignee_id": m.squad}), m.worker, run))
		}
	}}
	createForSquad = directEntry("create issue for squad", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.createIssue(t, map[string]any{"title": "Shared leader work", "status": "todo", "assignee_type": "squad", "assignee_id": m.squad})
	})
	createForSquadFromRun = matrixEntry{"agent run creates issue for squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		run := m.seedRun(t, m.worker, m.issue)
		return func() dispatchReply {
			req := newRequestAs(m.user, http.MethodPost, "/api/issues?workspace_id="+testWorkspaceID, map[string]any{"title": "Shared leader work", "status": "todo", "assignee_type": "squad", "assignee_id": m.squad})
			return m.createIssueWith(t, asAgentRun(req, m.worker, run))
		}
	}}

	mentionSharedWorker = matrixEntry{"mention agent on its squad's issue", true, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		return func() dispatchReply { return m.comment(t, agentMention("Web", m.workerSource)+" build it", "") }
	}}
	mentionSharedAgent = directEntry("mention agent on an unrelated issue", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.comment(t, agentMention("Lead", m.source)+" help", "")
	})
	mentionOwnCopy = directEntry("mention own copy", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.comment(t, agentMention("My lead", m.leader)+" help", "")
	})
	mentionLeader = matrixEntry{"mention squad leader on its issue", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		return func() dispatchReply { return m.comment(t, agentMention("Lead", m.source)+" begin", "") }
	}}
	mentionSquad = directEntry("mention squad", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.comment(t, m.squadMention()+" begin", "")
	})
	plainComment = matrixEntry{"plain comment on squad issue", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		return func() dispatchReply { return m.comment(t, "Please begin", "") }
	}}
	followUpSquadMention = followUpEntry("squad mention", false, func(m *sharedAgentMatrix) string { return m.squadMention() + " begin" })

	leaderDelegates = matrixEntry{"leader run delegates to shared worker", true, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		if r := m.assign(t, "squad", m.squad); r.status != http.StatusOK {
			t.Fatalf("assign squad: %d", r.status)
		}
		run := m.startRun(t)
		return func() dispatchReply {
			return m.commentAsRun(t, m.leader, run, agentMention("Web", m.workerSource)+" build it", "")
		}
	}}
	workerReports = matrixEntry{"worker run reports to leader", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		run, delegation := m.delegateToWorker(t)
		return func() dispatchReply {
			return m.commentAsRun(t, m.worker, run, agentMention("Lead", m.source)+" done", delegation)
		}
	}}
	workerCompletes = matrixEntry{"completion comment mentions leader", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		run, _ := m.delegateToWorker(t)
		return func() dispatchReply { return m.complete(t, run, agentMention("Lead", m.source)+" done, please review") }
	}}
	workerCompletesSquad = matrixEntry{"completion comment mentions squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		run, _ := m.delegateToWorker(t)
		return func() dispatchReply { return m.complete(t, run, m.squadMention()+" done, please review") }
	}}
	leaderCompletes = matrixEntry{"completion comment mentions shared worker", true, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		if r := m.assign(t, "squad", m.squad); r.status != http.StatusOK {
			t.Fatalf("assign squad: %d", r.status)
		}
		run := m.startRun(t)
		return func() dispatchReply { return m.complete(t, run, agentMention("Web", m.workerSource)+" build it") }
	}}

	chatOwnCopy = matrixEntry{"chat", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		session := m.chatSession(t, m.leader)
		return func() dispatchReply { return m.sendChat(t, session) }
	}}
	chatSharedAgent = matrixEntry{"chat with the shared agent itself", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		session := m.chatSession(t, m.source)
		return func() dispatchReply { return m.sendChat(t, session) }
	}}

	workflowSquadStep = directEntry("workflow step handled by squad", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.update(t, m.issue, map[string]any{"status": "in_progress"})
	})
	workflowAgentStep = matrixEntry{"workflow step handled by agent", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.saveAgentStep(t, http.StatusOK)
		return func() dispatchReply { return m.update(t, m.issue, map[string]any{"status": "in_progress"}) }
	}}
	workflowStepFromRun = matrixEntry{"agent run enters workflow step", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		run := m.seedRun(t, m.worker, m.issue, testutil.Cols{"workflow_step": "todo"})
		return func() dispatchReply {
			return m.send(t, testHandler.UpdateIssue, asAgentRun(m.request(http.MethodPut, m.issue, map[string]any{"status": "in_progress"}), m.worker, run))
		}
	}}

	autopilotOwnCopy = matrixEntry{"autopilot", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		saved := m.saveAutopilot(t, "agent", m.leader)
		if saved.status != http.StatusCreated {
			t.Fatalf("save autopilot: %d", saved.status)
		}
		return func() dispatchReply {
			req := newRequestAs(m.user, http.MethodPost, "/api/autopilots/"+saved.ID+"/trigger?workspace_id="+testWorkspaceID, nil)
			return m.send(t, testHandler.TriggerAutopilot, withURLParam(req, "id", saved.ID))
		}
	}}
	autopilotSharedAgent = directEntry("save autopilot for the shared agent", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.saveAutopilot(t, "agent", m.source)
	})
	autopilotSquad = directEntry("save autopilot for squad", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		return m.saveAutopilot(t, "squad", m.squad)
	})

	wakeupOwnCopy = matrixEntry{"wakeup", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		if r := m.scheduleWakeup(t, m.leader); r.status != http.StatusCreated {
			t.Fatalf("schedule wakeup: %d", r.status)
		}
		return func() dispatchReply { m.tickWakeups(t); return dispatchReply{} }
	}}
	childDoneOwnCopy = matrixEntry{"sub-issue done, parent assigned to agent", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		return m.childEvent(t, "agent", m.leader, "done")
	}}

	rerunNamed = matrixEntry{"rerun of a named run", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assign(t, "squad", m.squad)
		run := m.startRun(t)
		m.finishRun(t, run)
		return func() dispatchReply { return m.rerun(t, map[string]any{"task_id": run}) }
	}}
	rerunAssignedAgent = matrixEntry{"rerun of an issue assigned to agent", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assign(t, "agent", m.leader)
		m.finishRun(t, m.startRun(t))
		return func() dispatchReply { return m.rerun(t, map[string]any{}) }
	}}
	automaticRetry = matrixEntry{"automatic retry", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assign(t, "squad", m.squad)
		run := m.startRun(t)
		return func() dispatchReply { return m.fail(t, run, "agent_error.provider_network") }
	}}
	retryAfterOffline = matrixEntry{"automatic retry after the computer went away", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assign(t, "squad", m.squad)
		// Only the pre-launch offline case is eligible for a retry.
		run, _ := m.claim(t)
		return func() dispatchReply { return m.fail(t, run, "runtime_offline") }
	}}
	delegatedRecovery = matrixEntry{"delegated recovery", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		run, _ := m.delegateToWorker(t)
		dbfx.Exec(t, "UPDATE agent_task_queue SET max_attempts=attempt WHERE id=$1", run)
		return func() dispatchReply { return m.fail(t, run, "agent_error.unknown") }
	}}

	quickCreateSquad = matrixEntry{"quick create for squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		dbfx.Exec(t, "UPDATE agent_runtime SET metadata=jsonb_build_object('cli_version', $2::text) WHERE id=$1", m.device, agent.MinQuickCreateFieldsCLIVersion)
		return func() dispatchReply {
			return m.send(t, testHandler.QuickCreateIssue, newRequestAs(m.user, http.MethodPost, "/api/issues/quick-create?workspace_id="+testWorkspaceID, map[string]any{"squad_id": m.squad, "prompt": "File the bug"}))
		}
	}}
	rerunSquad = matrixEntry{"rerun of an issue assigned to squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assign(t, "squad", m.squad)
		m.finishRun(t, m.startRun(t))
		return func() dispatchReply { return m.rerun(t, map[string]any{}) }
	}}
	childBlockedSquad = matrixEntry{"sub-issue blocked, parent assigned to squad", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		escalationTestSetup(t)
		return m.childEvent(t, "squad", m.squad, "blocked")
	}}
	followUpPlain           = followUpEntry("plain comment", false, func(*sharedAgentMatrix) string { return "Please begin" })
	openChatWithSharedAgent = directEntry("open a chat with the shared agent itself", false, func(t *testing.T, m *sharedAgentMatrix) dispatchReply {
		req := newRequestAs(m.user, http.MethodPost, "/api/chat/sessions", map[string]any{"agent_id": m.source})
		return m.send(t, testHandler.CreateChatSession, m.withMember(t, req))
	})
	assignCopyFromRun = matrixEntry{"agent run assigns its own issue to agent", false, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		run := m.seedRun(t, m.worker, m.issue)
		return func() dispatchReply {
			return m.send(t, testHandler.UpdateIssue, asAgentRun(m.request(http.MethodPut, m.issue, map[string]any{"assignee_type": "agent", "assignee_id": m.leader}), m.worker, run))
		}
	}}
)

// followUpEntry replies without a mention in a thread the initiator opened,
// after the run that comment started has finished.
func followUpEntry(first string, worker bool, content func(m *sharedAgentMatrix) string) matrixEntry {
	return matrixEntry{"follow-up in own thread after " + first, worker, func(t *testing.T, m *sharedAgentMatrix) func() dispatchReply {
		m.assignToSquad(t)
		root := m.comment(t, content(m), "")
		m.finishRun(t, m.startRun(t))
		return func() dispatchReply { return m.comment(t, "And also this", root.ID) }
	}}
}

// seedRun stores a running run of one of the initiator's copies.
func (m *sharedAgentMatrix) seedRun(t *testing.T, agent, issue string, over ...testutil.Cols) string {
	t.Helper()
	cols := testutil.Cols{"issue_id": issue, "runtime_id": m.device, "status": "running", "originator_user_id": m.user, "accountable_user_id": m.user}
	for _, o := range over {
		for k, v := range o {
			cols[k] = v
		}
	}
	return dbfx.Task(t, agent, cols)
}

func (m *sharedAgentMatrix) chatSession(t *testing.T, agent string) string {
	t.Helper()
	return dbfx.ChatSession(t, agent, testutil.Cols{"creator_id": m.user, "explicitly_created_at": testutil.Raw("now()")})
}

func (m *sharedAgentMatrix) complete(t *testing.T, run, output string) dispatchReply {
	t.Helper()
	req := newRequestAs(m.user, http.MethodPost, "/api/daemon/tasks/"+run+"/complete", map[string]any{"output": output})
	return m.send(t, testHandler.CompleteTask, withURLParam(req, "taskId", run))
}

func (m *sharedAgentMatrix) fail(t *testing.T, run, reason string) dispatchReply {
	t.Helper()
	if _, _, err := testHandler.TaskService.FailTaskWithTransition(t.Context(), parseUUID(run), protocol.TaskFailRequest{
		Error: "failed", FailureReason: reason, NoToolCallsStarted: reason == "agent_error.provider_network",
	}); err != nil {
		t.Fatal(err)
	}
	return dispatchReply{}
}

func (m *sharedAgentMatrix) rerun(t *testing.T, body map[string]any) dispatchReply {
	t.Helper()
	return m.send(t, testHandler.RerunIssue, withURLParam(newRequestAs(m.user, http.MethodPost, "/api/issues/"+m.issue+"/rerun", body), "id", m.issue))
}

func (m *sharedAgentMatrix) saveAutopilot(t *testing.T, kind, id string) dispatchReply {
	t.Helper()
	reply := m.send(t, testHandler.CreateAutopilot, newRequestAs(m.user, http.MethodPost, "/api/autopilots?workspace_id="+testWorkspaceID, map[string]any{
		"title": "Shared agent autopilot", "description": "Check the queue", "assignee_type": kind, "assignee_id": id, "execution_mode": "run_only",
	}))
	if reply.ID != "" {
		dbfx.Cleanup(t, "DELETE FROM autopilot_run WHERE autopilot_id=$1", reply.ID)
		dbfx.Cleanup(t, "DELETE FROM autopilot WHERE id=$1", reply.ID)
	}
	return reply
}

// childEvent creates a parent assigned to the target with one running
// sub-issue, and returns the action that moves the sub-issue on.
func (m *sharedAgentMatrix) childEvent(t *testing.T, assigneeType, assigneeID, status string) func() dispatchReply {
	t.Helper()
	parent := m.createIssue(t, map[string]any{"title": "Parent", "status": "in_progress"})
	child := m.createIssue(t, map[string]any{"title": "Child", "status": "in_progress", "parent_issue_id": parent.ID})
	setIssueAssigneeDirect(t, parent.ID, assigneeType, assigneeID)
	return func() dispatchReply { return m.update(t, child.ID, map[string]any{"status": status}) }
}

func TestSharedAgentDispatchMatrix(t *testing.T) {
	onLeader := matrixWant{onLeader: true}
	asLeader := matrixWant{onLeader: true, leaderRole: true}
	onWorker := matrixWant{onWorker: true}
	refused := func(status int) matrixWant { return matrixWant{status: status} }
	blocked := func(reason DispatchReasonCode) matrixWant {
		return matrixWant{status: http.StatusCreated, outcome: DispatchBlocked, reason: reason}
	}
	forbidden := http.StatusForbidden
	conflict := http.StatusConflict

	runSharedAgentMatrix(t, []matrixRow{
		// Naming the author's agent as assignee is refused, copy or not.
		{assignSharedAgent, copyReady, refused(forbidden)},
		{assignSharedAgent, noCopy, refused(forbidden)},
		{assignSharedAgent, initiatorGuest, refused(forbidden)},
		{assignSharedAgent, initiatorService, refused(forbidden)},
		{assignSharedAgent, grantRevoked, refused(forbidden)},
		{assignOthersCopy, copyReady, refused(forbidden)},

		{assignOwnCopy, copyReady, onLeader},
		{assignOwnCopy, deviceOffline, onLeader},
		{assignOwnCopy, copyUnbound, matrixWant{outcome: DispatchBlocked, reason: ReasonAgentRuntimeRequired}},
		{assignOwnCopy, grantRevoked, refused(forbidden)},
		{assignOwnCopy, initiatorGuest, refused(forbidden)},
		{assignOwnCopy, definitionUnshared, refused(forbidden)},
		{assignOwnCopy, definitionArchived, refused(forbidden)},

		{assignCopyFromRun, copyReady, onLeader},

		{assignSquad, copyReady, asLeader},
		{assignSquad, noCopy, refused(conflict)},
		{assignSquad, copyUnbound, refused(conflict)},
		{assignSquad, twoCopies, refused(conflict)},
		{assignSquad, grantRevoked, refused(forbidden)},
		{assignSquad, initiatorGuest, refused(forbidden)},
		{assignSquad, initiatorService, refused(conflict)},
		{assignSquadFromRunOnIssue, copyReady, asLeader},
		{assignSquadFromRunOnIssue, noCopy, refused(conflict)},

		{createForSquad, copyReady, asLeader},
		{createForSquad, noCopy, refused(conflict)},
		{createForSquad, copyUnbound, refused(conflict)},
		{createForSquad, grantRevoked, refused(forbidden)},
		{createForSquad, initiatorGuest, refused(forbidden)},
		{createForSquad, initiatorService, refused(conflict)},
		{createForSquadFromRun, copyReady, asLeader},
		{createForSquadFromRun, noCopy, refused(conflict)},

		{mentionSharedWorker, copyReady, onWorker},
		{mentionSharedWorker, noCopy, blocked(ReasonAgentRuntimeRequired)},
		{mentionSharedWorker, copyUnbound, blocked(ReasonAgentRuntimeRequired)},
		{mentionSharedWorker, twoCopies, blocked("")},
		{mentionSharedWorker, deviceOffline, onWorker},
		{mentionSharedWorker, grantRevoked, blocked(ReasonInvocationNotAllowed)},
		{mentionSharedWorker, initiatorGuest, refused(forbidden)},
		{mentionSharedWorker, initiatorService, blocked(ReasonAgentRuntimeRequired)},

		{mentionSharedAgent, grantRevoked, blocked(ReasonInvocationNotAllowed)},
		{mentionSharedAgent, noCopy, blocked("")},
		{mentionSharedAgent, initiatorGuest, refused(forbidden)},
		{mentionOwnCopy, copyReady, onLeader},
		{mentionOwnCopy, copyUnbound, blocked(ReasonAgentRuntimeRequired)},
		{mentionOwnCopy, deviceOffline, onLeader},
		{mentionOwnCopy, grantRevoked, blocked(ReasonInvocationNotAllowed)},

		{mentionLeader, copyReady, asLeader},
		{mentionLeader, noCopy, blocked("")},
		{mentionLeader, copyUnbound, blocked("")},
		{mentionLeader, deviceOffline, asLeader},
		{mentionLeader, grantRevoked, blocked(ReasonInvocationNotAllowed)},

		{mentionSquad, copyReady, asLeader},
		{mentionSquad, noCopy, blocked("")},
		{mentionSquad, copyUnbound, blocked("")},
		{mentionSquad, twoCopies, blocked("")},
		{mentionSquad, deviceOffline, asLeader},
		{mentionSquad, grantRevoked, blocked(ReasonInvocationNotAllowed)},
		{mentionSquad, initiatorGuest, refused(forbidden)},
		{mentionSquad, initiatorService, blocked("")},

		{plainComment, copyReady, asLeader},
		{plainComment, noCopy, matrixWant{status: http.StatusCreated}},
		{plainComment, deviceOffline, asLeader},
		{plainComment, grantRevoked, matrixWant{status: http.StatusCreated}},
		{plainComment, initiatorGuest, matrixWant{status: http.StatusCreated}},

		{followUpSquadMention, copyReady, asLeader},
		{followUpSquadMention, deviceOffline, asLeader},
		{followUpSquadMention, grantRevoked, matrixWant{status: http.StatusCreated}},
		{followUpPlain, grantRevoked, matrixWant{status: http.StatusCreated}},

		{leaderDelegates, copyReady, onWorker},
		{leaderDelegates, noCopy, blocked(ReasonAgentRuntimeRequired)},
		{leaderDelegates, copyUnbound, blocked(ReasonAgentRuntimeRequired)},
		{leaderDelegates, grantRevoked, blocked(ReasonInvocationNotAllowed)},
		{leaderDelegates, deviceOffline, onWorker},
		{workerReports, copyReady, asLeader},
		{workerReports, copyUnbound, blocked("")},
		{workerReports, deviceOffline, asLeader},
		{workerReports, grantRevoked, blocked(ReasonInvocationNotAllowed)},
		{workerCompletes, copyReady, asLeader},
		{workerCompletes, copyUnbound, matrixWant{status: http.StatusOK}},
		{workerCompletes, deviceOffline, asLeader},
		{workerCompletes, grantRevoked, matrixWant{status: http.StatusOK}},
		{workerCompletesSquad, copyReady, asLeader},
		{leaderCompletes, copyReady, onWorker},
		{leaderCompletes, noCopy, matrixWant{status: http.StatusOK}},
		{leaderCompletes, grantRevoked, matrixWant{status: http.StatusOK}},

		{chatOwnCopy, copyReady, onLeader},
		{chatOwnCopy, copyUnbound, matrixWant{status: conflict, code: string(ReasonAgentRuntimeRequired)}},
		{chatOwnCopy, deviceOffline, onLeader},
		{chatOwnCopy, grantRevoked, matrixWant{status: forbidden, code: string(ReasonInvocationNotAllowed)}},
		{chatOwnCopy, initiatorGuest, refused(forbidden)},
		{chatOwnCopy, definitionUnshared, refused(forbidden)},
		{chatOwnCopy, definitionArchived, refused(forbidden)},
		{openChatWithSharedAgent, copyReady, refused(forbidden)},
		{chatSharedAgent, copyReady, refused(forbidden)},
		{chatSharedAgent, noCopy, refused(forbidden)},
		{chatSharedAgent, initiatorService, refused(forbidden)},

		{workflowSquadStep, copyReady, asLeader},
		{workflowSquadStep, noCopy, matrixWant{status: conflict, code: "workflow_squad_setup"}},
		{workflowSquadStep, copyUnbound, matrixWant{status: conflict, code: "workflow_squad_setup"}},
		{workflowSquadStep, grantRevoked, matrixWant{status: forbidden, code: "workflow_squad_forbidden"}},
		{workflowSquadStep, twoCopies, matrixWant{status: conflict, code: "workflow_squad_setup"}},
		{workflowSquadStep, initiatorGuest, matrixWant{status: forbidden, code: "workflow_squad_forbidden"}},
		{workflowSquadStep, initiatorService, matrixWant{status: conflict, code: "workflow_squad_setup"}},
		{workflowAgentStep, copyReady, onLeader},
		{workflowAgentStep, noCopy, matrixWant{status: conflict, code: "workflow_agent_setup"}},
		{workflowAgentStep, copyUnbound, matrixWant{status: conflict, code: "workflow_agent_setup"}},
		{workflowAgentStep, twoCopies, matrixWant{status: conflict, code: "workflow_agent_setup"}},
		{workflowAgentStep, initiatorGuest, matrixWant{status: forbidden, code: "workflow_agent_forbidden"}},
		{workflowAgentStep, grantRevoked, matrixWant{status: forbidden, code: "workflow_agent_forbidden"}},
		{workflowStepFromRun, copyReady, asLeader},
		{workflowStepFromRun, noCopy, matrixWant{status: conflict, code: "workflow_squad_setup"}},

		{autopilotOwnCopy, copyReady, onLeader},
		{autopilotOwnCopy, copyUnbound, matrixWant{code: string(ReasonAgentRuntimeRequired)}},
		{autopilotOwnCopy, initiatorGuest, refused(http.StatusNotFound)},
		// Run-only autopilots skip an offline computer by design.
		{autopilotOwnCopy, deviceOffline, matrixWant{code: string(ReasonRuntimeOffline)}},
		{autopilotSharedAgent, copyReady, refused(http.StatusBadRequest)},
		{autopilotSquad, copyReady, refused(http.StatusBadRequest)},

		{wakeupOwnCopy, copyReady, onLeader},
		{wakeupOwnCopy, copyUnbound, matrixWant{}},
		{wakeupOwnCopy, deviceOffline, onLeader},
		{wakeupOwnCopy, initiatorGuest, matrixWant{}},
		{childDoneOwnCopy, copyReady, onLeader},
		{childDoneOwnCopy, deviceOffline, onLeader},
		{childDoneOwnCopy, copyUnbound, matrixWant{}},
		{childBlockedSquad, noCopy, matrixWant{}},

		{rerunNamed, copyReady, asLeader},
		{rerunNamed, deviceOffline, asLeader},
		{rerunNamed, grantRevoked, refused(forbidden)},
		{rerunNamed, initiatorGuest, matrixWant{status: forbidden, code: string(ReasonInvocationNotAllowed)}},
		{rerunAssignedAgent, copyReady, onLeader},
		{rerunAssignedAgent, grantRevoked, refused(forbidden)},
		{rerunSquad, grantRevoked, refused(forbidden)},
		{automaticRetry, copyReady, asLeader},
		{retryAfterOffline, deviceOffline, matrixWant{onLeader: true, leaderRole: true, runStatus: "deferred"}},
		{delegatedRecovery, copyReady, asLeader},
		{delegatedRecovery, deviceOffline, asLeader},
		{delegatedRecovery, copyUnbound, matrixWant{}},

		{quickCreateSquad, copyReady, matrixWant{onLeader: true}},
		{quickCreateSquad, noCopy, matrixWant{}}, // refused; the error code is not settled
		// Quick create needs the agent now, so it does not wait for a computer.
		{quickCreateSquad, deviceOffline, matrixWant{status: http.StatusUnprocessableEntity, code: string(ReasonRuntimeOffline)}},
		{quickCreateSquad, grantRevoked, refused(forbidden)},
		{quickCreateSquad, initiatorGuest, refused(forbidden)},
	})
}

// A queued run is checked again when the computer asks for it.
func TestSharedAgentDispatchRecheckedAtClaim(t *testing.T) {
	for _, tc := range []struct {
		entry  matrixEntry
		worker bool
	}{
		{assignOwnCopy, false}, {assignSquad, false}, {mentionSquad, false}, {mentionSharedWorker, true},
		{plainComment, false}, {createForSquad, false}, {leaderDelegates, true}, {workerReports, false},
		{chatOwnCopy, false}, {workflowSquadStep, false}, {workflowAgentStep, false}, {wakeupOwnCopy, false},
		{rerunNamed, false}, {automaticRetry, false}, {delegatedRecovery, false}, {quickCreateSquad, false}, {autopilotOwnCopy, false},
	} {
		for _, change := range []matrixScenario{definitionUnshared, definitionArchived, grantRevoked} {
			t.Run(tc.entry.name+"/"+change.name, func(t *testing.T) {
				m := newSharedAgentMatrix(t)
				source, personal := m.source, m.leader
				if tc.worker {
					source, personal = m.workerSource, m.worker
				}
				start := tc.entry.prepare(t, m)
				before := m.runs(t)
				start()
				var queued string
				for id, run := range m.runs(t) {
					if _, old := before[id]; old {
						m.finishRun(t, id)
					} else if run.agent != personal || queued != "" {
						t.Fatalf("unexpected run on %s", m.name(run.agent))
					} else {
						queued = id
					}
				}
				if queued == "" {
					t.Fatal("no run was queued")
				}
				change.apply(t, m, source, personal)
				if id, _ := m.claim(t); id != "" {
					t.Fatal("the run was handed out after the change")
				}
				var status, reason string
				dbfx.QueryRow(t, "SELECT status, COALESCE(failure_reason,'') FROM agent_task_queue WHERE id=$1", queued).Scan(&status, &reason)
				if status != "failed" || reason != string(taskfailure.ReasonRuntimeAccessDenied) {
					t.Fatalf("refused run is %s (%s), want failed (%s)", status, reason, taskfailure.ReasonRuntimeAccessDenied)
				}
			})
		}
	}
}

// A guest's computer gets no work at all, whatever is queued for it.
func TestSharedAgentGuestComputerGetsNoRun(t *testing.T) {
	m := newSharedAgentMatrix(t)
	if r := m.assign(t, "squad", m.squad); r.status != http.StatusOK {
		t.Fatalf("assign squad: %d", r.status)
	}
	initiatorGuest.apply(t, m, m.source, m.leader)
	req := withURLParam(newRequestAs(m.user, http.MethodPost, "/api/daemon/runtimes/"+m.device+"/tasks/claim", nil), "runtimeId", m.device)
	testutil.Call(t, testHandler.ClaimTaskByRuntime, req).Want(http.StatusForbidden)
}

// checkSharedAgentGates compares the gate the web asks with the one bots,
// wakeups and autopilots ask. Both must give the wanted answer.
func checkSharedAgentGates(t *testing.T, scenario matrixScenario, ownCopy, want bool) {
	t.Helper()
	m := newSharedAgentMatrix(t)
	scenario.apply(t, m, m.source, m.leader)
	id := m.source
	if ownCopy {
		id = m.leader
	}
	a, err := testHandler.Queries.GetAgent(t.Context(), parseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	if got := testHandler.canInvokeAgent(t.Context(), a, "member", m.user, m.user, testWorkspaceID); got != want {
		t.Errorf("web gate = %v, want %v", got, want)
	}
	if got := service.CanMemberInvokeAgent(t.Context(), testHandler.Queries, a, parseUUID(m.user), a.WorkspaceID); got != want {
		t.Errorf("service gate = %v, want %v", got, want)
	}
}

func TestSharedAgentGatesAgree(t *testing.T) {
	for _, tc := range []struct {
		scenario matrixScenario
		want     bool
	}{{copyReady, true}, {initiatorGuest, false}} {
		t.Run("own copy/"+tc.scenario.name, func(t *testing.T) { checkSharedAgentGates(t, tc.scenario, true, tc.want) })
	}
}
