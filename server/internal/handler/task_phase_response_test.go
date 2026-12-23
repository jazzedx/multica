package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// The whole point of MULT-17: a run that reported phases must come back with a
// real per-phase breakdown, so the board can answer "why did this run take 34
// minutes" instead of restating the run total.
func TestReportTaskPhasesStoresMeasuredBreakdown(t *testing.T) {
	issueID := dbfx.Issue(t, "phase breakdown")
	agentID := dbfx.Agent(t, "phase breakdown agent", testRuntimeID)
	taskID := dbfx.Task(t, agentID, testutil.Cols{"issue_id": issueID, "runtime_id": testRuntimeID, "status": "completed"})

	report := func(body map[string]any) {
		t.Helper()
		req := withURLParam(newOwnerDaemonRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/phases", body), "taskId", taskID)
		testutil.Call(t, testHandler.ReportTaskPhases, req).Want(http.StatusOK)
	}
	report(map[string]any{
		"marks": []map[string]any{
			{"phase": "claimed", "phase_elapsed_ms": 120, "total_elapsed_ms": 120},
			{"phase": "runtime_started", "phase_elapsed_ms": 4200, "total_elapsed_ms": 4320},
		},
		"timings": []map[string]any{
			{"phase": "prepare", "phase_elapsed_ms": 4300, "total_elapsed_ms": 4300},
			{"phase": "waiting", "phase_elapsed_ms": 12000, "total_elapsed_ms": 16300},
			{"phase": "reasoning", "phase_elapsed_ms": 300000, "total_elapsed_ms": 316300},
			{"phase": "tool", "phase_elapsed_ms": 1700000, "total_elapsed_ms": 2016300},
			{"phase": "finalize", "phase_elapsed_ms": 38000, "total_elapsed_ms": 2054300},
		},
		"usage": []map[string]any{
			{"phase": "reasoning", "provider": "anthropic", "model": "claude-opus-5",
				"input_tokens": 900000, "output_tokens": 120000, "cache_read_tokens": 5000000, "cache_write_tokens": 40000},
			{"phase": "tool", "provider": "anthropic", "model": "claude-opus-5",
				"input_tokens": 300000, "output_tokens": 60000, "cache_read_tokens": 2000000, "cache_write_tokens": 10000,
				"cost_usd_ticks": 1234500000},
		},
	})

	req := withURLParam(newRequest(http.MethodGet, "/api/issues/"+issueID+"/task-runs", nil), "id", issueID)
	var runs []AgentTaskResponse
	testutil.Call(t, testHandler.ListTasksByIssue, req).Want(http.StatusOK).JSON(&runs)

	var run *AgentTaskResponse
	for i := range runs {
		if runs[i].ID == taskID {
			run = &runs[i]
		}
	}
	if run == nil {
		t.Fatalf("run %s missing from response", taskID)
	}
	if len(run.PhaseTimings) != 5 {
		t.Fatalf("phase timings = %d, want 5 activity phases: %+v", len(run.PhaseTimings), run.PhaseTimings)
	}
	byPhase := map[string]TaskPhaseTimingData{}
	for _, entry := range run.PhaseTimings {
		byPhase[entry.Phase] = entry
	}
	tool, ok := byPhase["tool"]
	if !ok || tool.Kind != "activity" || tool.PhaseElapsedMs != 1700000 {
		t.Fatalf("tool phase = %+v (ok=%t), want an activity row of 1700000ms", tool, ok)
	}
	if len(run.PhaseMarks) != 2 {
		t.Fatalf("phase marks = %d, want 2 lifecycle marks: %+v", len(run.PhaseMarks), run.PhaseMarks)
	}
	if run.PhaseMarks[0].Phase != "claimed" || run.PhaseMarks[0].Kind != "mark" {
		t.Fatalf("first mark = %+v, want the claimed lifecycle mark", run.PhaseMarks[0])
	}
	if len(run.PhaseUsage) != 2 {
		t.Fatalf("phase usage = %d, want 2 rows: %+v", len(run.PhaseUsage), run.PhaseUsage)
	}
	usageByPhase := map[string]TaskPhaseUsageData{}
	for _, entry := range run.PhaseUsage {
		usageByPhase[entry.Phase] = entry
	}
	reasoning, ok := usageByPhase["reasoning"]
	if !ok || reasoning.InputTokens != 900000 || reasoning.OutputTokens != 120000 {
		t.Fatalf("reasoning usage = %+v (ok=%t), want the measured deltas", reasoning, ok)
	}
	// The provider reported no price for this phase, so it must stay unknown
	// rather than become a zero the client would read as "free".
	if reasoning.CostUsdTicks != nil {
		t.Fatalf("reasoning cost = %d, want nil (provider reported none)", *reasoning.CostUsdTicks)
	}
	toolUsage, ok := usageByPhase["tool"]
	if !ok || toolUsage.CostUsdTicks == nil || *toolUsage.CostUsdTicks != 1234500000 {
		t.Fatalf("tool usage cost = %+v (ok=%t), want 1234500000", toolUsage, ok)
	}
}

// A re-report must replace, never accumulate. The daemon posts deltas it already
// accumulated, so a retried terminal report that added would double-count the
// phase's time and tokens.
func TestReportTaskPhasesOverwritesInsteadOfAccumulating(t *testing.T) {
	issueID := dbfx.Issue(t, "phase overwrite")
	agentID := dbfx.Agent(t, "phase overwrite agent", testRuntimeID)
	taskID := dbfx.Task(t, agentID, testutil.Cols{"issue_id": issueID, "runtime_id": testRuntimeID, "status": "completed"})

	report := func(elapsed, input int) {
		t.Helper()
		req := withURLParam(newOwnerDaemonRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/phases", map[string]any{
			"timings": []map[string]any{{"phase": "tool", "phase_elapsed_ms": elapsed, "total_elapsed_ms": elapsed}},
			"usage": []map[string]any{{"phase": "tool", "provider": "anthropic", "model": "m", "input_tokens": input}},
		}), "taskId", taskID)
		testutil.Call(t, testHandler.ReportTaskPhases, req).Want(http.StatusOK)
	}
	report(1000, 100)
	report(2500, 250)

	req := withURLParam(newRequest(http.MethodGet, "/api/issues/"+issueID+"/task-runs", nil), "id", issueID)
	var runs []AgentTaskResponse
	testutil.Call(t, testHandler.ListTasksByIssue, req).Want(http.StatusOK).JSON(&runs)
	for _, run := range runs {
		if run.ID != taskID {
			continue
		}
		if len(run.PhaseTimings) != 1 || run.PhaseTimings[0].PhaseElapsedMs != 2500 {
			t.Fatalf("phase timings = %+v, want the second report's 2500ms alone", run.PhaseTimings)
		}
		if len(run.PhaseUsage) != 1 || run.PhaseUsage[0].InputTokens != 250 {
			t.Fatalf("phase usage = %+v, want the second report's 250 tokens alone", run.PhaseUsage)
		}
	}
}

