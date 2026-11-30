package handler

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func squadGraphForTest(t *testing.T, squadID, query string) *testutil.Response {
	t.Helper()
	return squadGraphAsForTest(t, "", squadID, query)
}

// squadGraphAsForTest reads the graph as userID; "" is the workspace owner.
func squadGraphAsForTest(t *testing.T, userID, squadID, query string) *testutil.Response {
	t.Helper()
	req := squadScopeReq(userID, http.MethodGet, "/api/squads/"+squadID+"/graph"+query, nil, map[string]string{"id": squadID})
	return testutil.Call(t, testHandler.GetSquadGraph, req)
}

func squadGraphRunByID(t *testing.T, graph SquadGraphResponse, id string) SquadGraphRun {
	t.Helper()
	for _, run := range graph.Runs {
		if run.ID == id {
			return run
		}
	}
	t.Fatalf("run %s is missing from %+v", id, graph.Runs)
	return SquadGraphRun{}
}

// squadGraphSourcesForTest renders a run's sources as "via:task by agent" so a
// failure names the whole list.
func squadGraphSourcesForTest(run SquadGraphRun) []string {
	out := make([]string, 0, len(run.Sources))
	for _, source := range run.Sources {
		out = append(out, source.Via+":"+source.TaskID+" by "+source.AgentID)
	}
	return out
}

