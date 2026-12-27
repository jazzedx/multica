package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// setupExperienceFeedbackHub creates a hub workspace, points the handler's hub
// slug at it, and removes it again when the test ends. It returns the hub id.
func setupExperienceFeedbackHub(t *testing.T) string {
	t.Helper()
	ctx := context.Background()
	slug := fmt.Sprintf("vtx171-hub-%d", time.Now().UnixNano())
	var hubID string
	if err := testPool.QueryRow(ctx,
		`INSERT INTO workspace (name, slug, issue_prefix) VALUES ($1, $2, 'HUB') RETURNING id`,
		"VTX171 Hub", slug,
	).Scan(&hubID); err != nil {
		t.Fatalf("seed hub workspace: %v", err)
	}
	prev := testHandler.cfg.ExperienceFeedbackHubSlug
	testHandler.cfg.ExperienceFeedbackHubSlug = slug
	t.Cleanup(func() {
		testHandler.cfg.ExperienceFeedbackHubSlug = prev
		bg := context.Background()
		_, _ = testPool.Exec(bg, `DELETE FROM experience_feedback_event WHERE feedback_id IN (SELECT id FROM experience_feedback WHERE workspace_id = $1)`, hubID)
		_, _ = testPool.Exec(bg, `DELETE FROM experience_feedback_comment WHERE feedback_id IN (SELECT id FROM experience_feedback WHERE workspace_id = $1)`, hubID)
		_, _ = testPool.Exec(bg, `DELETE FROM experience_feedback_idempotency WHERE feedback_id IN (SELECT id FROM experience_feedback WHERE workspace_id = $1)`, hubID)
		_, _ = testPool.Exec(bg, `DELETE FROM experience_feedback WHERE workspace_id = $1`, hubID)
		_, _ = testPool.Exec(bg, `DELETE FROM experience_feedback_counter WHERE workspace_id = $1`, hubID)
		_, _ = testPool.Exec(bg, `DELETE FROM workspace WHERE id = $1`, hubID)
	})
	return hubID
}

// seedMemberInWorkspace adds a fresh user as a member of the given workspace.
func seedMemberInWorkspace(t *testing.T, workspaceID, role string) string {
	t.Helper()
	ctx := context.Background()
	email := fmt.Sprintf("vtx171-%s-%d@multica.ai", role, time.Now().UnixNano())
	var userID string
	if err := testPool.QueryRow(ctx,
		`INSERT INTO "user" (name, email) VALUES ($1, $2) RETURNING id`,
		"VTX171 "+role, email,
	).Scan(&userID); err != nil {
		t.Fatalf("seed member user: %v", err)
	}
	if _, err := testPool.Exec(ctx,
		`INSERT INTO member (workspace_id, user_id, role) VALUES ($1, $2, $3)`,
		workspaceID, userID, role,
	); err != nil {
		t.Fatalf("seed member row: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = testPool.Exec(bg, `DELETE FROM member WHERE workspace_id = $1 AND user_id = $2`, workspaceID, userID)
		_, _ = testPool.Exec(bg, `DELETE FROM "user" WHERE id = $1`, userID)
	})
	return userID
}

func createHubFeedbackFrom(t *testing.T, wsID, actorID, title string) ExperienceFeedbackListItem {
	t.Helper()
	withExperienceFeedbackV1(t)
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+wsID+"/experience-feedback", map[string]any{
			"type_key":  "problem",
			"title":     title,
			"body":      "body",
			"scene_key": "feedback.hub",
		}), actorID),
		"id", wsID,
	)
	var created ExperienceFeedbackListItem
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, req).Want(http.StatusCreated).JSON(&created)
	return created
}

