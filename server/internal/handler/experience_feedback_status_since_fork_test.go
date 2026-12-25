package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func feedbackListItemForTest(t *testing.T, id, title string) ExperienceFeedbackListItem {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?q="+title, nil), testUserID),
		"id", testWorkspaceID,
	)
	var out struct {
		Items []ExperienceFeedbackListItem `json:"items"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&out)
	for _, item := range out.Items {
		if item.ID == id {
			return item
		}
	}
	t.Fatalf("feedback %s not in the list", id)
	return ExperienceFeedbackListItem{}
}

// The list says when an item entered the status it has now: edits do not move
// that date, a second visit to the status does, and a status no event explains
// has none.
func TestFeedbackStatusChangedAt(t *testing.T) {
	const title = "StatusSinceProbe"
	created := createExperienceFeedbackForTest(t, title)
	ref := created.DisplayID
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := testPool.Exec(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	since := func() string {
		t.Helper()
		return feedbackListItemForTest(t, created.ID, title).StatusChangedAt
	}
	// Moves everything recorded so far one day back.
	age := func() {
		t.Helper()
		exec(`UPDATE experience_feedback_event SET created_at = created_at - interval '1 day' WHERE feedback_id = $1`, created.ID)
	}

	if got := since(); got == "" {
		t.Fatal("a pending item has no status_changed_at")
	}
	exec(`DELETE FROM experience_feedback_event WHERE feedback_id = $1`, created.ID)
	if got, item := since(), feedbackListItemForTest(t, created.ID, title); got != item.CreatedAt {
		t.Fatalf("pending without events since %q, want created_at %q", got, item.CreatedAt)
	}

	for _, action := range []string{"accept", "start_progress", "request_verification"} {
		experienceFeedbackTransitionForTest(t, ref, map[string]any{"action": action})
	}
	age()
	first := since()
	putFeedbackContent(t, ref, map[string]any{"title": title + " edited", "body": "body", "scene_key": "boards.task"}).Want(http.StatusOK)
	experienceFeedbackTransitionForTest(t, ref, map[string]any{"action": "set_handler", "handler_type": "member", "handler_id": testUserID})
	if got := since(); first == "" || got != first {
		t.Fatalf("since moved from %q to %q on an edit and an assignment", first, got)
	}
	if got := experienceFeedbackDetailForTest(t, ref).StatusChangedAt; got != first {
		t.Fatalf("detail since %q, want %q", got, first)
	}

	experienceFeedbackTransitionForTest(t, ref, map[string]any{"action": "verify_reject"})
	experienceFeedbackTransitionForTest(t, ref, map[string]any{"action": "request_verification"})
	if got := since(); got <= first {
		t.Fatalf("since %q after a second visit, want later than %q", got, first)
	}

	exec(`UPDATE experience_feedback SET status = 'closed' WHERE id = $1`, created.ID)
	if got := since(); got != "" {
		t.Fatalf("since %q for a status without an event, want empty", got)
	}
}