// A historical run has no phase rows and must come back with the fields absent
// entirely. An empty array would read as "collected and empty", which is the
// exact fabrication the acceptance criteria forbid.
func TestListTasksByIssueOmitsPhasesForHistoricalRuns(t *testing.T) {
	issueID := dbfx.Issue(t, "phase historical")
	agentID := dbfx.Agent(t, "phase historical agent", testRuntimeID)
	taskID := dbfx.Task(t, agentID, testutil.Cols{"issue_id": issueID, "runtime_id": testRuntimeID, "status": "completed"})

	req := withURLParam(newRequest(http.MethodGet, "/api/issues/"+issueID+"/task-runs", nil), "id", issueID)
	var raw []map[string]any
	testutil.Call(t, testHandler.ListTasksByIssue, req).Want(http.StatusOK).JSON(&raw)
	for _, run := range raw {
		if run["id"] != taskID {
			continue
		}
		for _, key := range []string{"phase_timings", "phase_marks", "phase_usage"} {
			if _, present := run[key]; present {
				t.Fatalf("historical run serialises %q = %v; want it omitted so the client reads 'not reported'", key, run[key])
			}
		}
		return
	}
	t.Fatalf("run %s missing from response", taskID)
}

// A coordination read must not carry phase data: it answers "who is here now",
// not "how was this run spent", and hydrating phases would pay the full-history
// cost the active filter exists to avoid.
func TestListTasksByIssueActiveOmitsPhases(t *testing.T) {
	issueID := dbfx.Issue(t, "phase active")
	agentID := dbfx.Agent(t, "phase active agent", testRuntimeID)
	taskID := dbfx.Task(t, agentID, testutil.Cols{"issue_id": issueID, "runtime_id": testRuntimeID, "status": "running"})
	req := withURLParam(newOwnerDaemonRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/phases", map[string]any{
		"timings": []map[string]any{{"phase": "tool", "phase_elapsed_ms": 10, "total_elapsed_ms": 10}},
	}), "taskId", taskID)
	testutil.Call(t, testHandler.ReportTaskPhases, req).Want(http.StatusOK)

	activeReq := withURLParam(newRequest(http.MethodGet, "/api/issues/"+issueID+"/task-runs?active=true", nil), "id", issueID)
	var runs []AgentTaskResponse
	testutil.Call(t, testHandler.ListTasksByIssue, activeReq).Want(http.StatusOK).JSON(&runs)
	if len(runs) != 1 {
		t.Fatalf("active runs = %d, want 1", len(runs))
	}
	if len(runs[0].PhaseTimings) != 0 {
		t.Fatalf("active read carried phase timings %+v; the coordination path must not query them", runs[0].PhaseTimings)
	}

	historyReq := withURLParam(newRequest(http.MethodGet, "/api/issues/"+issueID+"/task-runs", nil), "id", issueID)
	var history []AgentTaskResponse
	testutil.Call(t, testHandler.ListTasksByIssue, historyReq).Want(http.StatusOK).JSON(&history)
	if len(history) != 1 || len(history[0].PhaseTimings) != 1 {
		t.Fatalf("history read lost its phase timings: %+v", history)
	}
}

