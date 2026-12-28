package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func getLinkedIssueAs(t *testing.T, wsID, actorID, ref, issueID string) *testutil.Response {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+wsID+"/experience-feedback/"+ref+"/linked-issues/"+issueID, nil), actorID),
		"id", wsID, "ref", ref, "issueId", issueID,
	)
	return testutil.Call(t, testHandler.GetExperienceFeedbackLinkedIssue, req)
}

func linkedIssueOf(t *testing.T, wsID, actorID, feedbackID string) *ExperienceFeedbackLinkedIssueView {
	t.Helper()
	for _, row := range listFeedbackFrom(t, wsID, actorID, "") {
		if row.ID == feedbackID {
			return row.LinkedIssue
		}
	}
	t.Fatalf("feedback %s not in list for %s", feedbackID, actorID)
	return nil
}

// VTX-452: a member of the submitting workspace sees the linked task of the
// hub read-only, and never obtains the hub's write paths.
func TestExperienceFeedbackLinkedIssueReadOnly(t *testing.T) {
	ctx := context.Background()
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	sourceMember := seedMemberInWorkspace(t, testWorkspaceID, "member")

	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Read-only linked task")
	issueID := seedAssignedIssue(t, hubID, hubMember, "member", hubMember)
	if _, err := testPool.Exec(ctx,
		`UPDATE issue SET title = 'Hub task title', description = 'Hub task body', priority = 'high' WHERE id = $1`, issueID,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx,
		`INSERT INTO comment (workspace_id, issue_id, author_type, author_id, content, type) VALUES ($1, $2, 'member', $3, 'Hub task comment', 'comment')`,
		hubID, issueID, hubMember,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx,
		`INSERT INTO activity_log (workspace_id, issue_id, actor_type, actor_id, action, details) VALUES ($1, $2, 'member', $3, 'status_changed', '{"from":"todo","to":"in_progress"}')`,
		hubID, issueID, hubMember,
	); err != nil {
		t.Fatal(err)
	}
	postFeedbackTransition(t, hubID, hubMember, created.DisplayID, map[string]any{
		"action": "link_issue", "issue_id": issueID,
	}).Want(http.StatusOK)

	// The hub member opens the task in the hub: not read-only.
	if hubLink := linkedIssueOf(t, hubID, hubMember, created.ID); hubLink == nil || hubLink.ReadOnly || hubLink.ID != issueID {
		t.Fatalf("hub linked issue = %+v, want the editable hub task", hubLink)
	}
	// The source-workspace member sees the identifier and status, marked read-only.
	sourceLink := linkedIssueOf(t, testWorkspaceID, sourceMember, created.ID)
	if sourceLink == nil || sourceLink.ID != issueID || sourceLink.Identifier != "HUB-1" || !sourceLink.ReadOnly || sourceLink.Status != "todo" {
		t.Fatalf("source linked issue = %+v, want read-only HUB-1", sourceLink)
	}

	var detail ExperienceFeedbackLinkedIssueDetail
	getLinkedIssueAs(t, testWorkspaceID, sourceMember, created.DisplayID, issueID).Want(http.StatusOK).JSON(&detail)
	if !detail.ReadOnly || detail.Title != "Hub task title" || detail.Description != "Hub task body" || detail.Priority != "high" {
		t.Fatalf("detail = %+v, want read-only hub task", detail)
	}
	if detail.Identifier != "HUB-1" || detail.Status != "todo" || detail.AssigneeName != "VTX171 member" {
		t.Fatalf("detail fields = %+v", detail)
	}
	var sawComment, sawStatus bool
	for _, entry := range detail.Activity {
		if entry.Type == "comment" && entry.Content != nil && *entry.Content == "Hub task comment" {
			sawComment = true
		}
		if entry.Type == "activity" && entry.Action != nil && *entry.Action == "status_changed" {
			sawStatus = true
		}
	}
	if !sawComment || !sawStatus {
		t.Fatalf("activity = %+v, want the comment and status change", detail.Activity)
	}

	// A task that is not linked to this feedback stays unreachable.
	otherIssue := seedAssignedIssue(t, hubID, hubMember, "member", hubMember)
	getLinkedIssueAs(t, testWorkspaceID, sourceMember, created.DisplayID, otherIssue).Want(http.StatusNotFound)
	// A non-member of the request workspace cannot read it either.
	outsider := seedMemberInWorkspace(t, hubID, "member")
	getLinkedIssueAs(t, testWorkspaceID, outsider, created.DisplayID, issueID).Want(http.StatusNotFound)
}