func listFeedbackFrom(t *testing.T, wsID, actorID, query string) []ExperienceFeedbackListItem {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+wsID+"/experience-feedback?page_size=50&"+query, nil), actorID),
		"id", wsID,
	)
	var resp struct {
		Items []ExperienceFeedbackListItem `json:"items"`
		Total int64                        `json:"total"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusOK).JSON(&resp)
	return resp.Items
}

func hasFeedback(rows []ExperienceFeedbackListItem, id string) bool {
	for _, row := range rows {
		if row.ID == id {
			return true
		}
	}
	return false
}

func TestExperienceFeedbackHubCreateRedirectsToHub(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Cross-workspace feedback")

	if created.SourceWorkspace == nil || created.SourceWorkspace.ID != testWorkspaceID {
		t.Fatalf("source_workspace = %+v, want the submitting workspace %s", created.SourceWorkspace, testWorkspaceID)
	}
	if created.SourceWorkspace.Slug != handlerTestWorkspaceSlug {
		t.Fatalf("source_workspace.slug = %q, want %q", created.SourceWorkspace.Slug, handlerTestWorkspaceSlug)
	}

	var storedWS, storedSource string
	if err := testPool.QueryRow(context.Background(),
		`SELECT workspace_id, source_workspace_id FROM experience_feedback WHERE id = $1`, created.ID,
	).Scan(&storedWS, &storedSource); err != nil {
		t.Fatalf("load stored feedback: %v", err)
	}
	if storedWS != hubID {
		t.Fatalf("workspace_id = %s, want hub %s", storedWS, hubID)
	}
	if storedSource != testWorkspaceID {
		t.Fatalf("source_workspace_id = %s, want %s", storedSource, testWorkspaceID)
	}
	if created.Permissions.CanAccept || created.Permissions.CanAssign || created.Permissions.CanHandover {
		t.Fatalf("permissions = %+v, want no management actions outside the hub", created.Permissions)
	}
}

func TestExperienceFeedbackHubVisibilityAndSourceFilter(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	sourceMember := seedMemberInWorkspace(t, testWorkspaceID, "member")

	fromSource := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Submitted outside the hub")
	fromHub := createHubFeedbackFrom(t, hubID, hubMember, "Submitted inside the hub")

	// Hub members see everything in the hub by default.
	all := listFeedbackFrom(t, hubID, hubMember, "")
	if !hasFeedback(all, fromSource.ID) || !hasFeedback(all, fromHub.ID) {
		t.Fatalf("hub member default list = %+v, want both items", all)
	}

	// The source filter narrows the list to one workspace.
	filtered := listFeedbackFrom(t, hubID, hubMember, "source_workspace_id="+testWorkspaceID)
	if !hasFeedback(filtered, fromSource.ID) || hasFeedback(filtered, fromHub.ID) {
		t.Fatalf("source filter = %+v, want only the source workspace item", filtered)
	}

	// A member of the source workspace sees what their workspace submitted.
	mine := listFeedbackFrom(t, testWorkspaceID, sourceMember, "")
	if !hasFeedback(mine, fromSource.ID) {
		t.Fatalf("source workspace member list = %+v, want the workspace's feedback", mine)
	}
	if hasFeedback(mine, fromHub.ID) {
		t.Fatalf("source workspace member list = %+v, must not include hub-only feedback", mine)
	}

	// A member of an unrelated workspace sees nothing.
	otherWS := createUnrelatedWorkspaceForTest(t)
	otherMember := seedMemberInWorkspace(t, otherWS, "member")
	if got := listFeedbackFrom(t, otherWS, otherMember, ""); len(got) != 0 {
		t.Fatalf("unrelated workspace list = %+v, want empty", got)
	}
	detailReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+otherWS+"/experience-feedback/"+fromSource.DisplayID, nil), otherMember),
		"id", otherWS, "ref", fromSource.DisplayID,
	)
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, detailReq).Want(http.StatusNotFound)

	// The source filter is ignored for non-hub members instead of refusing.
	ignored := listFeedbackFrom(t, testWorkspaceID, sourceMember, "source_workspace_id="+hubID)
	if !hasFeedback(ignored, fromSource.ID) {
		t.Fatalf("non-hub source filter = %+v, want the filter ignored", ignored)
	}
}

func TestExperienceFeedbackHubListLabelsEverySourceWorkspace(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	otherWS := createUnrelatedWorkspaceForTest(t)
	otherMember := seedMemberInWorkspace(t, otherWS, "member")

	fromTest := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "From the test workspace")
	fromOther := createHubFeedbackFrom(t, otherWS, otherMember, "From the other workspace")

	want := map[string]string{fromTest.ID: testWorkspaceID, fromOther.ID: otherWS}
	for _, item := range listFeedbackFrom(t, hubID, hubMember, "") {
		wsID, ok := want[item.ID]
		if !ok {
			continue
		}
		if item.SourceWorkspace == nil || item.SourceWorkspace.ID != wsID || item.SourceWorkspace.Slug == "" || item.SourceWorkspace.Name == "" {
			t.Fatalf("item %s source_workspace = %+v, want workspace %s with name and slug", item.DisplayID, item.SourceWorkspace, wsID)
		}
		delete(want, item.ID)
	}
	if len(want) != 0 {
		t.Fatalf("hub list is missing %v", want)
	}
}

func TestExperienceFeedbackReportersIncludeSourceWorkspaceReporters(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	otherWS := createUnrelatedWorkspaceForTest(t)
	otherMember := seedMemberInWorkspace(t, otherWS, "member")

	createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Reported from the test workspace")
	createHubFeedbackFrom(t, otherWS, otherMember, "Reported from the other workspace")

	reporters := func(wsID, actorID string) map[string]string {
		req := withURLParams(
			asUser(newRequest(http.MethodGet, "/api/workspaces/"+wsID+"/experience-feedback/reporters", nil), actorID),
			"id", wsID,
		)
		var resp struct {
			Items []ExperienceFeedbackReporterView `json:"items"`
		}
		testutil.Call(t, testHandler.ListExperienceFeedbackReporters, req).Want(http.StatusOK).JSON(&resp)
		out := map[string]string{}
		for _, item := range resp.Items {
			out[item.ID] = item.Name
		}
		return out
	}

	// The hub lists reporters from every source workspace, members or not.
	hub := reporters(hubID, hubMember)
	if hub[testUserID] == "" || hub[otherMember] == "" {
		t.Fatalf("hub reporters = %v, want %s and %s with names", hub, testUserID, otherMember)
	}

	// A source workspace only lists the reporters of feedback it can see.
	source := reporters(otherWS, otherMember)
	if source[otherMember] == "" {
		t.Fatalf("source reporters = %v, want its own reporter %s", source, otherMember)
	}
	if _, leaked := source[testUserID]; leaked {
		t.Fatalf("source reporters = %v, must not include another workspace's reporter", source)
	}
}

func createUnrelatedWorkspaceForTest(t *testing.T) string {
	t.Helper()
	slug := fmt.Sprintf("vtx171-other-%d", time.Now().UnixNano())
	var wsID string
	if err := testPool.QueryRow(context.Background(),
		`INSERT INTO workspace (name, slug, issue_prefix) VALUES ($1, $2, 'OTH') RETURNING id`,
		"VTX171 Other", slug,
	).Scan(&wsID); err != nil {
		t.Fatalf("seed other workspace: %v", err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM member WHERE workspace_id = $1`, wsID)
		_, _ = testPool.Exec(context.Background(), `DELETE FROM workspace WHERE id = $1`, wsID)
	})
	return wsID
}

