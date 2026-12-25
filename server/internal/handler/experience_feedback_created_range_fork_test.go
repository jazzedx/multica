package handler

import (
	"net/url"
	"testing"
)

// The web client sends the viewer's days as UTC instants. The start is
// included and the end is not, so adjacent days never share a feedback.
func TestExperienceFeedbackCreatedRangeInstants(t *testing.T) {
	withExperienceFeedbackV1(t)
	rows := map[string]string{}
	for title, createdAt := range map[string]string{
		"before":  "2001-12-15T15:59:59.999Z",
		"first":   "2001-12-15T16:00:00Z",
		"last":    "2001-12-16T15:59:59.999Z",
		"nextDay": "2001-12-16T16:00:00Z",
	} {
		id := createExperienceFeedbackForTest(t, "Created "+title).ID
		if _, err := testPool.Exec(t.Context(), `UPDATE experience_feedback SET created_at = $2 WHERE id = $1`, id, createdAt); err != nil {
			t.Fatal(err)
		}
		rows[title] = id
	}
	query := url.Values{"created_from": {"2001-12-15T16:00:00.000Z"}, "created_to": {"2001-12-16T16:00:00.000Z"}}
	items := listFeedbackFrom(t, testWorkspaceID, testUserID, query.Encode())
	for title, want := range map[string]bool{"before": false, "first": true, "last": true, "nextDay": false} {
		if got := hasFeedback(items, rows[title]); got != want {
			t.Errorf("%s in range = %v, want %v", title, got, want)
		}
	}
}