// A linked task in a private project of the hub stays hidden from a viewer
// outside the hub: neither the link nor the read-only detail reveals it.
func TestExperienceFeedbackLinkedIssueHidesPrivateProject(t *testing.T) {
	ctx := context.Background()
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	sourceMember := seedMemberInWorkspace(t, testWorkspaceID, "member")

	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Private linked task")
	issueID := seedAssignedIssue(t, hubID, hubMember, "member", hubMember)
	postFeedbackTransition(t, hubID, hubMember, created.DisplayID, map[string]any{
		"action": "link_issue", "issue_id": issueID,
	}).Want(http.StatusOK)

	var projectID string
	if err := testPool.QueryRow(ctx,
		`INSERT INTO project (workspace_id, title, visibility) VALUES ($1, 'hub private link', 'private') RETURNING id::text`, hubID,
	).Scan(&projectID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = testPool.Exec(bg, `DELETE FROM project_member WHERE project_id = $1`, projectID)
		_, _ = testPool.Exec(bg, `DELETE FROM project WHERE id = $1`, projectID)
	})
	if _, err := testPool.Exec(ctx,
		`INSERT INTO project_member (workspace_id, project_id, user_id, added_by) VALUES ($1, $2, $3, $3)`,
		hubID, projectID, hubMember,
	); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx, `UPDATE issue SET project_id = $1 WHERE id = $2`, projectID, issueID); err != nil {
		t.Fatal(err)
	}

	if link := linkedIssueOf(t, testWorkspaceID, sourceMember, created.ID); link != nil {
		t.Fatalf("source linked issue = %+v, want hidden", link)
	}
	getLinkedIssueAs(t, testWorkspaceID, sourceMember, created.DisplayID, issueID).Want(http.StatusNotFound)
	// The hub member in the project still reads it.
	if link := linkedIssueOf(t, hubID, hubMember, created.ID); link == nil || link.ID != issueID || link.ReadOnly {
		t.Fatalf("hub linked issue = %+v, want the project task", link)
	}
}

// A hub member browsing another workspace sees that workspace's feedback
// (not the whole hub) and opens its linked task in the read-only dialog
// (VTX-452 follow-up).
func TestExperienceFeedbackHubMemberOutsideHubScopedAndReadOnly(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO member (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, testWorkspaceID, hubMember,
	); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM member WHERE workspace_id = $1 AND user_id = $2`, testWorkspaceID, hubMember)
	})
	otherHubMember := seedMemberInWorkspace(t, hubID, "member")

	fromSource := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Source workspace feedback")
	fromHubOther := createHubFeedbackFrom(t, hubID, otherHubMember, "Hub feedback from someone else")
	issueID := seedAssignedIssue(t, hubID, hubMember, "member", hubMember)
	postFeedbackTransition(t, hubID, hubMember, fromSource.DisplayID, map[string]any{
		"action": "link_issue", "issue_id": issueID,
	}).Want(http.StatusOK)

	// From the other workspace the hub member sees only its own workspace's
	// feedback, not the rest of the hub.
	rows := listFeedbackFrom(t, testWorkspaceID, hubMember, "")
	if !hasFeedback(rows, fromSource.ID) {
		t.Fatalf("list from another workspace = %+v, want the workspace's feedback", rows)
	}
	if hasFeedback(rows, fromHubOther.ID) {
		t.Fatalf("list from another workspace = %+v, must not include other hub feedback", rows)
	}
	// The same person keeps the whole hub inside the hub workspace.
	if all := listFeedbackFrom(t, hubID, hubMember, ""); !hasFeedback(all, fromHubOther.ID) {
		t.Fatalf("list in the hub = %+v, want the whole hub", all)
	}
	// The other workspace's feedback detail is unreachable from here.
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+fromHubOther.DisplayID, nil), hubMember),
		"id", testWorkspaceID, "ref", fromHubOther.DisplayID,
	)
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusNotFound)

	// In another workspace the linked task opens read-only, even for a hub member.
	if link := linkedIssueOf(t, testWorkspaceID, hubMember, fromSource.ID); link == nil || !link.ReadOnly {
		t.Fatalf("linked issue from another workspace = %+v, want read-only", link)
	}
	var detail ExperienceFeedbackLinkedIssueDetail
	getLinkedIssueAs(t, testWorkspaceID, hubMember, fromSource.DisplayID, issueID).Want(http.StatusOK).JSON(&detail)
	if !detail.ReadOnly || detail.ID != issueID {
		t.Fatalf("read-only detail = %+v", detail)
	}
	// Inside the hub the link keeps the normal editable navigation.
	if link := linkedIssueOf(t, hubID, hubMember, fromSource.ID); link == nil || link.ReadOnly {
		t.Fatalf("linked issue in the hub = %+v, want editable link", link)
	}
}