func TestExperienceFeedbackHubWritePermissions(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	sourceMember := seedMemberInWorkspace(t, testWorkspaceID, "member")

	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Write permission matrix")

	transition := func(wsID, actorID, action string) *testutil.Response {
		body := map[string]any{"action": action}
		if action == "set_handler" {
			body["handler_type"] = "member"
			body["handler_id"] = hubMember
		}
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+wsID+"/experience-feedback/"+created.DisplayID+"/transitions", body), actorID),
			"id", wsID, "ref", created.DisplayID,
		)
		return testutil.Call(t, testHandler.TransitionExperienceFeedback, req)
	}

	// Outside the hub: accept, assign, decline are refused.
	transition(testWorkspaceID, sourceMember, "accept").Want(http.StatusForbidden)
	transition(testWorkspaceID, sourceMember, "set_handler").Want(http.StatusForbidden)
	transition(testWorkspaceID, testUserID, "decline").Want(http.StatusForbidden)

	// Hub members may accept and assign feedback from any source.
	transition(hubID, hubMember, "accept").Want(http.StatusOK)
	transition(hubID, hubMember, "set_handler").Want(http.StatusOK)

	// A source-workspace member who did not report it may not edit or delete.
	updateReq := withURLParams(
		asUser(newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, map[string]any{
			"title": "Edited by someone else", "body": "body", "scene_key": "work.projects", "type_key": "optimization",
		}), sourceMember),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, updateReq).Want(http.StatusForbidden)
	deleteReq := withURLParams(
		asUser(newRequest(http.MethodDelete, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), sourceMember),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.DeleteExperienceFeedbackItem, deleteReq).Want(http.StatusForbidden)

	// The reporter may still edit their own feedback.
	reporterUpdate := withURLParams(
		asUser(newRequest(http.MethodPut, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, map[string]any{
			"title": "Edited by reporter", "body": "body", "scene_key": "work.projects", "type_key": "optimization",
		}), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var reclassified ExperienceFeedbackListItem
	testutil.Call(t, testHandler.UpdateExperienceFeedbackContent, reporterUpdate).Want(http.StatusOK).JSON(&reclassified)
	if reclassified.DisplayID != created.DisplayID || reclassified.TypeKey != "optimization" || reclassified.SceneKey != "work.projects" {
		t.Fatalf("the reporter should be able to reclassify their feedback: %+v", reclassified)
	}

	// Walk the feedback to awaiting_verification as a hub member, then the
	// reporter may pass verification while another source member may not.
	walk := func(to string) {
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+hubID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
				"action": "set_status", "to_status": to,
			}), hubMember),
			"id", hubID, "ref", created.DisplayID,
		)
		testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(http.StatusOK)
	}
	walk("in_progress")
	walk("awaiting_verification")

	verifyReq := func(wsID, actorID, action string) *testutil.Response {
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+wsID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
				"action": action,
			}), actorID),
			"id", wsID, "ref", created.DisplayID,
		)
		return testutil.Call(t, testHandler.TransitionExperienceFeedback, req)
	}
	verifyReq(testWorkspaceID, sourceMember, "verify_pass").Want(http.StatusForbidden)
	verifyReq(testWorkspaceID, testUserID, "verify_reject").Want(http.StatusOK)
	// verify_reject moved it back to in_progress; walk it back up and pass.
	walk("awaiting_verification")
	verifyReq(testWorkspaceID, testUserID, "verify_pass").Want(http.StatusOK)

	// The reporter may delete their own feedback.
	reporterDelete := withURLParams(
		asUser(newRequest(http.MethodDelete, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.DeleteExperienceFeedbackItem, reporterDelete).Want(http.StatusNoContent)
}

func TestExperienceFeedbackHubSummaryAndPendingAdmin(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	sourceMember := seedMemberInWorkspace(t, testWorkspaceID, "member")

	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Summary counts")

	var hubSummary ExperienceFeedbackSummaryResponse
	hubReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+hubID+"/experience-feedback/summary", nil), hubMember),
		"id", hubID,
	)
	testutil.Call(t, testHandler.GetExperienceFeedbackSummary, hubReq).Want(http.StatusOK).JSON(&hubSummary)
	if hubSummary.PendingForAdmin < 1 {
		t.Fatalf("hub pending_for_admin = %d, want at least 1", hubSummary.PendingForAdmin)
	}
	if !hubSummary.CanManage {
		t.Fatalf("hub member can_manage = false, want true in the hub")
	}
	foundSource := false
	for _, src := range hubSummary.Sources {
		if src.WorkspaceID == testWorkspaceID && src.Count >= 1 && src.Slug == handlerTestWorkspaceSlug {
			foundSource = true
		}
	}
	if !foundSource {
		t.Fatalf("hub sources = %+v, want the submitting workspace with a count", hubSummary.Sources)
	}

	var sourceSummary ExperienceFeedbackSummaryResponse
	sourceReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/summary", nil), sourceMember),
		"id", testWorkspaceID,
	)
	testutil.Call(t, testHandler.GetExperienceFeedbackSummary, sourceReq).Want(http.StatusOK).JSON(&sourceSummary)
	if sourceSummary.PendingForAdmin != 0 {
		t.Fatalf("non-hub pending_for_admin = %d, want 0", sourceSummary.PendingForAdmin)
	}
	if sourceSummary.CanManage {
		t.Fatalf("non-hub member can_manage = true, want false")
	}
	if len(sourceSummary.Sources) != 0 {
		t.Fatalf("non-hub sources = %+v, want none", sourceSummary.Sources)
	}

	// 「待我验证」 follows the reporter across the hub.
	hubWalk := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+hubID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
			"action": "set_status", "to_status": "accepted",
		}), hubMember),
		"id", hubID, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.TransitionExperienceFeedback, hubWalk).Want(http.StatusOK)
	for _, to := range []string{"in_progress", "awaiting_verification"} {
		req := withURLParams(
			asUser(newRequest(http.MethodPost, "/api/workspaces/"+hubID+"/experience-feedback/"+created.DisplayID+"/transitions", map[string]any{
				"action": "set_status", "to_status": to,
			}), hubMember),
			"id", hubID, "ref", created.DisplayID,
		)
		testutil.Call(t, testHandler.TransitionExperienceFeedback, req).Want(http.StatusOK)
	}
	var reporterSummary ExperienceFeedbackSummaryResponse
	reporterReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/summary", nil), testUserID),
		"id", testWorkspaceID,
	)
	testutil.Call(t, testHandler.GetExperienceFeedbackSummary, reporterReq).Want(http.StatusOK).JSON(&reporterSummary)
	if reporterSummary.NeedsVerifyMine < 1 {
		t.Fatalf("reporter needs_verify_for_reporter = %d, want at least 1", reporterSummary.NeedsVerifyMine)
	}
	// The source workspace's owner is no hub member: no intake queue.
	if reporterSummary.CanManage {
		t.Fatalf("source workspace owner can_manage = true, want false outside the hub")
	}

	// view=pending_admin is the hub's intake queue: refused outside the hub.
	pendingReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback?view=pending_admin", nil), sourceMember),
		"id", testWorkspaceID,
	)
	testutil.Call(t, testHandler.ListExperienceFeedback, pendingReq).Want(http.StatusForbidden)
	hubPendingReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+hubID+"/experience-feedback?view=pending_admin", nil), hubMember),
		"id", hubID,
	)
	testutil.Call(t, testHandler.ListExperienceFeedback, hubPendingReq).Want(http.StatusOK)
}

