package handler

import (
	"context"
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// TestWorkloadPriorityWeight pins the contribution-score weights the board
// and the weekly report both display. Changing a weight is a visible product
// change, so it should fail here first.
func TestWorkloadPriorityWeight(t *testing.T) {
	cases := map[string]int64{
		"urgent":  5,
		"high":    4,
		"medium":  3,
		"low":     2,
		"none":    1,
		"unknown": 1,
		"":        1,
	}
	for priority, want := range cases {
		if got := workloadPriorityWeight(priority); got != want {
			t.Errorf("workloadPriorityWeight(%q) = %d, want %d", priority, got, want)
		}
	}
}

// TestDeliveryRisksCountsEachTaskOnce guards the delivery board's risk count.
// The query joins the issue's own workspace for its identifier; an unscoped
// join multiplied every risk task by the number of workspaces in the database
// and made the blocked count exceed the task count.
func TestDeliveryRisksCountsEachTaskOnce(t *testing.T) {
	otherWorkspace := dbfx.Workspace(t, "Other delivery workspace", "delivery-risk-other")
	project := newDeliveryProject(t, "Delivery risk project", nil, "workspace")
	blockedID := dbfx.Issue(t, "Blocked risk task", testutil.Cols{
		"project_id": project,
		"status":     "blocked",
	})
	otherID := dbfx.Issue(t, "Other workspace blocked task", testutil.Cols{
		"workspace_id": otherWorkspace,
		"status":       "blocked",
	})

	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/delivery-risks?today=2026-12-18", nil), testUserID),
		"id", testWorkspaceID,
	)
	resp := testutil.Decode[struct {
		Items []DeliveryRiskItem `json:"items"`
		Total int                `json:"total"`
	}](t, testHandler.ListDeliveryRisks, req, http.StatusOK)

	count := 0
	for _, item := range resp.Items {
		if item.ID == blockedID {
			count++
		}
		if item.ID == otherID {
			t.Fatalf("risk list leaked a task from another workspace: %+v", item)
		}
	}
	if count != 1 {
		t.Fatalf("blocked task appears %d times in the risk list, want 1", count)
	}
}

// TestDeliveryRisksSkipsArchivedProjects keeps the risk list in step with the
// delivery row list, which leaves archived projects out. A risk task of an
// archived project used to fall into the board's no-project group.
func TestDeliveryRisksSkipsArchivedProjects(t *testing.T) {
	live := newDeliveryProject(t, "Delivery risk live project", nil, "workspace")
	archived := dbfx.Project(t, "Delivery risk archived project", testutil.Cols{
		"visibility":  "workspace",
		"archived_at": "2026-12-01T00:00:00Z",
	})
	liveID := dbfx.Issue(t, "Live project blocked task", testutil.Cols{"project_id": live, "status": "blocked"})
	archivedID := dbfx.Issue(t, "Archived project blocked task", testutil.Cols{"project_id": archived, "status": "blocked"})
	looseID := dbfx.Issue(t, "No project blocked task", testutil.Cols{"status": "blocked"})

	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/delivery-risks?today=2026-12-18", nil), testUserID),
		"id", testWorkspaceID,
	)
	resp := testutil.Decode[struct {
		Items []DeliveryRiskItem `json:"items"`
	}](t, testHandler.ListDeliveryRisks, req, http.StatusOK)

	seen := map[string]bool{}
	for _, item := range resp.Items {
		seen[item.ID] = true
	}
	if !seen[liveID] || !seen[looseID] {
		t.Fatalf("risk list misses the live-project or no-project task: %v", seen)
	}
	if seen[archivedID] {
		t.Fatalf("risk list includes a task of an archived project")
	}
}

// A todo task with an open blocker edge is waiting to start, not blocked:
// the risk section and its per-project counts leave it out of the blocked
// kind. A started task with the same edge stays blocked, and a todo task with
// a due date still shows up for its due-date risk.
func TestDeliveryRisksIgnoreBlockersOnTodoTasks(t *testing.T) {
	project := newDeliveryProject(t, "Delivery risk todo project", nil, "workspace")
	blockerID := dbfx.Issue(t, "Open blocker", testutil.Cols{"project_id": project, "status": "todo"})
	todoBlockedID := dbfx.Issue(t, "Todo with blocker", testutil.Cols{"project_id": project, "status": "todo"})
	startedBlockedID := dbfx.Issue(t, "Started with blocker", testutil.Cols{"project_id": project, "status": "in_progress"})
	todoDueID := dbfx.Issue(t, "Todo due soon", testutil.Cols{"project_id": project, "status": "todo", "due_date": "2026-12-19"})
	for _, issueID := range []string{todoBlockedID, startedBlockedID} {
		if _, err := testPool.Exec(context.Background(),
			`INSERT INTO issue_blocker (workspace_id,issue_id,blocker_issue_id,created_by_type,created_by_id) VALUES ($1,$2,$3,'member',$4)`,
			testWorkspaceID, issueID, blockerID, testUserID); err != nil {
			t.Fatalf("seed blocker: %v", err)
		}
	}

	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/delivery-risks?today=2026-12-18", nil), testUserID),
		"id", testWorkspaceID,
	)
	resp := testutil.Decode[struct {
		Items  []DeliveryRiskItem         `json:"items"`
		Counts []DeliveryRiskProjectCount `json:"project_counts"`
	}](t, testHandler.ListDeliveryRisks, req, http.StatusOK)

	kinds := map[string][]string{}
	for _, item := range resp.Items {
		kinds[item.ID] = item.Kinds
		if item.ID == blockerID && len(item.Kinds) > 0 && item.Kinds[0] == deliveryRiskBlocked {
			t.Fatalf("todo blocker task reported as blocked: %+v", item)
		}
	}
	if got := kinds[todoBlockedID]; len(got) != 0 {
		t.Fatalf("todo task with blocker has risk kinds %v, want none", got)
	}
	if got := kinds[startedBlockedID]; len(got) == 0 || got[0] != deliveryRiskBlocked {
		t.Fatalf("started task with blocker has risk kinds %v, want %q", got, deliveryRiskBlocked)
	}
	if got := kinds[todoDueID]; len(got) == 0 || got[0] != deliveryRiskDueSoon {
		t.Fatalf("todo task due soon has risk kinds %v, want %q", got, deliveryRiskDueSoon)
	}
	blockedCount := 0
	for _, count := range resp.Counts {
		if count.ProjectID != nil && *count.ProjectID == project {
			blockedCount = count.Blocked
		}
	}
	if blockedCount != 1 {
		t.Fatalf("project blocked count = %d, want 1", blockedCount)
	}
}

