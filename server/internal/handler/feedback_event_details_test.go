package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func experienceFeedbackDetailForTest(t *testing.T, ref string) ExperienceFeedbackDetailResponse {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+ref, nil), testUserID),
		"id", testWorkspaceID, "ref", ref,
	)
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusOK).JSON(&detail)
	return detail
}

func experienceFeedbackTransitionForTest(t *testing.T, ref string, body map[string]any) {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+ref+"/transitions", body), testUserID),
		"id", testWorkspaceID, "ref", ref,
	)
	testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(http.StatusOK)
}

// Timeline events must carry the state before and after every change: the
// submission's initial state, handler before/after, content field diffs and
// the linked task before/after.
func TestExperienceFeedbackEventDetails(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Timeline details")

	detail := experienceFeedbackDetailForTest(t, created.DisplayID)
	if len(detail.Events) != 1 {
		t.Fatalf("events = %+v, want one submission event", detail.Events)
	}
	creation := detail.Events[0]
	if creation.Action != "created" || creation.Initial == nil {
		t.Fatalf("creation event = %+v, want initial state", creation)
	}
	if creation.Initial.Status != "pending" || creation.Initial.Handler != nil {
		t.Fatalf("initial = %+v, want pending and unassigned", creation.Initial)
	}
	if creation.Initial.Title != "Timeline details" || creation.Initial.TypeKey != "problem" || creation.Initial.SceneKey != "boards.task" {
		t.Fatalf("initial content = %+v", creation.Initial)
	}

	// First assignment: unassigned → test user.
	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{
		"action": "set_handler", "handler_type": "member", "handler_id": testUserID,
	})
	detail = experienceFeedbackDetailForTest(t, created.DisplayID)
	firstAssign := detail.Events[len(detail.Events)-1]
	if firstAssign.HandlerChange == nil || firstAssign.HandlerChange.From != nil {
		t.Fatalf("first assignment = %+v, want unassigned → %s", firstAssign.HandlerChange, testUserID)
	}
	if firstAssign.HandlerChange.To == nil || firstAssign.HandlerChange.To.ID != testUserID || firstAssign.HandlerChange.To.Name == "" {
		t.Fatalf("first assignment to = %+v, want named %s", firstAssign.HandlerChange.To, testUserID)
	}

	// Reassignment: test user → seeded member, both resolved to names.
	memberID := seedExperienceFeedbackMember(t, "member")
	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{
		"action": "set_handler", "handler_type": "member", "handler_id": memberID,
	})
	detail = experienceFeedbackDetailForTest(t, created.DisplayID)
	reassign := detail.Events[len(detail.Events)-1]
	if reassign.HandlerChange == nil || reassign.HandlerChange.From == nil || reassign.HandlerChange.To == nil {
		t.Fatalf("reassignment = %+v, want from and to", reassign.HandlerChange)
	}
	if reassign.HandlerChange.From.ID != testUserID || reassign.HandlerChange.To.ID != memberID {
		t.Fatalf("reassignment = %+v, want %s → %s", reassign.HandlerChange, testUserID, memberID)
	}
	if reassign.HandlerChange.From.Name == "" || reassign.HandlerChange.To.Name != "VTX122 member" {
		t.Fatalf("reassignment names = %+v", reassign.HandlerChange)
	}

	// Content edit records field-level old/new values.
	updateReq := withURLParams(
		asUser(newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, map[string]any{
			"title":     "Updated title",
			"body":      "updated **body**",
			"scene_key": "work.inbox",
			"type_key":  "optimization",
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, updateReq).Want(http.StatusOK)
	detail = experienceFeedbackDetailForTest(t, created.DisplayID)
	edit := detail.Events[len(detail.Events)-1]
	if edit.Action != "updated" || len(edit.Changes) != 4 {
		t.Fatalf("edit event = %+v, want four field changes", edit)
	}
	changes := map[string]ExperienceFeedbackEventChangeView{}
	for _, c := range edit.Changes {
		changes[c.Field] = c
	}
	if changes["title"].From != "Timeline details" || changes["title"].To != "Updated title" {
		t.Fatalf("title change = %+v", changes["title"])
	}
	if changes["body"].From != "body" || changes["body"].To != "updated **body**" {
		t.Fatalf("body change = %+v", changes["body"])
	}
	if changes["scene_key"].From != "boards.task" || changes["scene_key"].To != "work.inbox" {
		t.Fatalf("scene change = %+v", changes["scene_key"])
	}
	if changes["type_key"].From != "problem" || changes["type_key"].To != "optimization" {
		t.Fatalf("type change = %+v", changes["type_key"])
	}

	// Linked task changes expose the task identifiers before and after.
	issueA := seedExperienceFeedbackIssue(t)
	issueB := seedExperienceFeedbackIssue(t)
	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "link_issue", "issue_id": issueA})
	detail = experienceFeedbackDetailForTest(t, created.DisplayID)
	linked := detail.Events[len(detail.Events)-1]
	if linked.Action != "link_issue" || linked.ToIssue == nil || linked.ToIssue.ID != issueA || linked.ToIssue.Identifier == "" {
		t.Fatalf("first link = %+v", linked)
	}
	identifierA := linked.ToIssue.Identifier

	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "link_issue", "issue_id": issueB})
	detail = experienceFeedbackDetailForTest(t, created.DisplayID)
	relinked := detail.Events[len(detail.Events)-1]
	if relinked.FromIssue == nil || relinked.FromIssue.Identifier != identifierA || relinked.ToIssue == nil || relinked.ToIssue.ID != issueB || relinked.ToIssue.Identifier == "" {
		t.Fatalf("relink = %+v", relinked)
	}
	identifierB := relinked.ToIssue.Identifier

	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "add_issue", "issue_id": issueA})
	detail = experienceFeedbackDetailForTest(t, created.DisplayID)
	added := detail.Events[len(detail.Events)-1]
	if added.ToIssue == nil || added.ToIssue.ID != issueA || added.ToIssue.Identifier != identifierA {
		t.Fatalf("add issue = %+v", added)
	}

	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "remove_issue", "issue_id": issueB})
	detail = experienceFeedbackDetailForTest(t, created.DisplayID)
	removed := detail.Events[len(detail.Events)-1]
	if removed.ToIssue == nil || removed.ToIssue.ID != issueB || removed.ToIssue.Identifier != identifierB {
		t.Fatalf("remove issue = %+v", removed)
	}
}

