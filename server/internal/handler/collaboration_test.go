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
)

// collaborationAsForTest reads the snapshot as userID; "" is the workspace owner.
func collaborationAsForTest(t *testing.T, userID, query string) *testutil.Response {
	t.Helper()
	path := "/api/dashboard/collaboration" + query
	req := newRequest(http.MethodGet, path, nil)
	if userID != "" {
		req = newRequestAs(userID, http.MethodGet, path, nil)
	}
	return testutil.Call(t, testHandler.GetCollaboration, req)
}

func collaborationRunByID(snapshot CollaborationResponse, id string) (CollaborationRun, bool) {
	for _, run := range snapshot.Runs {
		if run.ID == id {
			return run, true
		}
	}
	return CollaborationRun{}, false
}

func collaborationIssueByID(snapshot CollaborationResponse, id string) (CollaborationIssue, bool) {
	for _, issue := range snapshot.Issues {
		if issue.ID == id {
			return issue, true
		}
	}
	return CollaborationIssue{}, false
}

// squadCollaborationAsForTest reads one squad's snapshot as userID; "" is the
// workspace owner. query is appended after squad_id and starts with "&".
func squadCollaborationAsForTest(t *testing.T, userID, squadID, query string) *testutil.Response {
	t.Helper()
	return collaborationAsForTest(t, userID, "?squad_id="+squadID+query)
}

// wantCollaborationSources compares a run's sources, rendered as
// "via:task by agent" so a failure names the whole list.
func wantCollaborationSources(t *testing.T, run CollaborationRun, want ...string) {
	t.Helper()
	got := make([]string, 0, len(run.Sources))
	for _, source := range run.Sources {
		got = append(got, source.Via+":"+source.TaskID+" by "+source.AgentID)
	}
	if len(got) != len(want) {
		t.Fatalf("run %s sources = %v, want %v", run.ID, got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("run %s sources = %v, want %v", run.ID, got, want)
		}
	}
}

// The workspace is shared with every other test in the package, so each test
// here reads only the rows it made.
func TestGetCollaboration(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	leader := createHandlerTestAgent(t, "collaboration-leader", []byte(`{}`))
	worker := createHandlerTestAgent(t, "collaboration-worker", []byte(`{}`))
	solo := createHandlerTestAgent(t, "collaboration-solo", []byte(`{}`))
	squadID := dbfx.Squad(t, "Collaboration squad", leader)
	dbfx.SquadMember(t, squadID, "agent", leader)
	dbfx.SquadMember(t, squadID, "agent", worker)

	root := dbfx.Issue(t, "collaboration root", testutil.Cols{
		"assignee_type": "squad", "assignee_id": squadID, "description": "collaboration root body",
	})
	child := dbfx.Issue(t, "collaboration child", testutil.Cols{"parent_issue_id": root})
	// Never run on: it is in the snapshot because it is part of the tree.
	sibling := dbfx.Issue(t, "collaboration sibling", testutil.Cols{"parent_issue_id": root, "status": "done"})
	grandchild := dbfx.Issue(t, "collaboration grandchild", testutil.Cols{"parent_issue_id": child})
	blocker := dbfx.Issue(t, "collaboration blocker", testutil.Cols{"parent_issue_id": root})
	apart := dbfx.Issue(t, "collaboration apart")
	// Closed, unassigned and never run on in the window: not drawn.
	quiet := dbfx.Issue(t, "collaboration quiet", testutil.Cols{"status": "done"})
	dbfx.InsertNoID(t, "issue_blocker", testutil.Cols{
		"workspace_id":     testWorkspaceID,
		"issue_id":         grandchild,
		"blocker_issue_id": blocker,
		"created_by_type":  "member",
		"created_by_id":    testUserID,
	}, "issue_id = $1 AND blocker_issue_id = $2", grandchild, blocker)

	leaderRun := dbfx.Task(t, leader, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": root, "status": "completed", "is_leader_task": true,
		"squad_id": squadID, "usage_squad_id": squadID,
		"originator_user_id": testUserID, "accountable_user_id": testUserID,
		"started_at": testutil.Raw("now() - interval '10 minutes'"), "completed_at": testutil.Raw("now() - interval '9 minutes'"),
	})
	handoff := dbfx.Comment(t, child, "over to the worker", testutil.Cols{
		"author_type": "agent", "author_id": leader, "source_task_id": leaderRun,
	})
	workerRun := dbfx.Task(t, worker, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": child, "status": "running", "usage_squad_id": squadID,
		"trigger_comment_id": handoff, "started_at": testutil.Raw("now()"),
	})
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": workerRun, "seq": 1, "type": "tool_use", "tool": "bash"})
	// Its log was cleared after it failed.
	soloRun := dbfx.Task(t, solo, testutil.Cols{"runtime_id": runtimeID, "issue_id": apart, "status": "failed",
		"started_at": testutil.Raw("now() - interval '2 minutes'"), "completed_at": testutil.Raw("now() - interval '1 minute'"),
		"transcript_purged_at": testutil.Raw("now()"), "transcript_purged_by": testUserID})
	staleRun := dbfx.Task(t, solo, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": quiet, "status": "completed",
		"created_at": testutil.Raw("now() - interval '3 days'"), "completed_at": testutil.Raw("now() - interval '3 days'"),
	})
	// Quick create: no issue, chat or autopilot behind it.
	dbfx.Task(t, solo, testutil.Cols{"runtime_id": runtimeID, "status": "failed",
		"completed_at": testutil.Raw("now()")})
	dbfx.Task(t, solo, testutil.Cols{"runtime_id": runtimeID, "status": "running", "chat_session_id": dbfx.ChatSession(t, solo)})

	var snapshot CollaborationResponse
	collaborationAsForTest(t, "", "").Want(http.StatusOK).JSON(&snapshot)

	if snapshot.WindowHours != collaborationDefaultWindowHours {
		t.Fatalf("window = %d, want %d", snapshot.WindowHours, collaborationDefaultWindowHours)
	}
	if _, err := time.Parse(time.RFC3339, snapshot.GeneratedAt); err != nil {
		t.Fatalf("generated_at = %q: %v", snapshot.GeneratedAt, err)
	}

	gotLeader, ok := collaborationRunByID(snapshot, leaderRun)
	if !ok {
		t.Fatalf("leader run %s is missing", leaderRun)
	}
	if gotLeader.SquadID == nil || *gotLeader.SquadID != squadID || !gotLeader.IsLeaderTask || gotLeader.IssueID != root || len(gotLeader.Sources) != 0 {
		t.Errorf("leader run = %+v", gotLeader)
	}
	if gotLeader.AccountableUserID == nil || *gotLeader.AccountableUserID != testUserID {
		t.Errorf("leader run accountable = %v, want %s", gotLeader.AccountableUserID, testUserID)
	}
	gotWorker, ok := collaborationRunByID(snapshot, workerRun)
	if !ok {
		t.Fatalf("worker run %s is missing", workerRun)
	}
	if gotWorker.SquadID == nil || *gotWorker.SquadID != squadID || gotWorker.IssueID != child || gotWorker.ToolCalls != 1 {
		t.Errorf("worker run = %+v", gotWorker)
	}
	if len(gotWorker.Sources) != 1 || gotWorker.Sources[0].TaskID != leaderRun || gotWorker.Sources[0].AgentID != leader || gotWorker.Sources[0].Via != "trigger" {
		t.Errorf("worker run sources = %+v, want the leader's run as its trigger", gotWorker.Sources)
	}
	if got := gotWorker.Sources[0].SquadID; got == nil || *got != squadID {
		t.Errorf("worker run source squad = %v, want %s", got, squadID)
	}
	gotSolo, ok := collaborationRunByID(snapshot, soloRun)
	if !ok {
		t.Fatalf("standalone run %s is missing", soloRun)
	}
	if gotSolo.SquadID != nil || gotSolo.Status != "failed" || gotSolo.IssueID != apart {
		t.Errorf("standalone run = %+v, want a failed run in no squad", gotSolo)
	}
	if gotSolo.TranscriptPurgedAt == nil || gotSolo.TranscriptPurgedBy != testUserID {
		t.Errorf("standalone run log cleared = %v by %q, want it marked as cleared by %s", gotSolo.TranscriptPurgedAt, gotSolo.TranscriptPurgedBy, testUserID)
	}
	if gotLeader.TranscriptPurgedAt != nil || gotLeader.TranscriptPurgedBy != "" {
		t.Errorf("leader run log cleared = %v by %q, want no mark on a run nobody cleared", gotLeader.TranscriptPurgedAt, gotLeader.TranscriptPurgedBy)
	}
	if _, drawn := collaborationRunByID(snapshot, staleRun); drawn {
		t.Errorf("run %s finished before the window is in the snapshot", staleRun)
	}

	for name, id := range map[string]string{"root": root, "child": child, "sibling": sibling, "grandchild": grandchild} {
		got, ok := collaborationIssueByID(snapshot, id)
		if !ok {
			t.Fatalf("%s issue %s is missing", name, id)
		}
		if got.RootIssueID != root {
			t.Errorf("%s issue root = %s, want %s", name, got.RootIssueID, root)
		}
		if got.Identifier == "" || got.StatusCategory == "" || got.CreatedAt == "" {
			t.Errorf("%s issue = %+v", name, got)
		}
	}
	if got, _ := collaborationIssueByID(snapshot, child); got.ParentIssueID == nil || *got.ParentIssueID != root {
		t.Errorf("child issue parent = %v, want %s", got.ParentIssueID, root)
	}
	if got, _ := collaborationIssueByID(snapshot, root); got.Description != "collaboration root body" {
		t.Errorf("root issue description = %q, want the issue body", got.Description)
	}
	// The person behind an issue's first run; nobody is behind the worker's.
	if got, _ := collaborationIssueByID(snapshot, root); got.RequesterID == nil || *got.RequesterID != testUserID {
		t.Errorf("root issue requester = %v, want %s", got.RequesterID, testUserID)
	}
	if got, _ := collaborationIssueByID(snapshot, child); got.RequesterID != nil {
		t.Errorf("child issue requester = %v, want none", *got.RequesterID)
	}
	if got, _ := collaborationIssueByID(snapshot, sibling); got.StatusCategory != "done" {
		t.Errorf("sibling issue category = %q, want done", got.StatusCategory)
	}
	if got, _ := collaborationIssueByID(snapshot, grandchild); len(got.BlockedBy) != 1 || got.BlockedBy[0] != blocker || got.BlockedCount != 1 {
		t.Errorf("grandchild blocked_by = %v (count %d), want [%s] (count 1)", got.BlockedBy, got.BlockedCount, blocker)
	}
	if got, ok := collaborationIssueByID(snapshot, apart); !ok || got.RootIssueID != apart {
		t.Errorf("standalone issue = %+v (present %v), want its own root", got, ok)
	}
	if _, drawn := collaborationIssueByID(snapshot, quiet); drawn {
		t.Errorf("closed issue %s with no run in the window is in the snapshot", quiet)
	}

	unattached := map[string]CollaborationUnattachedRuns{}
	for _, row := range snapshot.Unattached {
		if row.AgentID == solo {
			unattached[row.Kind] = row
		}
	}
	if got := unattached["other"]; got.Runs != 1 || got.Failed != 1 || got.InFlight != 0 {
		t.Errorf("quick-create runs = %+v, want one failed run", got)
	}
	if got := unattached["chat"]; got.Runs != 1 || got.InFlight != 1 || got.Failed != 0 {
		t.Errorf("chat runs = %+v, want one run in flight", got)
	}

	// A wider window brings the finished run and its issue back.
	var wide CollaborationResponse
	collaborationAsForTest(t, "", "?window_hours=168").Want(http.StatusOK).JSON(&wide)
	if _, drawn := collaborationRunByID(wide, staleRun); !drawn || wide.WindowHours != 168 {
		t.Errorf("7-day snapshot (window %d) is missing run %s", wide.WindowHours, staleRun)
	}
	if _, drawn := collaborationIssueByID(wide, quiet); !drawn {
		t.Errorf("7-day snapshot is missing issue %s", quiet)
	}
}

