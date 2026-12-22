package handler

import (
	"net/http"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func readWorkloadPeriod(t *testing.T, userID, project string) DashboardWorkloadResponse {
	t.Helper()
	path := "/api/dashboard/workload?from=2024-02-26T00:00:00Z&to=2024-03-04T00:00:00Z&tz=UTC"
	if project != "" {
		path += "&project_id=" + project
	}
	return testutil.Decode[DashboardWorkloadResponse](t, testHandler.GetDashboardWorkload, asUser(newRequest(http.MethodGet, path, nil), userID), http.StatusOK)
}

func TestWorkloadCalendarCutoff(t *testing.T) {
	for _, dates := range [][2]string{
		{"2024-03-10T08:00:00Z", "2024-03-11T07:00:00Z"},
		{"2024-11-03T07:00:00Z", "2024-11-04T08:00:00Z"},
	} {
		req := newRequest("GET", "/api/dashboard/workload?from="+dates[0]+"&to="+dates[1], nil)
		if _, _, days, ok := parseWorkloadWindow(req, "America/Los_Angeles"); !ok || days != 1 {
			t.Fatalf("expected one local day %v, got %d %v", dates, days, ok)
		}
	}
	now := pinDayWindowClock(t, time.Date(2024, 3, 1, 15, 0, 0, 0, time.UTC))
	got := readWorkloadPeriod(t, testUserID, "")
	if got.To != now.Format(time.RFC3339Nano) || got.GeneratedAt != got.To {
		t.Fatalf("report includes future days: %s %s", got.To, got.GeneratedAt)
	}
	for _, q := range []string{"project_id=not-a-project", "from=2024-04-01T00:00:00Z&to=2024-04-02T00:00:00Z"} {
		testutil.Call(t, testHandler.GetDashboardWorkload, newRequest("GET", "/api/dashboard/workload?"+q, nil)).Want(http.StatusBadRequest)
	}
}

func TestWorkloadCohortsAttributionAndPrivacy(t *testing.T) {
	createTestCustomStatus(t, "workload_shipped", "done")
	project := newDeliveryProject(t, "Visible report", nil, "workspace")
	other := newDeliveryMember(t, "member")
	runtime := dbfx.Runtime(t, "Usage test")
	agent := dbfx.Agent(t, "Task origin", runtime)
	start := time.Date(2024, 2, 26, 0, 0, 0, 0, time.UTC)
	stop := start.AddDate(0, 0, 7)
	issue := func(title, status string, created time.Time, over testutil.Cols) string {
		over["created_at"] = created
		over["status"] = status
		over["project_id"] = project
		return dbfx.Issue(t, title, over)
	}
	transition := func(id, from, to string, at time.Time) {
		dbfx.Insert(t, "activity_log", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": id, "action": "status_changed", "created_at": at, "details": `{"from":"` + from + `","to":"` + to + `"}`})
	}
	old := issue("Twice delivered", "workload_shipped", start.Add(-time.Hour), testutil.Cols{})
	transition(old, "todo", "workload_shipped", start)
	transition(old, "workload_shipped", "in_progress", start.Add(time.Hour))
	transition(old, "in_progress", "workload_shipped", stop.Add(-time.Microsecond))
	// A person created the next two issues directly. Today's status differs
	// from the state at the cutoff, in both directions.
	late := issue("Done afterwards", "done", start, testutil.Cols{})
	transition(late, "todo", "done", stop)
	early := issue("Born done", "in_progress", start, testutil.Cols{"requester_user_id": other})
	transition(early, "done", "in_progress", stop.Add(time.Hour))
	dbfx.Insert(t, "activity_log", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": old, "action": "issue_reviewed", "details": `{"decision":"return"}`, "created_at": start})
	issue("No human requester", "done", start, testutil.Cols{"creator_type": "agent", "creator_id": agent})
	issue("Later work", "done", stop, testutil.Cols{})
	result := readWorkloadPeriod(t, testUserID, project)
	total := result.Totals
	if total.IssuesCreated != 3 || total.IssuesCompleted != 3 || total.IssuesCarried != 1 || total.IssuesDone != 2 || total.IssuesActive != 1 || total.IssuesReopened != 1 || total.ReviewReturns != 1 || total.Members != int64(len(result.People)) ||
		result.Unattributed == nil || result.Unattributed.IssuesCompleted != 1 {
		t.Fatalf("period totals %+v, unattributed %+v", total, result.Unattributed)
	}
	var seen int
	for _, row := range result.People {
		switch row.UserID {
		case testUserID:
			seen++
			if row.IssuesCreated != 1 || row.IssuesDone != 0 || row.IssuesCarried != 1 || row.IssuesCompleted != 1 || row.IssuesActive != 1 || row.ReviewReturns != 1 {
				t.Fatalf("direct work %+v", row)
			}
			// The weighted done score follows the state at the cutoff, like
			// IssuesDone: "Done afterwards" was still open then.
			if row.PriorityScoreDone != 0 {
				t.Fatalf("direct work done score %d, want 0", row.PriorityScoreDone)
			}
		case other:
			seen++
			if row.IssuesCreated != 1 || row.IssuesDone != 1 || row.IssuesCarried != 0 || row.IssuesCompleted != 1 {
				t.Fatalf("requester %+v", row)
			}
			// "Born done" was done at the cutoff and reopened only later.
			if row.PriorityScoreDone != row.PriorityScore || row.PriorityScore == 0 {
				t.Fatalf("requester done score %d of %d", row.PriorityScoreDone, row.PriorityScore)
			}
		}
	}
	if seen != 2 {
		t.Fatalf("missing roster entries")
	}
	secret := newDeliveryProject(t, "Private report", nil, "private")
	addProjectMemberRow(t, secret, testUserID)
	private := dbfx.Issue(t, "Secret", testutil.Cols{"project_id": secret, "status": "done", "created_at": start})
	dbfx.Comment(t, private, "Hidden", testutil.Cols{"created_at": start})
	task := dbfx.Task(t, agent, testutil.Cols{"runtime_id": runtime, "issue_id": private, "created_at": start})
	dbfx.Insert(t, "task_usage", testutil.Cols{"task_id": task, "provider": "test", "model": "qa", "created_at": start, "cost_usd_ticks": 100})
	hidden := readWorkloadPeriod(t, other, secret)
	if hidden.Totals.WorkloadMeasures != (WorkloadMeasures{}) || len(hidden.Projects) != 0 || hidden.Unattributed != nil {
		t.Fatalf("private work counted: %+v", hidden)
	}
	visible := readWorkloadPeriod(t, testUserID, secret)
	if visible.Totals.Comments != 1 || visible.Totals.IssuesCreated != 1 || visible.Totals.CostUsdTicks != 100 {
		t.Fatalf("visibility removed access from the project member: %+v", visible)
	}
}

// The daily series counts completion events while the roster counts tasks: a
// task completed, reopened and completed again is two completions of one task,
// and a task created as done is a completed task without a completion event.
func TestWorkloadDailyCompletionsCountEvents(t *testing.T) {
	project := newDeliveryProject(t, "Completion events", nil, "workspace")
	start := time.Date(2024, 2, 26, 0, 0, 0, 0, time.UTC)
	transition := func(id, from, to string, at time.Time) {
		dbfx.Insert(t, "activity_log", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": id, "action": "status_changed", "created_at": at, "details": `{"from":"` + from + `","to":"` + to + `"}`})
	}
	// Carried over from before the window, so only the daily series shows the
	// day it was finished.
	twice := dbfx.Issue(t, "Completed twice", testutil.Cols{"project_id": project, "status": "done", "created_at": start.Add(-time.Hour)})
	transition(twice, "todo", "done", start.Add(time.Hour))
	transition(twice, "done", "in_progress", start.Add(2*time.Hour))
	transition(twice, "in_progress", "done", start.Add(3*time.Hour))
	dbfx.Issue(t, "Born done", testutil.Cols{"project_id": project, "status": "done", "created_at": start.Add(24 * time.Hour)})

	resp := readWorkloadPeriod(t, testUserID, project)
	if resp.Totals.IssuesCompleted != 2 {
		t.Fatalf("issues_completed = %d, want 2 distinct tasks", resp.Totals.IssuesCompleted)
	}
	if len(resp.Daily) < 2 {
		t.Fatalf("daily series has %d points", len(resp.Daily))
	}
	first, second := resp.Daily[0], resp.Daily[1]
	if first.Date != "2024-02-26" || first.Completed != 2 || first.Reopened != 1 || first.Created != 0 {
		t.Errorf("first day = %+v, want 2 completions, 1 reopening and nothing created", first)
	}
	if second.Completed != 0 || second.Created != 1 {
		t.Errorf("second day = %+v, want 1 created and no completion event", second)
	}
}

// Agent-created tasks carry no requester_user_id, but they were asked for by a
// person. The board attributes them to the human behind the task's first run,
// or the origin task that created it, instead of dropping them into 未归属.
// Only work with no human behind it at all stays unattributed.
func TestWorkloadAttributesAgentCreatedIssuesToTheHumanBehindThem(t *testing.T) {
	project := newDeliveryProject(t, "Agent-created attribution", nil, "workspace")
	other := newDeliveryMember(t, "member")
	runtime := dbfx.Runtime(t, "Attribution runtime")
	agent := dbfx.Agent(t, "Attribution agent", runtime)
	start := time.Date(2024, 2, 27, 12, 0, 0, 0, time.UTC)

	// Created by the agent during a chat initiated by the member, with a run
	// on the issue whose originator is that member.
	firstRunIssue := dbfx.Issue(t, "Agent task with first run", testutil.Cols{
		"project_id": project, "status": "in_progress", "created_at": start,
		"creator_type": "agent", "creator_id": agent,
	})
	dbfx.Task(t, agent, testutil.Cols{
		"issue_id": firstRunIssue, "runtime_id": runtime, "status": "completed",
		"created_at": start, "started_at": start, "completed_at": start.Add(time.Minute),
		"originator_user_id": other, "accountable_user_id": other,
	})
	// Created by the agent from an origin task, before any run was queued on
	// the issue itself.
	originTaskID := dbfx.Task(t, agent, testutil.Cols{
		"runtime_id": runtime, "status": "completed", "created_at": start,
		"originator_user_id": other, "accountable_user_id": other,
	})
	originIssue := dbfx.Issue(t, "Agent task from origin", testutil.Cols{
		"project_id": project, "status": "todo", "created_at": start,
		"creator_type": "agent", "creator_id": agent,
		"origin_type": "agent_create", "origin_id": originTaskID,
	})
	// No requester, no run, no origin task: truly unattributed.
	ownerless := dbfx.Issue(t, "Ownerless agent task", testutil.Cols{
		"project_id": project, "status": "done", "created_at": start,
		"creator_type": "agent", "creator_id": agent,
	})

	result := readWorkloadPeriod(t, testUserID, project)
	var row *DashboardWorkloadPerson
	for i := range result.People {
		if result.People[i].UserID == other {
			row = &result.People[i]
		}
	}
	if row == nil {
		t.Fatalf("roster has no row for the requesting member: %+v", result.People)
	}
	if row.IssuesCreated != 2 || row.IssuesActive != 2 {
		t.Fatalf("member row %+v, want both agent tasks attributed", *row)
	}
	recent := map[string]bool{}
	for _, issue := range row.RecentIssues {
		recent[issue.ID] = true
	}
	if !recent[firstRunIssue] || !recent[originIssue] {
		t.Fatalf("recent_issues %+v, want both agent tasks", row.RecentIssues)
	}
	if result.Unattributed == nil || result.Unattributed.IssuesCreated != 1 || result.Unattributed.IssuesCompleted != 1 {
		t.Fatalf("unattributed %+v, want only the ownerless task", result.Unattributed)
	}
	if result.Unattributed.IssuesCreated > 1 {
		t.Fatalf("agent-created tasks leaked into unattributed: %+v", *result.Unattributed)
	}
	_ = ownerless
}

func TestWorkloadCostsAndCoverage(t *testing.T) {
	p := newDeliveryProject(t, "Cost report", nil, "workspace")
	runtime := dbfx.Runtime(t, "Workload coverage")
	agent := dbfx.Agent(t, "Workload coverage", runtime)
	stamp := time.Date(2024, 2, 29, 12, 0, 0, 0, time.UTC)
	id := dbfx.Issue(t, "Manual", testutil.Cols{"project_id": p, "created_at": stamp})
	task := func(status string, created time.Time) string {
		return dbfx.Task(t, agent, testutil.Cols{"issue_id": id, "runtime_id": runtime, "status": status, "created_at": created,
			"started_at": created, "completed_at": created.Add(time.Minute)})
	}
	usage := func(taskID, model string, cost any) {
		dbfx.Insert(t, "task_usage", testutil.Cols{"task_id": taskID, "provider": "test", "model": model, "created_at": stamp, "cost_usd_ticks": cost,
			"input_tokens": 80, "output_tokens": 10, "cache_read_tokens": 5, "cache_write_tokens": 5})
	}
	failed := task("failed", stamp)
	usage(failed, "priced", 1250000000)
	usage(failed, "unknown", nil)
	usage(task("completed", stamp), "free", 0)
	usage(task("completed", stamp.AddDate(0, 0, -7)), "late report", 2500000000)
	task("cancelled", stamp)
	task("completed", time.Date(2024, 3, 3, 23, 59, 50, 0, time.UTC))
	data := readWorkloadPeriod(t, testUserID, p)
	total := data.Totals
	cost := WorkloadCost{Tokens: 400, CostUsdTicks: 3750000000, PricedRecords: 3, UnpricedRecords: 1, UnpricedTokens: 100, FailedTokens: 200, FailedPricedRecords: 1, FailedCostUsdTicks: 1250000000}
	if total.Runs != 4 || total.RunsRunning != 1 || total.RunsSucceeded != 1 || total.RunsUnreported != 1 || total.RunsTimed != 3 || total.RunSeconds != 180 || total.WorkloadCost != cost {
		t.Fatalf("missing/late/zero-price records: %+v", total)
	}
	if len(data.Projects) != 1 || data.Projects[0].ProjectID == nil || *data.Projects[0].ProjectID != p || data.Projects[0].WorkloadCost != cost {
		t.Fatalf("project spend: %+v", data.Projects)
	}
	if len(data.People) == 0 || data.People[0].UserID != testUserID || data.People[0].WorkloadCost != cost {
		t.Fatal("member costs differ from project costs")
	}
}

func TestWorkloadUsageByModel(t *testing.T) {
	p := newDeliveryProject(t, "Usage by model", nil, "workspace")
	runtime := dbfx.Runtime(t, "Workload usage models")
	agent := dbfx.Agent(t, "Workload usage models", runtime)
	stamp := time.Date(2024, 2, 29, 12, 0, 0, 0, time.UTC)
	id := dbfx.Issue(t, "Usage model issue", testutil.Cols{"project_id": p, "created_at": stamp})
	task := func(status string) string {
		return dbfx.Task(t, agent, testutil.Cols{"issue_id": id, "runtime_id": runtime, "status": status, "created_at": stamp,
			"started_at": stamp, "completed_at": stamp.Add(time.Minute)})
	}
	failed := task("failed")
	completed := task("completed")
	usage := func(taskID, provider, model string, tokens, cost any) {
		cols := testutil.Cols{"task_id": taskID, "provider": provider, "model": model, "created_at": stamp}
		if tokens, ok := tokens.(int); ok {
			cols["input_tokens"], cols["output_tokens"] = tokens, tokens
		}
		if cost != nil {
			cols["cost_usd_ticks"] = cost
		}
		dbfx.Insert(t, "task_usage", cols)
	}
	usage(failed, "Anthropic", "claude-opus-5", 40, nil)
	usage(completed, "OpenAI", "gpt-5.6-sol", 30, 1250000000)

	data := readWorkloadPeriod(t, testUserID, p)
	if len(data.UsageByModel) != 2 {
		t.Fatalf("usage rows = %+v", data.UsageByModel)
	}
	byModel := map[string]WorkloadUsageRow{}
	for _, row := range data.UsageByModel {
		if row.ProjectID == nil || *row.ProjectID != p || row.UserID != testUserID {
			t.Fatalf("row subject = %+v", row)
		}
		byModel[row.Provider+":"+row.Model] = row
	}
	claude, ok := byModel["anthropic:claude-opus-5"]
	if !ok || !claude.Failed || claude.InputTokens != 40 || claude.OutputTokens != 40 ||
		claude.UncostedInputTokens != 40 || claude.UncostedOutputTokens != 40 || claude.CostUSDTicks != 0 ||
		claude.Records != 1 || claude.UncostedRecords != 1 {
		t.Fatalf("claude row = %+v", claude)
	}
	openai, ok := byModel["openai:gpt-5.6-sol"]
	if !ok || openai.Failed || openai.InputTokens != 30 || openai.CostUSDTicks != 1250000000 ||
		openai.UncostedInputTokens != 0 || openai.UncostedOutputTokens != 0 ||
		openai.Records != 1 || openai.UncostedRecords != 0 {
		t.Fatalf("openai row = %+v", openai)
	}

	// A project filter must not leak another project's usage.
	other := newDeliveryProject(t, "Other usage by model", nil, "workspace")
	otherIssue := dbfx.Issue(t, "Other usage model issue", testutil.Cols{"project_id": other, "created_at": stamp})
	otherTask := dbfx.Task(t, agent, testutil.Cols{"issue_id": otherIssue, "runtime_id": runtime, "status": "completed", "created_at": stamp,
		"started_at": stamp, "completed_at": stamp.Add(time.Minute)})
	dbfx.Insert(t, "task_usage", testutil.Cols{"task_id": otherTask, "provider": "anthropic", "model": "claude-opus-5", "created_at": stamp, "input_tokens": 7})
	filtered := readWorkloadPeriod(t, testUserID, p)
	if len(filtered.UsageByModel) != 2 {
		t.Fatalf("project filter leaked usage: %+v", filtered.UsageByModel)
	}
}
