package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// storedStep is one column of a workflow as the platform stores it. It is
// declared here rather than imported from the seeding package so the test
// reads the JSON the platform writes instead of the shape seeding intended.
type storedStep struct {
	StatusKey string `json:"status_key"`
	Handler   struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	} `json:"handler"`
	Instructions  string `json:"instructions"`
	NextStatusKey string `json:"next_status_key"`
	BackStatusKey string `json:"back_status_key"`
}

type storedWorkflow struct {
	ID               string
	InitialStatusKey string
	Steps            []storedStep
}

// TestCreateWorkspaceSeedsFiveStagePipeline drives the real CreateWorkspace
// handler against a real database and reads back what the creation transaction
// wrote. The five-stage pipeline is seeded inside that transaction, so the only
// way to prove a new workspace really gets its stages and gates is to create
// one and look at its rows — the in-memory store the declaration tests use
// cannot catch a write the database rejects.
func TestCreateWorkspaceSeedsFiveStagePipeline(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	const slug = "handler-tests-dev-pipeline"
	ctx := context.Background()
	if err := removeSeededWorkspace(ctx, slug); err != nil {
		t.Fatalf("clear a leftover workspace: %v", err)
	}
	t.Cleanup(func() {
		if err := removeSeededWorkspace(context.Background(), slug); err != nil {
			t.Logf("cleanup left rows behind: %v", err)
		}
	})

	var created WorkspaceResponse
	testutil.Call(t, testHandler.CreateWorkspace, newRequest("POST", "/api/workspaces", map[string]any{
		"name": "Dev Pipeline Seed",
		"slug": slug,
	})).Want(http.StatusCreated).JSON(&created)
	if created.ID == "" {
		t.Fatal("CreateWorkspace returned no workspace id")
	}
	workspaceID := created.ID

	// The owner the person-handled columns are handed to.
	var ownerID string
	dbfx.QueryRow(t,
		`SELECT user_id::text FROM member WHERE workspace_id = $1 AND role = 'owner' LIMIT 1`,
		workspaceID,
	).Scan(&ownerID)

	agents := agentIDsByName(t, workspaceID)
	squads := squadRowsByName(t, workspaceID)
	statusKeys := issueStatusKeys(t, workspaceID)
	workflows := workflowsByName(t, workspaceID)

	// --- the five-stage pipeline -------------------------------------------

	fiveStage, ok := workflows["AI 研发流水线"]
	if !ok {
		t.Fatalf("workspace holds no workflow named %q; it has %v", "AI 研发流水线", workflowNames(workflows))
	}
	if fiveStage.InitialStatusKey != "dev_baseline" {
		t.Fatalf("five-stage workflow enters at %q, want dev_baseline", fiveStage.InitialStatusKey)
	}
	if len(fiveStage.Steps) != 9 {
		t.Fatalf("five-stage workflow holds %d columns, want 9", len(fiveStage.Steps))
	}

	for index, want := range []struct {
		key  string
		kind string
		// who names the squad or agent the column is handed to; a person
		// column is handed to the workspace owner instead.
		who string
	}{
		{key: "dev_baseline", kind: "member"},
		{key: "dev_build", kind: "squad", who: "研发交付小队"},
		{key: "dev_gate_design", kind: "member"},
		{key: "dev_verify", kind: "squad", who: "质量保障小队"},
		{key: "dev_gate_evidence", kind: "member"},
		{key: "dev_candidate", kind: "squad", who: "质量保障小队"},
		{key: "dev_acceptance", kind: "member"},
		{key: "dev_release", kind: "agent", who: "发布 Agent"},
		{key: "dev_released", kind: "agent", who: "发布 Agent"},
	} {
		step := fiveStage.Steps[index]
		if step.StatusKey != want.key {
			t.Fatalf("column %d is %q, want %q", index, step.StatusKey, want.key)
		}
		if step.Handler.Type != want.kind {
			t.Fatalf("column %q is handled by a %q, want a %q", step.StatusKey, step.Handler.Type, want.kind)
		}
		wantID := ownerID
		switch want.kind {
		case "squad":
			id, ok := squads[want.who]
			if !ok {
				t.Fatalf("workspace holds no squad named %q", want.who)
			}
			wantID = id.id
		case "agent":
			id, ok := agents[want.who]
			if !ok {
				t.Fatalf("workspace holds no agent named %q", want.who)
			}
			wantID = id
		}
		if step.Handler.ID != wantID {
			t.Fatalf("column %q is handed to %s, want %s (%s %q)",
				step.StatusKey, step.Handler.ID, wantID, want.kind, want.who)
		}
	}

	// The three gates that can send work back.
	back := map[string]string{}
	for _, step := range fiveStage.Steps {
		back[step.StatusKey] = step.BackStatusKey
	}
	for key, want := range map[string]string{
		"dev_gate_design":   "dev_build",
		"dev_gate_evidence": "dev_verify",
		"dev_acceptance":    "dev_build",
	} {
		if back[key] != want {
			t.Fatalf("gate %q falls back to %q, want %q", key, back[key], want)
		}
	}

	// Every column the workflow runs through is a real status of this workspace.
	devColumns := 0
	for key := range statusKeys {
		if len(key) >= 4 && key[:4] == "dev_" {
			devColumns++
		}
	}
	if devColumns != 9 {
		t.Fatalf("status catalog holds %d dev_ columns, want 9", devColumns)
	}
	for _, step := range fiveStage.Steps {
		if !statusKeys[step.StatusKey] {
			t.Fatalf("workflow column %q is not a status of this workspace", step.StatusKey)
		}
	}

	for _, name := range []string{
		"研发编排 Leader", "研发架构 Architect", "研发实现 Developer",
		"质量审查 Reviewer", "质量验证 QA", "发布 Agent",
	} {
		if _, ok := agents[name]; !ok {
			t.Fatalf("workspace holds no agent named %q", name)
		}
	}
	for name, leader := range map[string]string{
		"研发交付小队": "研发编排 Leader",
		"质量保障小队": "质量审查 Reviewer",
	} {
		squad, ok := squads[name]
		if !ok {
			t.Fatalf("workspace holds no squad named %q", name)
		}
		if squad.leaderID != agents[leader] {
			t.Fatalf("squad %q is led by %s, want the %q agent %s", name, squad.leaderID, leader, agents[leader])
		}
	}

	projectWorkflow := projectWorkflowByTitle(t, workspaceID)
	if projectWorkflow["AI 研发流水线"] != fiveStage.ID {
		t.Fatalf("project %q is bound to workflow %q, want the five-stage workflow %q",
			"AI 研发流水线", projectWorkflow["AI 研发流水线"], fiveStage.ID)
	}

	// --- the nine-station pipeline still seeds into the same workspace -----

	if _, ok := workflows["人机协作研发流水线"]; !ok {
		t.Fatalf("workspace holds no workflow named %q; it has %v", "人机协作研发流水线", workflowNames(workflows))
	}
	stationColumns := 0
	for key := range statusKeys {
		if key == "released" || (len(key) > 8 && key[:8] == "station_") || (len(key) > 5 && key[:5] == "gate_") {
			stationColumns++
		}
	}
	if stationColumns != 19 {
		t.Fatalf("status catalog holds %d nine-station columns, want 19", stationColumns)
	}
	for _, name := range []string{
		"Researcher", "ProductAnalyst", "PRDWriter", "Designer", "Architect",
		"Splitter", "Developer", "Tester", "Releaser",
	} {
		if _, ok := agents[name]; !ok {
			t.Fatalf("workspace holds no nine-station agent named %q", name)
		}
	}
}