// A run on an issue in a private project keeps its place for someone outside
// the project, and tells them nothing about the issue.
func TestGetCollaborationRestrictsPrivateProjectRuns(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	f := newPrivateProjectFixture(t)
	runtimeID := handlerTestRuntimeID(t)
	agent := createHandlerTestAgent(t, "collaboration-private-agent", []byte(`{}`))
	if _, err := testPool.Exec(context.Background(),
		`UPDATE issue SET description = $1 WHERE id = $2`, f.marker+" secret body", f.secretIssue); err != nil {
		t.Fatalf("set secret issue description: %v", err)
	}
	secretRun := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": f.secretIssue, "status": "running",
		"originator_user_id": f.insider, "accountable_user_id": f.insider, "started_at": testutil.Raw("now()"),
	})
	dbfx.Insert(t, "task_message", testutil.Cols{"task_id": secretRun, "seq": 1, "type": "tool_use", "tool": "secret_tool"})
	publicRun := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtimeID, "issue_id": f.publicIssue, "status": "running", "started_at": testutil.Raw("now()")})
	dbfx.InsertNoID(t, "issue_blocker", testutil.Cols{
		"workspace_id":     testWorkspaceID,
		"issue_id":         f.publicIssue,
		"blocker_issue_id": f.secretIssue,
		"created_by_type":  "member",
		"created_by_id":    testUserID,
	}, "issue_id = $1 AND blocker_issue_id = $2", f.publicIssue, f.secretIssue)

	var outside CollaborationResponse
	resp := collaborationAsForTest(t, f.outsider, "").Want(http.StatusOK)
	resp.JSON(&outside)
	for what, secret := range map[string]string{
		"issue": f.secretIssue, "issue title": f.marker + " secret", "issue body": f.marker + " secret body",
		"requester": f.insider, "tool": "secret_tool",
	} {
		if strings.Contains(resp.Text(), secret) {
			t.Fatalf("snapshot for an outsider names the private %s %q", what, secret)
		}
	}
	got, ok := collaborationRunByID(outside, secretRun)
	if !ok {
		t.Fatalf("run %s on a private issue is missing from an outsider's snapshot", secretRun)
	}
	if !got.Restricted || got.IssueID != "" || got.RuntimeID != "" || got.OriginatorUserID != nil || got.ToolCalls != 0 {
		t.Errorf("restricted run = %+v", got)
	}
	if got.AgentID != agent || got.Status != "running" {
		t.Errorf("restricted run lost what the boards need: %+v", got)
	}
	// A blocker the outsider cannot see holds the public issue back without
	// being named.
	if got, ok := collaborationIssueByID(outside, f.publicIssue); !ok || got.BlockedCount != 1 || len(got.BlockedBy) != 0 {
		t.Errorf("public issue for an outsider = blocked by %v (count %d, present %v), want an unnamed blocker counted once", got.BlockedBy, got.BlockedCount, ok)
	}
	if got, ok := collaborationRunByID(outside, publicRun); !ok || got.Restricted || got.IssueID != f.publicIssue {
		t.Errorf("public run for an outsider = %+v (present %v)", got, ok)
	}

	var inside CollaborationResponse
	collaborationAsForTest(t, f.insider, "").Want(http.StatusOK).JSON(&inside)
	if got, ok := collaborationRunByID(inside, secretRun); !ok || got.Restricted || got.IssueID != f.secretIssue {
		t.Errorf("run for a project member = %+v (present %v)", got, ok)
	}
	if got, ok := collaborationIssueByID(inside, f.secretIssue); !ok || got.Description != f.marker+" secret body" {
		t.Errorf("private issue %s for a project member = %+v (present %v)", f.secretIssue, got, ok)
	}
}

// An agent a member may not see takes its runs out of that member's snapshot,
// and is not named as the upstream of anyone else's.
func TestGetCollaborationLeavesOutAgentsTheCallerMayNotSee(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	member := createPlainMember(t, "collaboration-plain-member@multica.test")
	open := createHandlerTestAgent(t, "collaboration-open-agent", []byte(`{}`))
	// Private to the workspace owner.
	private := dbfx.Agent(t, "collaboration private agent", runtimeID)
	issue := dbfx.Issue(t, "collaboration private agent issue")

	privateRun := dbfx.Task(t, private, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": issue, "status": "completed",
		"started_at": testutil.Raw("now() - interval '5 minutes'"), "completed_at": testutil.Raw("now() - interval '4 minutes'"),
	})
	handoff := dbfx.Comment(t, issue, "over to you", testutil.Cols{
		"author_type": "agent", "author_id": private, "source_task_id": privateRun,
	})
	openRun := dbfx.Task(t, open, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": issue, "status": "running",
		"trigger_comment_id": handoff, "started_at": testutil.Raw("now()"),
	})
	dbfx.Task(t, private, testutil.Cols{"runtime_id": runtimeID, "status": "running"})

	var owner CollaborationResponse
	collaborationAsForTest(t, "", "").Want(http.StatusOK).JSON(&owner)
	if _, ok := collaborationRunByID(owner, privateRun); !ok {
		t.Fatalf("the owner's snapshot is missing run %s of its own private agent", privateRun)
	}
	if got, ok := collaborationRunByID(owner, openRun); !ok || len(got.Sources) != 1 || got.Sources[0].AgentID != private {
		t.Errorf("the owner's run = %+v (present %v), want the private agent's run as its upstream", got, ok)
	}

	var plain CollaborationResponse
	resp := collaborationAsForTest(t, member, "").Want(http.StatusOK)
	resp.JSON(&plain)
	if strings.Contains(resp.Text(), private) {
		t.Fatalf("snapshot for a plain member names the private agent %s", private)
	}
	if _, ok := collaborationRunByID(plain, privateRun); ok {
		t.Errorf("run %s of a private agent is in a plain member's snapshot", privateRun)
	}
	if got, ok := collaborationRunByID(plain, openRun); !ok || len(got.Sources) != 0 || got.TriggerAuthorID != nil {
		t.Errorf("a plain member's run = %+v (present %v), want it with no upstream or trigger author named", got, ok)
	}
}

