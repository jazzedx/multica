package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestGetDashboardUsageByProject(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	f := newPrivateProjectFixture(t)
	runtimeID := handlerTestRuntimeID(t)
	agentID := createHandlerTestAgent(t, "usage by project agent", nil)
	projectID := dbfx.Project(t, f.marker+" usage by project")
	issueID := dbfx.Issue(t, f.marker+" usage by project issue", testutil.Cols{"project_id": projectID})

	// The workspace is shared with every other test in the package, so the
	// usage rows carry a model of their own and the "" bucket is read only
	// through that model.
	const model = "usage-by-project-test-model"
	run := func(issue any, status string, input int) {
		cols := testutil.Cols{
			"runtime_id":   runtimeID,
			"status":       status,
			"started_at":   testutil.Raw("now() - interval '3 hours'"),
			"completed_at": testutil.Raw("now() - interval '2 hours'"),
		}
		if issue != nil {
			cols["issue_id"] = issue
		}
		taskID := dbfx.Task(t, agentID, cols)
		if input > 0 {
			dbfx.Exec(t, `
				INSERT INTO task_usage (task_id, provider, model, input_tokens, output_tokens, created_at)
				VALUES ($1, 'Anthropic', $2, $3, 0, now() - interval '2 hours')
			`, taskID, model, input)
		}
	}
	run(issueID, "completed", 100)
	run(issueID, "failed", 0)
	run(f.secretIssue, "completed", 40)
	run(nil, "completed", 7)
	dbfx.Exec(t, `SELECT rollup_task_usage_hourly_window('1970-01-01'::timestamptz, now() + interval '1 hour')`)

	type modelRow struct {
		Model       string `json:"model"`
		Provider    string `json:"provider"`
		InputTokens int64  `json:"input_tokens"`
	}
	type projectRow struct {
		ProjectID      string     `json:"project_id"`
		Models         []modelRow `json:"models"`
		TotalSeconds   int64      `json:"total_seconds"`
		TaskCount      int32      `json:"task_count"`
		FailedCount    int32      `json:"failed_count"`
		CancelledCount int32      `json:"cancelled_count"`
	}
	byProject := func(userID string) map[string]projectRow {
		t.Helper()
		var rows []projectRow
		req := newRequestAs(userID, http.MethodGet, "/api/dashboard/usage/by-project?days=7&"+dashboardFixtureTZParam, nil)
		testutil.Call(t, testHandler.GetDashboardUsageByProject, req).Want(http.StatusOK).JSON(&rows)
		out := map[string]projectRow{}
		for _, r := range rows {
			if _, dup := out[r.ProjectID]; dup {
				t.Fatalf("project %q appears in more than one row", r.ProjectID)
			}
			out[r.ProjectID] = r
		}
		return out
	}
	tokens := func(row projectRow) int64 {
		var sum int64
		for _, m := range row.Models {
			if m.Model == model {
				sum += m.InputTokens
			}
		}
		return sum
	}

	insider := byProject(f.insider)
	public := insider[projectID]
	if tokens(public) != 100 || public.TaskCount != 2 || public.FailedCount != 1 || public.TotalSeconds != 7200 {
		t.Errorf("public project for a project member = %+v, want 100 tokens over 2 runs, 1 failed, 7200 s", public)
	}
	if got := insider[f.projectID]; tokens(got) != 40 || got.TaskCount != 1 {
		t.Errorf("private project for a project member = %+v, want 40 tokens over 1 run", got)
	}
	if got := tokens(insider[""]); got != 7 {
		t.Errorf("no-project bucket for a project member holds %d test tokens, want 7", got)
	}

	// Someone outside the private project is never told it exists; its usage
	// stays in the totals through the unnamed bucket.
	outsider := byProject(f.outsider)
	if _, named := outsider[f.projectID]; named {
		t.Fatalf("an outsider was shown the private project by id: %+v", outsider)
	}
	if got := tokens(outsider[""]); got != 47 {
		t.Errorf("unnamed bucket for an outsider holds %d test tokens, want 47", got)
	}
	if got := tokens(outsider[projectID]); got != 100 {
		t.Errorf("public project for an outsider holds %d test tokens, want 100", got)
	}
}