// TestFiveStagePipelineDispatchesStagesAndStopsAtGates is the behavioural
// acceptance of the five-stage pipeline: it drives the real UpdateIssue handler
// against a real database in a workspace CreateWorkspace seeded, so the three
// promises the pipeline makes are checked against what the platform wrote
// rather than against the in-memory store the declaration tests use.
//
//   - moving an issue into an AI stage column hands it to that column's squad
//     and queues a real run for the squad's leader;
//   - moving it into a person-handled gate queues nothing;
//   - the run that worked the stage cannot move the issue past the gate.
func TestFiveStagePipelineDispatchesStagesAndStopsAtGates(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	const slug = "handler-tests-dev-pipeline-dispatch"
	ctx := context.Background()
	if err := removeSeededWorkspace(ctx, slug); err != nil {
		t.Fatalf("clear a leftover workspace: %v", err)
	}
	t.Cleanup(func() {
		if err := removeSeededWorkspace(context.Background(), slug); err != nil {
			t.Logf("cleanup left rows behind: %v", err)
		}
	})

	var created WorkspaceResponse
	testutil.Call(t, testHandler.CreateWorkspace, newRequest("POST", "/api/workspaces", map[string]any{
		"name": "Dev Pipeline Dispatch",
		"slug": slug,
	})).Want(http.StatusCreated).JSON(&created)
	workspaceID := created.ID

	var ownerID, projectID string
	dbfx.QueryRow(t,
		`SELECT user_id::text FROM member WHERE workspace_id = $1 AND role = 'owner' LIMIT 1`,
		workspaceID,
	).Scan(&ownerID)
	dbfx.QueryRow(t,
		`SELECT id::text FROM project WHERE workspace_id = $1 AND title = 'AI 研发流水线'`,
		workspaceID,
	).Scan(&projectID)

	squads := squadRowsByName(t, workspaceID)
	delivery, ok := squads["研发交付小队"]
	if !ok {
		t.Fatalf("workspace holds no squad named %q", "研发交付小队")
	}
	agents := agentIDsByName(t, workspaceID)
	leaderID, ok := agents["研发编排 Leader"]
	if !ok {
		t.Fatalf("workspace holds no agent named %q", "研发编排 Leader")
	}
	if delivery.leaderID != leaderID {
		t.Fatalf("研发交付小队 is led by %s, want %s", delivery.leaderID, leaderID)
	}

	// Seeding creates the roster without a runtime, and a squad handoff only
	// starts a run when its leader can run. Give the leader one.
	runtimeID := dbfx.Runtime(t, "Dev pipeline dispatch runtime", testutil.Cols{
		"workspace_id": workspaceID,
		"owner_id":     ownerID,
	})
	dbfx.Exec(t, `UPDATE agent SET runtime_id = $2 WHERE id = $1`, leaderID, runtimeID)
	dbfx.Cleanup(t, `UPDATE agent SET runtime_id = NULL WHERE id = $1`, leaderID)

	issueID := dbfx.Issue(t, "进入 AI 阶段", testutil.Cols{
		"workspace_id": workspaceID,
		"project_id":   projectID,
		"status":       "dev_baseline",
		"creator_id":   ownerID,
	})
	dbfx.Cleanup(t, `DELETE FROM agent_task_queue WHERE issue_id = $1`, issueID)

	// --- an AI stage column dispatches to its squad -------------------------

	testutil.Call(t, testHandler.UpdateIssue,
		pipelineIssueRequest(workspaceID, issueID, map[string]any{"status": "dev_build"}),
	).Want(http.StatusOK)

	if status, assigneeType, assigneeID := issueStatusAndAssignee(t, issueID); status != "dev_build" || assigneeType != "squad" || assigneeID != delivery.id {
		t.Fatalf("issue = %s, %s %s; want dev_build handed to squad %s", status, assigneeType, assigneeID, delivery.id)
	}
	if got := dbfx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE issue_id = $1`, issueID); got != 1 {
		t.Fatalf("entering the stage queued %d runs, want 1", got)
	}
	var stageTaskID, taskAgentID, taskSquadID, taskStep string
	var leaderTask bool
	dbfx.QueryRow(t, `
		SELECT id::text, agent_id::text, squad_id::text, workflow_step, is_leader_task
		  FROM agent_task_queue
		 WHERE issue_id = $1`, issueID,
	).Scan(&stageTaskID, &taskAgentID, &taskSquadID, &taskStep, &leaderTask)
	if taskAgentID != leaderID || taskSquadID != delivery.id || taskStep != "dev_build" || !leaderTask {
		t.Fatalf("stage run = agent %s, squad %s, step %q, leader %v; want agent %s, squad %s, step dev_build, leader true",
			taskAgentID, taskSquadID, taskStep, leaderTask, leaderID, delivery.id)
	}

	// --- a person-handled gate column dispatches nothing --------------------

	testutil.Call(t, testHandler.UpdateIssue,
		pipelineIssueRequest(workspaceID, issueID, map[string]any{"status": "dev_gate_design"}),
	).Want(http.StatusOK)

	if status, _, _ := issueStatusAndAssignee(t, issueID); status != "dev_gate_design" {
		t.Fatalf("issue is at %q, want dev_gate_design", status)
	}
	if got := dbfx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE issue_id = $1`, issueID); got != 1 {
		t.Fatalf("entering the gate left %d runs, want the stage's 1 only", got)
	}

	// --- the stage's run may not move the issue past the gate ---------------

	agentReq := pipelineIssueRequest(workspaceID, issueID, map[string]any{"status": "dev_verify"})
	agentReq.Header.Set("X-Actor-Source", "task_token")
	agentReq.Header.Set("X-Agent-ID", leaderID)
	agentReq.Header.Set("X-Task-ID", stageTaskID)
	body := testutil.Call(t, testHandler.UpdateIssue, agentReq).Want(http.StatusConflict).Map()
	if body["code"] != "workflow_step_moved" || body["step"] != "dev_build" || body["current_status"] != "dev_gate_design" {
		t.Fatalf("refusal = %v, want the run refused for a step the issue has left", body)
	}
	if status, _, _ := issueStatusAndAssignee(t, issueID); status != "dev_gate_design" {
		t.Fatalf("the refused write moved the issue to %q, want dev_gate_design", status)
	}
	if got := dbfx.Count(t, `SELECT count(*) FROM agent_task_queue WHERE issue_id = $1 AND workflow_step = 'dev_verify'`, issueID); got != 0 {
		t.Fatalf("%d runs were queued past the gate, want none", got)
	}
}