func TestGetCollaborationRejectsBadWindow(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	for _, query := range []string{"?window_hours=-1", "?window_hours=721", "?window_hours=soon"} {
		collaborationAsForTest(t, "", query).Want(http.StatusBadRequest)
	}
	// 0 asks for the whole history; 720 is the 30-day cap.
	for _, query := range []string{"?window_hours=0", "?window_hours=720"} {
		collaborationAsForTest(t, "", query).Want(http.StatusOK)
	}
}

// An issue's requester is read from its whole history, so the time range does
// not change who asked for it.
func TestGetCollaborationRequesterDoesNotDependOnTheWindow(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	agent := createHandlerTestAgent(t, "collaboration-requester-agent", []byte(`{}`))
	issue := dbfx.Issue(t, "collaboration requester issue", testutil.Cols{"creator_type": "agent", "creator_id": agent})
	dbfx.Task(t, agent, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": issue, "status": "completed",
		"originator_user_id": testUserID, "accountable_user_id": testUserID,
		"created_at": testutil.Raw("now() - interval '3 days'"), "completed_at": testutil.Raw("now() - interval '3 days'"),
	})
	dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtimeID, "issue_id": issue, "status": "running", "started_at": testutil.Raw("now()")})

	var snapshot CollaborationResponse
	collaborationAsForTest(t, "", "?window_hours=1").Want(http.StatusOK).JSON(&snapshot)
	got, ok := collaborationIssueByID(snapshot, issue)
	if !ok {
		t.Fatalf("issue %s is missing", issue)
	}
	if got.RequesterID == nil || *got.RequesterID != testUserID {
		t.Errorf("requester = %v, want %s from the run before the window", got.RequesterID, testUserID)
	}

	// The requester recorded on an issue is who asked, run or no run, and
	// whoever is behind its runs.
	asker := createPlainMember(t, "collaboration-requester-asker@multica.test")
	recorded := dbfx.Issue(t, "collaboration recorded requester", testutil.Cols{
		"creator_type": "agent", "creator_id": agent, "requester_user_id": asker,
		"assignee_type": "agent", "assignee_id": agent,
	})
	ran := dbfx.Issue(t, "collaboration recorded requester with a run", testutil.Cols{
		"creator_type": "agent", "creator_id": agent, "requester_user_id": asker,
	})
	dbfx.Task(t, agent, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": ran, "status": "running", "started_at": testutil.Raw("now()"),
		"originator_user_id": testUserID, "accountable_user_id": testUserID,
	})
	collaborationAsForTest(t, "", "?window_hours=1").Want(http.StatusOK).JSON(&snapshot)
	for name, id := range map[string]string{"never run": recorded, "run for someone else": ran} {
		got, ok := collaborationIssueByID(snapshot, id)
		if !ok {
			t.Fatalf("issue %s (%s) is missing", id, name)
		}
		if got.RequesterID == nil || *got.RequesterID != asker {
			t.Errorf("requester of the issue %s = %v, want the recorded %s", name, got.RequesterID, asker)
		}
	}
}

// A run names where it came from even when no comment does: the lineage
// column's upstream, with the squad that upstream ran for.
func TestGetCollaborationNamesTheSquadOfADelegatedUpstream(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	leader := createHandlerTestAgent(t, "collaboration-delegated-leader", []byte(`{}`))
	worker := createHandlerTestAgent(t, "collaboration-delegated-worker", []byte(`{}`))
	squadID := dbfx.Squad(t, "Collaboration delegated squad", leader)
	issue := dbfx.Issue(t, "collaboration delegated issue")
	// Older than the window: the downstream run is the only thing that says
	// which squad the work came from.
	upstream := dbfx.Task(t, leader, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": issue, "status": "completed", "usage_squad_id": squadID,
		"created_at": testutil.Raw("now() - interval '3 days'"), "completed_at": testutil.Raw("now() - interval '3 days'"),
	})
	downstream := dbfx.Task(t, worker, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": issue, "status": "running", "delegated_from_task_id": upstream, "started_at": testutil.Raw("now()"),
	})

	var snapshot CollaborationResponse
	collaborationAsForTest(t, "", "?window_hours=1").Want(http.StatusOK).JSON(&snapshot)
	if _, ok := collaborationRunByID(snapshot, upstream); ok {
		t.Fatalf("upstream run %s older than the window is in the snapshot", upstream)
	}
	got, ok := collaborationRunByID(snapshot, downstream)
	if !ok {
		t.Fatalf("downstream run %s is missing", downstream)
	}
	if len(got.Sources) != 1 || got.Sources[0].Via != "delegated" || got.Sources[0].TaskID != upstream || got.Sources[0].AgentID != leader {
		t.Fatalf("downstream sources = %+v, want the delegated upstream", got.Sources)
	}
	if squad := got.Sources[0].SquadID; squad == nil || *squad != squadID {
		t.Errorf("delegated upstream squad = %v, want %s", squad, squadID)
	}
	// The run itself was for no squad.
	if got.SquadID != nil {
		t.Errorf("downstream squad = %v, want none", *got.SquadID)
	}
}

// A hidden issue brings nothing with it: not the tree it hangs under, and not
// its own id on the issues around it.
func TestGetCollaborationHiddenIssueBringsNoTree(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	f := newPrivateProjectFixture(t)
	runtimeID := handlerTestRuntimeID(t)
	agent := createHandlerTestAgent(t, "collaboration-hidden-tree-agent", []byte(`{}`))
	epic := dbfx.Issue(t, f.marker+" public epic", testutil.Cols{"status": "done"})
	closed := dbfx.Issue(t, f.marker+" public closed child", testutil.Cols{"status": "done", "parent_issue_id": epic})
	under := dbfx.Issue(t, f.marker+" public issue under the secret one", testutil.Cols{"parent_issue_id": f.secretIssue})
	dbfx.Exec(t, "UPDATE issue SET parent_issue_id = $1, assignee_type = 'agent', assignee_id = $2 WHERE id = $3", epic, agent, f.secretIssue)
	dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtimeID, "issue_id": under, "status": "running", "started_at": testutil.Raw("now()")})

	var outside CollaborationResponse
	resp := collaborationAsForTest(t, f.outsider, "").Want(http.StatusOK)
	resp.JSON(&outside)
	if strings.Contains(resp.Text(), f.secretIssue) {
		t.Fatalf("snapshot for an outsider names the private issue %s", f.secretIssue)
	}
	for name, id := range map[string]string{"epic": epic, "closed child": closed} {
		if _, drawn := collaborationIssueByID(outside, id); drawn {
			t.Errorf("the %s %s is in an outsider's snapshot only because a hidden issue hangs under it", name, id)
		}
	}
	// An issue under the hidden one is the top of its own tree.
	got, ok := collaborationIssueByID(outside, under)
	if !ok {
		t.Fatalf("visible issue %s under a hidden parent is missing", under)
	}
	if got.RootIssueID != under || got.ParentIssueID != nil {
		t.Errorf("issue under a hidden parent = root %s parent %v, want its own root and no parent", got.RootIssueID, got.ParentIssueID)
	}

	var inside CollaborationResponse
	collaborationAsForTest(t, f.insider, "").Want(http.StatusOK).JSON(&inside)
	for name, id := range map[string]string{"epic": epic, "closed child": closed, "secret": f.secretIssue, "issue under it": under} {
		got, ok := collaborationIssueByID(inside, id)
		if !ok {
			t.Fatalf("the %s %s is missing from a project member's snapshot", name, id)
		}
		if got.RootIssueID != epic {
			t.Errorf("the %s root = %s, want the epic %s", name, got.RootIssueID, epic)
		}
	}
}

