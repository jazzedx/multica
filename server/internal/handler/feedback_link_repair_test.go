package handler

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestExperienceFeedbackArchivedSourceAccess(t *testing.T) {
	hub := setupExperienceFeedbackHub(t)
	manager := seedMemberInWorkspace(t, hub, "member")
	reader := seedMemberInWorkspace(t, testWorkspaceID, "member")
	f := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Transferred feedback")
	issue := seedExperienceFeedbackIssue(t)
	dbfx.Exec(t, `
		INSERT INTO experience_feedback_event(workspace_id,feedback_id,kind,actor_type,actor_id,payload)
		VALUES ($1,$2,'system','system','00000000-0000-0000-0000-000000000000',
			jsonb_build_object('action','archive_source_issues','source_issue_ids',jsonb_build_array($3::uuid)))`, hub, f.ID, issue)

	detail := func(ws, user string, bound bool) ExperienceFeedbackDetailResponse {
		t.Helper()
		path := "/api/workspaces/" + ws + "/experience-feedback/" + f.DisplayID
		req := withURLParams(asUser(newRequest(http.MethodGet, path, nil), user), "id", ws, "ref", f.DisplayID)
		if bound {
			req = withBoundPAT(req, ws)
		}
		var d ExperienceFeedbackDetailResponse
		testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusOK).JSON(&d)
		return d
	}
	change := func(ws, user string, body map[string]any, code int) {
		t.Helper()
		path := "/api/workspaces/" + ws + "/experience-feedback/" + f.DisplayID + "/transitions"
		req := withURLParams(asUser(newRequest(http.MethodPost, path, body), user), "id", ws, "ref", f.DisplayID)
		testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(code)
	}
	visible := detail(testWorkspaceID, reader, false)
	if len(visible.SourceIssues) != 1 || visible.SourceIssues[0].ID != issue ||
		!strings.HasPrefix(visible.SourceIssues[0].Identifier, "HAN-") ||
		visible.SourceIssues[0].WorkspaceSlug != handlerTestWorkspaceSlug || visible.Permissions.CanAssign {
		t.Fatalf("unexpected source view: %+v", visible)
	}
	if d := detail(hub, manager, false); len(d.SourceIssues) != 0 || len(d.Events) != 1 ||
		!d.Permissions.CanAssign || d.LinkedIssue != nil || len(d.LinkedIssues) != 0 {
		t.Fatalf("archive visible in hub or blocking assignment: %+v", d)
	}

	change(testWorkspaceID, reader, map[string]any{"action": "link_issue", "issue_id": issue}, http.StatusForbidden)
	change(hub, manager, map[string]any{"action": "accept", "handler_type": "member", "handler_id": reader}, http.StatusBadRequest)
	change(hub, manager, map[string]any{"action": "accept", "handler_type": "member", "handler_id": manager}, http.StatusOK)
	if d := detail(hub, manager, false); !d.Permissions.CanHandover || d.Handler == nil || d.Handler.ID != manager {
		t.Fatalf("unexpected handover after reassignment: %+v", d)
	}

	var replacement string
	if err := testPool.QueryRow(t.Context(), `
		INSERT INTO issue (workspace_id, title, status, priority, creator_type, creator_id, number, assignee_type, assignee_id)
		VALUES ($1, 'Hub replacement', 'todo', 'medium', 'member', $2, 1, 'member', $2)
		RETURNING id`, hub, manager).Scan(&replacement); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), "DELETE FROM issue WHERE id=$1", replacement)
	})
	change(hub, manager, map[string]any{"action": "link_issue", "issue_id": replacement}, http.StatusOK)
	if d := detail(hub, manager, false); d.LinkedIssue == nil || d.LinkedIssue.ID != replacement || len(d.SourceIssues) != 0 {
		t.Fatalf("unexpected replacement in hub: %+v", d)
	}
	if d := detail(testWorkspaceID, reader, false); d.LinkedIssue == nil || !d.LinkedIssue.ReadOnly ||
		d.LinkedIssue.ID != replacement || d.Handler != nil || len(d.SourceIssues) != 1 {
		t.Fatalf("source reader lost the read-only task or source reference: %+v", d)
	}
	for _, sort := range []string{"workflow", "updated_at"} {
		query := "sort=" + sort + "&assignee_ids="
		if hasFeedback(listFeedbackFrom(t, testWorkspaceID, reader, query+manager), f.ID) ||
			!hasFeedback(listFeedbackFrom(t, testWorkspaceID, reader, query+"unassigned"), f.ID) ||
			!hasFeedback(listFeedbackFrom(t, hub, manager, query+manager), f.ID) {
			t.Fatalf("assignee filter disagrees with visible handler for sort %s", sort)
		}
	}

	dbfx.Exec(t, "INSERT INTO member (workspace_id,user_id,role) VALUES ($1,$2,'member')", hub, testUserID)
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), "DELETE FROM member WHERE workspace_id=$1 AND user_id=$2", hub, testUserID)
	})
	if d := detail(hub, testUserID, false); len(d.SourceIssues) != 1 {
		t.Fatal("member of both workspaces cannot follow source link")
	}
	if d := detail(hub, testUserID, true); len(d.SourceIssues) != 0 {
		t.Fatal("hub-bound credential can see source links")
	}
	if d := detail(testWorkspaceID, testUserID, true); d.LinkedIssue == nil || !d.LinkedIssue.ReadOnly || len(d.SourceIssues) != 1 {
		t.Fatal("source-bound credential can manage hub feedback, lost its read-only task or its own link")
	}
	var project struct{ ID string }
	createPrivateProjectAs(t, testUserID, "restricted-"+f.ID).Want(http.StatusCreated).JSON(&project)
	dbfx.Exec(t, "UPDATE issue SET project_id=$2 WHERE id=$1", issue, project.ID)
	if len(detail(testWorkspaceID, reader, false).SourceIssues) != 0 || len(detail(hub, testUserID, false).SourceIssues) != 1 {
		t.Fatal("archived links did not respect current project privacy")
	}
	dbfx.Exec(t, "DELETE FROM issue WHERE id=$1", issue)
	if len(detail(testWorkspaceID, testUserID, false).SourceIssues) != 0 {
		t.Fatal("deleted source issue still visible")
	}
}

