package handler

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/featureflag"
)

func withExperienceFeedbackV1(t *testing.T) {
	t.Helper()
	flags := featureflag.NewStaticProvider()
	flags.Set(featureflags.ExperienceFeedbackV1, featureflag.Rule{Default: true})
	prev := testHandler.FeatureFlags
	testHandler.FeatureFlags = featureflag.NewService(flags)
	t.Cleanup(func() { testHandler.FeatureFlags = prev })
}

func TestExperienceFeedbackDisabledWithoutFlag(t *testing.T) {
	prev := testHandler.FeatureFlags
	testHandler.FeatureFlags = featureflag.NewService(featureflag.NewStaticProvider())
	t.Cleanup(func() { testHandler.FeatureFlags = prev })

	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", nil), testUserID),
		"id", testWorkspaceID,
	)
	testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusNotFound)
}

func TestCreateAndListExperienceFeedback(t *testing.T) {
	withExperienceFeedbackV1(t)

	createReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
			"type_key":  "problem",
			"title":     "Keyboard shortcut misfire",
			"body":      "Details in thread",
			"scene_key": "boards.task",
		}), testUserID),
		"id", testWorkspaceID,
	)
	var created ExperienceFeedbackListItem
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, createReq).Want(http.StatusCreated).JSON(&created)
	if created.DisplayID == "" || created.Status != "pending" {
		t.Fatalf("create response = %+v, want pending with display_id", created)
	}

	listReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", nil), testUserID),
		"id", testWorkspaceID,
	)
	var list struct {
		Items []ExperienceFeedbackListItem `json:"items"`
		Total int64                        `json:"total"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, listReq).Want(http.StatusOK).JSON(&list)
	if list.Total < 1 {
		t.Fatalf("total = %d, want at least 1", list.Total)
	}
}

func TestExperienceFeedbackListReportsCommentCount(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Comment count column")
	other := createExperienceFeedbackForTest(t, "Comment count zero")

	comment := func(ref, content string) {
		t.Helper()
		testutil.Call(t, testHandler.CreateExperienceFeedbackComment, withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+ref+"/comments", map[string]any{
				"content": content,
			}), testUserID),
			"id", testWorkspaceID, "ref", ref,
		)).Want(http.StatusCreated)
	}
	comment(created.DisplayID, "first")
	comment(created.DisplayID, "second")

	listReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?page_size=50", nil), testUserID),
		"id", testWorkspaceID,
	)
	var list struct {
		Items []ExperienceFeedbackListItem `json:"items"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, listReq).Want(http.StatusOK).JSON(&list)
	counts := map[string]int{}
	for _, item := range list.Items {
		counts[item.DisplayID] = item.CommentCount
	}
	if counts[created.DisplayID] != 2 || counts[other.DisplayID] != 0 {
		t.Fatalf("comment counts = %v, want %s=2 and %s=0", counts, created.DisplayID, other.DisplayID)
	}

	detailReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, detailReq).Want(http.StatusOK).JSON(&detail)
	if detail.CommentCount != 2 {
		t.Fatalf("detail comment_count = %d, want 2", detail.CommentCount)
	}
}

func TestExperienceFeedbackDetailAndTransition(t *testing.T) {
	withExperienceFeedbackV1(t)

	createReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
			"type_key":  "problem",
			"title":     "Detail flow",
			"body":      "body",
			"scene_key": "boards.task",
		}), testUserID),
		"id", testWorkspaceID,
	)
	var created ExperienceFeedbackListItem
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, createReq).Want(http.StatusCreated).JSON(&created)

	detailReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, detailReq).Want(http.StatusOK).JSON(&detail)
	if detail.Body == "" || len(detail.Events) == 0 {
		t.Fatalf("detail = %+v", detail)
	}
}

func TestExperienceFeedbackSummary(t *testing.T) {
	withExperienceFeedbackV1(t)

	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/summary", nil), testUserID),
		"id", testWorkspaceID,
	)
	var summary ExperienceFeedbackSummaryResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackSummary, req).Want(http.StatusOK).JSON(&summary)
	if summary.All < 0 {
		t.Fatalf("summary.all = %d", summary.All)
	}
	// Without a hub the intake queue follows the workspace role.
	if !summary.CanManage {
		t.Fatalf("owner can_manage = false, want true without a hub")
	}
	member := seedExperienceFeedbackMember(t, "member")
	var memberSummary ExperienceFeedbackSummaryResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackSummary, withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/summary", nil), member),
		"id", testWorkspaceID,
	)).Want(http.StatusOK).JSON(&memberSummary)
	if memberSummary.CanManage {
		t.Fatalf("plain member can_manage = true, want false without a hub")
	}
}
func seedExperienceFeedbackMember(t *testing.T, role string) string {
	t.Helper()
	ctx := context.Background()
	email := fmt.Sprintf("vtx122-%s-%d@multica.ai", role, time.Now().UnixNano())
	var userID string
	if err := testPool.QueryRow(ctx,
		`INSERT INTO "user" (name, email) VALUES ($1, $2) RETURNING id`,
		"VTX122 "+role, email,
	).Scan(&userID); err != nil {
		t.Fatalf("seed member user: %v", err)
	}
	if _, err := testPool.Exec(ctx,
		`INSERT INTO member (workspace_id, user_id, role) VALUES ($1, $2, $3)`,
		testWorkspaceID, userID, role,
	); err != nil {
		t.Fatalf("seed member row: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = testPool.Exec(bg, `DELETE FROM member WHERE workspace_id = $1 AND user_id = $2`, testWorkspaceID, userID)
		_, _ = testPool.Exec(bg, `DELETE FROM "user" WHERE id = $1`, userID)
	})
	return userID
}

func createExperienceFeedbackForTest(t *testing.T, title string) ExperienceFeedbackListItem {
	t.Helper()
	withExperienceFeedbackV1(t)
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
			"type_key":  "problem",
			"title":     title,
			"body":      "body",
			"scene_key": "boards.task",
		}), testUserID),
		"id", testWorkspaceID,
	)
	var created ExperienceFeedbackListItem
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, req).Want(http.StatusCreated).JSON(&created)
	return created
}

