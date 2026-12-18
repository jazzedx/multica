package handler

import (
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// Sharing an agent's definition makes it run only for its owner, so it is
// refused while the agent still runs for other people, and a sharing agent
// cannot be wired back into a squad slot that serves everyone.
func TestShareDefinitionRefusedWhileAgentRunsForOthers(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	h := testHandler
	authorRT, author, member := runtimeVisibilityFixture(t)
	agent := dbfx.Agent(t, "lead to share", authorRT, testutil.Cols{"owner_id": author, "permission_mode": "public_to", "visibility": "workspace"})
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": agent, "target_type": "workspace", "target_id": testWorkspaceID})
	squad := createSquadAs(t, author, "share blocker squad", agent)

	share := func(status int) []agentDefinitionUsage {
		t.Helper()
		req := withURLParam(newRequestAs(author, "PATCH", "/api/agents/"+agent, map[string]any{"share_definition": true}), "id", agent)
		resp := testutil.Call(t, h.UpdateAgent, req).Want(status)
		var body struct {
			Code   string                 `json:"code"`
			Usages []agentDefinitionUsage `json:"usages"`
		}
		if status == 409 {
			resp.JSON(&body)
			if body.Code != agentDefinitionInUseCode {
				t.Fatalf("code = %q", body.Code)
			}
		}
		return body.Usages
	}
	shared := func() bool {
		var v bool
		dbfx.QueryRow(t, "SELECT share_definition FROM agent WHERE id=$1", agent).Scan(&v)
		return v
	}

	if usages := share(409); len(usages) != 1 || usages[0].Kind != "squad_leader" || usages[0].ID != squad.ID {
		t.Fatalf("squad leader usage: %+v", usages)
	}
	if shared() {
		t.Fatal("refused share was saved")
	}
	// The member can still hand work to the squad: its leader stays invocable.
	leader, err := h.Queries.GetAgent(t.Context(), parseUUID(agent))
	if err != nil {
		t.Fatal(err)
	}
	if !h.canInvokeAgent(t.Context(), leader, "member", member, member, testWorkspaceID) {
		t.Fatal("member lost access to the squad leader")
	}

	dbfx.Exec(t, "UPDATE squad SET archived_at=now() WHERE id=$1", squad.ID)
	dbfx.Insert(t, "issue_workflow", testutil.Cols{
		"workspace_id":       testWorkspaceID,
		"name":               "share blocker workflow",
		"initial_status_key": "todo",
		"steps":              `[{"status_key":"todo","handler":{"type":"agent","id":"` + agent + `"}}]`,
	})
	if usages := share(409); len(usages) != 1 || usages[0].Kind != "workflow" {
		t.Fatalf("workflow usage: %+v", usages)
	}
	dbfx.Exec(t, "DELETE FROM issue_workflow WHERE workspace_id=$1 AND name='share blocker workflow'", testWorkspaceID)
	share(200)
	if !shared() {
		t.Fatal("share was not saved")
	}

	// Workflows and Autopilots refuse the sharing agent too, even for its
	// owner: they would run it for everyone else.
	wfSteps := []map[string]any{
		{"status_key": "backlog"},
		{"status_key": "todo", "handler": map[string]any{"type": "agent", "id": agent}},
		{"status_key": "in_progress"},
		{"status_key": "in_review"},
		{"status_key": "done"},
		{"status_key": "cancelled"},
	}
	req := newRequestAs(author, "POST", "/api/issue-workflows?workspace_id="+testWorkspaceID, map[string]any{"name": "shared step workflow", "steps": wfSteps})
	testutil.Call(t, h.CreateIssueWorkflow, req).Want(400)
	req = newRequestAs(author, "POST", "/api/autopilots?workspace_id="+testWorkspaceID, map[string]any{
		"title":          "shared assignee autopilot",
		"assignee_type":  "agent",
		"assignee_id":    agent,
		"execution_mode": "create_issue",
	})
	testutil.Call(t, h.CreateAutopilot, req).Want(400)

	req = squadScopeReq(author, "POST", "/api/squads", map[string]any{"name": "shared lead", "leader_id": agent}, nil)
	testutil.Call(t, h.CreateSquad, req).Want(400)

	other := dbfx.Agent(t, "other lead", authorRT, testutil.Cols{"owner_id": author})
	open := createSquadAs(t, author, "open squad", other)
	req = squadScopeReq(author, "POST", "/api/squads/"+open.ID+"/members", map[string]any{"member_type": "agent", "member_id": agent}, map[string]string{"id": open.ID})
	testutil.Call(t, h.AddSquadMember, req).Want(400)
	req = squadScopeReq(author, "PATCH", "/api/squads/"+open.ID, map[string]any{"leader_id": agent}, map[string]string{"id": open.ID})
	testutil.Call(t, h.UpdateSquad, req).Want(400)
}