// Older assignment events only stored the new handler. The detail response
// still derives the "before" handler from the previous assignment.
func TestExperienceFeedbackLegacyAssignmentShowsFromHandler(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Legacy assignment")
	detail := experienceFeedbackDetailForTest(t, created.DisplayID)
	feedbackID := detail.ID
	ctx := context.Background()
	// Clear the handler and rewrite the creation-to-assignment history as an
	// older event payload without from_handler fields.
	if _, err := testPool.Exec(ctx, `UPDATE experience_feedback SET handler_type = NULL, handler_id = NULL WHERE id = $1`, feedbackID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx, `DELETE FROM experience_feedback_event WHERE feedback_id = $1`, feedbackID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx, `
		INSERT INTO experience_feedback_event (workspace_id, feedback_id, kind, actor_type, actor_id, to_status, payload)
		VALUES ($1, $2, 'system', 'member', $3::uuid, 'pending', '{"action":"created"}')`,
		testWorkspaceID, feedbackID, testUserID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx, `
		INSERT INTO experience_feedback_event (workspace_id, feedback_id, kind, actor_type, actor_id, payload)
		VALUES ($1, $2, 'assignment', 'member', $3::uuid,
		        jsonb_build_object('action','set_handler','handler_type','member','handler_id',$3::text))`,
		testWorkspaceID, feedbackID, testUserID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM experience_feedback_event WHERE feedback_id = $1`, feedbackID)
	})

	got := experienceFeedbackDetailForTest(t, created.DisplayID)
	events := got.Events
	if len(events) != 2 {
		t.Fatalf("events = %+v, want created and assignment", events)
	}
	if events[1].HandlerChange == nil || events[1].HandlerChange.From != nil || events[1].HandlerChange.To == nil || events[1].HandlerChange.To.ID != testUserID {
		t.Fatalf("legacy assignment = %+v, want unassigned → %s", events[1].HandlerChange, testUserID)
	}
}

// Older link events stored the human identifier (VTX-12) instead of the UUID;
// the detail response still resolves it so the timeline names the task.
func TestExperienceFeedbackLegacyLinkEventResolvesIdentifier(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Legacy link")
	issueID := seedExperienceFeedbackIssue(t)
	experienceFeedbackTransitionForTest(t, created.DisplayID, map[string]any{"action": "link_issue", "issue_id": issueID})
	detail := experienceFeedbackDetailForTest(t, created.DisplayID)
	linked := detail.Events[len(detail.Events)-1]
	if linked.ToIssue == nil || linked.ToIssue.Identifier == "" {
		t.Fatalf("linked event = %+v, want identifier", linked)
	}
	identifier := linked.ToIssue.Identifier

	ctx := context.Background()
	if _, err := testPool.Exec(ctx, `DELETE FROM experience_feedback_event WHERE feedback_id = $1`, detail.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx, `
		INSERT INTO experience_feedback_event (workspace_id, feedback_id, kind, actor_type, actor_id, payload)
		VALUES ($1, $2, 'system', 'member', $3::uuid, jsonb_build_object('action','link_issue','issue_id',$4::text))`,
		testWorkspaceID, detail.ID, testUserID, identifier); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM experience_feedback_event WHERE feedback_id = $1`, detail.ID)
	})

	got := experienceFeedbackDetailForTest(t, created.DisplayID)
	if len(got.Events) != 1 || got.Events[0].ToIssue == nil {
		t.Fatalf("events = %+v, want one resolved link event", got.Events)
	}
	if got.Events[0].ToIssue.ID != issueID || got.Events[0].ToIssue.Identifier != identifier {
		t.Fatalf("to_issue = %+v, want %s (%s)", got.Events[0].ToIssue, issueID, identifier)
	}
}
