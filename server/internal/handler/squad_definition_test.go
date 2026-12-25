package handler

import (
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
)

func TestSquadSharedDefinition(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	ctx := t.Context()
	h := testHandler
	originalRuntime, author, creator := runtimeVisibilityFixture(t)
	source := dbfx.Agent(t, "shared role", originalRuntime, testutil.Cols{"owner_id": author, "permission_mode": "public_to", "visibility": "workspace", "share_definition": true, "instructions": "review the checklist"})
	leader := createHandlerTestAgent(t, "team lead", nil)
	squad := createSquadAs(t, creator, "Shared roles", leader)
	add := func(shared bool, status int) {
		req := squadScopeReq(creator, "POST", "/api/squads/members", map[string]any{"member_type": "agent", "member_id": source, "use_personal_runtime": shared}, map[string]string{"id": squad.ID})
		testutil.Call(t, h.AddSquadMember, req).Want(status)
	}
	add(true, 403)
	dbfx.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "workspace", "target_id": testWorkspaceID})
	add(false, 403)
	add(true, 201)
	add(true, 409)
	issueID := dbfx.Issue(t, "delegate to role", testutil.Cols{"assignee_type": "squad", "assignee_id": squad.ID, "creator_id": creator})
	issue, err := h.Queries.GetIssue(ctx, parseUUID(issueID))
	if err != nil {
		t.Fatal(err)
	}
	parent := dbfx.Task(t, leader, testutil.Cols{"runtime_id": testRuntimeID, "issue_id": issueID, "status": "completed", "is_leader_task": true, "squad_id": squad.ID, "originator_user_id": testUserID, "accountable_user_id": testUserID})
	mention := []util.Mention{{Type: "agent", ID: source}}
	resolve := func(user string) ([]commentAgentTrigger, []commentMentionTarget) {
		return h.resolveMentionedAgentCommentTriggers(ctx, issue, mention, "agent", leader, commentTriggerComputeOptions{AuthoringTaskID: parseUUID(parent), OriginatorUserID: user})
	}
	triggers, targets := resolve(testUserID)
	if len(triggers) != 0 || len(targets) != 1 || targets[0].ReasonCode != ReasonAgentRuntimeRequired {
		t.Fatalf("missing binding: %v", targets)
	}
	dbfx.Cleanup(t, "DELETE FROM inbox_item WHERE issue_id=$1", issueID)
	h.noteBlockedRuntimeTargets(ctx, issue, targets)
	var notices, personalNotices int
	if err := testPool.QueryRow(ctx, "SELECT count(*),count(*) FILTER (WHERE recipient_id=$2) FROM inbox_item WHERE issue_id=$1 AND details->>'reason'='squad_definition_setup'", issueID, testUserID).Scan(&notices, &personalNotices); err != nil || notices != 1 || personalNotices != 1 {
		t.Fatalf("notices %d, personal %d, err %v", notices, personalNotices, err)
	}
	rt := dbfx.Runtime(t, "own computer", testutil.Cols{"status": "offline"})
	worker := dbfx.Agent(t, "private copy", rt, testutil.Cols{"definition_source_id": source})
	if bad, _ := resolve(author); len(bad) != 0 {
		t.Fatal("incorrect origin accepted")
	}
	other, _ := h.resolveMentionedAgentCommentTriggers(ctx, issue, mention, "member", author, commentTriggerComputeOptions{})
	if len(other) != 1 || other[0].Agent.ID != parseUUID(source) {
		t.Fatal("author should use their own binding")
	}
	if other, _ := h.resolveMentionedAgentCommentTriggers(ctx, issue, mention, "member", creator, commentTriggerComputeOptions{}); len(other) != 0 {
		t.Fatal("borrowed another person's computer")
	}
	triggers, targets = resolve(testUserID)
	if len(triggers) != 1 || triggers[0].Agent.ID != parseUUID(worker) || triggers[0].DefinitionSquadID != parseUUID(squad.ID) {
		t.Fatalf("offline route: %v", targets)
	}
	commentID := dbfx.Comment(t, issueID, "delegate @[shared role](mention://agent/"+source+")", testutil.Cols{"author_type": "agent", "author_id": leader, "source_task_id": parent})
	dbfx.Cleanup(t, "DELETE FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2", issueID, worker)
	comment, err := h.Queries.GetComment(ctx, parseUUID(commentID))
	if err != nil {
		t.Fatal(err)
	}
	outcomes, _ := h.triggerTasksForComment(ctx, issue, comment, nil, "agent", leader, testUserID, nil, commentSteerRequest{})
	if len(outcomes) != 1 || outcomes[0].Status != DispatchQueued || outcomes[0].TargetID != source {
		t.Fatalf("unexpected dispatch: %+v", outcomes)
	}
	var id string
	if err := testPool.QueryRow(ctx, "SELECT id FROM agent_task_queue WHERE issue_id=$1 AND status='queued' AND runtime_id=$2 AND agent_id=$3 AND originator_user_id=$4 AND NOT is_leader_task", issueID, rt, worker, testUserID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	// A second request from the same chain coalesces without changing
	// execution identity, while another requester gets an independent run.
	followID := dbfx.Comment(t, issueID, comment.Content, testutil.Cols{"parent_id": commentID, "author_type": "agent", "author_id": leader, "source_task_id": parent})
	follow, err := h.Queries.GetComment(ctx, parseUUID(followID))
	if err != nil {
		t.Fatal(err)
	}
	outcomes, _ = h.triggerTasksForComment(ctx, issue, follow, &comment, "agent", leader, testUserID, nil, commentSteerRequest{})
	if len(outcomes) != 1 || outcomes[0].Status != DispatchCoalesced {
		t.Fatalf("follow-up: %+v", outcomes)
	}
	secondRT := dbfx.Runtime(t, "second computer", testutil.Cols{"owner_id": creator})
	secondWorker := dbfx.Agent(t, "second copy", secondRT, testutil.Cols{"definition_source_id": source, "owner_id": creator})
	dbfx.Cleanup(t, "DELETE FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2", issueID, secondWorker)
	secondID := dbfx.Comment(t, issueID, comment.Content, testutil.Cols{"parent_id": commentID, "author_type": "member", "author_id": creator})
	second, err := h.Queries.GetComment(ctx, parseUUID(secondID))
	if err != nil {
		t.Fatal(err)
	}
	outcomes, _ = h.triggerTasksForComment(ctx, issue, second, &comment, "member", creator, creator, nil, commentSteerRequest{})
	if len(outcomes) != 1 || outcomes[0].Status != DispatchQueued {
		t.Fatalf("second member: %+v", outcomes)
	}
	var count int
	if err := testPool.QueryRow(ctx, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND runtime_id=$3 AND originator_user_id=$4 AND status='queued'", issueID, secondWorker, secondRT, creator).Scan(&count); err != nil || count != 1 {
		t.Fatalf("second member queue: %v, %d", err, count)
	}
	task, err := h.Queries.GetAgentTask(ctx, parseUUID(id))
	claimAllowed := func(runtimeOwner string) bool {
		got, ok := h.squadDefinitionClaimAllowed(ctx, task, triggers[0].Agent, parseUUID(runtimeOwner))
		if ok && uuidToString(got.ID) != source {
			t.Fatalf("claim resolved definition %s, want %s", uuidToString(got.ID), source)
		}
		return ok
	}
	if err != nil || !claimAllowed(testUserID) || claimAllowed(author) {
		t.Fatal("claim owner mismatch")
	}
	dbfx.Exec(t, "UPDATE agent SET share_definition=false WHERE id=$1", source)
	if claimAllowed(testUserID) {
		t.Fatal("revoked definition accepted")
	}
	if bad, _ := resolve(testUserID); len(bad) != 0 {
		t.Fatal("revoked definition became ordinary")
	}
	dbfx.Exec(t, "UPDATE agent SET share_definition=true WHERE id=$1", source)
	dbfx.Exec(t, "UPDATE agent_runtime SET status='online',last_seen_at=now() WHERE id=$1", rt)
	req := withURLParam(newOwnerDaemonRequest("POST", "/api/daemon/runtimes/"+rt+"/tasks/claim", nil), "runtimeId", rt)
	var response struct {
		Task *AgentTaskResponse `json:"task"`
	}
	testutil.Call(t, h.ClaimTaskByRuntime, req).Want(200).JSON(&response)
	if response.Task == nil || response.Task.Agent == nil || response.Task.ID != id || !strings.HasPrefix(response.Task.Agent.Instructions, "review the checklist") || !strings.Contains(response.Task.Agent.Instructions, "Shared roles") {
		t.Fatal("the original computer did not receive the queued task")
	}
}
