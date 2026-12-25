package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// projectOrderFixture builds one project with issues whose updated_at values
// are fixed, so the fallback order (most recently updated first) is known:
// the first issue is the newest and the last the oldest.
func projectOrderFixture(t *testing.T, titles ...string) (projectID string, issueIDs []string) {
	t.Helper()
	suffix := time.Now().UnixNano()
	projectID = dbfx.Project(t, fmt.Sprintf("Project order %d", suffix))
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM project_issue_order WHERE project_id = $1`, projectID)
	})
	for i, title := range titles {
		id := dbfx.Issue(t, fmt.Sprintf("%s %d", title, suffix), testutil.Cols{"project_id": projectID})
		updatedAt := time.Now().UTC().Add(-time.Duration(i+1) * time.Hour)
		if _, err := testPool.Exec(context.Background(),
			`UPDATE issue SET updated_at = $2 WHERE id = $1`, id, updatedAt); err != nil {
			t.Fatalf("set updated_at: %v", err)
		}
		issueIDs = append(issueIDs, id)
	}
	return projectID, issueIDs
}

func callProjectOrder(t *testing.T, method, projectID, issueID string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var path string
	switch method {
	case http.MethodPost:
		if body != nil {
			path = "/api/projects/" + projectID + "/issues/" + issueID + "/move"
		} else {
			path = "/api/projects/" + projectID + "/issues/" + issueID + "/pin"
		}
	case http.MethodDelete:
		path = "/api/projects/" + projectID + "/issues/" + issueID + "/pin"
	}
	req := newRequest(method, path, body)
	req = withURLParams(req, "id", projectID, "issueId", issueID)
	w := httptest.NewRecorder()
	switch {
	case method == http.MethodDelete:
		testHandler.UnpinProjectIssue(w, req)
	case body == nil:
		testHandler.PinProjectIssue(w, req)
	default:
		testHandler.MoveProjectIssue(w, req)
	}
	return w
}

// listProjectOrder reads the project's issues through the table rows endpoint
// the workspace project tree uses, in project order.
func listProjectOrder(t *testing.T, projectID string) []string {
	t.Helper()
	var response issueTableRowsResponse
	testutil.Call(t, testHandler.ListIssueTableRows,
		newRequest(http.MethodPost, "/api/issues/table/rows", issueTableRowsRequest{
			Query: issueTableQuerySpec{
				Scope: issueTableScope{Kind: "project", ProjectID: projectID},
				Sort:  issueTableSortRequest{Field: "project_order", Direction: "asc"},
			},
			Group: issueTableGroupSpec{Kind: "none"},
			Page:  issueTablePageRequest{Limit: 100},
		}),
	).Want(http.StatusOK).JSON(&response)
	ids := make([]string, 0, len(response.Rows))
	for _, row := range response.Rows {
		ids = append(ids, row.Issue.ID)
	}
	return ids
}

func wantOrder(t *testing.T, got, want []string, context string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: got %d issues %v, want %d %v", context, len(got), got, len(want), want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("%s: order = %v, want %v", context, got, want)
		}
	}
}

func TestProjectOrderDefaultIsMostRecentlyUpdated(t *testing.T) {
	projectID, ids := projectOrderFixture(t, "a", "b", "c")
	wantOrder(t, listProjectOrder(t, projectID), ids, "unpin and unranked project order")
}

func TestPinProjectIssueOrdersPinsByPinTime(t *testing.T) {
	projectID, ids := projectOrderFixture(t, "a", "b", "c", "d")
	a, b, c, d := ids[0], ids[1], ids[2], ids[3]

	// The first pin takes rank 1.
	if w := callProjectOrder(t, http.MethodPost, projectID, c, nil); w.Code != http.StatusOK {
		t.Fatalf("pin c: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{c, a, b, d}, "after pinning c")

	// A later pin takes rank 2, right after the first pin.
	if w := callProjectOrder(t, http.MethodPost, projectID, d, nil); w.Code != http.StatusOK {
		t.Fatalf("pin d: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{c, d, a, b}, "after pinning d")

	// A third pin still takes rank 2; the previous second pin shifts down.
	if w := callProjectOrder(t, http.MethodPost, projectID, b, nil); w.Code != http.StatusOK {
		t.Fatalf("pin b: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{c, b, d, a}, "after pinning b")

	// Pinning an already pinned issue is a no-op.
	w := callProjectOrder(t, http.MethodPost, projectID, b, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("re-pin b: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{c, b, d, a}, "after re-pinning b")

	// Unpinning b leaves it where most-recently-updated order puts it.
	if w := callProjectOrder(t, http.MethodDelete, projectID, b, nil); w.Code != http.StatusNoContent {
		t.Fatalf("unpin b: expected 204, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{c, d, a, b}, "after unpinning b")
}

func TestMoveProjectIssuePlacesBeforeAndAfterAnchor(t *testing.T) {
	projectID, ids := projectOrderFixture(t, "a", "b", "c", "d")
	a, b, c, d := ids[0], ids[1], ids[2], ids[3]

	// d moves before a: it becomes the first unpinned issue.
	if w := callProjectOrder(t, http.MethodPost, projectID, d, map[string]any{"before_issue_id": a}); w.Code != http.StatusOK {
		t.Fatalf("move d before a: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{d, a, b, c}, "after moving d before a")

	// a moves after c: it becomes the last unpinned issue.
	if w := callProjectOrder(t, http.MethodPost, projectID, a, map[string]any{"after_issue_id": c}); w.Code != http.StatusOK {
		t.Fatalf("move a after c: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{d, b, c, a}, "after moving a after c")

	// b moves below the pinned block? There is none; b goes before d.
	if w := callProjectOrder(t, http.MethodPost, projectID, b, map[string]any{"before_issue_id": d}); w.Code != http.StatusOK {
		t.Fatalf("move b before d: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{b, d, c, a}, "after moving b before d")
}

func TestMoveProjectIssueRejectsStaleOrInvalidAnchors(t *testing.T) {
	projectID, ids := projectOrderFixture(t, "a", "b", "c")
	a, b := ids[0], ids[1]
	otherProject, otherIds := projectOrderFixture(t, "x")

	// The active issue cannot be its own anchor.
	if w := callProjectOrder(t, http.MethodPost, projectID, a, map[string]any{"after_issue_id": a}); w.Code != http.StatusConflict {
		t.Fatalf("self anchor: expected 409, got %d: %s", w.Code, w.Body.String())
	}

	// An anchor in another project is stale for this order.
	if w := callProjectOrder(t, http.MethodPost, projectID, a, map[string]any{"after_issue_id": otherIds[0]}); w.Code != http.StatusConflict {
		t.Fatalf("cross-project anchor: expected 409, got %d: %s", w.Code, w.Body.String())
	}

	// An issue that is not in the project addressed by the path is not found.
	if w := callProjectOrder(t, http.MethodPost, otherProject, a, map[string]any{"after_issue_id": b}); w.Code != http.StatusNotFound {
		t.Fatalf("issue outside project: expected 404, got %d: %s", w.Code, w.Body.String())
	}

	// A pinned issue cannot be dragged.
	if w := callProjectOrder(t, http.MethodPost, projectID, b, nil); w.Code != http.StatusOK {
		t.Fatalf("pin b: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if w := callProjectOrder(t, http.MethodPost, projectID, b, map[string]any{"after_issue_id": a}); w.Code != http.StatusBadRequest {
		t.Fatalf("move pinned issue: expected 400, got %d: %s", w.Code, w.Body.String())
	}

	// A pinned anchor cannot be dropped onto either.
	if w := callProjectOrder(t, http.MethodPost, projectID, a, map[string]any{"before_issue_id": b}); w.Code != http.StatusConflict {
		t.Fatalf("anchor pinned issue: expected 409, got %d: %s", w.Code, w.Body.String())
	}
}

// addProjectOrderIssue adds an issue to the project the way a task created
// after a move arrives: it has no order row.
func addProjectOrderIssue(t *testing.T, projectID, title string, updatedAt time.Time) string {
	t.Helper()
	id := dbfx.Issue(t, fmt.Sprintf("%s %d", title, time.Now().UnixNano()), testutil.Cols{"project_id": projectID})
	if _, err := testPool.Exec(context.Background(),
		`UPDATE issue SET updated_at = $2 WHERE id = $1`, id, updatedAt); err != nil {
		t.Fatalf("set updated_at: %v", err)
	}
	return id
}

// listIssuesProjectOrder reads the project's issues through the list endpoint
// the delivery board drill-down uses, in project order.
func listIssuesProjectOrder(t *testing.T, projectID string) []IssueResponse {
	t.Helper()
	w := httptest.NewRecorder()
	path := fmt.Sprintf("/api/issues?workspace_id=%s&project_id=%s&sort=project_order&limit=100",
		testWorkspaceID, projectID)
	testHandler.ListIssues(w, newRequest("GET", path, nil))
	if w.Code != http.StatusOK {
		t.Fatalf("ListIssues: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var resp struct {
		Issues []IssueResponse `json:"issues"`
	}
	if err := json.NewDecoder(w.Body).Decode(&resp); err != nil {
		t.Fatalf("decode ListIssues: %v", err)
	}
	return resp.Issues
}

// A move ranks the tasks the project has at that moment. One created later has
// no rank and must not sink below all of them.
func TestIssueCreatedAfterMoveListsAboveManualOrder(t *testing.T) {
	projectID, ids := projectOrderFixture(t, "a", "b", "c", "d")
	a, b, c, d := ids[0], ids[1], ids[2], ids[3]
	if w := callProjectOrder(t, http.MethodPost, projectID, d, nil); w.Code != http.StatusOK {
		t.Fatalf("pin d: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if w := callProjectOrder(t, http.MethodPost, projectID, c, map[string]any{"before_issue_id": a}); w.Code != http.StatusOK {
		t.Fatalf("move c before a: expected 200, got %d: %s", w.Code, w.Body.String())
	}

	older := addProjectOrderIssue(t, projectID, "older", time.Now().UTC().Add(-20*time.Hour))
	newer := addProjectOrderIssue(t, projectID, "newer", time.Now().UTC().Add(-10*time.Hour))
	wantOrder(t, listProjectOrder(t, projectID), []string{d, newer, older, c, a, b}, "issues created after a move")

	// An unranked issue is a valid anchor; the move ranks everything as shown.
	if w := callProjectOrder(t, http.MethodPost, projectID, b, map[string]any{"after_issue_id": newer}); w.Code != http.StatusOK {
		t.Fatalf("move b after newer: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{d, newer, b, older, c, a}, "after moving beside an unranked issue")

	// d never had a manual place, so unpinning puts it above the manual order.
	if w := callProjectOrder(t, http.MethodDelete, projectID, d, nil); w.Code != http.StatusNoContent {
		t.Fatalf("unpin d: expected 204, got %d: %s", w.Code, w.Body.String())
	}
	wantOrder(t, listProjectOrder(t, projectID), []string{d, newer, b, older, c, a}, "after unpinning d")
}

// Everyone viewing the project shares its order, so each change is announced
// once, and a request that changes nothing is not.
func TestProjectOrderChangesArePublished(t *testing.T) {
	projectID, ids := projectOrderFixture(t, "a", "b", "c")
	a, b, c := ids[0], ids[1], ids[2]
	var got []events.Event
	testHandler.Bus.Subscribe(protocol.EventProjectIssueOrderChanged, func(e events.Event) {
		if payload, ok := e.Payload.(map[string]any); ok && payload["project_id"] == projectID {
			got = append(got, e)
		}
	})

	steps := []struct {
		name, method, issue string
		body                any
		status, published   int
	}{
		{"pin", http.MethodPost, a, nil, http.StatusOK, 1},
		{"pin again", http.MethodPost, a, nil, http.StatusOK, 0},
		{"move", http.MethodPost, c, map[string]any{"before_issue_id": b}, http.StatusOK, 1},
		{"move to the same place", http.MethodPost, c, map[string]any{"before_issue_id": b}, http.StatusOK, 0},
		{"rejected move", http.MethodPost, a, map[string]any{"before_issue_id": b}, http.StatusBadRequest, 0},
		{"unpin", http.MethodDelete, a, nil, http.StatusNoContent, 1},
		{"unpin again", http.MethodDelete, a, nil, http.StatusNoContent, 0},
	}
	for _, step := range steps {
		got = nil
		if w := callProjectOrder(t, step.method, projectID, step.issue, step.body); w.Code != step.status {
			t.Fatalf("%s: expected %d, got %d: %s", step.name, step.status, w.Code, w.Body.String())
		}
		if len(got) != step.published {
			t.Fatalf("%s: published %d events, want %d", step.name, len(got), step.published)
		}
		for _, e := range got {
			if e.WorkspaceID != testWorkspaceID || e.ActorType != "member" || e.ActorID != testUserID {
				t.Fatalf("%s: event = %+v, want the member's in the test workspace", step.name, e)
			}
		}
	}
}

// The list endpoint and the table rows endpoint build the order from two
// expressions; both must agree on pinned, unranked and ranked rows. The list
// also exposes the ranks the client renders the pin badge from.
func TestListIssuesProjectOrderMatchesTableRows(t *testing.T) {
	projectID, ids := projectOrderFixture(t, "a", "b", "c")
	a, b, c := ids[0], ids[1], ids[2]
	if w := callProjectOrder(t, http.MethodPost, projectID, c, nil); w.Code != http.StatusOK {
		t.Fatalf("pin c: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if w := callProjectOrder(t, http.MethodPost, projectID, b, map[string]any{"before_issue_id": a}); w.Code != http.StatusOK {
		t.Fatalf("move b before a: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	unranked := addProjectOrderIssue(t, projectID, "unranked", time.Now().UTC().Add(-10*time.Hour))
	want := []string{c, unranked, b, a}

	issues := listIssuesProjectOrder(t, projectID)
	got := make([]string, 0, len(issues))
	for _, issue := range issues {
		got = append(got, issue.ID)
	}
	wantOrder(t, got, want, "ListIssues project_order")
	wantOrder(t, listProjectOrder(t, projectID), want, "table rows project_order")
	if issues[0].PinnedRank == nil || *issues[0].PinnedRank != 1 {
		t.Fatalf("first issue pinned_rank = %v, want 1", issues[0].PinnedRank)
	}
	if issues[1].PinnedRank != nil {
		t.Fatalf("unpinned issue pinned_rank = %v, want nil", *issues[1].PinnedRank)
	}
}

func TestProjectOrderSortRequiresProjectScope(t *testing.T) {
	testutil.Call(t, testHandler.ListIssueTableRows,
		newRequest(http.MethodPost, "/api/issues/table/rows", issueTableRowsRequest{
			Query: issueTableQuerySpec{
				Scope: issueTableScope{Kind: "workspace"},
				Sort:  issueTableSortRequest{Field: "project_order", Direction: "asc"},
			},
			Group: issueTableGroupSpec{Kind: "none"},
			Page:  issueTablePageRequest{Limit: 10},
		}),
	).Want(http.StatusBadRequest)

	w := httptest.NewRecorder()
	testHandler.ListIssues(w, newRequest("GET",
		fmt.Sprintf("/api/issues?workspace_id=%s&sort=project_order", testWorkspaceID), nil))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("ListIssues project_order without project: expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

// Moving the issue to another project drops its position in the old one's
// order; deleting the issue or its project drops it too.
func TestProjectOrderRowsAreCleanedUp(t *testing.T) {
	projectID, ids := projectOrderFixture(t, "a", "b")
	otherProjectID := dbfx.Project(t, fmt.Sprintf("Project order other %d", time.Now().UnixNano()))
	a, b := ids[0], ids[1]

	if w := callProjectOrder(t, http.MethodPost, projectID, a, nil); w.Code != http.StatusOK {
		t.Fatalf("pin a: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if w := callProjectOrder(t, http.MethodPost, projectID, b, nil); w.Code != http.StatusOK {
		t.Fatalf("pin b: expected 200, got %d: %s", w.Code, w.Body.String())
	}

	// Moving a to another project removes its row in the old project.
	w := httptest.NewRecorder()
	req := withURLParam(newRequest(http.MethodPut, "/api/issues/"+a, map[string]any{"project_id": otherProjectID}), "id", a)
	testHandler.UpdateIssue(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("UpdateIssue project change: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if n := countProjectOrderRows(t, projectID, a); n != 0 {
		t.Fatalf("order rows for moved issue = %d, want 0", n)
	}
	if n := countProjectOrderRows(t, projectID, b); n != 1 {
		t.Fatalf("order rows for retained issue = %d, want 1", n)
	}

	// Deleting b removes its row.
	w = httptest.NewRecorder()
	req = withURLParam(newRequest(http.MethodDelete, "/api/issues/"+b, nil), "id", b)
	testHandler.DeleteIssue(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("DeleteIssue: expected 204, got %d: %s", w.Code, w.Body.String())
	}
	if n := countProjectOrderRows(t, projectID, b); n != 0 {
		t.Fatalf("order rows after issue delete = %d, want 0", n)
	}

	// Deleting the project removes whatever rows its issues had left.
	if w := callProjectOrder(t, http.MethodPost, otherProjectID, a, nil); w.Code != http.StatusOK {
		t.Fatalf("pin a in other project: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	req = withURLParam(newRequest(http.MethodDelete, "/api/projects/"+otherProjectID, nil), "id", otherProjectID)
	testHandler.DeleteProject(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("DeleteProject: expected 204, got %d: %s", w.Code, w.Body.String())
	}
	if n := countProjectOrderRows(t, otherProjectID, ""); n != 0 {
		t.Fatalf("order rows after project delete = %d, want 0", n)
	}
}

func countProjectOrderRows(t *testing.T, projectID, issueID string) int {
	t.Helper()
	var count int
	query := `SELECT COUNT(*) FROM project_issue_order WHERE project_id = $1`
	args := []any{projectID}
	if issueID != "" {
		query += ` AND issue_id = $2`
		args = append(args, issueID)
	}
	if err := testPool.QueryRow(context.Background(), query, args...).Scan(&count); err != nil {
		t.Fatalf("count project order rows: %v", err)
	}
	return count
}