func TestExperienceFeedbackAgentHandlerFollowsIssue(t *testing.T) {
	f := createExperienceFeedbackForTest(t, "Agent assignment")
	agent := createHandlerTestAgent(t, "feedback-primary", nil)
	member := seedExperienceFeedbackMember(t, "member")
	issue := seedExperienceFeedbackIssue(t)
	path := "/api/workspaces/" + testWorkspaceID + "/experience-feedback/" + f.DisplayID
	change := func(body map[string]any) *http.Request {
		return withURLParams(asUser(newRequest(http.MethodPost, path+"/transitions", body), testUserID),
			"id", testWorkspaceID, "ref", f.DisplayID)
	}
	// A person already handling the feedback keeps it while the linked task
	// is assigned to an agent.
	var assigned ExperienceFeedbackListItem
	testutil.Call(t, testHandler.TransitionExperienceFeedback, change(map[string]any{
		"action": "set_handler", "handler_type": "member", "handler_id": member,
	})).Want(http.StatusOK).JSON(&assigned)
	dbfx.Exec(t, "UPDATE issue SET assignee_type='agent',assignee_id=$2 WHERE id=$1", issue, agent)
	var item ExperienceFeedbackListItem
	testutil.Call(t, testHandler.TransitionExperienceFeedback, change(map[string]any{
		"action": "link_issue", "issue_id": issue,
	})).Want(http.StatusOK).JSON(&item)
	if item.Handler == nil || item.Handler.Type != "member" || item.Handler.ID != member || item.Handler.Name == "" {
		t.Fatalf("agent assignment replaced the person handling the feedback: %+v", item.Handler)
	}
	// Without a person handling it, an agent-assigned task leaves it unassigned
	// rather than showing the agent as the handler.
	dbfx.Exec(t, "UPDATE experience_feedback SET handler_type=NULL,handler_id=NULL WHERE id=$1", f.ID)
	dbfx.Exec(t, "UPDATE issue SET status='in_progress' WHERE id=$1", issue)
	var unassigned ExperienceFeedbackListItem
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, withURLParams(
		asUser(newRequest(http.MethodGet, path, nil), testUserID), "id", testWorkspaceID, "ref", f.DisplayID,
	)).Want(http.StatusOK).JSON(&unassigned)
	if unassigned.Handler != nil {
		t.Fatalf("agent shown as feedback handler: %+v", unassigned.Handler)
	}
	// A legacy row that still holds an agent is never shown as handled.
	dbfx.Exec(t, "UPDATE experience_feedback SET handler_type='agent',handler_id=$2 WHERE id=$1", f.ID, agent)
	var legacy ExperienceFeedbackListItem
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, withURLParams(
		asUser(newRequest(http.MethodGet, path, nil), testUserID), "id", testWorkspaceID, "ref", f.DisplayID,
	)).Want(http.StatusOK).JSON(&legacy)
	if legacy.Handler != nil {
		t.Fatalf("legacy agent handler shown: %+v", legacy.Handler)
	}
	testutil.Call(t, testHandler.TransitionExperienceFeedback, change(map[string]any{
		"action": "set_status", "to_status": "accepted", "handler_type": "member", "handler_id": testUserID,
	})).Want(http.StatusConflict)
}