// pipelineIssueRequest is an issue write in the workspace the pipeline was
// seeded into: newRequest carries the shared test workspace's id.
func pipelineIssueRequest(workspaceID, issueID string, body map[string]any) *http.Request {
	req := withURLParam(newRequest("PUT", "/api/issues/"+issueID, body), "id", issueID)
	req.Header.Set("X-Workspace-ID", workspaceID)
	return req
}

// squadRow is the part of a squad row the pipeline's handlers point at.
type squadRow struct {
	id       string
	leaderID string
}

func agentIDsByName(t *testing.T, workspaceID string) map[string]string {
	t.Helper()

	rows, err := testPool.Query(context.Background(),
		`SELECT name, id::text FROM agent WHERE workspace_id = $1`, workspaceID)
	if err != nil {
		t.Fatalf("read agents: %v", err)
	}
	defer rows.Close()

	ids := map[string]string{}
	for rows.Next() {
		var name, id string
		if err := rows.Scan(&name, &id); err != nil {
			t.Fatalf("read agent row: %v", err)
		}
		ids[name] = id
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read agents: %v", err)
	}
	return ids
}

func squadRowsByName(t *testing.T, workspaceID string) map[string]squadRow {
	t.Helper()

	rows, err := testPool.Query(context.Background(),
		`SELECT name, id::text, leader_id::text FROM squad WHERE workspace_id = $1`, workspaceID)
	if err != nil {
		t.Fatalf("read squads: %v", err)
	}
	defer rows.Close()

	squads := map[string]squadRow{}
	for rows.Next() {
		var name string
		var row squadRow
		if err := rows.Scan(&name, &row.id, &row.leaderID); err != nil {
			t.Fatalf("read squad row: %v", err)
		}
		squads[name] = row
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read squads: %v", err)
	}
	return squads
}