func wantSquadGraphSources(t *testing.T, run SquadGraphRun, want ...string) {
	t.Helper()
	got := squadGraphSourcesForTest(run)
	if len(got) != len(want) {
		t.Fatalf("run %s sources = %v, want %v", run.ID, got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("run %s sources = %v, want %v", run.ID, got, want)
		}
	}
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
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": leaderRun, "seq": 1, "type": "tool_use", "tool": "read_issue"})
	// No comment names this run's upstream; its lineage column does.
	delegatedRun := task(leader, waiting, testutil.Cols{
		"status": "completed", "delegated_from_task_id": workerRun,
		"started_at": testutil.Raw("now()"), "completed_at": testutil.Raw("now()"),
	})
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
	if !gotLeader.IsLeaderTask || gotLeader.AgentID != leader || gotLeader.IssueID != intake || gotLeader.Restricted || gotLeader.CompletedAt == nil {
		t.Errorf("leader run = %+v", gotLeader)
	}
	wantSquadGraphSources(t, gotLeader)
	if gotLeader.AccountableUserID == nil || *gotLeader.AccountableUserID != testUserID {
		t.Errorf("leader run accountable = %v, want %s", gotLeader.AccountableUserID, testUserID)
	}
	if gotLeader.ToolCalls != 0 || gotLeader.LastTool != nil {
		t.Errorf("finished leader run tools = %d calls, last %v; want none counted", gotLeader.ToolCalls, gotLeader.LastTool)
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
	wantSquadGraphSources(t, gotWorker, "trigger:"+leaderRun+" by "+leader)
	if gotWorker.Sources[0].CommentID == nil || *gotWorker.Sources[0].CommentID != handoff {
		t.Errorf("worker run source comment = %v, want %s", gotWorker.Sources[0].CommentID, handoff)
	}
	wantSquadGraphSources(t, squadGraphRunByID(t, graph, delegatedRun), "delegated:"+workerRun+" by "+worker)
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

// A queued run that absorbs later comments answers all of them, so every run
// that wrote one stays an upstream. The comments are folded in through the
// real merge path: if it changes how it rewrites a run, this fails.
func TestGetSquadGraphKeepsSourcesOfCoalescedComments(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	runtimeID := handlerTestRuntimeID(t)
	leader := createHandlerTestAgent(t, "squad-graph-merge-leader", []byte(`{}`))
	reviewer := createHandlerTestAgent(t, "squad-graph-merge-reviewer", []byte(`{}`))
	worker := createHandlerTestAgent(t, "squad-graph-merge-worker", []byte(`{}`))
	squadID := dbfx.Squad(t, "Squad graph merge", leader)
	for _, agentID := range []string{leader, reviewer, worker} {
		dbfx.SquadMember(t, squadID, "agent", agentID)
	}
	issueID := dbfx.Issue(t, "squad graph merge", testutil.Cols{"assignee_type": "squad", "assignee_id": squadID})

	finished := func(agentID string, over testutil.Cols) string {
		return dbfx.Task(t, agentID, testutil.Cols{
			"runtime_id": runtimeID, "issue_id": issueID, "usage_squad_id": squadID, "status": "completed",
			"originator_user_id": testUserID, "accountable_user_id": testUserID,
			"started_at": testutil.Raw("now() - interval '5 minutes'"), "completed_at": testutil.Raw("now() - interval '4 minutes'"),
		}, over)
	}
	leaderRun := finished(leader, testutil.Cols{"is_leader_task": true, "squad_id": squadID})
	reviewerRun := finished(reviewer, nil)
	handoff := dbfx.Comment(t, issueID, "over to the worker", testutil.Cols{
		"author_type": "agent", "author_id": leader, "source_task_id": leaderRun,
		"created_at": testutil.Raw("now() - interval '3 minutes'"),
	})
	workerRun := dbfx.Task(t, worker, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": issueID, "usage_squad_id": squadID,
		"trigger_comment_id": handoff, "originator_user_id": testUserID, "accountable_user_id": testUserID,
	})

	agent, err := testHandler.Queries.GetAgent(ctx, parseUUID(worker))
	if err != nil {
		t.Fatalf("get agent: %v", err)
	}
	issue := db.Issue{ID: parseUUID(issueID), WorkspaceID: parseUUID(testWorkspaceID)}
	fold := func(commentID string) {
		t.Helper()
		trigger := commentAgentTrigger{Agent: agent, Source: commentTriggerSourceMentionAgent}
		if result := testHandler.mergeCommentIntoPendingTask(ctx, issue, trigger, parseUUID(commentID), pgtype.Text{}); result != commentMergeSucceeded {
			t.Fatalf("merge of comment %s = %d, want commentMergeSucceeded", commentID, result)
		}
	}
	graphRun := func() SquadGraphRun {
		t.Helper()
		var graph SquadGraphResponse
		squadGraphForTest(t, squadID, "").Want(http.StatusOK).JSON(&graph)
		return squadGraphRunByID(t, graph, workerRun)
	}

	// Another agent's comment in the same thread: two upstream runs.
	review := dbfx.Comment(t, issueID, "one thing to fix first", testutil.Cols{
		"author_type": "agent", "author_id": reviewer, "source_task_id": reviewerRun, "parent_id": handoff,
		"created_at": testutil.Raw("now() - interval '2 minutes'"),
	})
	fold(review)
	wantSquadGraphSources(t, graphRun(), "coalesced:"+leaderRun+" by "+leader, "trigger:"+reviewerRun+" by "+reviewer)

	// A person's comment becomes the trigger. It names no run, and the two
	// agents' hand-offs are still what the run answers.
	nudge := dbfx.Comment(t, issueID, "please keep it small", testutil.Cols{"parent_id": handoff})
	fold(nudge)
	got := graphRun()
	wantSquadGraphSources(t, got, "coalesced:"+leaderRun+" by "+leader, "coalesced:"+reviewerRun+" by "+reviewer)
	if got.TriggerAuthorType == nil || *got.TriggerAuthorType != "member" || got.Status != "queued" {
		t.Errorf("worker run after a person's comment = %+v, want a queued run triggered by a member", got)
	}
}

// A run on an issue in a private project keeps its place in the chain for
// someone outside the project, and tells them nothing about the issue.
func TestGetSquadGraphRestrictsPrivateProjectRuns(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	f := newPrivateProjectFixture(t)
	runtimeID := handlerTestRuntimeID(t)
	leader := createHandlerTestAgent(t, "squad-graph-private-leader", []byte(`{}`))
	worker := createHandlerTestAgent(t, "squad-graph-private-worker", []byte(`{}`))
	squadID := dbfx.Squad(t, "Squad graph private", leader)
	dbfx.SquadMember(t, squadID, "agent", leader)
	dbfx.SquadMember(t, squadID, "agent", worker)
	dbfx.Exec(t, "UPDATE issue SET assignee_type = 'squad', assignee_id = $1 WHERE id = ANY($2::uuid[])", squadID, []string{f.secretIssue, f.publicIssue})

	task := func(agentID, issueID string, over testutil.Cols) string {
		return dbfx.Task(t, agentID, testutil.Cols{"runtime_id": runtimeID, "issue_id": issueID, "usage_squad_id": squadID}, over)
	}
	secretLeaderRun := task(leader, f.secretIssue, testutil.Cols{
		"status": "completed", "is_leader_task": true, "squad_id": squadID,
		"originator_user_id": f.insider, "accountable_user_id": f.insider,
		"started_at": testutil.Raw("now() - interval '10 minutes'"), "completed_at": testutil.Raw("now() - interval '9 minutes'"),
	})
	handoff := dbfx.Comment(t, f.secretIssue, f.marker+" secret handoff", testutil.Cols{
		"author_type": "agent", "author_id": leader, "source_task_id": secretLeaderRun,
	})
	secretWorkerRun := task(worker, f.secretIssue, testutil.Cols{
		"status": "running", "trigger_comment_id": handoff, "started_at": testutil.Raw("now()"),
	})
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": secretWorkerRun, "seq": 1, "type": "tool_use", "tool": "secret_tool"})
	publicRun := task(leader, f.publicIssue, testutil.Cols{"status": "running", "is_leader_task": true, "squad_id": squadID, "started_at": testutil.Raw("now()")})

	var outside SquadGraphResponse
	resp := squadGraphAsForTest(t, f.outsider, squadID, "").Want(http.StatusOK)
	resp.JSON(&outside)
	for what, secret := range map[string]string{
		"issue": f.secretIssue, "issue title": f.marker + " secret", "comment": handoff, "requester": f.insider, "tool": "secret_tool",
	} {
		if strings.Contains(resp.Text(), secret) {
			t.Fatalf("graph for an outsider names the private %s %q: %s", what, secret, resp.Text())
		}
	}
	for _, issue := range outside.Issues {
		if issue.ID == f.secretIssue {
			t.Fatalf("private issue %s is on an outsider's graph", f.secretIssue)
		}
	}
	gotWorker := squadGraphRunByID(t, outside, secretWorkerRun)
	if !gotWorker.Restricted || gotWorker.IssueID != "" || gotWorker.RuntimeID != "" || gotWorker.TriggerAuthorID != nil ||
		gotWorker.OriginatorUserID != nil || gotWorker.ToolCalls != 0 || gotWorker.LastTool != nil {
		t.Errorf("restricted worker run = %+v", gotWorker)
	}
	if gotWorker.AgentID != worker || gotWorker.Status != "running" || gotWorker.StartedAt == nil {
		t.Errorf("restricted worker run lost what the chain needs: %+v", gotWorker)
	}
	wantSquadGraphSources(t, gotWorker, "trigger:"+secretLeaderRun+" by "+leader)
	if gotWorker.Sources[0].CommentID != nil {
		t.Errorf("restricted run names its trigger comment %s", *gotWorker.Sources[0].CommentID)
	}
	if gotLeader := squadGraphRunByID(t, outside, secretLeaderRun); !gotLeader.Restricted || !gotLeader.IsLeaderTask || gotLeader.AccountableUserID != nil {
		t.Errorf("restricted leader run = %+v", gotLeader)
	}
	if gotPublic := squadGraphRunByID(t, outside, publicRun); gotPublic.Restricted || gotPublic.IssueID != f.publicIssue {
		t.Errorf("public run for an outsider = %+v", gotPublic)
	}

	var inside SquadGraphResponse
	squadGraphAsForTest(t, f.insider, squadID, "").Want(http.StatusOK).JSON(&inside)
	gotWorker = squadGraphRunByID(t, inside, secretWorkerRun)
	if gotWorker.Restricted || gotWorker.IssueID != f.secretIssue || gotWorker.ToolCalls != 1 || gotWorker.Sources[0].CommentID == nil {
		t.Errorf("worker run for a project member = %+v", gotWorker)
	}
	found := false
	for _, issue := range inside.Issues {
		found = found || issue.ID == f.secretIssue
	}
	if !found {
		t.Errorf("private issue %s is missing from a project member's graph", f.secretIssue)
	}
}

// A long backlog is cut to the most recently updated issues, and says so.
func TestGetSquadGraphSaysWhenTheBacklogIsCut(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	leader := createHandlerTestAgent(t, "squad-graph-backlog-leader", []byte(`{}`))
	squadID := dbfx.Squad(t, "Squad graph backlog", leader)
	squadIssue := testutil.Cols{"assignee_type": "squad", "assignee_id": squadID}
	oldest := dbfx.Issue(t, "squad graph backlog oldest", squadIssue, testutil.Cols{"updated_at": testutil.Raw("now() - interval '1 day'")})
	for i := 0; i < squadGraphAssignedIssueLimit; i++ {
		dbfx.Issue(t, "squad graph backlog", squadIssue)
	}

	var graph SquadGraphResponse
	squadGraphForTest(t, squadID, "").Want(http.StatusOK).JSON(&graph)
	if !graph.Truncated || len(graph.Issues) != squadGraphAssignedIssueLimit {
		t.Fatalf("graph has %d issues, truncated=%v; want %d and true", len(graph.Issues), graph.Truncated, squadGraphAssignedIssueLimit)
	}
	for _, issue := range graph.Issues {
		if issue.ID == oldest {
			t.Errorf("the least recently updated issue %s survived the cut", oldest)
		}
	}
}

// A squad is read through the workspace it belongs to and no other.
func TestGetSquadGraphOfAnotherWorkspaceIsNotFound(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	leader := createHandlerTestAgent(t, "squad-graph-foreign-leader", []byte(`{}`))
	slug := fmt.Sprintf("squad-graph-other-%d", time.Now().UnixNano())
	otherWorkspaceID := dbfx.Insert(t, "workspace", testutil.Cols{"name": "Squad graph other", "slug": slug, "description": "", "issue_prefix": "SGO"})
	foreign := dbfx.Squad(t, "Squad graph foreign", leader, testutil.Cols{"workspace_id": otherWorkspaceID})

	squadGraphForTest(t, foreign, "").Want(http.StatusNotFound)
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