// A daemon that owns no task must not be able to write another workspace's
// phase rows. The request is authenticated as a user who is not the runtime
// owner, which is what requireDaemonTaskAccessWithWorkspace gates on.
func TestReportTaskPhasesRejectsForeignTask(t *testing.T) {
	issueID := dbfx.Issue(t, "phase foreign")
	agentID := dbfx.Agent(t, "phase foreign agent", testRuntimeID)
	taskID := dbfx.Task(t, agentID, testutil.Cols{"issue_id": issueID, "runtime_id": testRuntimeID, "status": "running"})
	otherWorkspace := dbfx.Workspace(t, "phase foreign workspace", "phase-foreign")
	outsiderID := dbfx.User(t, "Phase Outsider", "phase-outsider@multica.ai")

	req := withURLParam(newRequestAs(outsiderID, http.MethodPost, "/api/daemon/tasks/"+taskID+"/phases", map[string]any{
		"timings": []map[string]any{{"phase": "tool", "phase_elapsed_ms": 10, "total_elapsed_ms": 10}},
	}), "taskId", taskID)
	req.Header.Set("X-Workspace-ID", otherWorkspace)
	// A denial may be 403 (workspace known, access refused) or 404 (the caller
	// cannot even see the task). Both are refusals; what matters is that nothing
	// was written.
	response := testutil.Call(t, testHandler.ReportTaskPhases, req)
	if code := response.Code; code != http.StatusForbidden && code != http.StatusNotFound {
		t.Fatalf("foreign phase report = %d, want 403 or 404", code)
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM task_phase_timing WHERE task_id = $1`, taskID); n != 0 {
		t.Fatalf("a refused phase report wrote %d rows", n)
	}
}

// A phase name this server has never heard of must be stored, not rejected: a
// newer daemon's phase is real measurement, and dropping it would silently
// shrink the reported run time.
func TestReportTaskPhasesAcceptsUnknownPhaseNames(t *testing.T) {
	issueID := dbfx.Issue(t, "phase unknown")
	agentID := dbfx.Agent(t, "phase unknown agent", testRuntimeID)
	taskID := dbfx.Task(t, agentID, testutil.Cols{"issue_id": issueID, "runtime_id": testRuntimeID, "status": "completed"})

	req := withURLParam(newOwnerDaemonRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/phases", map[string]any{
		"timings": []map[string]any{{"phase": "future_phase", "phase_elapsed_ms": 42, "total_elapsed_ms": 42}},
	}), "taskId", taskID)
	testutil.Call(t, testHandler.ReportTaskPhases, req).Want(http.StatusOK)

	listReq := withURLParam(newRequest(http.MethodGet, "/api/issues/"+issueID+"/task-runs", nil), "id", issueID)
	var runs []AgentTaskResponse
	testutil.Call(t, testHandler.ListTasksByIssue, listReq).Want(http.StatusOK).JSON(&runs)
	for _, run := range runs {
		if run.ID == taskID && len(run.PhaseTimings) == 1 && run.PhaseTimings[0].Phase == "future_phase" {
			return
		}
	}
	t.Fatalf("unknown phase was dropped: %+v", runs)
}

// An empty report is a no-op, not an error: a run that measured nothing must be
// able to say so without the server treating it as a bad request.
func TestReportTaskPhasesAcceptsEmptyReport(t *testing.T) {
	issueID := dbfx.Issue(t, "phase empty")
	agentID := dbfx.Agent(t, "phase empty agent", testRuntimeID)
	taskID := dbfx.Task(t, agentID, testutil.Cols{"issue_id": issueID, "runtime_id": testRuntimeID, "status": "running"})

	req := withURLParam(newOwnerDaemonRequest(http.MethodPost, "/api/daemon/tasks/"+taskID+"/phases", map[string]any{}), "taskId", taskID)
	testutil.Call(t, testHandler.ReportTaskPhases, req).Want(http.StatusOK)
}