func issueStatusKeys(t *testing.T, workspaceID string) map[string]bool {
	t.Helper()

	rows, err := testPool.Query(context.Background(),
		`SELECT key FROM issue_status WHERE workspace_id = $1`, workspaceID)
	if err != nil {
		t.Fatalf("read statuses: %v", err)
	}
	defer rows.Close()

	keys := map[string]bool{}
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			t.Fatalf("read status row: %v", err)
		}
		keys[key] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read statuses: %v", err)
	}
	return keys
}

func workflowsByName(t *testing.T, workspaceID string) map[string]storedWorkflow {
	t.Helper()

	rows, err := testPool.Query(context.Background(),
		`SELECT name, id::text, initial_status_key, steps FROM issue_workflow WHERE workspace_id = $1`, workspaceID)
	if err != nil {
		t.Fatalf("read workflows: %v", err)
	}
	defer rows.Close()

	workflows := map[string]storedWorkflow{}
	for rows.Next() {
		var name string
		var raw []byte
		var workflow storedWorkflow
		if err := rows.Scan(&name, &workflow.ID, &workflow.InitialStatusKey, &raw); err != nil {
			t.Fatalf("read workflow row: %v", err)
		}
		if err := json.Unmarshal(raw, &workflow.Steps); err != nil {
			t.Fatalf("decode steps of workflow %q: %v", name, err)
		}
		workflows[name] = workflow
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read workflows: %v", err)
	}
	return workflows
}

