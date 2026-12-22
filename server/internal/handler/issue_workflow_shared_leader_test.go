package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type sharedLeaderFlow struct {
	issue, squad, source, personal, runtime string
}

func newSharedLeaderFlow(t *testing.T) sharedLeaderFlow {
	t.Helper()
	seedTestCatalog(t)
	owner := dbfx.User(t, "Role author", workflowTestSuffix()+"@multica.test")
	dbfx.Member(t, testWorkspaceID, owner, "member")
	source := dbfx.Agent(t, "Lead role", dbfx.Runtime(t, "Author runtime", testutil.Cols{"owner_id": owner}), testutil.Cols{
		"owner_id": owner, "permission_mode": "public_to", "instructions": "Coordinate this stage.",
	})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "member", "target_id": testUserID})
	squad := dbfx.Squad(t, "Delivery", source, testutil.Cols{"creator_id": owner})
	dbfx.SquadMember(t, squad, "agent", source, testutil.Cols{"role": "leader"})
	wf := createTestWorkflow(t, "Shared leader "+workflowTestSuffix(), "in_progress")
	project := createWorkflowTestProject(t, "Private delivery")
	setProjectWorkflow(t, project, map[string]any{"workflow_id": wf.ID}).Want(http.StatusOK)
	setWorkflowHandoff(t, wf.ID, "in_progress", map[string]any{
		"handler": map[string]any{"type": "squad", "id": squad}, "instructions": "Run delivery.",
	}).Want(http.StatusOK)

	// The stored squad still names the original leader after sharing its definition.
	dbfx.Exec(t, "UPDATE agent SET share_definition=true WHERE id=$1", source)
	dbfx.Exec(t, "UPDATE project SET visibility='private' WHERE id=$1", project)
	dbfx.Exec(t, "INSERT INTO project_member (workspace_id, project_id, user_id, added_by) VALUES ($1,$2,$3,$3) ON CONFLICT DO NOTHING", testWorkspaceID, project, testUserID)
	dbfx.Cleanup(t, "DELETE FROM project_member WHERE project_id=$1", project)
	runtime := createClaimReclaimRuntime(t, t.Context(), "Personal runtime")
	personal := dbfx.Agent(t, "My lead", runtime, testutil.Cols{"definition_source_id": source})
	issue := dbfx.Issue(t, "Squad handoff", testutil.Cols{"project_id": project, "assignee_type": "member", "assignee_id": testUserID})
	return sharedLeaderFlow{issue, squad, source, personal, runtime}
}

func (f sharedLeaderFlow) preview(t *testing.T) *testutil.Response {
	t.Helper()
	req := withURLParam(newRequest(http.MethodGet, "/api/issues/"+f.issue+"/workflow-handoff?status=in_progress", nil), "id", f.issue)
	return testutil.Call(t, testHandler.PreviewWorkflowHandoff, req)
}