func TestExperienceFeedbackHubNonHubPermissionsShape(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	sourceMember := seedMemberInWorkspace(t, testWorkspaceID, "member")

	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Permissions shape")

	// Reporter sees edit/delete but no management actions.
	reporterRows := listFeedbackFrom(t, testWorkspaceID, testUserID, "")
	var reporterRow *ExperienceFeedbackListItem
	for i := range reporterRows {
		if reporterRows[i].ID == created.ID {
			reporterRow = &reporterRows[i]
		}
	}
	if reporterRow == nil {
		t.Fatalf("reporter list = %+v, want the item", reporterRows)
	}
	if !reporterRow.Permissions.CanEdit || !reporterRow.Permissions.CanDelete {
		t.Fatalf("reporter permissions = %+v, want edit/delete", reporterRow.Permissions)
	}
	if reporterRow.Permissions.CanAccept || reporterRow.Permissions.CanAssign || reporterRow.Permissions.CanHandover {
		t.Fatalf("reporter permissions = %+v, want no management actions", reporterRow.Permissions)
	}
	if len(reporterRow.Transitions) != 0 {
		t.Fatalf("reporter transitions on pending feedback = %+v, want none", reporterRow.Transitions)
	}

	// Another source-workspace member sees it but cannot edit it.
	otherRows := listFeedbackFrom(t, testWorkspaceID, sourceMember, "")
	var otherRow *ExperienceFeedbackListItem
	for i := range otherRows {
		if otherRows[i].ID == created.ID {
			otherRow = &otherRows[i]
		}
	}
	if otherRow == nil {
		t.Fatalf("source member list = %+v, want the workspace's item", otherRows)
	}
	if otherRow.Permissions.CanEdit || otherRow.Permissions.CanDelete {
		t.Fatalf("source member permissions = %+v, want no edit/delete", otherRow.Permissions)
	}

	// A hub member sees full collaboration permissions.
	hubRows := listFeedbackFrom(t, hubID, hubMember, "")
	var hubRow *ExperienceFeedbackListItem
	for i := range hubRows {
		if hubRows[i].ID == created.ID {
			hubRow = &hubRows[i]
		}
	}
	if hubRow == nil {
		t.Fatalf("hub list = %+v, want the item", hubRows)
	}
	if !hubRow.Permissions.CanAccept || !hubRow.Permissions.CanAssign || !hubRow.Permissions.CanEdit || !hubRow.Permissions.CanDelete {
		t.Fatalf("hub member permissions = %+v, want full collaboration", hubRow.Permissions)
	}
	if len(hubRow.Transitions) == 0 {
		t.Fatalf("hub member transitions = %+v, want non-empty", hubRow.Transitions)
	}
}

