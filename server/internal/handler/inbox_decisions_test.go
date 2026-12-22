package handler

import (
	"github.com/multica-ai/multica/server/internal/testutil"
	"net/http"
	"testing"
)

func TestInboxDecisionsFollowLiveCards(t *testing.T) {
	f := newSnoozeFixture(t)
	cols := testutil.Cols{"workspace_id": f.workspaceID}
	runtime := dbfx.Runtime(t, "decision runtime", cols)
	agent := dbfx.Agent(t, "decision agent", runtime, cols)
	list := func() []inboxDecision {
		t.Helper()
		var rows []inboxDecision
		testutil.Call(t, inboxWorkspaceHandler(testHandler.ListInboxDecisions), inboxRequest(http.MethodGet, "/api/inbox/decisions", f.workspaceID)).Want(http.StatusOK).JSON(&rows)
		return rows
	}
	for i := 0; i < 3; i++ {
		c := dbfx.Insert(t, "comment", testutil.Cols{"workspace_id": f.workspaceID, "issue_id": f.issueID, "author_type": "agent", "author_id": agent, "content": "choose", "question": testutil.Raw(`'{"questions":[{"title":"Next step?"}]}'::jsonb`)})
		if i < 2 {
			dbfx.Insert(t, "inbox_item", testutil.Cols{"workspace_id": f.workspaceID, "recipient_type": "member", "recipient_id": testUserID, "type": "agent_question", "severity": "action_required", "title": "decision", "read": true, "archived": true, "issue_id": f.issueID, "details": testutil.Raw(`'{"comment_id":"` + c + `"}'::jsonb`)})
		}
	}
	rows := list()
	if len(rows) != 2 || rows[0].ID == rows[1].ID || rows[0].Summary != "Next step?" {
		t.Fatalf("open questions: %+v", rows)
	}
	if _, err := testPool.Exec(t.Context(), "UPDATE comment SET question_answered_at=now() WHERE workspace_id=$1 AND id=$2", f.workspaceID, rows[0].ID); err != nil {
		t.Fatal(err)
	}
	if got := list(); len(got) != 1 || got[0].ID != rows[1].ID {
		t.Fatalf("after answer: %+v", got)
	}
	if _, err := testPool.Exec(t.Context(), "UPDATE agent SET archived_at=now() WHERE workspace_id=$1 AND id=$2", f.workspaceID, agent); err != nil {
		t.Fatal(err)
	}
	if got := list(); len(got) != 0 {
		t.Fatalf("archived agent: %+v", got)
	}
	review := dbfx.Issue(t, "Review", testutil.Cols{"workspace_id": f.workspaceID, "assignee_type": "member", "assignee_id": testUserID, "status": "in_review"})
	if got := list(); len(got) != 1 || got[0].Kind != "review" || got[0].IssueID != review {
		t.Fatalf("review: %+v", got)
	}
}
