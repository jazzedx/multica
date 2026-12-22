package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// The roster predates personal runtime slots. The leader is given the source
// IDs, while each delegated turn must run as the original member's own copy.
func (f sharedLeaderFlow) addWorker(t *testing.T, name string) (string, string) {
	t.Helper()
	author, err := testHandler.Queries.GetAgent(t.Context(), parseUUID(f.source))
	if err != nil {
		t.Fatal(err)
	}
	source := dbfx.Agent(t, name, uuidToString(author.RuntimeID), testutil.Cols{
		"owner_id": uuidToString(author.OwnerID), "permission_mode": "public_to",
		"share_definition": true, "instructions": "Work on " + name,
	})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "member", "target_id": testUserID})
	dbfx.SquadMember(t, f.squad, "agent", source)
	personal := dbfx.Agent(t, "My "+name, f.runtime, testutil.Cols{"definition_source_id": source})
	return source, personal
}

func (f sharedLeaderFlow) claim(t *testing.T) *AgentTaskResponse {
	t.Helper()
	req := withURLParam(newOwnerDaemonRequest(http.MethodPost, "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil), "runtimeId", f.runtime)
	req.Header.Set("X-Client-Capabilities", protocol.DaemonCapabilityWorkflowStatusRulesV1)
	var resp struct {
		Task *AgentTaskResponse `json:"task"`
	}
	testutil.Call(t, testHandler.ClaimTaskByRuntime, req).Want(http.StatusOK).JSON(&resp)
	if resp.Task == nil || resp.Task.Agent == nil {
		t.Fatal("missing task on personal runtime")
	}
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='running' WHERE id=$1", resp.Task.ID)
	return resp.Task
}

func TestWorkflowSharedSquadDelegation(t *testing.T) {
	f := newSharedLeaderFlow(t)
	front, myFront := f.addWorker(t, "Web")
	back, myBack := f.addWorker(t, "API")
	updateIssueForTest(t, f.issue, map[string]any{"status": "in_progress"}).Want(http.StatusOK)
	lead := f.claim(t)
	if lead.Agent.ID != f.personal || !lead.IsLeaderTask || !strings.Contains(lead.Agent.Instructions, front) || !strings.Contains(lead.Agent.Instructions, back) {
		t.Fatal("leader did not receive the two shared roles")
	}
	dispatch := postAgentComment(t, f.issue, f.personal, lead.ID, map[string]any{
		"content": agentMention("Web", front) + " and " + agentMention("API", back),
	})
	for _, id := range []string{front, back} {
		if got := findCommentOutcome(t, dispatch.TriggerOutcomes, id); got.Status != DispatchQueued {
			t.Fatalf("expected both roles to start: %+v", dispatch.TriggerOutcomes)
		}
	}
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed', completed_at=now() WHERE id=$1", lead.ID)
	expected := map[string]string{myFront: front, myBack: back}
	var worker *AgentTaskResponse
	for range 2 {
		worker = f.claim(t)
		id, ok := expected[worker.Agent.ID]
		task, err := testHandler.Queries.GetAgentTask(t.Context(), parseUUID(worker.ID))
		if !ok || err != nil || task.IsLeaderTask || task.SquadID != parseUUID(f.squad) ||
			task.OriginatorUserID != parseUUID(testUserID) || task.DelegatedFromTaskID != parseUUID(lead.ID) ||
			service.SquadDefinitionSource(task) != parseUUID(id) || !strings.Contains(worker.Agent.Instructions, "Work on ") ||
			!strings.Contains(worker.Agent.Instructions, "Delivery") {
			t.Fatalf("unexpected worker %s, squad %s: %v", worker.Agent.ID, uuidToString(task.SquadID), err)
		}
		if run, _, ok := testHandler.relayGitRunForOperation(t.Context(), worker.ID, true, "fetch"); !ok || run.User != testUserID {
			t.Fatal("worker checkout did not retain the original member")
		}
		delete(expected, worker.Agent.ID)
	}
	postAgentComment(t, f.issue, worker.Agent.ID, worker.ID, map[string]any{"content": "Ready for review.", "parent_id": dispatch.ID})
	if n := countQueuedCommentTriggerTasks(t, f.issue, f.personal); n != 1 {
		t.Fatalf("worker response queued %d personal leader turns, want 1", n)
	}
	next := f.claim(t)
	if !next.IsLeaderTask || next.Agent.ID != f.personal || !strings.Contains(next.Agent.Instructions, "## Squad Roster") {
		t.Fatal("worker response lost the personal leader role")
	}
	testutil.Call(t, testHandler.RecordSquadLeaderEvaluation, evaluationRequest(f.issue, f.personal, next.ID, "action")).Want(http.StatusCreated)
}

func TestWorkflowSharedSquadMemberHandoff(t *testing.T) {
	f := newSharedLeaderFlow(t)
	dbfx.Exec(t, "UPDATE squad SET handoff_mode='direct' WHERE id=$1", f.squad)
	web, myWeb := f.addWorker(t, "Web")
	api, myAPI := f.addWorker(t, "API")
	updateIssueForTest(t, f.issue, map[string]any{"status": "in_progress"}).Want(http.StatusOK)
	lead := f.claim(t)
	dispatch := postAgentComment(t, f.issue, f.personal, lead.ID, map[string]any{"content": agentMention("Web", web)})
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed', completed_at=now() WHERE id=$1", lead.ID)
	first := f.claim(t)
	second := postAgentComment(t, f.issue, myWeb, first.ID, map[string]any{"parent_id": dispatch.ID, "content": agentMention("API", api)})
	if got := findCommentOutcome(t, second.TriggerOutcomes, api); got.Status != DispatchQueued {
		t.Fatalf("member handoff: %+v", got)
	}
	worker := f.claim(t)
	if worker.Agent.ID != myAPI || worker.IsLeaderTask {
		t.Fatal("member handoff did not use the second personal worker")
	}
	reply := postAgentComment(t, f.issue, myAPI, worker.ID, map[string]any{
		"parent_id": second.ID, "content": agentMention("Lead", f.source) + " [@Delivery](mention://squad/" + f.squad + ")",
	})
	for _, id := range []string{f.source, f.squad} {
		if got := findCommentOutcome(t, reply.TriggerOutcomes, id); got.Status != DispatchQueued && got.Status != DispatchCoalesced {
			t.Errorf("explicit reply to the leader: %+v", got)
		}
	}
	if n := countQueuedCommentTriggerTasks(t, f.issue, f.personal); n != 1 {
		t.Fatalf("expected one personal leader task, got %d", n)
	}
	log := (squadHandoffFixture{issueID: f.issue}).handoffs(t)
	if len(log) != 3 || log[0]["kind"] != "leader" || log[0]["to_id"] != f.personal ||
		log[1]["kind"] != "member" || log[1]["to_id"] != myAPI || log[2]["kind"] != "dispatch" || log[2]["to_id"] != myWeb {
		t.Fatalf("handoffs do not match the agents that ran: %+v", log)
	}
}

func TestWorkflowSharedSquadRevocation(t *testing.T) {
	f := newSharedLeaderFlow(t)
	role, myWorker := f.addWorker(t, "Review")
	updateIssueForTest(t, f.issue, map[string]any{"status": "in_progress"}).Want(http.StatusOK)
	lead := f.claim(t)
	dispatch := postAgentComment(t, f.issue, f.personal, lead.ID, map[string]any{"content": agentMention("Review", role)})
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed', completed_at=now() WHERE id=$1", lead.ID)
	worker := f.claim(t)
	dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", role)
	if _, _, allowed := testHandler.relayGitRunForOperation(t.Context(), worker.ID, true, "fetch"); allowed {
		t.Fatal("revoked worker retained checkout access")
	}
	postAgentComment(t, f.issue, myWorker, worker.ID, map[string]any{"parent_id": dispatch.ID, "content": "Request review."})
	if n := countQueuedCommentTriggerTasks(t, f.issue, f.personal); n != 0 {
		t.Fatal("revoked worker restarted the personal leader")
	}
}

func TestWorkflowSharedSquadWorkerGuards(t *testing.T) {
	for _, tc := range []string{"missing copy", "ambiguous copy", "foreign computer", "revoked worker", "revoked leader", "removed worker"} {
		t.Run(tc, func(t *testing.T) {
			f := newSharedLeaderFlow(t)
			role, copyID := f.addWorker(t, "Review")
			updateIssueForTest(t, f.issue, map[string]any{"status": "in_progress"}).Want(http.StatusOK)
			lead := f.claim(t)
			switch tc {
			case "missing copy":
				dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", copyID)
			case "ambiguous copy":
				dbfx.Agent(t, "Another review", f.runtime, testutil.Cols{"definition_source_id": role})
			case "foreign computer":
				dbfx.Exec(t, "UPDATE agent SET runtime_id=(SELECT runtime_id FROM agent WHERE id=$2) WHERE id=$1", copyID, role)
			case "revoked worker":
				dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", role)
			case "revoked leader":
				dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", f.source)
			case "removed worker":
				dbfx.Exec(t, "DELETE FROM squad_member WHERE squad_id=$1 AND member_id=$2", f.squad, role)
			}
			created := postAgentComment(t, f.issue, f.personal, lead.ID, map[string]any{"content": agentMention("Review", role)})
			if got := findCommentOutcome(t, created.TriggerOutcomes, role); got.Status != DispatchBlocked {
				t.Fatalf("unsafe handoff: %+v", got)
			}
			if n := dbfx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND id<>$2", f.issue, lead.ID); n != 0 {
				t.Fatalf("invalid handoff created %d tasks", n)
			}
		})
	}
}