func TestExperienceFeedbackListExposesStatusTransitions(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Transition options")

	if !created.Permissions.CanEdit || !created.Permissions.CanDelete {
		t.Fatalf("permissions = %+v, want reporter can edit and delete", created.Permissions)
	}
	got := map[string]string{}
	for _, tr := range created.Transitions {
		got[tr.ToStatus] = tr.Action
	}
	if got["accepted"] != "accept" || got["declined"] != "decline" {
		t.Fatalf("transitions = %+v, want accepted/declined from pending", created.Transitions)
	}

	listReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?page_size=50", nil), testUserID),
		"id", testWorkspaceID,
	)
	var list struct {
		Items []ExperienceFeedbackListItem `json:"items"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, listReq).Want(http.StatusOK).JSON(&list)
	if len(list.Items) == 0 || len(list.Items[0].Transitions) == 0 {
		t.Fatalf("list item transitions = %+v, want non-empty", list.Items)
	}
}

func TestExperienceFeedbackSetStatusWalksWorkflow(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Set status flow")

	transition := func(to string) *testutil.Response {
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
				"action":    "set_status",
				"to_status": to,
			}), testUserID),
			"id", testWorkspaceID, "ref", created.DisplayID,
		)
		return testutil.Call(t, testHandler.TransitionExperienceFeedback, req)
	}

	var accepted ExperienceFeedbackListItem
	transition("accepted").Want(http.StatusOK).JSON(&accepted)
	if accepted.Status != "accepted" {
		t.Fatalf("status = %q, want accepted", accepted.Status)
	}
	var inProgress ExperienceFeedbackListItem
	transition("in_progress").Want(http.StatusOK).JSON(&inProgress)
	if len(inProgress.Transitions) == 0 || inProgress.Transitions[0].ToStatus != "awaiting_verification" {
		t.Fatalf("transitions = %+v, want awaiting_verification first", inProgress.Transitions)
	}
	rollbackTargets := map[string]bool{}
	for _, tr := range inProgress.Transitions[1:] {
		if tr.Action != "rollback" {
			t.Fatalf("transitions = %+v, want only rollback options after the forward edge", inProgress.Transitions)
		}
		rollbackTargets[tr.ToStatus] = true
	}
	if !rollbackTargets["accepted"] || !rollbackTargets["pending"] || len(rollbackTargets) != 2 {
		t.Fatalf("rollback targets = %+v, want accepted and pending", rollbackTargets)
	}

	// Declined is unreachable once accepted: the state machine rejects it.
	transition("declined").Want(http.StatusConflict)
	// An unknown status is rejected too.
	transition("bogus").Want(http.StatusConflict)
}

func TestExperienceFeedbackPlainMemberCanCollaborate(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Member can collaborate")
	memberID := seedExperienceFeedbackMember(t, "member")

	// Any workspace member may move a feedback through the workflow.
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
			"action":    "set_status",
			"to_status": "accepted",
		}), memberID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var accepted ExperienceFeedbackListItem
	testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(http.StatusOK).JSON(&accepted)
	if accepted.Status != "accepted" {
		t.Fatalf("status = %q, want accepted", accepted.Status)
	}

	detailReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), memberID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, detailReq).Want(http.StatusOK).JSON(&detail)
	if !detail.Permissions.CanEdit || !detail.Permissions.CanDelete || !detail.Permissions.CanAssign {
		t.Fatalf("permissions = %+v, want edit/delete/assign for a plain member", detail.Permissions)
	}
	if len(detail.Transitions) == 0 {
		t.Fatalf("transitions = %+v, want transitions for a plain member", detail.Transitions)
	}

	// Any workspace member may also edit the feedback.
	updateReq := withURLParams(
		asUser(newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, map[string]any{
			"title":     "Edited by member",
			"body":      "body",
			"scene_key": "boards.task",
		}), memberID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, updateReq).Want(http.StatusOK)
}

func TestExperienceFeedbackReclassify(t *testing.T) {
	created := createExperienceFeedbackForTest(t, "SidebarRenameClassification")
	base := "/api/workspaces/" + testWorkspaceID + "/experience-feedback"
	edit := func(category, scene string, status int) ExperienceFeedbackListItem {
		t.Helper()
		payload := map[string]any{"title": created.Title, "body": "body", "scene_key": scene}
		if category != "" {
			payload["type_key"] = category
		}
		req := withURLParams(asUser(newRequest(http.MethodPut, base+"/"+created.DisplayID, payload), testUserID),
			"id", testWorkspaceID, "ref", created.DisplayID)
		result := testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, req).Want(status)
		var item ExperienceFeedbackListItem
		if status == http.StatusOK {
			result.JSON(&item)
			if item.DisplayID != created.DisplayID || item.ID != created.ID || item.URL != created.URL || item.Status != created.Status {
				t.Fatalf("reclassification changed identity or status: %+v", item)
			}
		}
		return item
	}
	if item := edit("optimization", "work.projects", http.StatusOK); item.TypeKey != "optimization" || item.SceneKey != "work.projects" {
		t.Fatalf("unexpected classification: %+v", item)
	}
	edit("unsupported", "feedback.hub", http.StatusBadRequest)
	edit(" ", "feedback.hub", http.StatusBadRequest)
	edit("problem", " ", http.StatusBadRequest)
	var detail ExperienceFeedbackDetailResponse
	get := withURLParams(asUser(newRequest(http.MethodGet, base+"/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID)
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, get).Want(http.StatusOK).JSON(&detail)
	if detail.ID != created.ID || detail.TypeKey != "optimization" || detail.SceneKey != "work.projects" || detail.Body != "body" {
		t.Fatalf("original link returned wrong detail: %+v", detail)
	}
	for query, want := range map[string]int{
		"type_key=optimization&scene_key=work.projects&sort=type_key": 1,
		"type_keys=optimization,requirement&sort=workflow":            1,
		"type_key=problem": 0,
		"type_keys=problem,requirement&sort=workflow": 0,
	} {
		req := withURLParams(asUser(newRequest(http.MethodGet, base+"?q="+created.Title+"&"+query, nil), testUserID), "id", testWorkspaceID)
		var page struct {
			Items []ExperienceFeedbackListItem
			Total int
		}
		testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&page)
		if page.Total != want || len(page.Items) != want || (want == 1 && (page.Items[0].ID != created.ID || page.Items[0].TypeKey != "optimization")) {
			t.Fatalf("filter %s returned %+v", query, page)
		}
	}
	req := withURLParams(asUser(newRequest(http.MethodGet, base+"?similar_title="+created.Title, nil), testUserID), "id", testWorkspaceID)
	var similar struct{ Matches []feedbackMatch }
	testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&similar)
	if len(similar.Matches) == 0 || similar.Matches[0].DisplayID != created.DisplayID || similar.Matches[0].TypeKey != "optimization" {
		t.Fatalf("similar feedback lost its label or original link: %+v", similar)
	}
	if item := edit("", "work.views", http.StatusOK); item.TypeKey != "optimization" || item.SceneKey != "work.views" {
		t.Fatal("scene-only edits by older clients must preserve the new type")
	}
	for _, category := range []string{"requirement", "problem"} {
		if item := edit(category, "work.views", http.StatusOK); item.TypeKey != category {
			t.Fatalf("expected %s, got %s", category, item.TypeKey)
		}
	}
}

func TestUpdateExperienceFeedbackContent(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Editable title")

	updateReq := withURLParams(
		asUser(newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, map[string]any{
			"title":     "Edited title",
			"body":      "**rich** body",
			"scene_key": "boards.task",
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var updated ExperienceFeedbackListItem
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, updateReq).Want(http.StatusOK).JSON(&updated)
	if updated.Title != "Edited title" {
		t.Fatalf("title = %q", updated.Title)
	}

	detailReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, detailReq).Want(http.StatusOK).JSON(&detail)
	if detail.Body != "**rich** body" {
		t.Fatalf("body = %q", detail.Body)
	}
	if len(detail.Events) < 2 {
		t.Fatalf("events = %+v, want an edit event", detail.Events)
	}

	blankReq := withURLParams(
		asUser(newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, map[string]any{
			"title":     "   ",
			"scene_key": "boards.task",
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, blankReq).Want(http.StatusBadRequest)

	memberID := seedExperienceFeedbackMember(t, "member")
	memberReq := withURLParams(
		asUser(newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, map[string]any{
			"title":     "Edited by member",
			"scene_key": "boards.task",
		}), memberID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, memberReq).Want(http.StatusOK)
}

func TestDeleteExperienceFeedback(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Deletable feedback")

	memberID := seedExperienceFeedbackMember(t, "member")
	deleteReq := withURLParams(
		asUser(newRequest(http.MethodDelete, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), memberID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.DeleteExperienceFeedbackItem, deleteReq).Want(http.StatusNoContent)

	detailReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, detailReq).Want(http.StatusNotFound)
}

func TestExperienceFeedbackAssignHandler(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Assignable handler")

	if !created.Permissions.CanAssign {
		t.Fatalf("permissions = %+v, want admin can assign", created.Permissions)
	}

	assignReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
			"action":       "set_handler",
			"handler_type": "member",
			"handler_id":   testUserID,
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var assigned ExperienceFeedbackListItem
	testutil.Call(t, testHandler.TransitionExperienceFeedback, assignReq).Want(http.StatusOK).JSON(&assigned)
	if assigned.Handler == nil || assigned.Handler.ID != testUserID {
		t.Fatalf("handler = %+v, want the assigned member", assigned.Handler)
	}

	// A plain member may assign a handler too.
	memberID := seedExperienceFeedbackMember(t, "member")
	memberAssignReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
			"action":       "set_handler",
			"handler_type": "member",
			"handler_id":   memberID,
		}), memberID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var memberAssigned ExperienceFeedbackListItem
	testutil.Call(t, testHandler.TransitionExperienceFeedback, memberAssignReq).Want(http.StatusOK).JSON(&memberAssigned)
	if memberAssigned.Handler == nil || memberAssigned.Handler.ID != memberID {
		t.Fatalf("handler = %+v, want the member to assign themselves", memberAssigned.Handler)
	}

	// Closed and declined feedback can still have their handler set.
	for _, terminal := range []string{"declined", "closed"} {
		if terminal == "closed" {
			for _, to := range []string{"pending", "accepted", "in_progress", "awaiting_verification", "closed"} {
				req := withURLParams(
					asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
						"action":    "set_status",
						"to_status": to,
					}), memberID),
					"id", testWorkspaceID, "ref", created.DisplayID,
				)
				testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(http.StatusOK)
			}
		} else {
			declineReq := withURLParams(
				asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
					"action": "decline",
				}), memberID),
				"id", testWorkspaceID, "ref", created.DisplayID,
			)
			testutil.Call(t, testHandler.TransitionExperienceFeedback, declineReq).Want(http.StatusOK)
		}
		assignReq := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
				"action":       "set_handler",
				"handler_type": "member",
				"handler_id":   testUserID,
			}), memberID),
			"id", testWorkspaceID, "ref", created.DisplayID,
		)
		var assignedTerminal ExperienceFeedbackListItem
		testutil.Call(t, testHandler.TransitionExperienceFeedback, assignReq).Want(http.StatusOK).JSON(&assignedTerminal)
		if assignedTerminal.Status != terminal {
			t.Fatalf("status = %q, want %q", assignedTerminal.Status, terminal)
		}
		if assignedTerminal.Handler == nil || assignedTerminal.Handler.ID != testUserID {
			t.Fatalf("handler = %+v, want assignment on %s feedback", assignedTerminal.Handler, terminal)
		}
	}
}

func TestExperienceFeedbackListSortingAndPagingDefaults(t *testing.T) {
	withExperienceFeedbackV1(t)
	older := createExperienceFeedbackForTest(t, "Sort older")
	time.Sleep(10 * time.Millisecond)
	newer := createExperienceFeedbackForTest(t, "Sort newer")
	if older.CreatedAt == "" || newer.CreatedAt == "" {
		t.Fatalf("created_at missing: older=%q newer=%q", older.CreatedAt, newer.CreatedAt)
	}

	// Default: newest created first, page_size defaults to 20.
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", nil), testUserID),
		"id", testWorkspaceID,
	)
	var def struct {
		Items    []ExperienceFeedbackListItem `json:"items"`
		PageSize int                          `json:"page_size"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&def)
	if def.PageSize != 20 {
		t.Fatalf("default page_size = %d, want 20", def.PageSize)
	}
	newerIdx, olderIdx := -1, -1
	for i, item := range def.Items {
		if item.ID == newer.ID {
			newerIdx = i
		}
		if item.ID == older.ID {
			olderIdx = i
		}
	}
	if newerIdx < 0 || olderIdx < 0 || newerIdx > olderIdx {
		t.Fatalf("default sort should put newer first: newer=%d older=%d", newerIdx, olderIdx)
	}

	// Explicit ascending order flips the pair.
	reqAsc := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?sort=created_at&order=asc&page_size=50", nil), testUserID),
		"id", testWorkspaceID,
	)
	var asc struct {
		Items []ExperienceFeedbackListItem `json:"items"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, reqAsc).Want(http.StatusOK).JSON(&asc)
	newerIdx, olderIdx = -1, -1
	for i, item := range asc.Items {
		if item.ID == newer.ID {
			newerIdx = i
		}
		if item.ID == older.ID {
			olderIdx = i
		}
	}
	if newerIdx < 0 || olderIdx < 0 || olderIdx > newerIdx {
		t.Fatalf("ascending created_at should put older first: newer=%d older=%d", newerIdx, olderIdx)
	}

	// Title sort is accepted and unknown fields fall back to the default.
	reqTitle := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?sort=title&order=asc&page_size=50", nil), testUserID),
		"id", testWorkspaceID,
	)
	testutil.Call(t, testHandler.ListExperienceFeedback, reqTitle).Want(http.StatusOK)
	reqBogus := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?sort=bogus&order=sideways", nil), testUserID),
		"id", testWorkspaceID,
	)
	testutil.Call(t, testHandler.ListExperienceFeedback, reqBogus).Want(http.StatusOK)
}

func TestExperienceFeedbackAdminRollback(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Rollback flow")

	transition := func(actorID, action, to string) *testutil.Response {
		body := map[string]any{"action": action}
		if to != "" {
			body["to_status"] = to
		}
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", body), actorID),
			"id", testWorkspaceID, "ref", created.DisplayID,
		)
		return testutil.Call(t, testHandler.TransitionExperienceFeedback, req)
	}

	var accepted ExperienceFeedbackListItem
	transition(testUserID, "set_status", "accepted").Want(http.StatusOK).JSON(&accepted)
	// An admin can undo an accept back to pending.
	var rolledBack ExperienceFeedbackListItem
	transition(testUserID, "set_status", "pending").Want(http.StatusOK).JSON(&rolledBack)
	if rolledBack.Status != "pending" {
		t.Fatalf("status = %q, want pending after rollback", rolledBack.Status)
	}

	// Walk to closed, then reopen.
	transition(testUserID, "set_status", "accepted").Want(http.StatusOK)
	transition(testUserID, "set_status", "in_progress").Want(http.StatusOK)
	transition(testUserID, "set_status", "awaiting_verification").Want(http.StatusOK)
	var closed ExperienceFeedbackListItem
	transition(testUserID, "set_status", "closed").Want(http.StatusOK).JSON(&closed)
	if len(closed.Transitions) == 0 {
		t.Fatalf("closed transitions = %+v, want admin rollback options", closed.Transitions)
	}
	var reopened ExperienceFeedbackListItem
	transition(testUserID, "rollback", "awaiting_verification").Want(http.StatusOK).JSON(&reopened)
	if reopened.Status != "awaiting_verification" {
		t.Fatalf("status = %q, want awaiting_verification after rollback", reopened.Status)
	}

	// A rollback may not jump forward or target an unknown status.
	transition(testUserID, "rollback", "closed").Want(http.StatusConflict)
	transition(testUserID, "rollback", "bogus").Want(http.StatusConflict)

	// Declined can also be undone back to pending.
	transition(testUserID, "set_status", "pending").Want(http.StatusOK)
	transition(testUserID, "set_status", "declined").Want(http.StatusOK)
	var declinedReopened ExperienceFeedbackListItem
	transition(testUserID, "set_status", "pending").Want(http.StatusOK).JSON(&declinedReopened)
	if declinedReopened.Status != "pending" {
		t.Fatalf("status = %q, want pending after declined rollback", declinedReopened.Status)
	}
}

func TestExperienceFeedbackAnyStatusRollsBackToPending(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Any status rolls back to pending")
	memberID := seedExperienceFeedbackMember(t, "member")

	transition := func(actorID, action, to string) *testutil.Response {
		body := map[string]any{"action": action}
		if to != "" {
			body["to_status"] = to
		}
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", body), actorID),
			"id", testWorkspaceID, "ref", created.DisplayID,
		)
		return testutil.Call(t, testHandler.TransitionExperienceFeedback, req)
	}

	// Walk forward as a plain member to every non-initial state, and from
	// each one roll back to 待处理 (the initial state).
	steps := []string{"accepted", "in_progress", "awaiting_verification", "closed"}
	for i, to := range steps {
		transition(memberID, "set_status", to).Want(http.StatusOK)
		var rolledBack ExperienceFeedbackListItem
		transition(memberID, "set_status", "pending").Want(http.StatusOK).JSON(&rolledBack)
		if rolledBack.Status != "pending" {
			t.Fatalf("rollback from %s: status = %q, want pending", to, rolledBack.Status)
		}
		// Re-walk to the next step.
		for _, replay := range steps[:i+1] {
			transition(memberID, "set_status", replay).Want(http.StatusOK)
		}
	}
	// Declined also rolls back to pending.
	transition(memberID, "set_status", "pending").Want(http.StatusOK)
	transition(memberID, "set_status", "declined").Want(http.StatusOK)
	var declinedReopened ExperienceFeedbackListItem
	transition(memberID, "set_status", "pending").Want(http.StatusOK).JSON(&declinedReopened)
	if declinedReopened.Status != "pending" {
		t.Fatalf("rollback from declined: status = %q, want pending", declinedReopened.Status)
	}
}

func TestExperienceFeedbackPendingAndClosedViews(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "View filters by role")
	memberID := seedExperienceFeedbackMember(t, "member")
	otherMemberID := seedExperienceFeedbackMember(t, "member")

	listDisplayIDs := func(actorID, query string) map[string]bool {
		req := withURLParams(
			asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?page_size=50&"+query, nil), actorID),
			"id", testWorkspaceID,
		)
		var resp struct {
			Items []ExperienceFeedbackListItem `json:"items"`
		}
		testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&resp)
		got := make(map[string]bool, len(resp.Items))
		for _, item := range resp.Items {
			got[item.DisplayID] = true
		}
		return got
	}

	// Assign the pending feedback to a plain member.
	assignReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
			"action":       "set_handler",
			"handler_type": "member",
			"handler_id":   memberID,
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.TransitionExperienceFeedback, assignReq).Want(http.StatusOK)

	// 待我处理: feedback whose current handler (当前处理人) is the viewer,
	// for admins and plain members alike.
	if listDisplayIDs(testUserID, "view=pending")[created.DisplayID] {
		t.Fatalf("admin 待我处理 should not include feedback assigned to another member %s", created.DisplayID)
	}
	if !listDisplayIDs(memberID, "view=pending")[created.DisplayID] {
		t.Fatalf("handler 待我处理 should include assigned feedback %s", created.DisplayID)
	}
	if listDisplayIDs(otherMemberID, "view=pending")[created.DisplayID] {
		t.Fatalf("unrelated member 待我处理 should not include %s", created.DisplayID)
	}

	// 待受理 (pending_admin): every feedback still awaiting acceptance,
	// whoever handles it — so the item assigned to the member still counts.
	// Admins only; a plain member asking for the view is refused rather than
	// silently handed the whole list.
	if !listDisplayIDs(testUserID, "view=pending_admin")[created.DisplayID] {
		t.Fatalf("admin 待受理 should include pending feedback regardless of handler %s", created.DisplayID)
	}
	forbiddenReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?view=pending_admin", nil), memberID),
		"id", testWorkspaceID,
	)
	testutil.Call(t, testHandler.ListExperienceFeedback, forbiddenReq).Want(http.StatusForbidden)

	// Assign it to the admin: now it is the admin's 待我处理 and no longer the
	// member's.
	assignAdminReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
			"action":       "set_handler",
			"handler_type": "member",
			"handler_id":   testUserID,
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.TransitionExperienceFeedback, assignAdminReq).Want(http.StatusOK)
	if !listDisplayIDs(testUserID, "view=pending")[created.DisplayID] {
		t.Fatalf("admin 待我处理 should include feedback assigned to the admin %s", created.DisplayID)
	}
	if listDisplayIDs(memberID, "view=pending")[created.DisplayID] {
		t.Fatalf("member 待我处理 should not include feedback reassigned to the admin %s", created.DisplayID)
	}

	// Reassign to the member; acceptance does not change whose assignment it is.
	reassignReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
			"action":       "set_handler",
			"handler_type": "member",
			"handler_id":   memberID,
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.TransitionExperienceFeedback, reassignReq).Want(http.StatusOK)

	acceptReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
			"action": "accept",
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.TransitionExperienceFeedback, acceptReq).Want(http.StatusOK)

	if listDisplayIDs(testUserID, "view=pending")[created.DisplayID] {
		t.Fatalf("admin 待我处理 should not include accepted feedback %s", created.DisplayID)
	}
	if !listDisplayIDs(memberID, "view=pending")[created.DisplayID] {
		t.Fatalf("handler 待我处理 should still include accepted feedback %s", created.DisplayID)
	}

	// Finished bucket: closed and declined feedback only.
	if listDisplayIDs(testUserID, "view=closed")[created.DisplayID] {
		t.Fatalf("finished bucket should not include accepted feedback %s", created.DisplayID)
	}
	for _, to := range []string{"in_progress", "awaiting_verification", "closed"} {
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
				"action":    "set_status",
				"to_status": to,
			}), testUserID),
			"id", testWorkspaceID, "ref", created.DisplayID,
		)
		testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(http.StatusOK)
	}
	if !listDisplayIDs(testUserID, "view=closed")[created.DisplayID] {
		t.Fatalf("finished bucket should include closed feedback %s", created.DisplayID)
	}
}

func seedExperienceFeedbackIssue(t *testing.T) string {
	t.Helper()
	var id string
	if err := testPool.QueryRow(context.Background(), `
		INSERT INTO issue (workspace_id, title, status, priority, creator_type, creator_id, number)
		VALUES ($1, 'feedback link fixture', 'todo', 'medium', 'member', $2,
		        (SELECT COALESCE(MAX(number), 0) + 1 FROM issue WHERE workspace_id = $1))
		RETURNING id::text
	`, testWorkspaceID, testUserID).Scan(&id); err != nil {
		t.Fatalf("seed issue: %v", err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM issue WHERE id = $1`, id)
	})
	return id
}

