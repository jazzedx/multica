package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestWorkflowReuse(t *testing.T) {
	seedTestCatalog(t)
	resetDefaultWorkflow(t)
	ctx := context.Background()
	suffix := workflowTestSuffix()
	host := "https://gitlab-" + suffix + ".example.org"
	repo := host + "/team/app.git"
	conn := seedVCSConnection(t, ctx, withVCSBox(t), "gitlab", host)
	var prev []byte
	dbfx.QueryRow(t, "SELECT repos FROM workspace WHERE id=$1", testWorkspaceID).Scan(&prev)
	t.Cleanup(func() {
		dbfx.Exec(t, "UPDATE workspace SET repos=$1 WHERE id=$2", prev, testWorkspaceID)
		dbfx.Exec(t, "DELETE FROM vcs_connection WHERE id=$1", conn)
	})
	dbfx.Exec(t, "UPDATE workspace SET repos=jsonb_build_array(jsonb_build_object('url',$1::text)) WHERE id=$2", repo, testWorkspaceID)
	src := dbfx.Agent(t, "Worker "+suffix, testRuntimeID, testutil.Cols{
		"instructions": "Build safely", "custom_env": `{"SECRET":"not portable"}`, "custom_args": `["--private"]`, "runtime_config": `{"gateway":"private"}`,
		"model": "old-provider", "mcp_config": `{"private":"private"}`,
	})
	skill := dbfx.Insert(t, "skill", testutil.Cols{"workspace_id": testWorkspaceID, "name": "Review " + suffix, "content": "test", "created_by": testUserID})
	dbfx.InsertNoID(t, "agent_skill", testutil.Cols{"agent_id": src, "skill_id": skill, "enabled": false}, "agent_id=$1", src)
	rt := dbfx.Runtime(t, "Destination "+suffix)
	other := dbfx.User(t, "Other", "other-"+suffix+"@example.org")
	privateRuntime := dbfx.Runtime(t, "Private "+suffix, testutil.Cols{"owner_id": other})
	cache := withModelListStores(t)
	if err := cache.Put(ctx, rt, []ModelEntry{{ID: "target-model", Label: "Target"}}, nil, true); err != nil {
		t.Fatal(err)
	}
	server := uuid.NewString()
	dbfx.InsertNoID(t, "workspace_server", testutil.Cols{"workspace_id": testWorkspaceID, "id": server, "target": `{"name":"stage"}`, "credential": []byte("encrypted")}, "workspace_id=$1 AND id=$2", testWorkspaceID, server)
	flow := createTestWorkflowSteps(t, "Source "+suffix, []map[string]any{
		{"status_key": "todo", "handler": map[string]any{"type": "agent", "id": src}, "instructions": "Start", "next_status_key": "in_progress"},
		{"status_key": "in_progress", "handler": map[string]any{"type": "agent", "id": src}, "instructions": "Finish", "back_status_key": "todo", "next_status_key": "done"},
		{"status_key": "blocked"},
	})
	in := workflowReuseRequest{RequestID: uuid.NewString(), UpdatedAt: flow.UpdatedAt, Title: "Target " + suffix, Repository: repo, Ref: "release", RuntimeID: rt, ServerID: server, Service: "stage/app", Model: "target-model", Reviewed: true}
	call := func(data workflowReuseRequest) *httptest.ResponseRecorder {
		req := withURLParam(workflowRequest("POST", "/api/issue-workflows/"+flow.ID+"/reuse", data), "id", flow.ID)
		rec := httptest.NewRecorder()
		testHandler.ReuseIssueWorkflow(rec, req)
		return rec
	}
	dbfx.Exec(t, "UPDATE agent SET owner_id=$1 WHERE id=$2", other, src)
	if r := call(in); r.Code != 403 {
		t.Fatalf("copied a private agent %d", r.Code)
	}
	dbfx.Exec(t, "UPDATE agent SET owner_id=$1 WHERE id=$2", testUserID, src)
	for _, change := range []func(*workflowReuseRequest){
		func(x *workflowReuseRequest) { x.RuntimeID = privateRuntime; x.Model = "" },
		func(x *workflowReuseRequest) { x.RuntimeID = uuid.NewString() },
		func(x *workflowReuseRequest) { x.Repository = host + "/unauthorized/repo.git" },
		func(x *workflowReuseRequest) { x.ServerID = uuid.NewString(); x.Service = "stage/app" },
		func(x *workflowReuseRequest) { x.StepInstructions = map[string]string{"todo": "TOKEN=abcdefg"} },
		func(x *workflowReuseRequest) { x.Reviewed = false },
		func(x *workflowReuseRequest) { x.Model = "source-only" },
		func(x *workflowReuseRequest) { x.Service = "" },
		func(x *workflowReuseRequest) { x.UpdatedAt = "stale" },
	} {
		bad := in
		change(&bad)
		if r := call(bad); r.Code < 400 || r.Code >= 500 {
			t.Fatalf("expected rejection: %d %s", r.Code, r.Body)
		}
	}
	// A workflow name clash occurs after agent insertion. Retry with the same
	// key must still create the agent once, with no reservation left behind.
	clash := createTestWorkflow(t, in.Title, "in_progress")
	if r := call(in); r.Code != 409 {
		t.Fatalf("conflict %d %s", r.Code, r.Body)
	}
	dbfx.Exec(t, "DELETE FROM issue_workflow WHERE id=$1", clash.ID)
	replies := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { replies <- call(in) }()
	}
	var result workflowReuseResult
	seen := map[int]bool{}
	for range 2 {
		r := <-replies
		var got workflowReuseResult
		if json.Unmarshal(r.Body.Bytes(), &got) != nil || got.Agents[src] == "" || len(got.Agents) != 1 || got.Agents[src] == src {
			t.Fatalf("unexpected result %d %s", r.Code, r.Body)
		}
		if result.ProjectID != "" && (result.ProjectID != got.ProjectID || result.Agents[src] != got.Agents[src] || result.WorkflowID != got.WorkflowID) {
			t.Fatal("inconsistent replay")
		}
		seen[r.Code] = true
		result = got
	}
	if !seen[http.StatusOK] || !seen[http.StatusCreated] {
		t.Fatal(seen)
	}
	id := result.Agents[src]
	t.Cleanup(func() {
		dbfx.Exec(t, "DELETE FROM workflow_reuse WHERE workspace_id=$1 AND request_id=$2", testWorkspaceID, in.RequestID)
		dbfx.Exec(t, "DELETE FROM project_resource WHERE project_id=$1", result.ProjectID)
		dbfx.Exec(t, "DELETE FROM project WHERE id=$1", result.ProjectID)
		dbfx.Exec(t, "DELETE FROM issue_workflow WHERE id=$1", result.WorkflowID)
		dbfx.Exec(t, "DELETE FROM agent_skill WHERE agent_id=$1", id)
		dbfx.Exec(t, "DELETE FROM agent WHERE id=$1", id)
	})
	changed := in
	changed.Ref = "different"
	if r := call(changed); r.Code != 409 {
		t.Fatal("request id reused for a different input")
	}
	var raw []byte
	var url, ref string
	dbfx.QueryRow(t, `SELECT w.steps,r.resource_ref->>'url',r.resource_ref->>'ref' FROM project p JOIN issue_workflow w ON w.id=p.workflow_id JOIN project_resource r ON r.project_id=p.id WHERE p.id=$1 AND w.id=$2`, result.ProjectID, result.WorkflowID).Scan(&raw, &url, &ref)
	steps, err := issueworkflow.DecodeSteps(raw)
	if err != nil || url != repo || ref != in.Ref || steps[0].Handler.ID != id || steps[1].Handler.ID != id || steps[1].BackStatusKey != "todo" || steps[1].NextStatusKey != "done" {
		t.Fatalf("incorrect mapping %s %v", raw, err)
	}
	var valid bool
	dbfx.QueryRow(t, `SELECT permission_mode='private' AND owner_id=$2 AND runtime_id=$3 AND model='target-model' AND custom_env='{}' AND custom_args='[]' AND mcp_config IS NULL AND runtime_config='{}' AND instructions LIKE 'Build safely%stage/app.%' AND position($5 in instructions)>0 AND EXISTS(SELECT 1 FROM agent_skill WHERE agent_id=$1 AND skill_id=$4 AND NOT enabled) FROM agent WHERE id=$1`, id, testUserID, rt, skill, server).Scan(&valid)
	if !valid {
		t.Fatal("unsafe or incomplete agent copy")
	}
	issue := createIssueForTest(t, map[string]any{"title": "verify reuse", "project_id": result.ProjectID})
	if issue.AssigneeID == nil || *issue.AssigneeID != id {
		t.Fatal("handoff missed copied agent")
	}
	tasks, err := testHandler.Queries.ListTasksByIssue(ctx, parseUUID(issue.ID))
	if err != nil || len(tasks) != 1 || tasks[0].AgentID.String() != id {
		t.Fatal("expected one task for copied agent")
	}
}

