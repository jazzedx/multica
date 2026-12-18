package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestWorkflowInitiator(t *testing.T) {
	seedTestCatalog(t)
	lead, _ := addWorkflowTestMember(t, "lead")
	person, asPerson := addWorkflowTestMember(t, "initiator")
	agent := seededReadyAgentID(t)
	wf := createTestWorkflow(t, "Initiator "+workflowTestSuffix(), "in_progress")
	project := createWorkflowTestProject(t, "Initiator")
	setProjectWorkflow(t, project, map[string]any{"workflow_id": wf.ID}).Want(http.StatusOK)
	dbfx.Exec(t, "UPDATE project SET lead_type='member',lead_id=$1 WHERE id=$2", lead, project)
	handoff := map[string]any{"handler": map[string]any{"type": "initiator"}}
	setWorkflowHandoff(t, wf.ID, "done", handoff).Want(http.StatusBadRequest)
	setWorkflowHandoff(t, wf.ID, "in_progress", handoff).Want(http.StatusOK)

	check := func(id, want string) {
		t.Helper()
		status, kind, got := issueStatusAndAssignee(t, id)
		if status != "in_progress" || kind != "member" || got != want {
			t.Fatalf("got %q, %q %q, want in_progress, member %q", status, kind, got, want)
		}
	}
	create := func(asAgent bool) string {
		t.Helper()
		req := newRequest("POST", "/api/issues?workspace_id="+testWorkspaceID, map[string]any{
			"title": "Created at initiator step " + workflowTestSuffix(), "status": "in_progress", "project_id": project,
		})
		if asAgent {
			task := dbfx.Task(t, agent, testutil.Cols{
				"runtime_id": handlerTestRuntimeID(t), "status": "completed",
				"originator_user_id": person, "accountable_user_id": person,
				"originator_source": "direct_human", "trigger_evidence_kind": "chat",
			})
			req.Header.Set("X-Actor-Source", "task_token")
			req.Header.Set("X-Agent-ID", agent)
			req.Header.Set("X-Task-ID", task)
		} else {
			req = asPerson(req)
		}
		var created IssueResponse
		testutil.Call(t, testHandler.CreateIssue, req).Want(http.StatusCreated).JSON(&created)
		return created.ID
	}
	check(create(false), person)
	check(create(true), person)
	move := func(creatorType, creator, requester, override string) string {
		t.Helper()
		cols := testutil.Cols{"status": "todo", "project_id": project, "creator_type": creatorType, "creator_id": creator, "assignee_type": "member", "assignee_id": testUserID}
		if requester != "" {
			cols["requester_user_id"] = requester
		}
		id := dbfx.Issue(t, "Request review", cols)
		patch := map[string]any{"status": "in_progress"}
		if override != "" {
			patch["assignee_type"] = "member"
			patch["assignee_id"] = override
		}
		updateIssueForTest(t, id, patch).Want(http.StatusOK)
		return id
	}
	check(move("member", person, "", ""), person)
	check(move("agent", agent, person, ""), person)
	check(move("agent", agent, "", ""), lead)
	check(move("member", person, "", testUserID), testUserID)
	dbfx.Exec(t, "UPDATE project SET visibility='private' WHERE id=$1", project)
	dbfx.Exec(t, `INSERT INTO project_member (workspace_id, project_id, user_id, added_by)
		VALUES ($1,$2,$3,$3), ($1,$2,$4,$3) ON CONFLICT DO NOTHING`, testWorkspaceID, project, testUserID, lead)
	dbfx.Cleanup(t, "DELETE FROM project_member WHERE project_id=$1", project)
	check(move("agent", agent, person, ""), lead)
	dbfx.Exec(t, "UPDATE project SET visibility='workspace' WHERE id=$1", project)
	dbfx.Exec(t, "UPDATE member SET role='guest' WHERE workspace_id=$1 AND user_id=$2", testWorkspaceID, person)
	check(move("member", person, "", ""), lead)
	dbfx.Exec(t, "DELETE FROM member WHERE workspace_id=$1 AND user_id=$2", testWorkspaceID, person)
	check(move("member", person, "", ""), lead)
	check(move("agent", agent, person, ""), lead)
	dbfx.Exec(t, "UPDATE project SET lead_type=NULL,lead_id=NULL WHERE id=$1", project)
	check(move("agent", agent, person, ""), testUserID)
}