func TestExperienceFeedbackLinkIssueInAnyStatus(t *testing.T) {
	withExperienceFeedbackV1(t)
	created := createExperienceFeedbackForTest(t, "Linkable in any status")
	issueA := seedExperienceFeedbackIssue(t)
	issueB := seedExperienceFeedbackIssue(t)
	memberID := seedExperienceFeedbackMember(t, "member")

	transition := func(body map[string]any) *http.Request {
		return withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/transitions", body), memberID),
			"id", testWorkspaceID, "ref", created.DisplayID,
		)
	}
	link := func(issueID string) *http.Request {
		return transition(map[string]any{"action": "link_issue", "issue_id": issueID})
	}
	walk := func(status string) {
		t.Helper()
		// Roll back to pending first, then take the forward edges.
		testutil.Call(t, testHandler.TransitionExperienceFeedback, transition(map[string]any{
			"action": "set_status", "to_status": "pending",
		})).Want(http.StatusOK)
		if status == "pending" {
			return
		}
		for _, to := range []string{"accepted", "in_progress", "awaiting_verification", "closed"} {
			testutil.Call(t, testHandler.TransitionExperienceFeedback, transition(map[string]any{
				"action": "set_status", "to_status": to,
			})).Want(http.StatusOK)
			if to == status {
				return
			}
		}
	}

	// Pending feedback can be linked directly by a plain member.
	var linked ExperienceFeedbackListItem
	testutil.Call(t, testHandler.TransitionExperienceFeedback, link(issueA)).Want(http.StatusOK).JSON(&linked)
	if linked.LinkedIssue == nil || linked.LinkedIssue.ID != issueA {
		t.Fatalf("linked = %+v, want issue %s", linked.LinkedIssue, issueA)
	}
	if linked.Status != "pending" {
		t.Fatalf("status = %q, want pending to stay unchanged", linked.Status)
	}

	// Re-linking replaces the bound task in any state, terminal ones included.
	for _, state := range []string{"declined", "closed"} {
		if state == "declined" {
			testutil.Call(t, testHandler.TransitionExperienceFeedback, transition(map[string]any{
				"action": "set_status", "to_status": "declined",
			})).Want(http.StatusOK)
		} else {
			walk("closed")
		}
		var relinked ExperienceFeedbackListItem
		testutil.Call(t, testHandler.TransitionExperienceFeedback, link(issueB)).Want(http.StatusOK).JSON(&relinked)
		if relinked.LinkedIssue == nil || relinked.LinkedIssue.ID != issueB {
			t.Fatalf("%s: linked = %+v, want issue %s", state, relinked.LinkedIssue, issueB)
		}
		if relinked.Status != state {
			t.Fatalf("status = %q, want %q", relinked.Status, state)
		}
	}

	// The readable identifier and UUID both resolve within the route workspace.
	var byKey ExperienceFeedbackListItem
	testutil.Call(t, testHandler.TransitionExperienceFeedback, link(strings.ToLower(linked.LinkedIssue.Identifier))).Want(http.StatusOK).JSON(&byKey)
	if byKey.LinkedIssue == nil || byKey.LinkedIssue.ID != issueA || byKey.Status != "closed" {
		t.Fatalf("link by identifier: %+v", byKey)
	}
	testutil.Call(t, testHandler.TransitionExperienceFeedback, link("UNKNOWN-99999999")).Want(http.StatusNotFound)

	// An empty issue_id clears the link.
	var cleared ExperienceFeedbackListItem
	testutil.Call(t, testHandler.TransitionExperienceFeedback, link("")).Want(http.StatusOK).JSON(&cleared)
	if cleared.LinkedIssue != nil {
		t.Fatalf("linked = %+v, want nil after clearing", cleared.LinkedIssue)
	}
}

