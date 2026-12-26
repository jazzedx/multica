package handler

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func seedAssignedIssue(t *testing.T, workspaceID, creatorID, assigneeType, assigneeID string) string {
	t.Helper()
	var id string
	if err := testPool.QueryRow(t.Context(), `
		INSERT INTO issue (workspace_id, title, status, number, creator_id, creator_type, assignee_type, assignee_id)
		VALUES ($1, 'Timeline task', 'todo', (SELECT COALESCE(MAX(number), 0) + 1 FROM issue WHERE workspace_id = $1), $2, 'member', $3, $4)
		RETURNING id`, workspaceID, creatorID, assigneeType, assigneeID,
	).Scan(&id); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM issue WHERE id = $1`, id)
	})
	return id
}

func feedbackTimelineAs(t *testing.T, wsID, actorID, ref string) (ExperienceFeedbackDetailResponse, string) {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+wsID+"/experience-feedback/"+ref, nil), actorID),
		"id", wsID, "ref", ref,
	)
	res := testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusOK)
	var detail ExperienceFeedbackDetailResponse
	body := res.Body.String()
	res.JSON(&detail)
	return detail, body
}

func lastFeedbackEvent(t *testing.T, detail ExperienceFeedbackDetailResponse) ExperienceFeedbackEventView {
	t.Helper()
	if len(detail.Events) == 0 {
		t.Fatal("no events")
	}
	return detail.Events[len(detail.Events)-1]
}

func wantHandlerChange(t *testing.T, step string, ev ExperienceFeedbackEventView, from, to string) {
	t.Helper()
	id := func(v *ExperienceFeedbackHandlerView) string {
		if v == nil {
			return ""
		}
		return v.ID
	}
	if ev.HandlerChange == nil {
		t.Fatalf("%s: no handler change in %+v", step, ev)
	}
	if id(ev.HandlerChange.From) != from || id(ev.HandlerChange.To) != to {
		t.Fatalf("%s: handler %q -> %q, want %q -> %q", step, id(ev.HandlerChange.From), id(ev.HandlerChange.To), from, to)
	}
}

// The hub sees every handler change, whatever caused it. A member of the
// submitting workspace sees direct assignments only: the assignee of the
// linked task stays hidden there, while the task itself is visible read-only
// (VTX-452).
func TestFeedbackTimelineHandlerChangesByViewer(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	manager := seedMemberInWorkspace(t, hubID, "member")
	direct := seedMemberInWorkspace(t, hubID, "member")
	assignee := seedMemberInWorkspace(t, hubID, "member")
	next := seedMemberInWorkspace(t, hubID, "member")
	source := seedMemberInWorkspace(t, testWorkspaceID, "member")
	for id, name := range map[string]string{direct: "Direct Person", assignee: "Hidden Assignee", next: "Hidden Successor"} {
		if _, err := testPool.Exec(t.Context(), `UPDATE "user" SET name = $2 WHERE id = $1`, id, name); err != nil {
			t.Fatal(err)
		}
	}
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Handler history")
	issueID := seedAssignedIssue(t, hubID, manager, "member", assignee)
	hubEvent := func() ExperienceFeedbackEventView {
		t.Helper()
		detail, _ := feedbackTimelineAs(t, hubID, manager, created.DisplayID)
		return lastFeedbackEvent(t, detail)
	}
	do := func(body map[string]any) {
		t.Helper()
		postFeedbackTransition(t, hubID, manager, created.DisplayID, body).Want(http.StatusOK)
	}

	do(map[string]any{"action": "set_handler", "handler_type": "member", "handler_id": direct})
	wantHandlerChange(t, "assign", hubEvent(), "", direct)

	do(map[string]any{"action": "link_issue", "issue_id": issueID})
	linked := hubEvent()
	wantHandlerChange(t, "link", linked, direct, assignee)
	if linked.FromIssueState != "none" || linked.FromIssue != nil || linked.ToIssueState != "visible" || linked.ToIssue == nil || linked.ToIssue.ID != issueID {
		t.Fatalf("first link = %+v, want none -> visible task", linked)
	}

	if _, err := testPool.Exec(t.Context(), `UPDATE issue SET assignee_id = $2 WHERE id = $1`, issueID, next); err != nil {
		t.Fatal(err)
	}
	synced := hubEvent()
	wantHandlerChange(t, "sync", synced, assignee, next)
	if synced.Action != "sync_issue" || synced.ToIssueState != "visible" || synced.ToIssue == nil || synced.ToIssue.ID != issueID {
		t.Fatalf("sync event = %+v, want it to name the task", synced)
	}

	// A sync that also moves the status stays visible outside the hub.
	if _, err := testPool.Exec(t.Context(), `UPDATE experience_feedback SET status = 'accepted' WHERE id = $1`, created.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(t.Context(), `UPDATE issue SET assignee_id = $2, status = 'in_progress' WHERE id = $1`, issueID, assignee); err != nil {
		t.Fatal(err)
	}
	moved := hubEvent()
	wantHandlerChange(t, "status sync", moved, next, assignee)
	if moved.Action != "sync_issue" || moved.ToStatus == "" {
		t.Fatalf("status sync = %+v, want a status change", moved)
	}
	if _, err := testPool.Exec(t.Context(), `UPDATE issue SET assignee_id = $2 WHERE id = $1`, issueID, next); err != nil {
		t.Fatal(err)
	}

	// Accepting an item that already has a task takes the handler from it.
	// Clear the stored handler first so that the accept has a change to record.
	if _, err := testPool.Exec(t.Context(), `UPDATE experience_feedback SET handler_type = NULL, handler_id = NULL, status = 'pending' WHERE id = $1`, created.ID); err != nil {
		t.Fatal(err)
	}
	do(map[string]any{"action": "accept"})
	wantHandlerChange(t, "accept", hubEvent(), "", next)

	do(map[string]any{"action": "link_issue", "issue_id": ""})
	unlinked := hubEvent()
	wantHandlerChange(t, "unlink", unlinked, next, "")
	if unlinked.FromIssueState != "visible" || unlinked.ToIssueState != "none" || unlinked.ToIssue != nil {
		t.Fatalf("unlink = %+v, want visible -> none", unlinked)
	}

	detail, body := feedbackTimelineAs(t, testWorkspaceID, source, created.DisplayID)
	for _, secret := range []string{assignee, next, "Hidden Assignee", "Hidden Successor"} {
		if strings.Contains(body, secret) {
			t.Errorf("source member can read %q in %s", secret, body)
		}
	}
	var states []string
	for _, ev := range detail.Events {
		if ev.Action == "set_handler" {
			wantHandlerChange(t, "source assign", ev, "", direct)
			if ev.HandlerChange.To.Name != "Direct Person" {
				t.Errorf("direct handler name = %q", ev.HandlerChange.To.Name)
			}
		} else if ev.HandlerChange != nil {
			t.Errorf("source member sees the handler of %s: %+v", ev.Action, ev.HandlerChange)
		}
		if ev.Action == "link_issue" || ev.Action == "sync_issue" {
			states = append(states, ev.Action+":"+ev.FromIssueState+">"+ev.ToIssueState)
		}
	}
	// The status sync stays; the one that only changed the assignee is gone.
	want := "link_issue:none>visible sync_issue:>visible link_issue:visible>none"
	if got := strings.Join(states, " "); got != want {
		t.Errorf("source task states = %q, want %q", got, want)
	}
}

// A task the viewer cannot open and a deleted one read the same, and neither
// leaks its id. Events from before from_issue_id was recorded omit that side.
func TestFeedbackTimelineIssueStates(t *testing.T) {
	withExperienceFeedbackV1(t)
	viewer := seedExperienceFeedbackMember(t, "member")
	created := createExperienceFeedbackForTest(t, "Task states")
	hidden, deleted := seedExperienceFeedbackIssue(t), seedExperienceFeedbackIssue(t)
	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "link_issue", "issue_id": deleted})
	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "link_issue", "issue_id": hidden})
	var project struct{ ID string }
	createPrivateProjectAs(t, testUserID, "hidden-"+created.ID).Want(http.StatusCreated).JSON(&project)
	if _, err := testPool.Exec(t.Context(), `UPDATE issue SET project_id = $2 WHERE id = $1`, hidden, project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(t.Context(), `DELETE FROM issue WHERE id = $1`, deleted); err != nil {
		t.Fatal(err)
	}

	detail, body := feedbackTimelineAs(t, testWorkspaceID, viewer, created.DisplayID)
	replaced := lastFeedbackEvent(t, detail)
	if replaced.Action != "link_issue" || replaced.FromIssueState != "unavailable" || replaced.ToIssueState != "unavailable" {
		t.Fatalf("replacement = %+v, want both sides unavailable", replaced)
	}
	if strings.Contains(body, hidden) || strings.Contains(body, deleted) {
		t.Errorf("hidden or deleted task id in %s", body)
	}

	if _, err := testPool.Exec(t.Context(), `UPDATE experience_feedback_event SET payload = payload - 'from_issue_id' WHERE feedback_id = $1`, created.ID); err != nil {
		t.Fatal(err)
	}
	detail, _ = feedbackTimelineAs(t, testWorkspaceID, viewer, created.DisplayID)
	if old := lastFeedbackEvent(t, detail); old.FromIssueState != "" || old.ToIssueState != "unavailable" {
		t.Errorf("older event = %+v, want no from side", old)
	}
}

// A hub member who may not open the task does not learn its assignee from the
// activity, as the header hides it too. People chosen directly stay visible.
func TestFeedbackTimelineHidesHandlersOfHiddenTasks(t *testing.T) {
	withExperienceFeedbackV1(t)
	viewer := seedExperienceFeedbackMember(t, "member")
	direct := seedMemberInWorkspace(t, testWorkspaceID, "member")
	first := seedMemberInWorkspace(t, testWorkspaceID, "member")
	second := seedMemberInWorkspace(t, testWorkspaceID, "member")
	for id, name := range map[string]string{first: "Hidden Assignee", second: "Hidden Successor"} {
		if _, err := testPool.Exec(t.Context(), `UPDATE "user" SET name = $2 WHERE id = $1`, id, name); err != nil {
			t.Fatal(err)
		}
	}
	created := createExperienceFeedbackForTest(t, "Hidden handlers")
	issueID := seedAssignedIssue(t, testWorkspaceID, testUserID, "member", first)
	var project struct{ ID string }
	createPrivateProjectAs(t, testUserID, "handlers-"+created.ID).Want(http.StatusCreated).JSON(&project)
	setVisibility := func(visibility string) {
		t.Helper()
		if _, err := testPool.Exec(t.Context(), `UPDATE project SET visibility = $2 WHERE id = $1`, project.ID, visibility); err != nil {
			t.Fatal(err)
		}
	}
	setVisibility("workspace")
	if _, err := testPool.Exec(t.Context(), `UPDATE issue SET project_id = $2 WHERE id = $1`, issueID, project.ID); err != nil {
		t.Fatal(err)
	}
	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "set_handler", "handler_type": "member", "handler_id": direct})
	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "link_issue", "issue_id": issueID})
	if _, err := testPool.Exec(t.Context(), `UPDATE issue SET assignee_id = $2 WHERE id = $1`, issueID, second); err != nil {
		t.Fatal(err)
	}
	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "link_issue", "issue_id": ""})

	changes := func(actor string) (string, string) {
		t.Helper()
		detail, body := feedbackTimelineAs(t, testWorkspaceID, actor, created.DisplayID)
		var got []string
		for _, ev := range detail.Events {
			if ev.Action != "created" {
				got = append(got, fmt.Sprintf("%s:%v", ev.Action, ev.HandlerChange != nil))
			}
		}
		return strings.Join(got, " "), body
	}
	const all = "set_handler:true link_issue:true sync_issue:true link_issue:true"
	if got, _ := changes(viewer); got != all {
		t.Fatalf("while the task is visible = %q, want %q", got, all)
	}
	setVisibility("private")
	got, body := changes(viewer)
	if want := "set_handler:true link_issue:false sync_issue:false link_issue:false"; got != want {
		t.Errorf("hidden task = %q, want %q", got, want)
	}
	for _, secret := range []string{first, second, issueID, "Hidden Assignee", "Hidden Successor"} {
		if strings.Contains(body, secret) {
			t.Errorf("viewer can read %q in %s", secret, body)
		}
	}
	if got, _ := changes(testUserID); got != all {
		t.Errorf("for a member of the project = %q, want %q", got, all)
	}
}

func TestFeedbackEventTaskDerivedHandler(t *testing.T) {
	for _, tc := range []struct {
		action, source string
		want           bool
	}{
		{"set_handler", "", false},
		{"accept", "", false},
		{"accept", feedbackHandlerSourceAssignment, false},
		{"accept", feedbackHandlerSourceTask, true},
		{"sync_issue", "", true},
		{"link_issue", "", true},
		{"", "", true},
		{"set_handler", "something-new", true},
	} {
		if got := (feedbackEventPayload{Action: tc.action, HandlerSource: tc.source}).taskDerivedHandler(); got != tc.want {
			t.Errorf("%q from %q: task derived = %v, want %v", tc.action, tc.source, got, tc.want)
		}
	}
}

// Saving an unchanged form is not an edit: no history entry, no new
// updated_at, no change event for other viewers.
func TestFeedbackContentSaveWithoutChanges(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Unchanged save")
	before := experienceFeedbackDetailForTest(t, created.DisplayID)
	content := map[string]any{"title": " Unchanged save ", "body": before.Body, "scene_key": before.SceneKey, "type_key": before.TypeKey}

	var saved ExperienceFeedbackListItem
	putFeedbackContent(t, created.DisplayID, content).Want(http.StatusOK).JSON(&saved)
	if saved.ID != before.ID || saved.Title != before.Title {
		t.Fatalf("response = %+v, want the current item", saved)
	}
	after := experienceFeedbackDetailForTest(t, created.DisplayID)
	if len(after.Events) != len(before.Events) || after.UpdatedAt != before.UpdatedAt {
		t.Fatalf("events %d -> %d, updated_at %s -> %s, want no change", len(before.Events), len(after.Events), before.UpdatedAt, after.UpdatedAt)
	}
	var stored bool
	if err := testPool.QueryRow(t.Context(), `SELECT updated_at = created_at FROM experience_feedback WHERE id = $1`, created.ID).Scan(&stored); err != nil || !stored {
		t.Fatalf("updated_at untouched = %v, %v", stored, err)
	}
}

// An edit that waited for another one records what it really replaced, not
// what it read before the other one committed.
func TestFeedbackContentEditDiffsAgainstLockedRow(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "First title")
	tx, err := testPool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	var pid int
	if err := tx.QueryRow(t.Context(), `SELECT pg_backend_pid()`).Scan(&pid); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(t.Context(), `UPDATE experience_feedback SET title = 'Second title' WHERE id = $1`, created.ID); err != nil {
		t.Fatal(err)
	}

	req := feedbackContentRequest(created.DisplayID, map[string]any{"title": "Third title", "body": "body", "scene_key": "boards.task"})
	rec := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		testHandler.UpdateExperienceFeedbackContent(rec, req)
	}()
	// The other edit commits only once the request is waiting for its lock.
	for {
		var waiting bool
		if err := testPool.QueryRow(t.Context(), `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid)))`, pid).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting {
			break
		}
		select {
		case <-done:
			t.Fatalf("edit finished without waiting: %d %s", rec.Code, rec.Body)
		case <-time.After(10 * time.Millisecond):
		}
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	<-done
	if rec.Code != http.StatusOK {
		t.Fatalf("edit = %d %s", rec.Code, rec.Body)
	}

	edit := lastFeedbackEvent(t, experienceFeedbackDetailForTest(t, created.DisplayID))
	if len(edit.Changes) != 1 || edit.Changes[0] != (ExperienceFeedbackEventChangeView{Field: "title", From: "Second title", To: "Third title"}) {
		t.Fatalf("changes = %+v, want Second title -> Third title", edit.Changes)
	}
}

func feedbackContentRequest(ref string, body map[string]any) *http.Request {
	return withURLParams(
		asUser(newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+ref, body), testUserID),
		"id", testWorkspaceID, "ref", ref,
	)
}

func putFeedbackContent(t *testing.T, ref string, body map[string]any) *testutil.Response {
	t.Helper()
	return testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, feedbackContentRequest(ref, body))
}