// The caps, in a workspace of their own so nothing else counts toward them.
func TestGetCollaborationCaps(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	wsID := dbfx.Workspace(t, "Collaboration caps", fmt.Sprintf("collaboration-caps-%d", time.Now().UnixNano()), testutil.Cols{"issue_prefix": "CAP"})
	dbfx.Member(t, wsID, testUserID, "owner")
	inWorkspace := testutil.Cols{"workspace_id": wsID}
	agent := dbfx.Agent(t, "collaboration caps agent", runtimeID, inWorkspace, testutil.Cols{"visibility": "workspace", "permission_mode": "public_to"})
	dbfx.Exec(t, `INSERT INTO agent_invocation_target (agent_id, target_type, target_id) VALUES ($1, 'workspace', $2)`, agent, wsID)
	// Private to the workspace owner: a plain member may not see it.
	privateAgent := dbfx.Agent(t, "collaboration caps private agent", runtimeID, inWorkspace)
	plain := createPlainMember(t, fmt.Sprintf("collaboration-caps-%d@multica.test", time.Now().UnixNano()))
	dbfx.Member(t, wsID, plain, "member")
	squadID := dbfx.Squad(t, "Collaboration caps squad", agent, inWorkspace)

	stuck := dbfx.Issue(t, "collaboration caps stuck", inWorkspace)
	busy := dbfx.Issue(t, "collaboration caps busy", inWorkspace)
	// The oldest run is the one still going.
	stuckRun := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": stuck, "status": "running",
		"created_at": testutil.Raw("now() - interval '3 days'"), "started_at": testutil.Raw("now() - interval '3 days'"),
	})
	finished := func(minutesAgo int) string {
		at := testutil.Raw(fmt.Sprintf("now() - interval '%d minutes'", minutesAgo))
		return dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtimeID, "issue_id": busy, "status": "completed", "created_at": at, "completed_at": at})
	}
	olderRun, newerRun := finished(20), finished(10)
	// Assigned, never run on: the backlog.
	assigned := testutil.Cols{"assignee_type": "agent", "assignee_id": agent}
	stale := dbfx.Issue(t, "collaboration caps stale backlog", inWorkspace, assigned, testutil.Cols{"updated_at": testutil.Raw("now() - interval '2 days'")})
	fresh := dbfx.Issue(t, "collaboration caps fresh backlog", inWorkspace, assigned)
	closed := dbfx.Issue(t, "collaboration caps closed backlog", inWorkspace, assigned, testutil.Cols{"status": "done"})
	// A status of the workspace's own that counts as done closes an issue too.
	dbfx.Insert(t, "issue_status", testutil.Cols{"workspace_id": wsID, "key": "shipped", "name": "Shipped", "category": "done", "color": "#22c55e", "position": 99})
	shipped := dbfx.Issue(t, "collaboration caps shipped backlog", inWorkspace, assigned, testutil.Cols{"status": "shipped"})
	// The newest assigned issue of all is one the window's runs touched: it
	// takes no place in the backlog.
	dbfx.Exec(t, "UPDATE issue SET assignee_type = 'squad', assignee_id = $1, updated_at = now() + interval '1 minute' WHERE id = $2", squadID, busy)
	// An escalation placeholder that never started is nobody's work; a run
	// that finished in the window is, however long ago it was created.
	placeholder := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": busy, "status": "cancelled", "escalation_for_task_id": stuckRun,
	})
	longRun := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id": runtimeID, "issue_id": busy, "status": "failed",
		"created_at": testutil.Raw("now() - interval '3 days'"), "started_at": testutil.Raw("now() - interval '3 days'"),
		"completed_at": testutil.Raw("now() - interval '30 minutes'"),
	})
	// A chain deeper than the walk up goes: the issue the walk stops at, 20
	// above the run's, is the top of the tree, and everything under it is
	// drawn once.
	const deepTop = 3
	deep := []string{dbfx.Issue(t, "collaboration caps deep 0", inWorkspace)}
	for level := 1; level <= 23; level++ {
		deep = append(deep, dbfx.Issue(t, fmt.Sprintf("collaboration caps deep %d", level), inWorkspace, testutil.Cols{"parent_issue_id": deep[level-1]}))
	}
	deepRun := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtimeID, "issue_id": deep[23], "status": "running", "started_at": testutil.Raw("now()")})

	readQuery := func(userID, query string) CollaborationResponse {
		t.Helper()
		path := "/api/dashboard/collaboration" + query
		req := newRequest(http.MethodGet, path, nil)
		if userID != "" {
			req = newRequestAs(userID, http.MethodGet, path, nil)
		}
		req.Header.Set("X-Workspace-ID", wsID)
		var snapshot CollaborationResponse
		testutil.Call(t, testHandler.GetCollaboration, req).Want(http.StatusOK).JSON(&snapshot)
		return snapshot
	}
	readAs := func(userID string) CollaborationResponse { t.Helper(); return readQuery(userID, "") }
	read := func() CollaborationResponse { t.Helper(); return readAs("") }
	has := func(snapshot CollaborationResponse, issue string) bool {
		_, ok := collaborationIssueByID(snapshot, issue)
		return ok
	}

	whole := read()
	if whole.Truncated {
		t.Errorf("snapshot under every cap says it was cut")
	}
	if len(whole.Runs) != 5 || !has(whole, stale) || !has(whole, fresh) {
		t.Errorf("snapshot under every cap = %d runs, stale backlog %v, fresh backlog %v; want 5 runs and both", len(whole.Runs), has(whole, stale), has(whole, fresh))
	}
	if has(whole, closed) || has(whole, shipped) {
		t.Errorf("closed assigned issues with no run are in the backlog: done %v, custom done status %v", has(whole, closed), has(whole, shipped))
	}
	if _, ok := collaborationRunByID(whole, placeholder); ok {
		t.Errorf("an escalation placeholder that never started is in the snapshot")
	}
	if _, ok := collaborationRunByID(whole, longRun); !ok {
		t.Errorf("a run created before the window and finished inside it is missing")
	}
	if _, ok := collaborationRunByID(whole, deepRun); !ok {
		t.Errorf("the run at the bottom of a 24-deep chain is missing")
	}
	seenDeep := map[string]int{}
	for _, issue := range whole.Issues {
		seenDeep[issue.ID]++
	}
	for level, id := range deep {
		want := 1
		if level < deepTop {
			want = 0
		}
		if seenDeep[id] != want {
			t.Errorf("issue at depth %d of the deep chain appears %d times, want %d", level, seenDeep[id], want)
		}
	}
	for _, level := range []int{deepTop, 23} {
		if got, _ := collaborationIssueByID(whole, deep[level]); got.RootIssueID != deep[deepTop] {
			t.Errorf("deep chain issue at depth %d root = %s, want the issue the walk stopped at, %s", level, got.RootIssueID, deep[deepTop])
		}
	}

	// Another workspace's snapshot holds none of this.
	var other CollaborationResponse
	collaborationAsForTest(t, "", "?window_hours=168").Want(http.StatusOK).JSON(&other)
	if _, ok := collaborationRunByID(other, stuckRun); ok || has(other, stuck) || has(other, fresh) {
		t.Errorf("another workspace's snapshot holds this workspace's runs or issues")
	}

	t.Run("runs", func(t *testing.T) {
		defer func(limit int) { collaborationRunLimit = limit }(collaborationRunLimit)
		collaborationRunLimit = 3
		cut := read()
		if !cut.Truncated {
			t.Errorf("snapshot past the run cap does not say it was cut")
		}
		// Runs still in flight are kept ahead of newer finished ones.
		for name, id := range map[string]string{"old run still in flight": stuckRun, "deep chain's run": deepRun, "newest finished run": newerRun} {
			if _, ok := collaborationRunByID(cut, id); !ok {
				t.Errorf("the %s fell to the cap", name)
			}
		}
		if _, ok := collaborationRunByID(cut, olderRun); ok {
			t.Errorf("an older finished run survived a cap of three")
		}
	})

	// Runs the caller may not see take no place under the cap.
	t.Run("runs of hidden agents", func(t *testing.T) {
		var hiddenRuns []string
		for range 3 {
			hiddenRuns = append(hiddenRuns, dbfx.Task(t, privateAgent, testutil.Cols{"runtime_id": runtimeID, "issue_id": busy, "status": "running", "started_at": testutil.Raw("now()")}))
		}
		defer func(limit int) { collaborationRunLimit = limit }(collaborationRunLimit)
		collaborationRunLimit = 5
		// The owner sees eight runs, cut to five.
		if owner := read(); !owner.Truncated {
			t.Errorf("the owner's snapshot past the run cap does not say it was cut")
		}
		member := readAs(plain)
		if member.Truncated || len(member.Runs) != 5 {
			t.Errorf("a plain member's snapshot = %d runs, cut %v; want its own 5 runs, uncut", len(member.Runs), member.Truncated)
		}
		for _, id := range hiddenRuns {
			if _, ok := collaborationRunByID(member, id); ok {
				t.Errorf("run %s of a private agent is in a plain member's snapshot", id)
			}
		}
	})

	// One squad's snapshot spends the cap on that squad's runs alone.
	t.Run("runs of one squad", func(t *testing.T) {
		neighbour := dbfx.Squad(t, "Collaboration caps neighbour squad", agent, inWorkspace)
		// Older than every other run in the workspace, in flight or finished,
		// so a cap spent on the workspace's runs would leave these two out.
		squadInFlight := dbfx.Task(t, agent, testutil.Cols{
			"runtime_id": runtimeID, "issue_id": busy, "status": "running", "usage_squad_id": squadID,
			"created_at": testutil.Raw("now() - interval '4 days'"), "started_at": testutil.Raw("now() - interval '4 days'"),
		})
		squadFinished := dbfx.Task(t, agent, testutil.Cols{
			"runtime_id": runtimeID, "issue_id": busy, "status": "completed", "usage_squad_id": squadID,
			"created_at": testutil.Raw("now() - interval '2 hours'"), "completed_at": testutil.Raw("now() - interval '2 hours'"),
		})
		for range 3 {
			dbfx.Task(t, agent, testutil.Cols{
				"runtime_id": runtimeID, "issue_id": busy, "status": "running", "usage_squad_id": neighbour, "started_at": testutil.Raw("now()"),
			})
		}
		defer func(limit int) { collaborationRunLimit = limit }(collaborationRunLimit)

		collaborationRunLimit = 2
		whole := readQuery("", "?squad_id="+squadID)
		if whole.Truncated || len(whole.Runs) != 2 {
			t.Errorf("the squad's snapshot at the run cap = %d runs, cut %v; want its own 2 runs, uncut", len(whole.Runs), whole.Truncated)
		}
		for name, id := range map[string]string{"run in flight": squadInFlight, "finished run": squadFinished} {
			if _, ok := collaborationRunByID(whole, id); !ok {
				t.Errorf("the squad's %s fell to a cap its own runs fit under", name)
			}
		}
		// The workspace's own read of the same rows is past the cap.
		if workspace := read(); !workspace.Truncated {
			t.Errorf("the workspace's snapshot past the run cap does not say it was cut")
		}

		collaborationRunLimit = 1
		cut := readQuery("", "?squad_id="+squadID)
		if !cut.Truncated || len(cut.Runs) != 1 {
			t.Errorf("the squad's snapshot past the run cap = %d runs, cut %v; want 1 run and cut", len(cut.Runs), cut.Truncated)
		}
		if _, ok := collaborationRunByID(cut, squadInFlight); !ok {
			t.Errorf("the squad's run in flight fell to the cap ahead of a finished one")
		}
	})

	t.Run("backlog", func(t *testing.T) {
		defer func(limit int) { collaborationBacklogLimit = limit }(collaborationBacklogLimit)
		collaborationBacklogLimit = 1
		cut := read()
		if !cut.Truncated {
			t.Errorf("snapshot past the backlog cap does not say it was cut")
		}
		// The cap is spent on the newest issue no run touched, not on the
		// still newer one that is drawn anyway.
		if !has(cut, fresh) || has(cut, stale) {
			t.Errorf("backlog cut to one = fresh %v stale %v, want the most recently updated only", has(cut, fresh), has(cut, stale))
		}
		// Issues the window's runs touched are not backlog.
		if !has(cut, stuck) || !has(cut, busy) {
			t.Errorf("issues with runs fell to the backlog cap")
		}
	})

	t.Run("issues", func(t *testing.T) {
		defer func(limit int) { collaborationIssueLimit = limit }(collaborationIssueLimit)
		// Room for what runs touched, the backlog and the tops of trees, and
		// not for the issues that are only the middle of the deep chain.
		collaborationIssueLimit = 6
		cut := read()
		if !cut.Truncated {
			t.Errorf("snapshot past the issue cap does not say it was cut")
		}
		for name, id := range map[string]string{"stuck": stuck, "busy": busy, "stale backlog": stale, "fresh backlog": fresh, "deep top": deep[deepTop], "deep bottom": deep[23]} {
			if !has(cut, id) {
				t.Errorf("the %s issue fell to the issue cap ahead of an issue that is only part of a tree", name)
			}
		}
	})
}