func TestExperienceFeedbackSimilar(t *testing.T) {
	created := createExperienceFeedbackForTest(t, "Device login failed")
	for _, title := range []string{"Device login failed again", "Device login failure", "Login failed on device", "network"} {
		createExperienceFeedbackForTest(t, title)
	}
	search := func(term string) []feedbackMatch {
		req := withURLParams(asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?similar_scene=boards.task&similar_title="+term, nil), testUserID), "id", testWorkspaceID)
		var result struct{ Matches []feedbackMatch }
		testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&result)
		return result.Matches
	}
	if m := search("device+LOGIN-failed"); len(m) != 3 || m[0].DisplayID != created.DisplayID {
		t.Fatalf("matches: %+v", m)
	}
	if m := search("..."); len(m) != 0 {
		t.Fatalf("unexpected match: %+v", m)
	}
}

func TestExperienceFeedbackMultipleLinks(t *testing.T) {
	created := createExperienceFeedbackForTest(t, "Parallel tasks")
	a, b, c := seedExperienceFeedbackIssue(t), seedExperienceFeedbackIssue(t), seedExperienceFeedbackIssue(t)
	path := "/api/workspaces/" + testWorkspaceID + "/experience-feedback/" + created.DisplayID
	link := func(action, id string) ExperienceFeedbackListItem {
		req := withURLParams(asUser(newRequest(http.MethodPost, path+"/transitions", map[string]any{"action": action, "issue_id": id}), testUserID), "id", testWorkspaceID, "ref", created.DisplayID)
		var item ExperienceFeedbackListItem
		testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(http.StatusOK).JSON(&item)
		return item
	}
	link("link_issue", a)
	link("add_issue", b)
	if v := link("add_issue", b); len(v.LinkedIssues) != 2 || v.LinkedIssue.ID != a {
		t.Fatalf("dup: %+v", v.LinkedIssues)
	}
	if v := link("link_issue", c); len(v.LinkedIssues) != 2 || v.LinkedIssue.ID != c || v.LinkedIssues[1].ID != b {
		t.Fatalf("replace: %+v", v.LinkedIssues)
	}
	if _, err := testPool.Exec(t.Context(), "UPDATE issue SET status='in_progress' WHERE id=$1 OR id=$2", b, c); err != nil {
		t.Fatal(err)
	}
	assigneeID := seedExperienceFeedbackMember(t, "member")
	squadLeaderID := createHandlerTestAgent(t, "linked-task-squad-leader", nil)
	var squadID string
	if err := testPool.QueryRow(t.Context(), `
		INSERT INTO squad (workspace_id, name, description, leader_id, creator_id)
		VALUES ($1, 'linked-task-squad', '', $2, $3)
		RETURNING id::text
	`, testWorkspaceID, squadLeaderID, testUserID).Scan(&squadID); err != nil {
		t.Fatalf("seed squad: %v", err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM squad WHERE id = $1`, squadID)
	})
	if _, err := testPool.Exec(t.Context(),
		"UPDATE issue SET assignee_type='member', assignee_id=$1 WHERE id=$2", assigneeID, b); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(t.Context(),
		"UPDATE issue SET assignee_type='squad', assignee_id=$1 WHERE id=$2", squadID, c); err != nil {
		t.Fatal(err)
	}
	detail := func(user string) ExperienceFeedbackListItem {
		req := withURLParams(asUser(newRequest(http.MethodGet, path, nil), user), "id", testWorkspaceID, "ref", created.DisplayID)
		var item ExperienceFeedbackListItem
		testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusOK).JSON(&item)
		return item
	}
	if v := detail(testUserID); len(v.LinkedIssues) != 2 || v.LinkedIssue.Status != "in_progress" || v.LinkedIssues[1].StatusCategory != "in_progress" {
		t.Fatalf("status: %+v", v.LinkedIssues)
	}
	if v := detail(testUserID); v.LinkedIssues[0].AssigneeType != "squad" || v.LinkedIssues[0].AssigneeName != "linked-task-squad" ||
		v.LinkedIssues[1].AssigneeType != "member" || v.LinkedIssues[1].AssigneeID != assigneeID || v.LinkedIssues[1].AssigneeName != "VTX122 member" {
		t.Fatalf("assignee: %+v", v.LinkedIssues)
	}
	var project struct{ ID string }
	createPrivateProjectAs(t, testUserID, "private-"+created.ID).Want(http.StatusCreated).JSON(&project)
	if _, err := testPool.Exec(t.Context(), "UPDATE issue SET project_id=$1 WHERE id=$2", project.ID, c); err != nil {
		t.Fatal(err)
	}
	if v := detail(seedExperienceFeedbackMember(t, "member")); v.LinkedIssue != nil || len(v.LinkedIssues) != 1 || v.LinkedIssues[0].ID != b {
		t.Fatalf("privacy: %+v", v.LinkedIssues)
	}
	if v := link("remove_issue", c); len(v.LinkedIssues) != 1 || v.LinkedIssue.ID != b {
		t.Fatalf("promotion: %+v", v.LinkedIssues)
	}
	if v := link("link_issue", ""); len(v.LinkedIssues) != 0 || v.LinkedIssue != nil {
		t.Fatal("not cleared")
	}
}

func TestExperienceFeedbackListMultiValueFilters(t *testing.T) {
	withExperienceFeedbackV1(t)
	memberA := seedExperienceFeedbackMember(t, "member")
	memberB := seedExperienceFeedbackMember(t, "member")

	createAs := func(actorID, typeKey, title string) ExperienceFeedbackListItem {
		t.Helper()
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
				"type_key":  typeKey,
				"title":     title,
				"body":      "body",
				"scene_key": "boards.task",
			}), actorID),
			"id", testWorkspaceID,
		)
		var created ExperienceFeedbackListItem
		testutil.Call(t, testHandler.CreateExperienceFeedbackItem, req).Want(http.StatusCreated).JSON(&created)
		return created
	}
	fbA := createAs(memberA, "problem", "multi filter A")
	fbB := createAs(memberB, "optimization", "multi filter B")
	fbC := createAs(testUserID, "requirement", "multi filter C")

	assignReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+fbA.DisplayID+"/transitions", map[string]any{
			"action":       "set_handler",
			"handler_type": "member",
			"handler_id":   memberA,
		}), testUserID),
		"id", testWorkspaceID, "ref", fbA.DisplayID,
	)
	testutil.Call(t, testHandler.TransitionExperienceFeedback, assignReq).Want(http.StatusOK)

	listIDs := func(query string) map[string]bool {
		t.Helper()
		req := withURLParams(
			asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?page_size=50&"+query, nil), testUserID),
			"id", testWorkspaceID,
		)
		var resp struct {
			Items []ExperienceFeedbackListItem `json:"items"`
		}
		testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&resp)
		got := map[string]bool{}
		for _, item := range resp.Items {
			got[item.DisplayID] = true
		}
		return got
	}

	one := listIDs("submitter_ids=" + memberA)
	if !one[fbA.DisplayID] || one[fbB.DisplayID] || one[fbC.DisplayID] {
		t.Fatalf("submitter_ids=%s = %v, want only %s", memberA, one, fbA.DisplayID)
	}
	two := listIDs("submitter_ids=" + memberA + "," + memberB)
	if !two[fbA.DisplayID] || !two[fbB.DisplayID] || two[fbC.DisplayID] {
		t.Fatalf("submitter_ids multi = %v, want A and B", two)
	}
	unassigned := listIDs("assignee_ids=unassigned")
	if unassigned[fbA.DisplayID] || !unassigned[fbB.DisplayID] || !unassigned[fbC.DisplayID] {
		t.Fatalf("assignee_ids=unassigned = %v, want B and C", unassigned)
	}
	assigned := listIDs("assignee_ids=" + memberA)
	if !assigned[fbA.DisplayID] || assigned[fbB.DisplayID] {
		t.Fatalf("assignee_ids=%s = %v, want only A", memberA, assigned)
	}
	me := listIDs("submitter_ids=me")
	if !me[fbC.DisplayID] || me[fbA.DisplayID] {
		t.Fatalf("submitter_ids=me = %v, want only viewer's C", me)
	}
	types := listIDs("type_keys=problem,requirement")
	if !types[fbA.DisplayID] || types[fbB.DisplayID] || !types[fbC.DisplayID] {
		t.Fatalf("type_keys multi = %v, want A and C", types)
	}
	if future := listIDs("created_from=2099-01-01"); len(future) != 0 {
		t.Fatalf("created_from future = %v, want empty", future)
	}
	if past := listIDs("created_to=2099-01-01"); !past[fbA.DisplayID] || !past[fbB.DisplayID] {
		t.Fatalf("created_to past = %v, want all", past)
	}

	// The feedback handler is always a person: an agent can never be assigned.
	agentID := createHandlerTestAgent(t, "feedback-filter-agent", nil)
	assignAgent := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+fbB.DisplayID+"/transitions", map[string]any{
			"action":       "set_handler",
			"handler_type": "agent",
			"handler_id":   agentID,
		}), testUserID),
		"id", testWorkspaceID, "ref", fbB.DisplayID,
	)
	testutil.Call(t, testHandler.TransitionExperienceFeedback, assignAgent).Want(http.StatusBadRequest)
	for _, sort := range []string{"created_at", "workflow"} {
		if got := listIDs("assignee_ids=" + memberA + "&sort=" + sort + "&submitter_ids=" + memberA); !got[fbA.DisplayID] || got[fbB.DisplayID] || got[fbC.DisplayID] {
			t.Fatalf("member and submitter filter (%s) = %v, want A", sort, got)
		}
		if got := listIDs("assignee_ids=" + memberA + "&sort=" + sort + "&submitter_ids=" + memberB); got[fbA.DisplayID] || got[fbB.DisplayID] {
			t.Fatalf("mismatched member and submitter (%s) = %v, want neither A nor B", sort, got)
		}
	}
}

// Field limits match the table's CHECK constraints in characters: an
// over-long field is a 400, never a failed insert reported as a 500.
func TestExperienceFeedbackFieldLimits(t *testing.T) {
	withExperienceFeedbackV1(t)
	create := func(title, body, scene string) *testutil.Response {
		return testutil.Call(t, testHandler.CreateExperienceFeedbackItem, withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
				"type_key": "problem", "title": title, "body": body, "scene_key": scene,
			}), testUserID),
			"id", testWorkspaceID,
		))
	}
	create(strings.Repeat("t", 501), "", "feedback.hub").Want(http.StatusBadRequest)
	create("Too long scene", "", strings.Repeat("s", 129)).Want(http.StatusBadRequest)
	create("Too long body", strings.Repeat("b", 50001), "feedback.hub").Want(http.StatusBadRequest)

	// CJK text counts characters, not bytes.
	var created ExperienceFeedbackListItem
	create(strings.Repeat("标", 500), "", "feedback.hub").Want(http.StatusCreated).JSON(&created)
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, withURLParams(
		asUser(newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, map[string]any{
			"title": "CJK body", "body": strings.Repeat("体", 30000), "scene_key": "feedback.hub",
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)).Want(http.StatusOK)

	comment := func(content string) *testutil.Response {
		return testutil.Call(t, testHandler.CreateExperienceFeedbackComment, withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID+"/comments", map[string]any{
				"content": content,
			}), testUserID),
			"id", testWorkspaceID, "ref", created.DisplayID,
		))
	}
	comment(strings.Repeat("c", 20001)).Want(http.StatusBadRequest)
	comment(strings.Repeat("评", 20000)).Want(http.StatusCreated)
}

func TestExperienceFeedbackListFiltersIntersectViewAndStatuses(t *testing.T) {
	cases := []struct {
		query string
		want  []string
	}{
		{"view=pending_admin", []string{"pending"}},
		{"view=pending_admin&statuses=closed", []string{experienceFeedbackNoStatus}},
		{"view=pending_admin&statuses=pending,closed", []string{"pending"}},
		{"bucket=accepted&statuses=declined", []string{experienceFeedbackNoStatus}},
		{"bucket=accepted&statuses=in_progress,declined", []string{"in_progress"}},
		{"bucket=closed", []string{"closed", "declined"}},
		{"view=closed", []string{"closed", "declined"}},
		{"view=closed&statuses=declined", []string{"declined"}},
		{"view=needs_verify&statuses=accepted", []string{experienceFeedbackNoStatus}},
		{"view=open&statuses=awaiting_verification", []string{"awaiting_verification"}},
		{"statuses=closed,declined", []string{"closed", "declined"}},
		{"view=mine_submitted&statuses=closed", []string{"closed"}},
		{"", []string{}},
	}
	for _, tc := range cases {
		t.Run(tc.query, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/x?"+tc.query, nil)
			f, ok := experienceFeedbackListFilters(r, testUserID, true, true)
			if !ok {
				t.Fatalf("filters refused %q", tc.query)
			}
			if !slices.Equal(f.StatusIn, tc.want) {
				t.Fatalf("StatusIn = %v, want %v", f.StatusIn, tc.want)
			}
		})
	}
}

// The linked-task status filter lives on the 关联任务号 column header: it
// matches the status of the primary or additional linked task and never
// narrows — or is narrowed by — the feedback's own attribute filters.
func TestExperienceFeedbackLinkedIssueStatusFilter(t *testing.T) {
	withExperienceFeedbackV1(t)
	doneIssue := seedExperienceFeedbackIssue(t)
	openIssue := seedExperienceFeedbackIssue(t)
	if _, err := testPool.Exec(t.Context(), "UPDATE issue SET status='done' WHERE id=$1", doneIssue); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(t.Context(), "UPDATE issue SET status='in_progress' WHERE id=$1", openIssue); err != nil {
		t.Fatal(err)
	}

	linkedDone := createExperienceFeedbackForTest(t, "linked to a done task")
	linkedOpen := createExperienceFeedbackForTest(t, "linked to an open task")
	unlinked := createExperienceFeedbackForTest(t, "not linked at all")

	link := func(item ExperienceFeedbackListItem, issueID string) {
		t.Helper()
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+item.DisplayID+"/transitions", map[string]any{
				"action":   "link_issue",
				"issue_id": issueID,
			}), testUserID),
			"id", testWorkspaceID, "ref", item.DisplayID,
		)
		testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(http.StatusOK)
	}
	link(linkedDone, doneIssue)
	link(linkedOpen, openIssue)

	listIDs := func(query string) map[string]bool {
		t.Helper()
		req := withURLParams(
			asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?page_size=50&"+query, nil), testUserID),
			"id", testWorkspaceID,
		)
		var resp struct {
			Items []ExperienceFeedbackListItem `json:"items"`
		}
		testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&resp)
		got := map[string]bool{}
		for _, item := range resp.Items {
			got[item.DisplayID] = true
		}
		return got
	}

	onlyDone := listIDs("linked_issue_statuses=done")
	if !onlyDone[linkedDone.DisplayID] || onlyDone[linkedOpen.DisplayID] || onlyDone[unlinked.DisplayID] {
		t.Fatalf("linked_issue_statuses=done = %v, want only %s", onlyDone, linkedDone.DisplayID)
	}
	both := listIDs("linked_issue_statuses=done,in_progress")
	if !both[linkedDone.DisplayID] || !both[linkedOpen.DisplayID] || both[unlinked.DisplayID] {
		t.Fatalf("linked_issue_statuses=done,in_progress = %v, want the two linked rows", both)
	}

	// Filtering other attributes never hides a row because its linked task is
	// completed: the feedback status, submitter, type and keyword filters
	// keep their own meaning.
	for _, query := range []string{
		"type_key=problem",
		"submitter_ids=" + testUserID,
		"statuses=pending",
	} {
		got := listIDs(query)
		if !got[linkedDone.DisplayID] || !got[linkedOpen.DisplayID] || !got[unlinked.DisplayID] {
			t.Fatalf("%s = %v, want every feedback row incl. the done-task link", query, got)
		}
	}
	if keyword := listIDs("q=done%20task"); !keyword[linkedDone.DisplayID] || keyword[linkedOpen.DisplayID] || keyword[unlinked.DisplayID] {
		t.Fatalf("q=done task = %v, want only %s", keyword, linkedDone.DisplayID)
	}

	// The linked-task status filter is independent from the feedback status.
	if mixed := listIDs("statuses=pending&linked_issue_statuses=in_progress"); mixed[linkedDone.DisplayID] || !mixed[linkedOpen.DisplayID] {
		t.Fatalf("statuses+linked_issue_statuses = %v, want only %s", mixed, linkedOpen.DisplayID)
	}
}

// listFeedbackByLinkedIssue lists with linked_issue_id in both sort paths and
// checks the count agrees with the rows each one returns.
func listFeedbackByLinkedIssue(t *testing.T, wsID, actorID, issueID string) map[string]bool {
	t.Helper()
	var got map[string]bool
	for _, sort := range []string{"created_at", "workflow"} {
		req := withURLParams(
			asUser(newRequest(http.MethodGet, "/api/workspaces/"+wsID+"/experience-feedback?page_size=50&sort="+sort+"&linked_issue_id="+issueID, nil), actorID),
			"id", wsID,
		)
		var resp struct {
			Items []ExperienceFeedbackListItem `json:"items"`
			Total int64                        `json:"total"`
		}
		testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&resp)
		if resp.Items == nil || resp.Total != int64(len(resp.Items)) {
			t.Fatalf("linked_issue_id=%s (%s): total %d, items %+v", issueID, sort, resp.Total, resp.Items)
		}
		ids := map[string]bool{}
		for _, item := range resp.Items {
			ids[item.ID] = true
		}
		if got != nil && !maps.Equal(got, ids) {
			t.Fatalf("linked_issue_id=%s: sorts disagree, %v vs %v", issueID, got, ids)
		}
		got = ids
	}
	return got
}

func TestExperienceFeedbackLinkedIssueIDFilter(t *testing.T) {
	withExperienceFeedbackV1(t)
	target, other, unlinkedIssue := seedExperienceFeedbackIssue(t), seedExperienceFeedbackIssue(t), seedExperienceFeedbackIssue(t)
	primary := createExperienceFeedbackForTest(t, "primary link to the target")
	additional := createExperienceFeedbackForTest(t, "additional link to the target")
	unrelated := createExperienceFeedbackForTest(t, "linked elsewhere")
	transition := func(item ExperienceFeedbackListItem, action, issueID string) {
		t.Helper()
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+item.DisplayID+"/transitions", map[string]any{
				"action": action, "issue_id": issueID,
			}), testUserID),
			"id", testWorkspaceID, "ref", item.DisplayID,
		)
		testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(http.StatusOK)
	}
	transition(primary, "link_issue", target)
	transition(additional, "link_issue", other)
	transition(additional, "add_issue", target)
	transition(unrelated, "link_issue", other)

	if got := listFeedbackByLinkedIssue(t, testWorkspaceID, testUserID, target); len(got) != 2 || !got[primary.ID] || !got[additional.ID] {
		t.Fatalf("linked_issue_id=target = %v, want the primary and the additional link", got)
	}
	if got := listFeedbackByLinkedIssue(t, testWorkspaceID, testUserID, unlinkedIssue); len(got) != 0 {
		t.Fatalf("linked_issue_id=unlinked = %v, want none", got)
	}
	bad := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?linked_issue_id=not-a-uuid", nil), testUserID),
		"id", testWorkspaceID,
	)
	testutil.Call(t, testHandler.ListExperienceFeedback, bad).Want(http.StatusBadRequest)
	if got := listFeedbackFrom(t, testWorkspaceID, testUserID, "linked_issue_id="); !hasFeedback(got, unrelated.ID) || !hasFeedback(got, primary.ID) {
		t.Fatalf("empty linked_issue_id = %+v, want the filter ignored", got)
	}

	// Without a hub every member sees the feedback; one who cannot see the
	// target's private project must not learn what links to it.
	var project struct{ ID string }
	createPrivateProjectAs(t, testUserID, "private-linked-filter-"+primary.ID).Want(http.StatusCreated).JSON(&project)
	if _, err := testPool.Exec(t.Context(), "UPDATE issue SET project_id=$1 WHERE id=$2", project.ID, target); err != nil {
		t.Fatal(err)
	}
	if got := listFeedbackByLinkedIssue(t, testWorkspaceID, testUserID, target); len(got) != 2 {
		t.Fatalf("project member: linked_issue_id=target = %v, want both links", got)
	}
	outsider := seedExperienceFeedbackMember(t, "member")
	if got := listFeedbackByLinkedIssue(t, testWorkspaceID, outsider, target); len(got) != 0 {
		t.Fatalf("non-project member: linked_issue_id=private target = %v, want none", got)
	}
}