// hubLookupDBTX passes every query through to the test pool except the hub
// slug lookup, which it counts and optionally fails.
type hubLookupDBTX struct {
	db.DBTX
	fail    bool
	lookups int
}

func (d *hubLookupDBTX) QueryRow(ctx context.Context, sql string, args ...interface{}) pgx.Row {
	if strings.Contains(sql, "-- name: GetWorkspaceBySlug ") {
		d.lookups++
		if d.fail {
			return failingRow{}
		}
	}
	return d.DBTX.QueryRow(ctx, sql, args...)
}

type failingRow struct{}

func (failingRow) Scan(...any) error { return errors.New("connection reset") }

func TestExperienceFeedbackHubLookupFailureFailsClosed(t *testing.T) {
	withExperienceFeedbackV1(t)
	setupExperienceFeedbackHub(t)
	dbtx := &hubLookupDBTX{DBTX: testPool, fail: true}
	h := *testHandler
	h.Queries = db.New(dbtx)
	h.feedbackHub = &feedbackHubCache{}

	before := experienceFeedbackCount(t)
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
			"type_key":  "problem",
			"title":     "Hub lookup failed",
			"body":      "",
			"scene_key": "feedback.hub",
		}), testUserID),
		"id", testWorkspaceID,
	)
	testutil.Call(t, h.CreateExperienceFeedbackItem, req).Want(http.StatusServiceUnavailable)
	if got := experienceFeedbackCount(t); got != before {
		t.Fatalf("feedback count in the request workspace changed from %d to %d, want no row outside the hub", before, got)
	}

	// The failure is not cached: once the lookup recovers the hub is used.
	dbtx.fail = false
	created := ExperienceFeedbackListItem{}
	testutil.Call(t, h.CreateExperienceFeedbackItem, withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
			"type_key":  "problem",
			"title":     "Hub lookup recovered",
			"body":      "",
			"scene_key": "feedback.hub",
		}), testUserID),
		"id", testWorkspaceID,
	)).Want(http.StatusCreated).JSON(&created)
	if created.SourceWorkspace == nil || created.SourceWorkspace.ID != testWorkspaceID {
		t.Fatalf("source_workspace = %+v, want the feedback stored in the hub", created.SourceWorkspace)
	}
}