// TestDeliveryRisksReportsTruncation guards the risk badges against the list
// cap: the task list is cut, but total, truncated and the per-project counts
// cover every risk task.
func TestDeliveryRisksReportsTruncation(t *testing.T) {
	previous := deliveryRiskItemLimit
	deliveryRiskItemLimit = 1
	t.Cleanup(func() { deliveryRiskItemLimit = previous })

	project := newDeliveryProject(t, "Delivery risk capped project", nil, "workspace")
	for _, title := range []string{"Capped risk one", "Capped risk two", "Capped risk three"} {
		dbfx.Issue(t, title, testutil.Cols{"project_id": project, "status": "blocked", "due_date": "2026-12-01"})
	}

	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/delivery-risks?today=2026-12-18", nil), testUserID),
		"id", testWorkspaceID,
	)
	resp := testutil.Decode[struct {
		Items         []DeliveryRiskItem         `json:"items"`
		Total         int                        `json:"total"`
		Truncated     bool                       `json:"truncated"`
		ProjectCounts []DeliveryRiskProjectCount `json:"project_counts"`
	}](t, testHandler.ListDeliveryRisks, req, http.StatusOK)

	if len(resp.Items) != 1 || resp.Total < 3 || !resp.Truncated {
		t.Fatalf("items=%d total=%d truncated=%v, want 1 item of at least 3 and truncated",
			len(resp.Items), resp.Total, resp.Truncated)
	}
	for _, count := range resp.ProjectCounts {
		if count.ProjectID != nil && *count.ProjectID == project {
			if count.Total != 3 || count.Blocked != 3 || count.Overdue != 3 {
				t.Fatalf("project count = %+v, want 3 blocked and overdue tasks", count)
			}
			return
		}
	}
	t.Fatalf("project_counts has no entry for the capped project: %+v", resp.ProjectCounts)
}

// TestDeliveryRisksFiltersOneGroup lets a project drawer list every task its
// counts promise, even when that project sorts after the workspace-wide cap.
func TestDeliveryRisksFiltersOneGroup(t *testing.T) {
	previous := deliveryRiskItemLimit
	t.Cleanup(func() { deliveryRiskItemLimit = previous })

	first := newDeliveryProject(t, "Delivery risk first project", nil, "workspace")
	later := newDeliveryProject(t, "Delivery risk later project", nil, "workspace")
	dbfx.Issue(t, "First project blocked", testutil.Cols{"project_id": first, "status": "blocked"})
	laterIDs := map[string]bool{}
	for _, title := range []string{"Later due one", "Later due two"} {
		laterIDs[dbfx.Issue(t, title, testutil.Cols{"project_id": later, "due_date": "2026-12-19"})] = true
	}
	loose := dbfx.Issue(t, "Loose due task", testutil.Cols{"due_date": "2026-12-20"})

	type riskList struct {
		Items         []DeliveryRiskItem         `json:"items"`
		Total         int                        `json:"total"`
		Truncated     bool                       `json:"truncated"`
		ProjectCounts []DeliveryRiskProjectCount `json:"project_counts"`
	}
	load := func(query string, status int) riskList {
		t.Helper()
		req := withURLParams(
			asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/delivery-risks?today=2026-12-18&"+query, nil), testUserID),
			"id", testWorkspaceID,
		)
		if status != http.StatusOK {
			testutil.Call(t, testHandler.ListDeliveryRisks, req).Want(status)
			return riskList{}
		}
		return testutil.Decode[riskList](t, testHandler.ListDeliveryRisks, req, http.StatusOK)
	}

	// Blocked tasks sort first workspace-wide, so with a cap of two the
	// later project's due-soon tasks are only reachable through the filter.
	deliveryRiskItemLimit = 2
	got := load("project_id="+later, http.StatusOK)
	if got.Total != 2 || got.Truncated || len(got.Items) != 2 || len(got.ProjectCounts) != 1 {
		t.Fatalf("project filter: %+v", got)
	}
	for _, item := range got.Items {
		if !laterIDs[item.ID] {
			t.Fatalf("project filter returned another project's task: %+v", item)
		}
	}
	deliveryRiskItemLimit = previous
	found := false
	for _, item := range load("no_project=true", http.StatusOK).Items {
		if item.ProjectID != nil {
			t.Fatalf("no_project returned a project task: %+v", item)
		}
		found = found || item.ID == loose
	}
	if !found {
		t.Fatal("no_project filter misses the loose task")
	}
	for _, query := range []string{"project_id=bad", "no_project=maybe", "no_project=true&project_id=" + later} {
		load(query, http.StatusBadRequest)
	}
}
