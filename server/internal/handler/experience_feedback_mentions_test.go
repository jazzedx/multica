package handler

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// A comment that names a workspace member notifies them in the workspace the
// comment was posted from, with a link back to the feedback. The author,
// guests and non-members are not notified, and a repeated mention is one row.
func TestExperienceFeedbackCommentMentionsNotifyMembers(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Mention in comment")
	stamp := time.Now().UnixNano()
	other := dbfx.User(t, "Li Ran", fmt.Sprintf("feedback-li-ran-%d@example.test", stamp))
	dbfx.Member(t, testWorkspaceID, other, "member")
	guest := dbfx.User(t, "Zhou Kai", fmt.Sprintf("feedback-zhou-kai-%d@example.test", stamp))
	dbfx.Member(t, testWorkspaceID, guest, "guest")
	outsider := dbfx.User(t, "Chen Yu", fmt.Sprintf("feedback-chen-yu-%d@example.test", stamp))
	t.Cleanup(func() {
		testPool.Exec(context.Background(), "DELETE FROM inbox_item WHERE recipient_id = ANY($1::uuid[])", []string{other, guest, outsider, testUserID})
	})

	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/comments", map[string]any{
			"content": "[@Li Ran](mention://member/" + other + ") please follow this, " +
				"[@Li Ran](mention://member/" + other + ") again, " +
				"[@Zhou Kai](mention://member/" + guest + ") " +
				"[@Chen Yu](mention://member/" + outsider + ") " +
				"[@Self](mention://member/" + testUserID + ") " +
				"`[@Li Ran](mention://member/" + other + ")`",
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.CreateExperienceFeedbackComment, req).Want(http.StatusCreated)

	inboxFor := func(user string) int {
		return dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE recipient_id = $1 AND type = 'mentioned' AND details->>'feedback_ref' = $2", user, created.DisplayID)
	}
	if got := inboxFor(other); got != 1 {
		t.Fatalf("mentioned member inbox rows = %d, want 1", got)
	}
	if got := inboxFor(testUserID); got != 0 {
		t.Fatalf("author inbox rows = %d, want 0", got)
	}
	if inboxFor(guest) != 0 || inboxFor(outsider) != 0 {
		t.Fatal("a mention must not notify a guest or a non-member")
	}
	var details string
	if err := testPool.QueryRow(context.Background(),
		"SELECT details->>'feedback_id' FROM inbox_item WHERE recipient_id = $1 AND type = 'mentioned' AND details->>'feedback_ref' = $2",
		other, created.DisplayID,
	).Scan(&details); err != nil {
		t.Fatalf("read mention details: %v", err)
	}
	if details != created.ID {
		t.Fatalf("feedback_id = %q, want %q", details, created.ID)
	}
}

// A transition note is stored as a comment, so a mention inside it notifies
// the named member the same way.
func TestExperienceFeedbackTransitionNoteMentionsNotify(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Mention in decline note")
	stamp := time.Now().UnixNano()
	other := dbfx.User(t, "Wang Xue", fmt.Sprintf("feedback-wang-xue-%d@example.test", stamp))
	dbfx.Member(t, testWorkspaceID, other, "member")
	t.Cleanup(func() {
		testPool.Exec(context.Background(), "DELETE FROM inbox_item WHERE recipient_id = $1", other)
	})

	transitionFeedbackForTest(t, created.DisplayID, map[string]any{
		"action": "decline",
		"note":   "Duplicate of another report, [@Wang Xue](mention://member/" + other + ") please check.",
	}).Want(http.StatusOK)

	if got := dbfx.Count(t, "SELECT count(*) FROM inbox_item WHERE recipient_id = $1 AND type = 'mentioned' AND details->>'feedback_ref' = $2", other, created.DisplayID); got != 1 {
		t.Fatalf("mentioned member inbox rows = %d, want 1", got)
	}
}
