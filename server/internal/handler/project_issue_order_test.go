package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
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

// The issue list endpoint the delivery board drill-down reads carries the
// same order and exposes the ranks the client renders the pin badge from.
func TestListIssuesProjectOrderMatchesTableRows(t *testing.T) {
	projectID, ids := projectOrderFixture(t, "a", "b", "c")
	c := ids[2]
	if w := callProjectOrder(t, http.MethodPost, projectID, c, nil); w.Code != http.StatusOK {
		t.Fatalf("pin c: expected 200, got %d: %s", w.Code, w.Body.String())
	}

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
	got := make([]string, 0, len(resp.Issues))
	for _, issue := range resp.Issues {
		got = append(got, issue.ID)
	}
	wantOrder(t, got, []string{c, ids[0], ids[1]}, "ListIssues project_order")
	if resp.Issues[0].PinnedRank == nil || *resp.Issues[0].PinnedRank != 1 {
		t.Fatalf("first issue pinned_rank = %v, want 1", resp.Issues[0].PinnedRank)
	}
	if resp.Issues[1].PinnedRank != nil {
		t.Fatalf("unpinned issue pinned_rank = %v, want nil", *resp.Issues[1].PinnedRank)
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
