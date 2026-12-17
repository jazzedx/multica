package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestExperienceFeedbackFollowsPrimaryIssue(t *testing.T) {
	f := createExperienceFeedbackForTest(t, "Follow linked work")
	a, b, c := seedExperienceFeedbackIssue(t), seedExperienceFeedbackIssue(t), seedExperienceFeedbackIssue(t)
	path := "/api/workspaces/" + testWorkspaceID + "/experience-feedback/" + f.DisplayID
	transition := func(action, id string) *http.Request {
		return withURLParams(asUser(newRequest(http.MethodPost, path+"/transitions", map[string]any{"action": action, "issue_id": id}), testUserID), "id", testWorkspaceID, "ref", f.DisplayID)
	}
	detail := func() ExperienceFeedbackListItem {
		t.Helper()
		var item ExperienceFeedbackListItem
		testutil.Call(t, testHandler.GetExperienceFeedbackDetail, withURLParams(asUser(newRequest(http.MethodGet, path, nil), testUserID), "id", testWorkspaceID, "ref", f.DisplayID)).Want(http.StatusOK).JSON(&item)
		return item
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := testPool.Exec(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	for _, step := range [][2]string{{"accept", ""}, {"link_issue", a}, {"add_issue", b}, {"add_issue", c}} {
		testutil.Call(t, testHandler.TransitionExperienceFeedback, transition(step[0], step[1])).Want(http.StatusOK)
	}
	exec("UPDATE issue SET status='in_progress',assignee_id=$2,assignee_type='member' WHERE id=$1", a, testUserID)
	if got := detail(); got.Handler == nil || got.Handler.ID != testUserID || got.Status != "in_progress" || got.Permissions.CanAssign {
		t.Errorf("assignment did not follow primary: %+v, status %s, assign %v", got.Handler, got.Status, got.Permissions.CanAssign)
	}
	exec("UPDATE issue SET status='done' WHERE id=$1", b)
	if got := detail(); got.Status != "in_progress" {
		t.Errorf("additional issue changed state: %s", got.Status)
	}
	exec("DELETE FROM issue WHERE id=$1", c)
	var remaining int
	if err := testPool.QueryRow(t.Context(), "SELECT cardinality(additional_issue_ids) FROM experience_feedback WHERE id=$1 AND workspace_id=$2", f.ID, testWorkspaceID).Scan(&remaining); err != nil || remaining != 1 {
		t.Fatalf("remaining secondary links: %d, %v", remaining, err)
	}
	exec("UPDATE issue SET status='done' WHERE id=$1", a)
	if got := detail(); got.Status != "awaiting_verification" {
		t.Errorf("done: got %s", got.Status)
	}
	exec("UPDATE issue SET status='todo' WHERE id=$1", a)
	if got := detail(); got.Status != "in_progress" {
		t.Errorf("reopened: got %s", got.Status)
	}
	exec("UPDATE issue SET status='cancelled' WHERE id=$1", a)
	if got := detail(); got.Status != "accepted" {
		t.Errorf("cancelled: got %s", got.Status)
	}
	exec("DELETE FROM issue WHERE id=$1", a)
	if got := detail(); got.LinkedIssue == nil || got.LinkedIssue.ID != b || got.Status != "awaiting_verification" || len(got.LinkedIssues) != 1 {
		t.Errorf("promotion: got %v, status %s", got.LinkedIssue, got.Status)
	}
	exec("DELETE FROM issue WHERE id=$1", b)
	if got := detail(); got.Status != "accepted" || !got.Permissions.CanHandover || got.Handler != nil || len(got.LinkedIssues) != 0 {
		t.Errorf("final deletion: got %s, handover %v", got.Status, got.Permissions.CanHandover)
	}
}

func TestExperienceFeedbackSyncPrivacyAndHistory(t *testing.T) {
	f := createExperienceFeedbackForTest(t, "Public feedback")
	id := seedExperienceFeedbackIssue(t)
	memberID := seedExperienceFeedbackMember(t, "member")
	path := "/api/workspaces/" + testWorkspaceID + "/experience-feedback/" + f.DisplayID
	change := func(body map[string]any, code int) ExperienceFeedbackListItem {
		t.Helper()
		req := withURLParams(asUser(newRequest(http.MethodPost, path+"/transitions", body), testUserID), "id", testWorkspaceID, "ref", f.DisplayID)
		res := testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(code)
		var item ExperienceFeedbackListItem
		if code == http.StatusOK {
			res.JSON(&item)
		}
		return item
	}
	read := func() ExperienceFeedbackDetailResponse {
		t.Helper()
		req := withURLParams(asUser(newRequest(http.MethodGet, path, nil), memberID), "id", testWorkspaceID, "ref", f.DisplayID)
		var detail ExperienceFeedbackDetailResponse
		testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusOK).JSON(&detail)
		return detail
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := testPool.Exec(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("UPDATE issue SET status='done',assignee_type='member',assignee_id=$2 WHERE id=$1", id, testUserID)
	change(map[string]any{"action": "accept"}, http.StatusOK)
	got := change(map[string]any{"action": "link_issue", "issue_id": id}, http.StatusOK)
	if got.Status != "awaiting_verification" || got.Handler == nil || got.Handler.ID != testUserID || got.Handler.Name == "" {
		t.Fatalf("completed issue: %+v", got)
	}
	change(map[string]any{"action": "set_handler", "handler_type": "member", "handler_id": memberID}, http.StatusConflict)
	exec("UPDATE issue SET assignee_id=$2 WHERE id=$1", id, memberID)
	assigned := read()
	if assigned.Handler == nil || assigned.Handler.ID != memberID || assigned.Status != "awaiting_verification" {
		t.Fatal("reassigning changed verification or kept the previous handler")
	}
	exec("UPDATE issue SET assignee_id=$2 WHERE id=$1", id, memberID)
	if got := read(); len(got.Events) != len(assigned.Events) {
		t.Fatal("duplicate event after an unchanged assignment")
	}
	exec("UPDATE issue SET assignee_type=NULL, assignee_id=NULL WHERE id=$1", id)
	if got := read(); got.Handler != nil {
		t.Fatal("removed assignment survived")
	}
	var project struct{ ID string }
	createPrivateProjectAs(t, testUserID, "restricted-"+f.ID).Want(http.StatusCreated).JSON(&project)
	exec("UPDATE issue SET project_id=$2,status='in_progress',assignee_type='member',assignee_id=$3 WHERE id=$1", id, project.ID, testUserID)
	hidden := read()
	if hidden.LinkedIssue != nil || hidden.Handler != nil || hidden.Status != "awaiting_verification" {
		t.Fatal("private progress or assignee visible in public feedback")
	}
	exec("UPDATE issue SET status='cancelled',assignee_id=$2 WHERE id=$1", id, memberID)
	if got := read(); len(got.Events) != len(hidden.Events) || got.Handler != nil || got.Status != hidden.Status {
		t.Fatal("private work changed public feedback history")
	}
	exec("UPDATE issue SET project_id=NULL,status='in_progress' WHERE id=$1", id)
	visible := read()
	if visible.Status != "in_progress" || visible.Handler == nil || visible.Handler.ID != memberID {
		t.Fatal("public primary did not resume synchronization")
	}
	found := false
	for _, ev := range visible.Events {
		if ev.ActorType == "system" && ev.FromStatus == "awaiting_verification" && ev.ToStatus == "in_progress" {
			found = true
		}
	}
	if !found {
		t.Fatal("missing system transition")
	}
}
