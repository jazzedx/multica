package handler

import (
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