func TestWorkflowReuseText(t *testing.T) {
	if safeReuseText("https://user:secret@example.org") || !safeReuseText("review {{status:done}}") {
		t.Fatal("text filter")
	}
	// The reuse dialog masks the same shapes before it sends unedited text
	// (workflow-reuse.tsx preview); keep both sides rejecting these.
	for _, secret := range []string{"ssh://git@example.org/app", "token: abcdef123", "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----"} {
		if safeReuseText(secret) {
			t.Fatalf("accepted %q", secret)
		}
	}
	if strings.Contains(remapAgentRefs("mention://agent/source", map[string]string{"source": "target"}), "source") {
		t.Fatal("stale agent link")
	}
}

func TestWorkflowReuseSkipsSkillsTheMemberCannotSee(t *testing.T) {
	user := parseUUID(uuid.NewString())
	other := parseUUID(uuid.NewString())
	member := db.Member{UserID: user, Role: "member"}
	restricted := db.ListAgentSkillSummariesRow{CreatedBy: other, Visibility: skillVisibilityMembers}
	for _, tc := range []struct {
		name  string
		m     db.Member
		skill db.ListAgentSkillSummariesRow
		want  bool
	}{
		{"workspace skill", member, db.ListAgentSkillSummariesRow{CreatedBy: other, Visibility: "workspace"}, true},
		{"members-only, not listed", member, restricted, false},
		{"members-only, listed", member, db.ListAgentSkillSummariesRow{CreatedBy: other, Visibility: skillVisibilityMembers, VisibleTo: []pgtype.UUID{user}}, true},
		{"members-only, own skill", member, db.ListAgentSkillSummariesRow{CreatedBy: user, Visibility: skillVisibilityMembers}, true},
		{"members-only, admin", db.Member{UserID: user, Role: "admin"}, restricted, true},
	} {
		if got := memberMayCopySkill(tc.m, tc.skill); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}