func workflowNames(workflows map[string]storedWorkflow) []string {
	names := make([]string, 0, len(workflows))
	for name := range workflows {
		names = append(names, name)
	}
	return names
}

func projectWorkflowByTitle(t *testing.T, workspaceID string) map[string]string {
	t.Helper()

	rows, err := testPool.Query(context.Background(),
		`SELECT title, COALESCE(workflow_id::text, '') FROM project WHERE workspace_id = $1`, workspaceID)
	if err != nil {
		t.Fatalf("read projects: %v", err)
	}
	defer rows.Close()

	bindings := map[string]string{}
	for rows.Next() {
		var title, workflowID string
		if err := rows.Scan(&title, &workflowID); err != nil {
			t.Fatalf("read project row: %v", err)
		}
		bindings[title] = workflowID
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read projects: %v", err)
	}
	return bindings
}

// removeSeededWorkspace deletes one workspace and the rows a create seeded for
// it. issue_status and issue_workflow carry no foreign key to workspace, and
// squad.leader_id is ON DELETE RESTRICT, so a plain workspace delete would
// either leave the catalog behind or fail on the squads.
func removeSeededWorkspace(ctx context.Context, slug string) error {
	// The scalar subquery keeps this a single row even when no workspace owns
	// the slug, so "nothing to remove" is a NULL rather than an error.
	var id *string
	if err := testPool.QueryRow(ctx, `SELECT (SELECT id::text FROM workspace WHERE slug = $1)`, slug).Scan(&id); err != nil {
		return err
	}
	if id == nil {
		return nil
	}
	for _, stmt := range []string{
		`DELETE FROM squad WHERE workspace_id = $1`,
		`DELETE FROM agent WHERE workspace_id = $1`,
		`DELETE FROM project WHERE workspace_id = $1`,
		`DELETE FROM issue_workflow WHERE workspace_id = $1`,
		`DELETE FROM issue_status WHERE workspace_id = $1`,
		`DELETE FROM workspace WHERE id = $1`,
	} {
		if _, err := testPool.Exec(ctx, stmt, *id); err != nil {
			return err
		}
	}
	return nil
}
