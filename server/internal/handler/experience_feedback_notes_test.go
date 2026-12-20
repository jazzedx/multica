package handler

import (
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func transitionFeedbackForTest(t *testing.T, displayID string, body map[string]any) *testutil.Response {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+displayID+"/transitions", body), testUserID),
		"id", testWorkspaceID, "ref", displayID,
	)
	return testutil.Call(t, testHandler.TransitionExperienceFeedback, req)
}

func listFeedbackCommentsForTest(t *testing.T, displayID string) []ExperienceFeedbackCommentView {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+displayID+"/comments", nil), testUserID),
		"id", testWorkspaceID, "ref", displayID,
	)
	var resp struct {
		Items []ExperienceFeedbackCommentView `json:"items"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedbackComments, req).Want(http.StatusOK).JSON(&resp)
	return resp.Items
}

// The note a reporter must give when a fix did not work, and the reason a hub
// member gives when declining, are visible to everyone as a comment.
func TestExperienceFeedbackTransitionNoteBecomesComment(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Verify reject note")
	for _, to := range []string{"accepted", "in_progress", "awaiting_verification"} {
		transitionFeedbackForTest(t, created.DisplayID, map[string]any{"action": "set_status", "to_status": to}).Want(http.StatusOK)
	}
	var rejected ExperienceFeedbackListItem
	transitionFeedbackForTest(t, created.DisplayID, map[string]any{
		"action": "verify_reject",
		"note":   "  Still broken after the fix  ",
	}).Want(http.StatusOK).JSON(&rejected)
	if rejected.Status != "in_progress" {
		t.Fatalf("status = %q, want in_progress", rejected.Status)
	}
	comments := listFeedbackCommentsForTest(t, created.DisplayID)
	if len(comments) != 1 || comments[0].Content != "Still broken after the fix" || comments[0].AuthorID != testUserID {
		t.Fatalf("comments = %+v, want the verify-reject note by the actor", comments)
	}

	declined := createExperienceFeedbackForTest(t, "Decline note")
	transitionFeedbackForTest(t, declined.DisplayID, map[string]any{"action": "decline", "note": "Works as designed"}).Want(http.StatusOK)
	if got := listFeedbackCommentsForTest(t, declined.DisplayID); len(got) != 1 || got[0].Content != "Works as designed" {
		t.Fatalf("decline comments = %+v, want the reason", got)
	}

	// No note, no comment.
	plain := createExperienceFeedbackForTest(t, "Accept without note")
	transitionFeedbackForTest(t, plain.DisplayID, map[string]any{"action": "accept"}).Want(http.StatusOK)
	if got := listFeedbackCommentsForTest(t, plain.DisplayID); len(got) != 0 {
		t.Fatalf("comments = %+v, want none without a note", got)
	}

	// A note over the comment limit is refused and changes nothing.
	tooLong := createExperienceFeedbackForTest(t, "Note too long")
	transitionFeedbackForTest(t, tooLong.DisplayID, map[string]any{
		"action": "decline",
		"note":   strings.Repeat("n", experienceFeedbackCommentMaxChars+1),
	}).Want(http.StatusBadRequest)
}
