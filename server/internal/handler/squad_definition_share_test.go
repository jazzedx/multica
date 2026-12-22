package handler

import (
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestShareDefinitionWithSquadLeader(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	h := testHandler
	author := dbfx.User(t, "Leader author", workflowTestSuffix()+"@multica.test")
	member := dbfx.User(t, "Leader user", workflowTestSuffix()+"@multica.test")
	dbfx.Member(t, testWorkspaceID, author, "member")
	dbfx.Member(t, testWorkspaceID, member, "member")
	authorRT := dbfx.Runtime(t, "author machine", testutil.Cols{"owner_id": author})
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

	// An ordinary worker slot still runs the agent directly.
	other := dbfx.Agent(t, "other lead", authorRT, testutil.Cols{"owner_id": author})
	open := createSquadAs(t, author, "open squad", other)
	dbfx.SquadMember(t, open.ID, "agent", agent, nil)
	if usages := share(409); len(usages) != 1 || usages[0].Kind != "squad_member" || usages[0].ID != open.ID || shared() {
		t.Fatalf("worker usage: %+v", usages)
	}
	dbfx.Exec(t, "DELETE FROM squad_member WHERE squad_id=$1 AND member_id=$2", open.ID, agent)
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

	// A workflow records a shared role. Autopilots have no interactive
	// requester, so they still refuse it.
	wfSteps := []map[string]any{
		{"status_key": "backlog"},
		{"status_key": "todo", "handler": map[string]any{"type": "agent", "id": agent}},
		{"status_key": "in_progress"},
		{"status_key": "in_review"},
		{"status_key": "done"},
		{"status_key": "cancelled"},
	}
	req := newRequestAs(author, "POST", "/api/issue-workflows?workspace_id="+testWorkspaceID, map[string]any{"name": "shared step workflow", "steps": wfSteps})
	testutil.Call(t, h.CreateIssueWorkflow, req).Want(201)
	req = newRequestAs(author, "POST", "/api/autopilots?workspace_id="+testWorkspaceID, map[string]any{
		"title":          "shared assignee autopilot",
		"assignee_type":  "agent",
		"assignee_id":    agent,
		"execution_mode": "create_issue",
	})
	testutil.Call(t, h.CreateAutopilot, req).Want(400)

	createSquadAs(t, author, "shared lead", agent)
	createSquadAs(t, member, "shared by a member", agent)
	leader, err := h.Queries.GetAgent(t.Context(), parseUUID(agent))
	if err != nil || h.canInvokeAgent(t.Context(), leader, "member", member, member, testWorkspaceID) {
		t.Fatal("sharing a leader granted direct use of its author's agent")
	}
	check := squadScopeReq(member, "GET", "/api/squads/"+squad.ID+"/personal-setup", nil, map[string]string{"id": squad.ID})
	var result struct {
		Missing []squadSetupItem `json:"missing"`
	}
	testutil.Call(t, h.SquadPersonalSetup, check).Want(200).JSON(&result)
	if len(result.Missing) != 1 || result.Missing[0].ID != agent {
		t.Fatalf("expected personal leader setup: %+v", result)
	}
	dbfx.Cleanup(t, "DELETE FROM agent WHERE definition_source_id=$1 AND owner_id=$2", agent, member)
	bind := func(runtime string, status int) {
		t.Helper()
		req := newRequestAs(member, "POST", "/api/agents", map[string]string{"name": "my leader", "permission_mode": "private", "runtime_id": runtime, "definition_source_id": agent, "definition_squad_id": squad.ID})
		testutil.Call(t, h.CreateAgent, req).Want(status)
	}
	bind(authorRT, 403)
	bind(dbfx.Runtime(t, "member computer", testutil.Cols{"owner_id": member}), 201)

	req = squadScopeReq(author, "POST", "/api/squads/"+open.ID+"/members", map[string]any{"member_type": "agent", "member_id": agent}, map[string]string{"id": open.ID})
	testutil.Call(t, h.AddSquadMember, req).Want(400)
	req = squadScopeReq(author, "PATCH", "/api/squads/"+open.ID, map[string]any{"leader_id": agent}, map[string]string{"id": open.ID})
	dbfx.SquadMember(t, open.ID, "agent", agent, testutil.Cols{"use_personal_runtime": true})
	remove := func(id string, status int) {
		t.Helper()
		r := squadScopeReq(author, "DELETE", "/api/squads/"+open.ID+"/members", map[string]any{"member_type": "agent", "member_id": id}, map[string]string{"id": open.ID})
		testutil.Call(t, h.RemoveSquadMember, r).Want(status)
	}
	remove(other, 400)
	testutil.Call(t, h.UpdateSquad, req).Want(200)
	remove(strings.ToUpper(agent), 400)
	remove(other, 204)
	dbfx.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", agent)
	req = squadScopeReq(member, "POST", "/api/squads", map[string]any{"name": "unavailable", "leader_id": agent}, nil)
	testutil.Call(t, h.CreateSquad, req).Want(403)
}

func TestSharedSquadLeaderOrdinaryWorkerReply(t *testing.T) {
	f := newSharedLeaderFlow(t)
	worker := dbfx.Agent(t, "Worker", f.runtime)
	dbfx.SquadMember(t, f.squad, "agent", worker)
	updateIssueForTest(t, f.issue, map[string]any{"assignee_type": "squad", "assignee_id": f.squad}).Want(200)
	lead := f.claim(t)
	delegation := postAgentComment(t, f.issue, f.personal, lead.ID, map[string]any{"content": agentMention("Worker", worker)})
	dbfx.Exec(t, "UPDATE agent_task_queue SET status='completed', completed_at=now() WHERE id=$1", lead.ID)
	work := f.claim(t)
	if work.Agent.ID != worker || work.IsLeaderTask {
		t.Fatal("ordinary worker did not receive the delegation")
	}
	reply := postAgentComment(t, f.issue, worker, work.ID, map[string]any{"parent_id": delegation.ID, "content": agentMention("Lead", f.source) + " Ready for review."})
	if got := findCommentOutcome(t, reply.TriggerOutcomes, f.source); got.Status != DispatchQueued {
		t.Fatalf("expected an authorized reply, got %+v", got)
	}
	if n := countQueuedCommentTriggerTasks(t, f.issue, f.personal); n != 1 {
		t.Fatalf("got %d personal replies", n)
	}
}

func TestSharedSquadLeaderOwner(t *testing.T) {
	f := newSharedLeaderFlow(t)
	dbfx.Exec(t, "UPDATE agent SET owner_id=$1,runtime_id=$2 WHERE id=$3", testUserID, f.runtime, f.source)
	updateIssueForTest(t, f.issue, map[string]any{"assignee_type": "squad", "assignee_id": f.squad}).Want(200)
	task := f.claim(t)
	if task.Agent.ID != f.source || !task.IsLeaderTask {
		t.Fatal("the owner should run their own original leader")
	}
}

func TestSharedSquadLeaderRouting(t *testing.T) {
	for _, route := range []string{"create", "assignment", "squad mention", "leader mention", "plain comment"} {
		t.Run(route, func(t *testing.T) {
			f := newSharedLeaderFlow(t)
			if route == "create" {
				result := createIssueForTest(t, map[string]any{"title": "Issue for shared leader", "status": "todo", "assignee_type": "squad", "assignee_id": f.squad})
				if result.RunOutcome == nil || result.RunOutcome.Status != DispatchQueued {
					t.Fatalf("create run outcome: %+v", result.RunOutcome)
				}
				f.issue = result.ID
			} else if route == "assignment" {
				var result IssueResponse
				updateIssueForTest(t, f.issue, map[string]any{"assignee_type": "squad", "assignee_id": f.squad}).Want(200).JSON(&result)
				if result.RunOutcome == nil || result.RunOutcome.Status != DispatchQueued {
					t.Fatalf("run outcome: %+v", result.RunOutcome)
				}
			} else {
				dbfx.Exec(t, "UPDATE issue SET assignee_type='squad',assignee_id=$1 WHERE id=$2", f.squad, f.issue)
				body := "Please continue"
				switch route {
				case "squad mention":
					body = "@[Delivery](mention://squad/" + f.squad + ")"
				case "leader mention":
					body = agentMention("Lead", f.source)
				}
				postCommentForTest(t, f.issue, body).Want(201)
			}
			task := f.claim(t)
			row, err := testHandler.Queries.GetAgentTaskInWorkspace(t.Context(), db.GetAgentTaskInWorkspaceParams{ID: parseUUID(task.ID), WorkspaceID: parseUUID(testWorkspaceID)})
			if err != nil || task.Agent.ID != f.personal || !task.IsLeaderTask || row.SquadID != parseUUID(f.squad) ||
				row.OriginatorUserID != parseUUID(testUserID) || service.SquadDefinitionSource(row) != parseUUID(f.source) || !strings.Contains(task.Agent.Instructions, "## Squad Roster") {
				t.Fatalf("unexpected leader: %s, squad: %s, err: %v", task.Agent.ID, uuidToString(row.SquadID), err)
			}
		})
	}
}
