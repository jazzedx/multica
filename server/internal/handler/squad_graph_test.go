package handler

import (
	"net/http"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func squadGraphForTest(t *testing.T, squadID, query string) *testutil.Response {
	t.Helper()
	req := squadScopeReq("", http.MethodGet, "/api/squads/"+squadID+"/graph"+query, nil, map[string]string{"id": squadID})
	return testutil.Call(t, testHandler.GetSquadGraph, req)
}

func TestGetSquadGraph(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	leader := createHandlerTestAgent(t, "squad-graph-leader", []byte(`{}`))
	worker := createHandlerTestAgent(t, "squad-graph-worker", []byte(`{}`))
	squadID := dbfx.Squad(t, "Squad graph", leader)
	otherSquadID := dbfx.Squad(t, "Squad graph neighbour", leader)
	dbfx.SquadMember(t, squadID, "agent", leader)
	dbfx.SquadMember(t, squadID, "agent", worker)

	squadIssue := testutil.Cols{"assignee_type": "squad", "assignee_id": squadID}
	intake := dbfx.Issue(t, "squad graph intake", squadIssue)
	waiting := dbfx.Issue(t, "squad graph waiting", squadIssue)
	finished := dbfx.Issue(t, "squad graph finished", squadIssue, testutil.Cols{"status": "done"})
	elsewhere := dbfx.Issue(t, "squad graph elsewhere")
	dbfx.InsertNoID(t, "issue_blocker", testutil.Cols{
		"workspace_id":     testWorkspaceID,
		"issue_id":         waiting,
		"blocker_issue_id": intake,
		"created_by_type":  "member",
		"created_by_id":    testUserID,
	}, "issue_id = $1 AND blocker_issue_id = $2", waiting, intake)

	task := func(agentID, issueID string, over testutil.Cols) string {
		return dbfx.Task(t, agentID, testutil.Cols{"runtime_id": runtimeID, "issue_id": issueID, "usage_squad_id": squadID}, over)
	}
	leaderRun := task(leader, intake, testutil.Cols{
		"status": "completed", "is_leader_task": true, "squad_id": squadID,
		"originator_user_id": testUserID, "accountable_user_id": testUserID,
		"started_at": testutil.Raw("now() - interval '10 minutes'"), "completed_at": testutil.Raw("now() - interval '9 minutes'"),
	})
	handoff := dbfx.Comment(t, intake, "over to the worker", testutil.Cols{
		"author_type": "agent", "author_id": leader, "source_task_id": leaderRun,
	})
	workerRun := task(worker, intake, testutil.Cols{
		"status": "running", "trigger_comment_id": handoff, "started_at": testutil.Raw("now()"),
	})
	for seq, tool := range []string{"read_file", "bash"} {
		dbfx.Insert(t, "task_message", testutil.Cols{"task_id": workerRun, "seq": seq + 1, "type": "tool_use", "tool": tool})
	}
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": workerRun, "seq": 3, "type": "text", "content": "thinking"})

	// A run that never left the queue is drawn however old it is; a finished
	// one drops out with the window.
	stuckRun := task(worker, waiting, testutil.Cols{"created_at": testutil.Raw("now() - interval '3 days'")})
	staleRun := task(worker, finished, testutil.Cols{
		"status":     "completed",
		"created_at": testutil.Raw("now() - interval '3 days'"), "completed_at": testutil.Raw("now() - interval '3 days'"),
	})
	// The same agents working outside this squad are not this squad's graph.
	neighbourRun := dbfx.Task(t, leader, testutil.Cols{"runtime_id": runtimeID, "issue_id": elsewhere, "status": "running", "squad_id": otherSquadID})
	soloRun := dbfx.Task(t, worker, testutil.Cols{"runtime_id": runtimeID, "issue_id": elsewhere, "status": "running"})

	var graph SquadGraphResponse
	squadGraphForTest(t, squadID, "").Want(http.StatusOK).JSON(&graph)

	if graph.SquadID != squadID || graph.WindowHours != squadGraphDefaultWindowHours || graph.Truncated {
		t.Fatalf("graph header = %+v", graph)
	}
	if _, err := time.Parse(time.RFC3339, graph.GeneratedAt); err != nil {
		t.Fatalf("generated_at = %q: %v", graph.GeneratedAt, err)
	}

	runs := map[string]SquadGraphRun{}
	for _, run := range graph.Runs {
		runs[run.ID] = run
	}
	for name, id := range map[string]string{"stale": staleRun, "neighbour squad": neighbourRun, "standalone": soloRun} {
		if _, drawn := runs[id]; drawn {
			t.Errorf("%s run %s is on the graph", name, id)
		}
	}
	if _, drawn := runs[stuckRun]; !drawn {
		t.Errorf("queued run %s older than the window is missing", stuckRun)
	}

	gotLeader, ok := runs[leaderRun]
	if !ok {
		t.Fatalf("leader run %s is missing from %+v", leaderRun, graph.Runs)
	}
	if !gotLeader.IsLeaderTask || gotLeader.AgentID != leader || gotLeader.IssueID != intake || gotLeader.UpstreamTaskID != nil || gotLeader.CompletedAt == nil {
		t.Errorf("leader run = %+v", gotLeader)
	}
	if gotLeader.RuntimeID != runtimeID {
		t.Errorf("leader run runtime = %q, want %s", gotLeader.RuntimeID, runtimeID)
	}
	if gotLeader.OriginatorUserID == nil || *gotLeader.OriginatorUserID != testUserID {
		t.Errorf("leader run originator = %v, want %s", gotLeader.OriginatorUserID, testUserID)
	}
	gotWorker, ok := runs[workerRun]
	if !ok {
		t.Fatalf("worker run %s is missing from %+v", workerRun, graph.Runs)
	}
	if gotWorker.UpstreamTaskID == nil || *gotWorker.UpstreamTaskID != leaderRun || gotWorker.UpstreamAgentID == nil || *gotWorker.UpstreamAgentID != leader {
		t.Errorf("worker run upstream = %v by %v, want run %s by %s", gotWorker.UpstreamTaskID, gotWorker.UpstreamAgentID, leaderRun, leader)
	}
	if gotWorker.OriginatorUserID != nil {
		t.Errorf("worker run originator = %v, want none", *gotWorker.OriginatorUserID)
	}
	if gotWorker.TriggerAuthorType == nil || *gotWorker.TriggerAuthorType != "agent" {
		t.Errorf("worker run trigger author type = %v, want agent", gotWorker.TriggerAuthorType)
	}
	if gotWorker.ToolCalls != 2 || gotWorker.LastToolSeq != 2 || gotWorker.LastTool == nil || *gotWorker.LastTool != "bash" {
		t.Errorf("worker run tools = %d calls, last %v at seq %d; want 2 calls, bash at seq 2", gotWorker.ToolCalls, gotWorker.LastTool, gotWorker.LastToolSeq)
	}

	issues := map[string]SquadGraphIssue{}
	for _, issue := range graph.Issues {
		issues[issue.ID] = issue
	}
	if _, drawn := issues[finished]; drawn {
		t.Errorf("closed issue %s with no run in the window is on the graph", finished)
	}
	if _, drawn := issues[elsewhere]; drawn {
		t.Errorf("issue %s of another squad's run is on the graph", elsewhere)
	}
	gotIntake, ok := issues[intake]
	if !ok {
		t.Fatalf("intake issue %s is missing from %+v", intake, graph.Issues)
	}
	if !gotIntake.AssignedToSquad || gotIntake.StatusCategory == "" || gotIntake.Identifier == "" || len(gotIntake.BlockedBy) != 0 {
		t.Errorf("intake issue = %+v", gotIntake)
	}
	if gotIntake.CreatorType != "member" || gotIntake.CreatorID == nil || *gotIntake.CreatorID != testUserID {
		t.Errorf("intake issue creator = %s %v, want member %s", gotIntake.CreatorType, gotIntake.CreatorID, testUserID)
	}
	gotWaiting, ok := issues[waiting]
	if !ok {
		t.Fatalf("waiting issue %s is missing from %+v", waiting, graph.Issues)
	}
	if len(gotWaiting.BlockedBy) != 1 || gotWaiting.BlockedBy[0] != intake || gotWaiting.BlockedCount != 1 {
		t.Errorf("waiting issue blocked_by = %v (count %d), want [%s] (count 1)", gotWaiting.BlockedBy, gotWaiting.BlockedCount, intake)
	}

	// A wider window brings the finished run and its issue back.
	var wide SquadGraphResponse
	squadGraphForTest(t, squadID, "?window_hours=168").Want(http.StatusOK).JSON(&wide)
	found := false
	for _, run := range wide.Runs {
		found = found || run.ID == staleRun
	}
	if !found || wide.WindowHours != 168 {
		t.Errorf("7-day graph (window %d) is missing run %s", wide.WindowHours, staleRun)
	}
}

func TestGetSquadGraphRejectsBadWindow(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	leader := createHandlerTestAgent(t, "squad-graph-window-leader", []byte(`{}`))
	squadID := dbfx.Squad(t, "Squad graph window", leader)
	for _, query := range []string{"?window_hours=0", "?window_hours=169", "?window_hours=soon"} {
		squadGraphForTest(t, squadID, query).Want(http.StatusBadRequest)
	}
}