func TestExperienceFeedbackHubResolvedOnce(t *testing.T) {
	withExperienceFeedbackV1(t)
	hubID := setupExperienceFeedbackHub(t)
	dbtx := &hubLookupDBTX{DBTX: testPool}
	h := *testHandler
	h.Queries = db.New(dbtx)
	h.feedbackHub = &feedbackHubCache{}

	for range 3 {
		ws, ok, err := h.experienceFeedbackHubWorkspace(context.Background())
		if err != nil || !ok || uuidToString(ws.ID) != hubID {
			t.Fatalf("hub = %s ok=%v err=%v, want %s", uuidToString(ws.ID), ok, err, hubID)
		}
	}
	if dbtx.lookups != 1 {
		t.Fatalf("hub lookups = %d, want 1", dbtx.lookups)
	}
}

// A hub created while the server runs is picked up once the cached "no hub"
// answer expires, without a restart.
func TestExperienceFeedbackHubCacheExpires(t *testing.T) {
	withExperienceFeedbackV1(t)
	hubID := setupExperienceFeedbackHub(t)
	dbtx := &hubLookupDBTX{DBTX: testPool}
	h := *testHandler
	h.Queries = db.New(dbtx)
	now := time.Now()
	h.feedbackHub = &feedbackHubCache{now: func() time.Time { return now }}

	// Seed a stale "no hub" answer for the same slug.
	h.feedbackHub.resolved, h.feedbackHub.slug, h.feedbackHub.at = true, h.experienceFeedbackHubSlug(), now

	if _, ok, err := h.experienceFeedbackHubWorkspace(context.Background()); err != nil || ok {
		t.Fatalf("within the TTL ok=%v err=%v, want the cached answer", ok, err)
	}
	if dbtx.lookups != 0 {
		t.Fatalf("hub lookups within the TTL = %d, want 0", dbtx.lookups)
	}

	now = now.Add(feedbackHubCacheTTL)
	ws, ok, err := h.experienceFeedbackHubWorkspace(context.Background())
	if err != nil || !ok || uuidToString(ws.ID) != hubID {
		t.Fatalf("after the TTL hub = %s ok=%v err=%v, want %s", uuidToString(ws.ID), ok, err, hubID)
	}
	if dbtx.lookups != 1 {
		t.Fatalf("hub lookups after the TTL = %d, want 1", dbtx.lookups)
	}
}

