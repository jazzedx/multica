package handler

import (
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func issueReviewCall(t *testing.T, userID, id string, body any) *testutil.Response {
	t.Helper()
	method, handler := http.MethodGet, testHandler.GetIssueReview
	if body != nil {
		method, handler = http.MethodPost, testHandler.ReviewIssue
	}
	req := withURLParam(asUser(newRequest(method, "/api/issues/"+id+"/review", body), userID), "id", id)
	return testutil.Call(t, handler, req)
}

func reviewPreview(t *testing.T, userID, id string) issueReviewResponse {
	t.Helper()
	var got issueReviewResponse
	issueReviewCall(t, userID, id, nil).Want(http.StatusOK).JSON(&got)
	return got
}

func TestIssueReviewDecisionAndEvidence(t *testing.T) {
	id := dbfx.Issue(t, "Delivery", testutil.Cols{"status": "in_review"})
	dbfx.Insert(t, "activity_log", testutil.Cols{"issue_id": id, "workspace_id": testWorkspaceID, "action": "status_changed", "details": `{"from":"in_progress","to":"in_review"}`})
	agent := dbfx.Agent(t, "Review source", dbfx.Runtime(t, "Review runtime"))
	reply := dbfx.Comment(t, id, strings.Repeat("字", 2401), testutil.Cols{"author_type": "agent", "author_id": agent})
	dbfx.Comment(t, id, "Not an agent")
	dbfx.Comment(t, id, "internal progress", testutil.Cols{"author_type": "agent", "author_id": agent, "type": "progress_update"})
	dbfx.Comment(t, id, "deleted", testutil.Cols{"author_type": "agent", "author_id": agent, "deleted_at": testutil.Raw("now()")})
	got := reviewPreview(t, testUserID, id)
	if strings.Join(got.RecordedSteps, ",") != "in_progress,in_review" || got.Reply == nil || got.Reply.ID != reply || got.Reply.AuthorID != agent || !got.Reply.Truncated || utf8.RuneCountInString(got.Reply.Excerpt) != 2400 || got.Revision == 0 ||
		got.Approve == nil || got.Approve.Status != "done" || got.Return == nil || got.Return.Status != "in_progress" || got.History == nil || len(got.History) != 0 {
		t.Fatalf("wrong preview: %+v", got)
	}
	request := map[string]any{"decision": "return", "expected_revision": got.Revision, "status": "in_progress", "note": "  Check the old font.   ", "reply_id": reply, "reply_revision": got.Reply.Revision, "suppress_run": true}
	issueReviewCall(t, testUserID, id, request).Want(http.StatusOK)
	issueReviewCall(t, testUserID, id, request).Want(http.StatusConflict)
	got = reviewPreview(t, testUserID, id)
	if status, _, _ := issueStatusAndAssignee(t, id); status != "in_progress" || got.Approve != nil || got.Return != nil || got.Reply != nil ||
		len(got.History) != 1 || got.History[0].Note != "Check the old font." || got.History[0].ReplyID != reply || got.History[0].ReviewerID != testUserID {
		t.Fatalf("duplicate, incomplete or lost decision: %s %+v", status, got)
	}
	updateIssueForTest(t, id, map[string]any{"status": "in_review"}).Want(http.StatusOK)
	if latest := reviewPreview(t, testUserID, id); latest.Reply != nil {
		t.Fatal("old reply offered as a new delivery")
	}
	second := dbfx.Comment(t, id, "Corrected", testutil.Cols{"author_type": "agent", "author_id": agent})
	got = reviewPreview(t, testUserID, id)
	if got.Reply == nil || got.Reply.ID != second {
		t.Fatal("missing updated delivery")
	}
	approve := map[string]any{"decision": "approve", "status": "done", "expected_revision": got.Revision, "reply_id": second, "reply_revision": got.Reply.Revision}
	issueReviewCall(t, testUserID, id, approve).Want(http.StatusOK)
	after := reviewPreview(t, testUserID, id)
	if status, _, _ := issueStatusAndAssignee(t, id); status != "done" || len(after.History) != 2 || after.History[0].Decision != "approve" || after.History[1].Decision != "return" {
		t.Fatalf("review history: %+v", after)
	}
}

func TestIssueReviewChangedReplyRollsBackStatus(t *testing.T) {
	id := dbfx.Issue(t, "Delivery", testutil.Cols{"status": "in_review"})
	agent := dbfx.Agent(t, "Reply source", dbfx.Runtime(t, "Reply runtime"))
	reply := dbfx.Comment(t, id, "First", testutil.Cols{"author_type": "agent", "author_id": agent})
	got := reviewPreview(t, testUserID, id)
	if got.Reply == nil {
		t.Fatal("missing preview")
	}
	req := map[string]any{"decision": "approve", "expected_revision": got.Revision, "status": "done", "reply_id": reply, "reply_revision": got.Reply.Revision}
	// Exercise the evidence check separately from the issue's own revision.
	for _, change := range []string{"revision=revision+1,content='new answer'", "deleted_at=now()"} {
		dbfx.Exec(t, "UPDATE comment SET "+change+" WHERE id=$1", reply)
		issueReviewCall(t, testUserID, id, req).Want(http.StatusConflict)
		next := reviewPreview(t, testUserID, id)
		if status, _, _ := issueStatusAndAssignee(t, id); status != "in_review" || got.Revision != next.Revision || len(next.History) != 0 {
			t.Fatalf("a stale decision committed a partial change: %s %+v", status, next)
		}
	}
}

func TestIssueReviewAuthorisationAndValidation(t *testing.T) {
	reviewer := newDeliveryMember(t, "member")
	other := newDeliveryMember(t, "member")
	guest := newDeliveryMember(t, "guest")
	p := newDeliveryProject(t, "Private review", nil, "private")
	private := dbfx.Issue(t, "Private", testutil.Cols{"status": "in_review", "project_id": p})
	shared := newDeliveryProject(t, "Shared review", nil, "workspace")
	addProjectMemberRow(t, shared, guest)
	id := dbfx.Issue(t, "To review", testutil.Cols{"project_id": shared, "status": "in_review", "assignee_type": "member", "assignee_id": reviewer, "requester_user_id": other})
	got := reviewPreview(t, reviewer, id)
	if got.Approve == nil || got.Return == nil {
		t.Fatal("designated reviewer cannot act")
	}
	req := map[string]any{"decision": "approve", "expected_revision": got.Revision, "status": "done"}
	issueReviewCall(t, reviewer, private, nil).Want(http.StatusNotFound)
	issueReviewCall(t, reviewer, private, req).Want(http.StatusNotFound)
	for _, viewer := range []string{guest, other} {
		issueReviewCall(t, viewer, id, req).Want(http.StatusForbidden)
	}
	if reviewPreview(t, other, id).Approve != nil {
		t.Fatal("unrelated member sees approve action")
	}
	for _, invalid := range []map[string]any{
		{"decision": "approve", "status": "done"},
		{"decision": "approve", "expected_revision": got.Revision, "status": "done", "assignee_id": other},
		{"decision": "return", "expected_revision": got.Revision, "status": "in_progress", "note": "   "},
		{"decision": "return", "expected_revision": got.Revision, "status": "in_progress", "note": "invalid\x00text"},
		{"decision": "approve", "expected_revision": got.Revision, "status": "done", "note": strings.Repeat("验", 1001)},
	} {
		issueReviewCall(t, reviewer, id, invalid).Want(http.StatusBadRequest)
	}
	issueReviewCall(t, reviewer, id, map[string]any{"decision": "approve", "expected_revision": got.Revision, "status": "cancelled"}).Want(http.StatusConflict)
	machine := withURLParam(asUser(newRequest("POST", "/api/issues/"+id+"/review", req), reviewer), "id", id)
	machine.Header.Set("X-Actor-Source", "task_token")
	testutil.Call(t, testHandler.ReviewIssue, machine).Want(http.StatusForbidden)
	issueReviewCall(t, reviewer, id, req).Want(http.StatusOK)
	if after := reviewPreview(t, reviewer, id); len(after.History) != 1 || after.History[0].ReviewerID != reviewer {
		t.Fatalf("untrusted review activity: %+v", after)
	}
}