func TestWorkflowSharedLeaderHandoff(t *testing.T) {
	for _, actor := range []string{"member", "agent", "batch"} {
		t.Run(actor, func(t *testing.T) {
			f := newSharedLeaderFlow(t)
			var preview WorkflowHandoffPreviewResponse
			f.preview(t).Want(http.StatusOK).JSON(&preview)
			if !preview.Handoff || preview.HandlerType != "squad" || preview.HandlerID != f.squad {
				t.Fatalf("unexpected preview: %+v", preview)
			}
			triggers := previewIssueTrigger(t, map[string]any{"issue_ids": []string{f.issue}, "status": "in_progress"})
			if len(triggers.Triggers) != 1 || triggers.Triggers[0].AgentID != f.personal {
				t.Fatalf("trigger preview = %+v", triggers)
			}
			move := map[string]any{"status": "in_progress"}
			var response IssueResponse
			switch actor {
			case "agent":
				run := dbfx.Task(t, f.personal, testutil.Cols{"issue_id": f.issue, "runtime_id": f.runtime, "status": "running", "workflow_step": "todo", "originator_user_id": testUserID, "accountable_user_id": testUserID})
				agentUpdateIssue(t, f.issue, f.personal, run, move).Want(http.StatusOK).JSON(&response)
				dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed',completed_at=now() WHERE id=$1", run)
			case "batch":
				code, result, body := batchUpdate(t, map[string]any{"issue_ids": []string{f.issue}, "updates": move})
				if code != http.StatusOK || result.Updated != 1 {
					t.Fatalf("batch response %d: %s", code, body)
				}
			default:
				updateIssueForTest(t, f.issue, move).Want(http.StatusOK).JSON(&response)
			}
			if actor != "batch" && (response.RunOutcome == nil || response.RunOutcome.Status != DispatchQueued || response.RunOutcome.TargetID != f.squad) {
				t.Fatalf("wrong run outcome: %+v", response.RunOutcome)
			}
			status, kind, id := issueStatusAndAssignee(t, f.issue)
			if status != "in_progress" || kind != "squad" || id != f.squad {
				t.Fatalf("handoff left %s %s/%s", status, kind, id)
			}
			updateIssueForTest(t, f.issue, move).Want(http.StatusOK)
			tasks, err := testHandler.Queries.ListActiveTasksByIssue(t.Context(), parseUUID(f.issue))
			if err != nil || len(tasks) != 1 {
				t.Fatalf("want one leader run, got %d: %v", len(tasks), err)
			}
			task := tasks[0]
			if task.AgentID != parseUUID(f.personal) || task.RuntimeID != parseUUID(f.runtime) || task.OriginatorUserID != parseUUID(testUserID) ||
				task.SquadID != parseUUID(f.squad) || task.UsageSquadID != task.SquadID || !task.IsLeaderTask || task.WorkflowStep.String != "in_progress" {
				t.Fatalf("wrong handoff task: agent=%s runtime=%s leader=%v step=%s", uuidToString(task.AgentID), uuidToString(task.RuntimeID), task.IsLeaderTask, task.WorkflowStep.String)
			}
			claim := withURLParam(newOwnerDaemonRequest(http.MethodPost, "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil), "runtimeId", f.runtime)
			claim.Header.Set("X-Client-Capabilities", protocol.DaemonCapabilityWorkflowStatusRulesV1)
			var resp struct {
				Task *AgentTaskResponse `json:"task"`
			}
			testutil.Call(t, testHandler.ClaimTaskByRuntime, claim).Want(http.StatusOK).JSON(&resp)
			if resp.Task == nil || resp.Task.ID != uuidToString(task.ID) || !resp.Task.IsLeaderTask || resp.Task.Agent == nil ||
				!strings.Contains(resp.Task.Agent.Instructions, "## Squad Roster") || !strings.Contains(resp.Task.Agent.Instructions, "Coordinate this stage.") ||
				resp.Task.ProjectWorkflow == nil || !strings.Contains(resp.Task.ProjectWorkflow.Brief, "Run delivery.") {
				t.Fatalf("leader did not receive roster, definition and step: %+v", resp.Task)
			}
			taskID := uuidToString(task.ID)
			dbfx.Exec(t, "UPDATE agent_task_queue SET status='running' WHERE id=$1", taskID)
			testutil.Call(t, testHandler.RecordSquadLeaderEvaluation, evaluationRequest(f.issue, f.personal, taskID, "action")).Want(http.StatusCreated)
			if got, _, ok := testHandler.relayGitRunForOperation(t.Context(), taskID, true, "fetch"); !ok || got.User != testUserID {
				t.Fatalf("expected only the requester's own checkout, got allowed=%t user=%q", ok, got.User)
			}
			// Revocation after claim must end both the role and checkout grant.
			dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", f.source)
			testutil.Call(t, testHandler.RecordSquadLeaderEvaluation, evaluationRequest(f.issue, f.personal, taskID, "action")).Want(http.StatusForbidden)
			if _, _, ok := testHandler.relayGitRunForOperation(t.Context(), taskID, true, "fetch"); ok {
				t.Fatal("checkout still allowed after revocation")
			}
		})
	}
}

func (f sharedLeaderFlow) saveAgentStep(t *testing.T, status int) {
	t.Helper()
	var project string
	dbfx.QueryRow(t, "SELECT project_id::text FROM issue WHERE id=$1", f.issue).Scan(&project)
	setColumnHandoff(t, project, "in_progress", handToAgent(f.source, "Run the shared role.")).Want(status)
}

func TestWorkflowSharedAgentStep(t *testing.T) {
	f := newSharedLeaderFlow(t)
	dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", f.personal)
	f.saveAgentStep(t, http.StatusOK)
	f.preview(t).Want(http.StatusConflict)
	dbfx.Exec(t, "UPDATE agent SET archived_at=NULL WHERE id=$1", f.personal)
	var preview WorkflowHandoffPreviewResponse
	f.preview(t).Want(http.StatusOK).JSON(&preview)
	if preview.HandlerID != f.personal || preview.HandlerType != "agent" {
		t.Fatalf("unexpected step: %+v", preview)
	}
	updateIssueForTest(t, f.issue, map[string]any{"status": "in_progress"}).Want(http.StatusOK)
	_, kind, id := issueStatusAndAssignee(t, f.issue)
	if kind != "agent" || id != f.personal || taskCountFor(t, f.issue, f.source) != 0 {
		t.Fatalf("unexpected assignee: %s/%s", kind, id)
	}
	run := f.claim(t)
	if run.Agent.ID != f.personal || run.IsLeaderTask || !strings.Contains(run.Agent.Instructions, "Coordinate this stage.") {
		t.Fatal("expected the personal agent with the shared instructions")
	}
}

func TestWorkflowSharedAgentSaveRequiresGrant(t *testing.T) {
	f := newSharedLeaderFlow(t)
	dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", f.source)
	f.saveAgentStep(t, http.StatusForbidden)
}

func TestWorkflowSharedLeaderPreflight(t *testing.T) {
	for _, tc := range []struct {
		name, code string
		status     int
		change     func(*testing.T, sharedLeaderFlow)
	}{
		{"missing", "workflow_squad_setup", http.StatusConflict, func(t *testing.T, f sharedLeaderFlow) {
			dbfx.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", f.personal)
		}},
		{"ambiguous", "workflow_squad_setup", http.StatusConflict, func(t *testing.T, f sharedLeaderFlow) {
			dbfx.Agent(t, "Second copy", f.runtime, testutil.Cols{"definition_source_id": f.source})
		}},
		{"unbound", "workflow_squad_setup", http.StatusConflict, func(t *testing.T, f sharedLeaderFlow) {
			dbfx.Exec(t, "UPDATE agent SET runtime_id=NULL WHERE id=$1", f.personal)
		}},
		{"foreign computer", "workflow_squad_setup", http.StatusConflict, func(t *testing.T, f sharedLeaderFlow) {
			dbfx.Exec(t, "UPDATE agent_runtime SET owner_id=(SELECT owner_id FROM agent WHERE id=$2),visibility='public' WHERE id=$1", f.runtime, f.source)
		}},
		{"offline", "workflow_squad_offline", http.StatusConflict, func(t *testing.T, f sharedLeaderFlow) {
			dbfx.Exec(t, "UPDATE agent_runtime SET status='offline' WHERE id=$1", f.runtime)
		}},
		{"grant revoked", "workflow_squad_forbidden", http.StatusForbidden, func(t *testing.T, f sharedLeaderFlow) {
			dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", f.source)
		}},
		{"different requester", "workflow_squad_forbidden", http.StatusForbidden, func(t *testing.T, f sharedLeaderFlow) {
			person, _ := addWorkflowTestMember(t, "different")
			dbfx.Exec(t, "UPDATE issue SET creator_id=$2 WHERE id=$1", f.issue, person)
		}},
	} {
		for _, kind := range []string{"squad", "agent"} {
			t.Run(kind+"/"+tc.name, func(t *testing.T) {
				f := newSharedLeaderFlow(t)
				if kind == "agent" {
					f.saveAgentStep(t, http.StatusOK)
				}
				f.preview(t).Want(http.StatusOK)
				tc.change(t, f)
				for _, response := range []*testutil.Response{f.preview(t), updateIssueForTest(t, f.issue, map[string]any{"status": "in_progress"})} {
					var body struct{ Code string }
					response.Want(tc.status).JSON(&body)
					if want := strings.Replace(tc.code, "squad", kind, 1); body.Code != want {
						t.Fatalf("want %s, got %q", want, body.Code)
					}
				}
				status, kind, id := issueStatusAndAssignee(t, f.issue)
				if status != "todo" || kind != "member" || id != testUserID {
					t.Fatalf("blocked move changed the issue: %s %s/%s", status, kind, id)
				}
				tasks, err := testHandler.Queries.ListActiveTasksByIssue(t.Context(), parseUUID(f.issue))
				if err != nil || len(tasks) != 0 {
					t.Fatalf("blocked move queued a task: %d, %v", len(tasks), err)
				}
			})
		}
	}
}

func TestWorkflowSharedLeaderRejectsUnrelatedRun(t *testing.T) {
	f := newSharedLeaderFlow(t)
	move := map[string]any{"status": "in_progress"}
	for _, attempt := range []struct{ issue, status string }{
		{dbfx.Issue(t, "Another issue"), "running"},
		{f.issue, "completed"},
	} {
		run := dbfx.Task(t, f.personal, testutil.Cols{"issue_id": attempt.issue, "runtime_id": f.runtime, "status": attempt.status, "originator_user_id": testUserID, "accountable_user_id": testUserID})
		agentUpdateIssue(t, f.issue, f.personal, run, move).Want(http.StatusForbidden)
	}
	// Direct invocation of the author's agent must still be denied.
	updateIssueForTest(t, f.issue, map[string]any{"assignee_type": "agent", "assignee_id": f.source}).Want(http.StatusForbidden)
}

func TestWorkflowSharedLeaderRechecksBeforeClaim(t *testing.T) {
	for _, change := range []string{"rotate", "revoke", "ambiguous"} {
		t.Run(change, func(t *testing.T) {
			f := newSharedLeaderFlow(t)
			updateIssueForTest(t, f.issue, map[string]any{"status": "in_progress"}).Want(http.StatusOK)
			switch change {
			case "rotate":
				next := dbfx.Agent(t, "Replacement", f.runtime)
				dbfx.Exec(t, "UPDATE squad SET leader_id=$2 WHERE id=$1", f.squad, next)
			case "revoke":
				dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", f.source)
			case "ambiguous":
				dbfx.Agent(t, "Extra copy", f.runtime, testutil.Cols{"definition_source_id": f.source})
			}
			claim := withURLParam(newOwnerDaemonRequest(http.MethodPost, "/api/daemon/runtimes/"+f.runtime+"/tasks/claim", nil), "runtimeId", f.runtime)
			resp := testutil.Call(t, testHandler.ClaimTaskByRuntime, claim).Want(http.StatusOK)
			if strings.TrimSpace(resp.Body.String()) != `{"task":null}` {
				t.Fatal("an invalid personal leader received a task")
			}
			var status string
			dbfx.QueryRow(t, "SELECT status FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2", f.issue, f.personal).Scan(&status)
			if status != "failed" {
				t.Fatalf("expected the rejected claim to be settled, got %s", status)
			}
		})
	}
}

func TestWorkflowSharedLeaderRegularMember(t *testing.T) {
	f := newSharedLeaderFlow(t)
	person, asMember := addWorkflowTestMember(t, "requester")
	runtime := dbfx.Runtime(t, "Member computer", testutil.Cols{"owner_id": person})
	personal := dbfx.Agent(t, "Member copy", runtime, testutil.Cols{"owner_id": person, "definition_source_id": f.source})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": f.source, "target_type": "member", "target_id": person})
	dbfx.Exec(t, "UPDATE issue SET creator_id=$2, assignee_id=$2 WHERE id=$1", f.issue, person)
	request := func(method string) *testutil.Response {
		path := "/api/issues/" + f.issue
		if method == http.MethodGet {
			return testutil.Call(t, testHandler.PreviewWorkflowHandoff, asMember(withURLParam(newRequest(method, path+"/workflow-handoff?status=in_progress", nil), "id", f.issue)))
		}
		return testutil.Call(t, testHandler.UpdateIssue, asMember(withURLParam(newRequest(method, path, map[string]any{"status": "in_progress"}), "id", f.issue)))
	}
	// Reading the shared role never grants access to a private project.
	request(http.MethodGet).Want(http.StatusNotFound)
	request(http.MethodPut).Want(http.StatusNotFound)
	dbfx.Exec(t, "INSERT INTO project_member (workspace_id, project_id, user_id, added_by) SELECT workspace_id, project_id, $2, $2 FROM issue WHERE id=$1", f.issue, person)
	request(http.MethodGet).Want(http.StatusOK)
	request(http.MethodPut).Want(http.StatusOK)
	tasks, err := testHandler.Queries.ListActiveTasksByIssue(t.Context(), parseUUID(f.issue))
	if err != nil || len(tasks) != 1 || tasks[0].AgentID != parseUUID(personal) || tasks[0].RuntimeID != parseUUID(runtime) || tasks[0].OriginatorUserID != parseUUID(person) || !tasks[0].IsLeaderTask {
		t.Fatalf("wrong leader for regular member: count=%d err=%v", len(tasks), err)
	}
}