// One squad's snapshot holds the runs attributed to that squad and its own
// assigned backlog, read by the rules the workspace's snapshot uses.
func TestGetCollaborationOfOneSquad(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	leader := createHandlerTestAgent(t, "collaboration-squad-leader", []byte(`{}`))
	worker := createHandlerTestAgent(t, "collaboration-squad-worker", []byte(`{}`))
	squadID := dbfx.Squad(t, "Collaboration one squad", leader)
	otherSquadID := dbfx.Squad(t, "Collaboration one squad neighbour", leader)
	dbfx.SquadMember(t, squadID, "agent", leader)
	dbfx.SquadMember(t, squadID, "agent", worker)

	squadIssue := testutil.Cols{"assignee_type": "squad", "assignee_id": squadID}
	intake := dbfx.Issue(t, "collaboration squad intake", squadIssue)
	waiting := dbfx.Issue(t, "collaboration squad waiting", squadIssue)
	finished := dbfx.Issue(t, "collaboration squad finished", squadIssue, testutil.Cols{"status": "done"})
	// Assigned and never run on: this squad's backlog.
	untouched := dbfx.Issue(t, "collaboration squad untouched", squadIssue)
	elsewhere := dbfx.Issue(t, "collaboration squad elsewhere")
	// Somebody else's backlog: a neighbour squad's, and the squad's own agent's.
	neighbourBacklog := dbfx.Issue(t, "collaboration squad neighbour backlog", testutil.Cols{"assignee_type": "squad", "assignee_id": otherSquadID})
	agentBacklog := dbfx.Issue(t, "collaboration squad agent backlog", testutil.Cols{"assignee_type": "agent", "assignee_id": worker})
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
	// The same agents working outside this squad are not this squad's runs.
	neighbourRun := dbfx.Task(t, leader, testutil.Cols{"runtime_id": runtimeID, "issue_id": elsewhere, "status": "running", "squad_id": otherSquadID})
	soloRun := dbfx.Task(t, worker, testutil.Cols{"runtime_id": runtimeID, "issue_id": elsewhere, "status": "running"})
	// A run with no issue is counted for the workspace and for no squad.
	dbfx.Task(t, worker, testutil.Cols{"runtime_id": runtimeID, "status": "running", "chat_session_id": dbfx.ChatSession(t, worker)})
	// Attribution is usage_squad_id, else squad_id, and nothing else: a run
	// that carries only squad_id is the squad's, one whose usage is another
	// squad's is that squad's, and the agent need not be a member.
	justNow := testutil.Cols{"status": "completed", "started_at": testutil.Raw("now()"), "completed_at": testutil.Raw("now()")}
	squadOnlyRun := dbfx.Task(t, leader, testutil.Cols{"runtime_id": runtimeID, "issue_id": waiting, "squad_id": squadID}, justNow)
	lentRun := dbfx.Task(t, leader, testutil.Cols{"runtime_id": runtimeID, "issue_id": elsewhere, "squad_id": squadID, "usage_squad_id": otherSquadID}, justNow)
	outsider := createHandlerTestAgent(t, "collaboration-squad-outsider", []byte(`{}`))
	outsiderRun := task(outsider, intake, justNow)

	var snapshot CollaborationResponse
	resp := squadCollaborationAsForTest(t, "", squadID, "").Want(http.StatusOK)
	resp.JSON(&snapshot)

	if snapshot.WindowHours != collaborationDefaultWindowHours || snapshot.Truncated {
		t.Fatalf("snapshot header = window %d, truncated %v", snapshot.WindowHours, snapshot.Truncated)
	}
	if _, err := time.Parse(time.RFC3339, snapshot.GeneratedAt); err != nil {
		t.Fatalf("generated_at = %q: %v", snapshot.GeneratedAt, err)
	}
	if len(snapshot.Unattached) != 0 || !strings.Contains(resp.Text(), `"unattached":[]`) {
		t.Errorf("unattached = %+v, want an empty list for one squad", snapshot.Unattached)
	}
	var workspace CollaborationResponse
	collaborationAsForTest(t, "", "").Want(http.StatusOK).JSON(&workspace)
	counted := false
	for _, row := range workspace.Unattached {
		counted = counted || (row.AgentID == worker && row.Kind == "chat")
	}
	if !counted {
		t.Errorf("the workspace's snapshot does not count the worker's chat run: %+v", workspace.Unattached)
	}

	for _, run := range snapshot.Runs {
		if run.SquadID == nil || *run.SquadID != squadID {
			t.Errorf("run %s in the squad's snapshot is attributed to %v", run.ID, run.SquadID)
		}
	}
	for name, id := range map[string]string{"stale": staleRun, "neighbour squad": neighbourRun, "standalone": soloRun, "usage of the neighbour squad": lentRun} {
		if _, drawn := collaborationRunByID(snapshot, id); drawn {
			t.Errorf("%s run %s is in the squad's snapshot", name, id)
		}
	}
	if _, drawn := collaborationRunByID(snapshot, stuckRun); !drawn {
		t.Errorf("queued run %s older than the window is missing", stuckRun)
	}
	for name, id := range map[string]string{"run with squad_id alone": squadOnlyRun, "run by an agent outside the squad": outsiderRun} {
		if got, drawn := collaborationRunByID(snapshot, id); !drawn || got.SquadID == nil || *got.SquadID != squadID {
			t.Errorf("the %s, %s, = %+v (present %v), want it attributed to the squad", name, id, got, drawn)
		}
	}
	var neighbour CollaborationResponse
	squadCollaborationAsForTest(t, "", otherSquadID, "").Want(http.StatusOK).JSON(&neighbour)
	for name, id := range map[string]string{"run with its squad_id alone": neighbourRun, "run whose usage is its own": lentRun} {
		if got, drawn := collaborationRunByID(neighbour, id); !drawn || got.SquadID == nil || *got.SquadID != otherSquadID {
			t.Errorf("the neighbour squad's %s, %s, = %+v (present %v), want it attributed to the neighbour", name, id, got, drawn)
		}
	}
	for name, id := range map[string]string{"leader": leaderRun, "squad_id-only": squadOnlyRun, "outside agent's": outsiderRun} {
		if _, drawn := collaborationRunByID(neighbour, id); drawn {
			t.Errorf("this squad's %s run %s is in the neighbour squad's snapshot", name, id)
		}
	}

	gotLeader, ok := collaborationRunByID(snapshot, leaderRun)
	if !ok {
		t.Fatalf("leader run %s is missing from %+v", leaderRun, snapshot.Runs)
	}
	if !gotLeader.IsLeaderTask || gotLeader.AgentID != leader || gotLeader.IssueID != intake || gotLeader.Restricted || gotLeader.CompletedAt == nil {
		t.Errorf("leader run = %+v", gotLeader)
	}
	wantCollaborationSources(t, gotLeader)
	if gotLeader.AccountableUserID == nil || *gotLeader.AccountableUserID != testUserID {
		t.Errorf("leader run accountable = %v, want %s", gotLeader.AccountableUserID, testUserID)
	}
	if gotLeader.OriginatorUserID == nil || *gotLeader.OriginatorUserID != testUserID {
		t.Errorf("leader run originator = %v, want %s", gotLeader.OriginatorUserID, testUserID)
	}
	if gotLeader.ToolCalls != 0 || gotLeader.LastTool != nil {
		t.Errorf("finished leader run tools = %d calls, last %v; want none counted", gotLeader.ToolCalls, gotLeader.LastTool)
	}
	if gotLeader.RuntimeID != runtimeID {
		t.Errorf("leader run runtime = %q, want %s", gotLeader.RuntimeID, runtimeID)
	}
	gotWorker, ok := collaborationRunByID(snapshot, workerRun)
	if !ok {
		t.Fatalf("worker run %s is missing from %+v", workerRun, snapshot.Runs)
	}
	wantCollaborationSources(t, gotWorker, "trigger:"+leaderRun+" by "+leader)
	if gotWorker.Sources[0].CommentID == nil || *gotWorker.Sources[0].CommentID != handoff {
		t.Errorf("worker run source comment = %v, want %s", gotWorker.Sources[0].CommentID, handoff)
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
	gotDelegated, ok := collaborationRunByID(snapshot, delegatedRun)
	if !ok {
		t.Fatalf("delegated run %s is missing from %+v", delegatedRun, snapshot.Runs)
	}
	wantCollaborationSources(t, gotDelegated, "delegated:"+workerRun+" by "+worker)

	for name, id := range map[string]string{
		"closed issue with no run in the window": finished,
		"issue of another squad's run":           elsewhere,
		"neighbour squad's backlog issue":        neighbourBacklog,
		"issue assigned to the squad's agent":    agentBacklog,
	} {
		if _, drawn := collaborationIssueByID(snapshot, id); drawn {
			t.Errorf("the %s, %s, is in the squad's snapshot", name, id)
		}
	}
	gotIntake, ok := collaborationIssueByID(snapshot, intake)
	if !ok {
		t.Fatalf("intake issue %s is missing from %+v", intake, snapshot.Issues)
	}
	if gotIntake.AssigneeType == nil || *gotIntake.AssigneeType != "squad" || gotIntake.AssigneeID == nil || *gotIntake.AssigneeID != squadID ||
		gotIntake.StatusCategory == "" || gotIntake.Identifier == "" || len(gotIntake.BlockedBy) != 0 || gotIntake.RootIssueID != intake {
		t.Errorf("intake issue = %+v", gotIntake)
	}
	if gotIntake.CreatorType != "member" || gotIntake.CreatorID == nil || *gotIntake.CreatorID != testUserID {
		t.Errorf("intake issue creator = %s %v, want member %s", gotIntake.CreatorType, gotIntake.CreatorID, testUserID)
	}
	if gotIntake.RequesterID == nil || *gotIntake.RequesterID != testUserID {
		t.Errorf("intake issue requester = %v, want %s", gotIntake.RequesterID, testUserID)
	}
	gotWaiting, ok := collaborationIssueByID(snapshot, waiting)
	if !ok {
		t.Fatalf("waiting issue %s is missing from %+v", waiting, snapshot.Issues)
	}
	if len(gotWaiting.BlockedBy) != 1 || gotWaiting.BlockedBy[0] != intake || gotWaiting.BlockedCount != 1 {
		t.Errorf("waiting issue blocked_by = %v (count %d), want [%s] (count 1)", gotWaiting.BlockedBy, gotWaiting.BlockedCount, intake)
	}
	if _, drawn := collaborationIssueByID(snapshot, untouched); !drawn {
		t.Errorf("the squad's backlog issue %s is missing", untouched)
	}

	// A wider window brings the finished run and its issue back.
	var wide CollaborationResponse
	squadCollaborationAsForTest(t, "", squadID, "&window_hours=168").Want(http.StatusOK).JSON(&wide)
	if _, drawn := collaborationRunByID(wide, staleRun); !drawn || wide.WindowHours != 168 {
		t.Errorf("7-day snapshot (window %d) is missing run %s", wide.WindowHours, staleRun)
	}
	if _, drawn := collaborationIssueByID(wide, finished); !drawn {
		t.Errorf("7-day snapshot is missing issue %s", finished)
	}
}

// A queued run that absorbs later comments answers all of them, so every run
// that wrote one stays an upstream. The comments are folded in through the
// real merge path: if it changes how it rewrites a run, this fails.
func TestGetCollaborationKeepsSourcesOfCoalescedComments(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	runtimeID := handlerTestRuntimeID(t)
	leader := createHandlerTestAgent(t, "collaboration-merge-leader", []byte(`{}`))
	reviewer := createHandlerTestAgent(t, "collaboration-merge-reviewer", []byte(`{}`))
	worker := createHandlerTestAgent(t, "collaboration-merge-worker", []byte(`{}`))
	squadID := dbfx.Squad(t, "Collaboration merge", leader)
	for _, agentID := range []string{leader, reviewer, worker} {
		dbfx.SquadMember(t, squadID, "agent", agentID)
	}
	issueID := dbfx.Issue(t, "collaboration merge", testutil.Cols{"assignee_type": "squad", "assignee_id": squadID})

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
	issue, err := testHandler.Queries.GetIssue(ctx, parseUUID(issueID))
	if err != nil {
		t.Fatalf("get issue: %v", err)
	}
	fold := func(commentID string) {
		t.Helper()
		trigger := commentAgentTrigger{Agent: agent, Source: commentTriggerSourceMentionAgent}
		if result := testHandler.mergeCommentIntoPendingTask(ctx, issue, trigger, commentDeliveryRecordForTest(t, parseUUID(commentID), agent.ID), pgtype.Text{}); result != commentMergeSucceeded {
			t.Fatalf("merge of comment %s = %d, want commentMergeSucceeded", commentID, result)
		}
	}
	snapshotRun := func() CollaborationRun {
		t.Helper()
		var snapshot CollaborationResponse
		squadCollaborationAsForTest(t, "", squadID, "").Want(http.StatusOK).JSON(&snapshot)
		run, ok := collaborationRunByID(snapshot, workerRun)
		if !ok {
			t.Fatalf("worker run %s is missing from %+v", workerRun, snapshot.Runs)
		}
		return run
	}

	// Another agent's comment in the same thread: two upstream runs.
	review := dbfx.Comment(t, issueID, "one thing to fix first", testutil.Cols{
		"author_type": "agent", "author_id": reviewer, "source_task_id": reviewerRun, "parent_id": handoff,
		"created_at": testutil.Raw("now() - interval '2 minutes'"),
	})
	fold(review)
	wantCollaborationSources(t, snapshotRun(), "coalesced:"+leaderRun+" by "+leader, "trigger:"+reviewerRun+" by "+reviewer)

	// A person's comment becomes the trigger. It names no run, and the two
	// agents' hand-offs are still what the run answers.
	nudge := dbfx.Comment(t, issueID, "please keep it small", testutil.Cols{"parent_id": handoff})
	fold(nudge)
	got := snapshotRun()
	wantCollaborationSources(t, got, "coalesced:"+leaderRun+" by "+leader, "coalesced:"+reviewerRun+" by "+reviewer)
	if got.TriggerAuthorType == nil || *got.TriggerAuthorType != "member" || got.Status != "queued" {
		t.Errorf("worker run after a person's comment = %+v, want a queued run triggered by a member", got)
	}
}

// A hand-off through an issue in a private project keeps its place in the
// chain for someone outside the project, and tells them nothing about the
// issue, the comment that passed the work on or what the run is doing.
func TestGetCollaborationOfOneSquadRestrictsPrivateProjectRuns(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	f := newPrivateProjectFixture(t)
	runtimeID := handlerTestRuntimeID(t)
	leader := createHandlerTestAgent(t, "collaboration-squad-private-leader", []byte(`{}`))
	worker := createHandlerTestAgent(t, "collaboration-squad-private-worker", []byte(`{}`))
	squadID := dbfx.Squad(t, "Collaboration squad private", leader)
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

	var outside CollaborationResponse
	resp := squadCollaborationAsForTest(t, f.outsider, squadID, "").Want(http.StatusOK)
	resp.JSON(&outside)
	for what, secret := range map[string]string{
		"issue": f.secretIssue, "issue title": f.marker + " secret", "comment": handoff, "requester": f.insider, "tool": "secret_tool",
	} {
		if strings.Contains(resp.Text(), secret) {
			t.Fatalf("snapshot for an outsider names the private %s %q: %s", what, secret, resp.Text())
		}
	}
	gotWorker, ok := collaborationRunByID(outside, secretWorkerRun)
	if !ok {
		t.Fatalf("run %s on a private issue is missing from an outsider's snapshot", secretWorkerRun)
	}
	if !gotWorker.Restricted || gotWorker.IssueID != "" || gotWorker.RuntimeID != "" || gotWorker.TriggerAuthorID != nil ||
		gotWorker.OriginatorUserID != nil || gotWorker.ToolCalls != 0 || gotWorker.LastTool != nil {
		t.Errorf("restricted worker run = %+v", gotWorker)
	}
	if gotWorker.AgentID != worker || gotWorker.Status != "running" || gotWorker.StartedAt == nil || gotWorker.SquadID == nil || *gotWorker.SquadID != squadID {
		t.Errorf("restricted worker run lost what the chain needs: %+v", gotWorker)
	}
	wantCollaborationSources(t, gotWorker, "trigger:"+secretLeaderRun+" by "+leader)
	if gotWorker.Sources[0].CommentID != nil {
		t.Errorf("restricted run names its trigger comment %s", *gotWorker.Sources[0].CommentID)
	}
	if gotLeader, ok := collaborationRunByID(outside, secretLeaderRun); !ok || !gotLeader.Restricted || !gotLeader.IsLeaderTask || gotLeader.AccountableUserID != nil {
		t.Errorf("restricted leader run = %+v (present %v)", gotLeader, ok)
	}
	if gotPublic, ok := collaborationRunByID(outside, publicRun); !ok || gotPublic.Restricted || gotPublic.IssueID != f.publicIssue {
		t.Errorf("public run for an outsider = %+v (present %v)", gotPublic, ok)
	}

	var inside CollaborationResponse
	squadCollaborationAsForTest(t, f.insider, squadID, "").Want(http.StatusOK).JSON(&inside)
	gotWorker, ok = collaborationRunByID(inside, secretWorkerRun)
	if !ok {
		t.Fatalf("run %s is missing from a project member's snapshot", secretWorkerRun)
	}
	if gotWorker.Restricted || gotWorker.IssueID != f.secretIssue || gotWorker.ToolCalls != 1 || len(gotWorker.Sources) != 1 || gotWorker.Sources[0].CommentID == nil {
		t.Errorf("worker run for a project member = %+v", gotWorker)
	}
	if _, ok := collaborationIssueByID(inside, f.secretIssue); !ok {
		t.Errorf("private issue %s is missing from a project member's snapshot", f.secretIssue)
	}
}

// One squad's snapshot hides the agents the workspace's does, the squad's own
// leader included: for a member who may not see the agent its runs are not
// there, nobody's run names it, and an issue only it worked on reads as the
// squad's untouched backlog.
func TestGetCollaborationOfOneSquadLeavesOutAgentsTheCallerMayNotSee(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	member := createPlainMember(t, "collaboration-squad-plain-member@multica.test")
	// Private to the workspace owner.
	leader := dbfx.Agent(t, "collaboration squad private leader", runtimeID)
	worker := createHandlerTestAgent(t, "collaboration-squad-open-worker", []byte(`{}`))
	squadID := dbfx.Squad(t, "Collaboration squad private leader", leader)
	dbfx.SquadMember(t, squadID, "agent", leader)
	dbfx.SquadMember(t, squadID, "agent", worker)
	squadIssue := testutil.Cols{"assignee_type": "squad", "assignee_id": squadID}
	shared := dbfx.Issue(t, "collaboration squad private leader shared", squadIssue)
	leaderOnly := dbfx.Issue(t, "collaboration squad private leader only", squadIssue)

	task := func(agentID, issueID string, over testutil.Cols) string {
		return dbfx.Task(t, agentID, testutil.Cols{"runtime_id": runtimeID, "issue_id": issueID, "usage_squad_id": squadID}, over)
	}
	leaderRun := task(leader, shared, testutil.Cols{
		"status": "completed", "is_leader_task": true, "squad_id": squadID,
		"started_at": testutil.Raw("now() - interval '5 minutes'"), "completed_at": testutil.Raw("now() - interval '4 minutes'"),
	})
	handoff := dbfx.Comment(t, shared, "over to the worker", testutil.Cols{
		"author_type": "agent", "author_id": leader, "source_task_id": leaderRun,
	})
	workerRun := task(worker, shared, testutil.Cols{
		"status": "running", "trigger_comment_id": handoff, "started_at": testutil.Raw("now()"),
	})
	leaderOnlyRun := task(leader, leaderOnly, testutil.Cols{
		"status": "running", "is_leader_task": true, "squad_id": squadID, "started_at": testutil.Raw("now()"),
	})

	var owner CollaborationResponse
	squadCollaborationAsForTest(t, "", squadID, "").Want(http.StatusOK).JSON(&owner)
	for name, id := range map[string]string{"hand-off": leaderRun, "own": leaderOnlyRun} {
		if _, ok := collaborationRunByID(owner, id); !ok {
			t.Fatalf("the owner's snapshot is missing the %s run %s of its own private agent", name, id)
		}
	}
	if got, ok := collaborationRunByID(owner, workerRun); !ok || len(got.Sources) != 1 || got.Sources[0].AgentID != leader {
		t.Errorf("the owner's worker run = %+v (present %v), want the private leader's run as its upstream", got, ok)
	}

	var plain CollaborationResponse
	resp := squadCollaborationAsForTest(t, member, squadID, "").Want(http.StatusOK)
	resp.JSON(&plain)
	if strings.Contains(resp.Text(), leader) {
		t.Fatalf("the squad's snapshot for a plain member names the private agent %s: %s", leader, resp.Text())
	}
	for name, id := range map[string]string{"hand-off": leaderRun, "own": leaderOnlyRun} {
		if _, ok := collaborationRunByID(plain, id); ok {
			t.Errorf("the %s run %s of a private agent is in a plain member's snapshot of its squad", name, id)
		}
	}
	if got, ok := collaborationRunByID(plain, workerRun); !ok || len(got.Sources) != 0 || got.TriggerAuthorType != nil || got.TriggerAuthorID != nil {
		t.Errorf("a plain member's worker run = %+v (present %v), want it with no upstream or trigger author named", got, ok)
	}
	if len(plain.Runs) != 1 || plain.Truncated {
		t.Errorf("a plain member's snapshot of the squad = %d runs, cut %v; want the worker's run alone, uncut", len(plain.Runs), plain.Truncated)
	}
	// The issue stays: it is assigned to the squad and open. Nothing the
	// member may see ran on it, so it is there as backlog.
	for name, id := range map[string]string{"issue the worker runs on": shared, "issue only the private agent ran on": leaderOnly} {
		if _, ok := collaborationIssueByID(plain, id); !ok {
			t.Errorf("the %s, %s, is missing from a plain member's snapshot of the squad", name, id)
		}
	}
}

// A squad's long backlog is cut to its most recently updated issues, and the
// snapshot says so. Only the squad's own issues count toward the cap.
func TestGetCollaborationOfOneSquadSaysWhenTheBacklogIsCut(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	const limit = 3
	defer func(old int) { collaborationBacklogLimit = old }(collaborationBacklogLimit)
	collaborationBacklogLimit = limit

	leader := createHandlerTestAgent(t, "collaboration-squad-backlog-leader", []byte(`{}`))
	squadID := dbfx.Squad(t, "Collaboration squad backlog", leader)
	squadIssue := testutil.Cols{"assignee_type": "squad", "assignee_id": squadID}
	oldest := dbfx.Issue(t, "collaboration squad backlog oldest", squadIssue, testutil.Cols{"updated_at": testutil.Raw("now() - interval '1 day'")})
	for i := 0; i < limit-1; i++ {
		dbfx.Issue(t, "collaboration squad backlog", squadIssue)
	}
	// More than a cap's worth of fresher backlog that is not this squad's: a
	// neighbour squad's and an agent's. A cap counted before the squad is
	// picked out would be spent on these.
	neighbour := dbfx.Squad(t, "Collaboration squad backlog neighbour", leader)
	fresher := testutil.Cols{"updated_at": testutil.Raw("now() + interval '1 minute'")}
	var others []string
	for i := 0; i <= limit; i++ {
		others = append(others,
			dbfx.Issue(t, "collaboration neighbour backlog", fresher, testutil.Cols{"assignee_type": "squad", "assignee_id": neighbour}),
			dbfx.Issue(t, "collaboration agent backlog", fresher, testutil.Cols{"assignee_type": "agent", "assignee_id": leader}),
		)
	}

	read := func() CollaborationResponse {
		t.Helper()
		var snapshot CollaborationResponse
		squadCollaborationAsForTest(t, "", squadID, "").Want(http.StatusOK).JSON(&snapshot)
		return snapshot
	}
	// Exactly at the cap, whatever else in the workspace is assigned.
	whole := read()
	if whole.Truncated || len(whole.Issues) != limit {
		t.Fatalf("snapshot at the backlog cap has %d issues, truncated=%v; want %d and false", len(whole.Issues), whole.Truncated, limit)
	}
	if _, ok := collaborationIssueByID(whole, oldest); !ok {
		t.Errorf("the least recently updated issue %s is missing under the cap", oldest)
	}
	for _, id := range others {
		if _, ok := collaborationIssueByID(whole, id); ok {
			t.Errorf("issue %s assigned to someone else is in the squad's backlog", id)
		}
	}

	dbfx.Issue(t, "collaboration squad backlog newest", squadIssue)
	cut := read()
	if !cut.Truncated || len(cut.Issues) != limit {
		t.Fatalf("snapshot past the backlog cap has %d issues, truncated=%v; want %d and true", len(cut.Issues), cut.Truncated, limit)
	}
	if _, ok := collaborationIssueByID(cut, oldest); ok {
		t.Errorf("the least recently updated issue %s survived the cut", oldest)
	}
}

// A squad is read through the workspace it belongs to and no other.
func TestGetCollaborationOfASquadInAnotherWorkspaceIsNotFound(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	leader := createHandlerTestAgent(t, "collaboration-squad-foreign-leader", []byte(`{}`))
	otherWorkspaceID := dbfx.Workspace(t, "Collaboration squad other", fmt.Sprintf("collaboration-squad-other-%d", time.Now().UnixNano()), testutil.Cols{"issue_prefix": "CSO"})
	foreign := dbfx.Squad(t, "Collaboration squad foreign", leader, testutil.Cols{"workspace_id": otherWorkspaceID})

	squadCollaborationAsForTest(t, "", foreign, "").Want(http.StatusNotFound)
	// A well-formed id that names no squad at all.
	squadCollaborationAsForTest(t, "", "00000000-0000-4000-8000-000000000000", "").Want(http.StatusNotFound)
}

func TestGetCollaborationOfOneSquadRejectsBadInput(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	leader := createHandlerTestAgent(t, "collaboration-squad-input-leader", []byte(`{}`))
	squadID := dbfx.Squad(t, "Collaboration squad input", leader)
	for _, query := range []string{"&window_hours=-1", "&window_hours=721", "&window_hours=soon"} {
		squadCollaborationAsForTest(t, "", squadID, query).Want(http.StatusBadRequest)
	}
	// An empty squad_id is a malformed one, not a request for the workspace.
	for _, malformed := range []string{"not-a-uuid", squadID + "0", "1", ""} {
		squadCollaborationAsForTest(t, "", malformed, "").Want(http.StatusBadRequest)
	}
	collaborationAsForTest(t, "", "?squad_id=&window_hours=24").Want(http.StatusBadRequest)
}

// An issue's completion time is the last entry into a done status. Cancelled
// is not done, and an issue with no recorded status move has none.
func TestGetCollaborationIssueCompletedAt(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	runtimeID := handlerTestRuntimeID(t)
	agent := createHandlerTestAgent(t, "collaboration-completed", []byte(`{}`))
	run := func(issueID string) {
		dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtimeID, "issue_id": issueID, "status": "completed",
			"started_at": testutil.Raw("now() - interval '5 minutes'"), "completed_at": testutil.Raw("now() - interval '4 minutes'")})
	}
	transition := func(issueID, from, to string, at time.Time) {
		dbfx.Insert(t, "activity_log", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": issueID,
			"action": "status_changed", "created_at": at, "details": `{"from":"` + from + `","to":"` + to + `"}`})
	}
	base := time.Now().UTC().Add(-2 * time.Hour).Truncate(time.Second)

	twice := dbfx.Issue(t, "collaboration completed twice", testutil.Cols{"status": "done"})
	run(twice)
	transition(twice, "todo", "done", base)
	transition(twice, "done", "in_progress", base.Add(10*time.Minute))
	transition(twice, "in_progress", "done", base.Add(20*time.Minute))

	reopened := dbfx.Issue(t, "collaboration completed then reopened", testutil.Cols{"status": "in_progress"})
	run(reopened)
	transition(reopened, "todo", "done", base.Add(30*time.Minute))
	transition(reopened, "done", "in_progress", base.Add(40*time.Minute))

	cancelled := dbfx.Issue(t, "collaboration cancelled", testutil.Cols{"status": "cancelled"})
	run(cancelled)
	transition(cancelled, "todo", "cancelled", base.Add(50*time.Minute))

	born := dbfx.Issue(t, "collaboration born done", testutil.Cols{"status": "done"})
	run(born)

	var snapshot CollaborationResponse
	collaborationAsForTest(t, "", "?window_hours=0").Want(http.StatusOK).JSON(&snapshot)

	wantAt := func(id string) *string {
		got, ok := collaborationIssueByID(snapshot, id)
		if !ok {
			t.Fatalf("issue %s is missing from the snapshot", id)
		}
		return got.CompletedAt
	}
	if got := wantAt(twice); got == nil || *got != base.Add(20*time.Minute).Format(time.RFC3339) {
		t.Errorf("completed at = %v, want the last done move %s", got, base.Add(20*time.Minute).Format(time.RFC3339))
	}
	if got := wantAt(reopened); got == nil || *got != base.Add(30*time.Minute).Format(time.RFC3339) {
		t.Errorf("reopened completed at = %v, want its last done move %s", got, base.Add(30*time.Minute).Format(time.RFC3339))
	}
	if got := wantAt(cancelled); got != nil {
		t.Errorf("cancelled completed at = %q, want nil", *got)
	}
	if got := wantAt(born); got != nil {
		t.Errorf("born-done completed at = %q, want nil without a recorded move", *got)
	}
}