// A hub member browsing from another workspace reads the whole hub but
// manages nothing there: the issues, assignees and projects those actions
// pick from belong to the hub.
func TestExperienceFeedbackHubMemberManagesOnlyFromTheHub(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO member (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, testWorkspaceID, hubMember,
	); err != nil {
		t.Fatalf("add hub member to source workspace: %v", err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM member WHERE workspace_id = $1 AND user_id = $2`, testWorkspaceID, hubMember)
	})
	created := createHubFeedbackFrom(t, hubID, hubMember, "Hub-only feedback")
	postFeedbackTransition(t, hubID, hubMember, created.DisplayID, map[string]any{"action": "accept"}).Want(http.StatusOK)

	// From the source workspace the hub-created feedback is not visible at all,
	// even to the hub member who reported it: each workspace only shows the
	// feedback created in that workspace.
	outside := listFeedbackFrom(t, testWorkspaceID, hubMember, "")
	if hasFeedback(outside, created.ID) {
		t.Fatalf("hub member list from source workspace = %+v, must not include hub feedback", outside)
	}
	postFeedbackTransition(t, testWorkspaceID, hubMember, created.DisplayID, map[string]any{
		"action": "set_handler", "handler_type": "member", "handler_id": hubMember,
	}).Want(http.StatusNotFound)
	postFeedbackTransition(t, testWorkspaceID, hubMember, created.DisplayID, map[string]any{
		"action": "link_issue", "issue_id": "00000000-0000-4000-8000-000000000000",
	}).Want(http.StatusNotFound)

	// In the hub the same person keeps full rights.
	inside := listFeedbackFrom(t, hubID, hubMember, "")
	for _, it := range inside {
		if it.ID == created.ID && (!it.Permissions.CanAssign || !it.Permissions.CanHandover || !it.Permissions.CanLink) {
			t.Fatalf("permissions in the hub = %+v, want assign, handover and link", it.Permissions)
		}
	}

	// The summary points a visiting hub member to the hub, and only them.
	summaryFrom := func(wsID string) ExperienceFeedbackSummaryResponse {
		var out ExperienceFeedbackSummaryResponse
		testutil.Call(t, testHandler.GetExperienceFeedbackSummary, withURLParams(
			asUser(newRequest(http.MethodGet, "/api/workspaces/"+wsID+"/experience-feedback/summary", nil), hubMember),
			"id", wsID,
		)).Want(http.StatusOK).JSON(&out)
		return out
	}
	if got := summaryFrom(testWorkspaceID); got.HubWorkspaceSlug != testHandler.cfg.ExperienceFeedbackHubSlug || got.CanManage {
		t.Fatalf("summary outside the hub = slug %q can_manage %v, want the hub slug and no management", got.HubWorkspaceSlug, got.CanManage)
	}
	if got := summaryFrom(hubID); got.HubWorkspaceSlug != "" || !got.CanManage {
		t.Fatalf("summary in the hub = slug %q can_manage %v, want no slug and management", got.HubWorkspaceSlug, got.CanManage)
	}
	postFeedbackTransition(t, hubID, hubMember, created.DisplayID, map[string]any{
		"action": "set_handler", "handler_type": "member", "handler_id": hubMember,
	}).Want(http.StatusOK)
}

func postFeedbackTransition(t *testing.T, wsID, actorID, ref string, body map[string]any) *testutil.Response {
	t.Helper()
	req := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+wsID+"/experience-feedback/"+ref+"/transitions", body), actorID),
		"id", wsID, "ref", ref,
	)
	return testutil.Call(t, testHandler.TransitionExperienceFeedback, req)
}

// The similar-title hint ranks a bounded candidate set: the most recently
// updated feedback, however large the hub grows.
func TestListFeedbackTitlesIsBounded(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	if _, err := testPool.Exec(context.Background(), `
		INSERT INTO experience_feedback
			(workspace_id, type_key, number, title, scene_key, reporter_user_id, updated_at)
		SELECT $1, 'problem', n, 'Bulk title ' || n, 'feedback.hub', $2, now() - make_interval(secs => 2000 - n)
		FROM generate_series(1, 1001) n`, hubID, testUserID); err != nil {
		t.Fatalf("seed feedback: %v", err)
	}
	rows, err := testHandler.Queries.ListFeedbackTitles(context.Background(), db.ListFeedbackTitlesParams{
		WorkspaceID: parseUUID(hubID),
	})
	if err != nil {
		t.Fatalf("list titles: %v", err)
	}
	if len(rows) != 1000 || rows[0].Number != 1001 {
		t.Fatalf("titles = %d rows, first #%d; want 1000 rows starting with the most recent #1001", len(rows), rows[0].Number)
	}
}

// A reporter browsing from a workspace that is neither the hub nor the one
// they reported from still counts the report under 「待我验证」, but no
// feedback:changed reaches that workspace, so the summary asks the web to
// poll there and only there.
func TestExperienceFeedbackSummaryPollsOutsideTheHub(t *testing.T) {
	ctx := context.Background()
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")

	var otherID string
	if err := testPool.QueryRow(ctx,
		`INSERT INTO workspace (name, slug, issue_prefix) VALUES ($1, $2, 'OTH') RETURNING id`,
		"Feedback poll other", fmt.Sprintf("feedback-poll-other-%d", time.Now().UnixNano()),
	).Scan(&otherID); err != nil {
		t.Fatalf("seed other workspace: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = testPool.Exec(bg, `DELETE FROM member WHERE workspace_id = $1`, otherID)
		_, _ = testPool.Exec(bg, `DELETE FROM workspace WHERE id = $1`, otherID)
	})
	if _, err := testPool.Exec(ctx,
		`INSERT INTO member (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, otherID, testUserID,
	); err != nil {
		t.Fatalf("seed reporter in other workspace: %v", err)
	}

	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Reported from the source")
	for _, to := range []string{"accepted", "in_progress", "awaiting_verification"} {
		postFeedbackTransition(t, hubID, hubMember, created.DisplayID, map[string]any{
			"action": "set_status", "to_status": to,
		}).Want(http.StatusOK)
	}

	summaryFrom := func(wsID, userID string) ExperienceFeedbackSummaryResponse {
		var out ExperienceFeedbackSummaryResponse
		testutil.Call(t, testHandler.GetExperienceFeedbackSummary, withURLParams(
			asUser(newRequest(http.MethodGet, "/api/workspaces/"+wsID+"/experience-feedback/summary", nil), userID),
			"id", wsID,
		)).Want(http.StatusOK).JSON(&out)
		return out
	}
	// The feedback was created in testWorkspaceID: another workspace must not
	// count it, even for the reporter.
	if got := summaryFrom(otherID, testUserID); got.NeedsVerifyMine != 0 || !got.PollChanges {
		t.Fatalf("summary from another workspace = needs_verify %d poll %v, want nothing counted and polling", got.NeedsVerifyMine, got.PollChanges)
	}
	if got := summaryFrom(testWorkspaceID, testUserID); got.NeedsVerifyMine < 1 || !got.PollChanges {
		t.Fatalf("summary from the source workspace = needs_verify %d poll %v, want the report counted and polling", got.NeedsVerifyMine, got.PollChanges)
	}
	if got := summaryFrom(hubID, hubMember); got.PollChanges {
		t.Fatalf("hub summary: poll = true, want event-driven refresh only")
	}
}

// A viewer outside the hub sees only their workspace's feedback; the
// linked_issue_id filter must not tell them it links to a private issue.
func TestExperienceFeedbackHubLinkedIssueIDFilterPrivacy(t *testing.T) {
	ctx := context.Background()
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	hubOutsider := seedMemberInWorkspace(t, hubID, "member")
	sourceMember := seedMemberInWorkspace(t, testWorkspaceID, "member")
	created := createHubFeedbackFrom(t, testWorkspaceID, sourceMember, "Linked to a hub task")

	var issueID, projectID string
	if err := testPool.QueryRow(ctx, `
		INSERT INTO issue (workspace_id, title, status, priority, creator_type, creator_id, number)
		VALUES ($1, 'hub link fixture', 'todo', 'medium', 'member', $2, 1)
		RETURNING id::text`, hubID, hubMember).Scan(&issueID); err != nil {
		t.Fatalf("seed hub issue: %v", err)
	}
	if err := testPool.QueryRow(ctx,
		`INSERT INTO project (workspace_id, title) VALUES ($1, 'hub linked filter') RETURNING id::text`, hubID,
	).Scan(&projectID); err != nil {
		t.Fatalf("seed hub project: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = testPool.Exec(bg, `DELETE FROM issue WHERE id = $1`, issueID)
		_, _ = testPool.Exec(bg, `DELETE FROM project_member WHERE project_id = $1`, projectID)
		_, _ = testPool.Exec(bg, `DELETE FROM project WHERE id = $1`, projectID)
	})
	if _, err := testPool.Exec(ctx, `UPDATE experience_feedback SET linked_issue_id = $1 WHERE id = $2`, issueID, created.ID); err != nil {
		t.Fatal(err)
	}

	// A workspace-visible task: everyone who sees the feedback may filter by it.
	for _, viewer := range []struct{ ws, user string }{{hubID, hubMember}, {testWorkspaceID, sourceMember}} {
		if got := listFeedbackByLinkedIssue(t, viewer.ws, viewer.user, issueID); !got[created.ID] {
			t.Fatalf("%s: public link = %v, want the feedback", viewer.user, got)
		}
	}

	// Private project with only hubMember in it.
	if _, err := testPool.Exec(ctx, `UPDATE project SET visibility = 'private' WHERE id = $1`, projectID); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx, `INSERT INTO project_member (workspace_id, project_id, user_id, added_by) VALUES ($1, $2, $3, $3)`, hubID, projectID, hubMember); err != nil {
		t.Fatal(err)
	}
	if _, err := testPool.Exec(ctx, `UPDATE issue SET project_id = $1 WHERE id = $2`, projectID, issueID); err != nil {
		t.Fatal(err)
	}
	if got := listFeedbackByLinkedIssue(t, hubID, hubMember, issueID); !got[created.ID] {
		t.Fatalf("hub member in the project: private link = %v, want the feedback", got)
	}
	if got := listFeedbackByLinkedIssue(t, testWorkspaceID, sourceMember, issueID); len(got) != 0 {
		t.Fatalf("non-hub viewer: private link = %v, want none", got)
	}
	if got := listFeedbackByLinkedIssue(t, hubID, hubOutsider, issueID); len(got) != 0 {
		t.Fatalf("hub member outside the project: private link = %v, want none", got)
	}
	// The feedback itself stays visible to the non-hub viewer.
	if !hasFeedback(listFeedbackFrom(t, testWorkspaceID, sourceMember, ""), created.ID) {
		t.Fatal("non-hub viewer lost the feedback itself")
	}
}

// VTX-452: feedback created in one workspace is visible only there, and in
// the hub which sees every workspace's feedback. Being the reporter does not
// widen it into other workspaces.
func TestExperienceFeedbackWorkspaceVisibilityIgnoresReporter(t *testing.T) {
	hubID := setupExperienceFeedbackHub(t)
	hubMember := seedMemberInWorkspace(t, hubID, "member")
	otherWS := createUnrelatedWorkspaceForTest(t)
	if _, err := testPool.Exec(context.Background(),
		`INSERT INTO member (workspace_id, user_id, role) VALUES ($1, $2, 'member')`, otherWS, testUserID,
	); err != nil {
		t.Fatal(err)
	}

	created := createHubFeedbackFrom(t, testWorkspaceID, testUserID, "Reported in the source workspace")
	if got := listFeedbackFrom(t, testWorkspaceID, testUserID, ""); !hasFeedback(got, created.ID) {
		t.Fatalf("own workspace list = %+v, want the feedback", got)
	}
	if got := listFeedbackFrom(t, otherWS, testUserID, ""); hasFeedback(got, created.ID) {
		t.Fatalf("other workspace list = %+v, must not include feedback from another workspace", got)
	}
	if got := listFeedbackFrom(t, hubID, hubMember, ""); !hasFeedback(got, created.ID) {
		t.Fatalf("hub list = %+v, want every workspace's feedback", got)
	}
	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+otherWS+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", otherWS, "ref", created.DisplayID,
	)
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, req).Want(http.StatusNotFound)
}
