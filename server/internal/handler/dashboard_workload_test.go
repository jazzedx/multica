package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/testutil"
)

// TestParseWorkloadWindow pins the window contract: `days=N` opens exactly N
// calendar days in the viewer's zone, an explicit from/to pair overrides it,
// and a malformed, partial, inverted or over-long range is rejected instead of
// silently widened. A report that quietly covers the wrong days is worse than
// one that fails, so these cases return ok=false rather than a default.
func TestParseWorkloadWindow(t *testing.T) {
	tests := []struct {
		name    string
		query   string
		wantOK  bool
		wantDay int
	}{
		{name: "default days", query: "", wantOK: true, wantDay: 30},
		{name: "explicit days", query: "?days=7&tz=UTC", wantOK: true, wantDay: 7},
		{name: "days over the ceiling falls back", query: "?days=9999&tz=UTC", wantOK: true, wantDay: 30},
		{name: "valid range", query: "?from=2026-01-01T00:00:00Z&to=2026-01-08T00:00:00Z", wantOK: true, wantDay: 7},
		{
			name:   "range with a partial day rounds up",
			query:  "?from=2026-01-01T00:00:00Z&to=2026-01-02T06:00:00Z",
			wantOK: true, wantDay: 2,
		},
		{name: "from without to", query: "?from=2026-01-01T00:00:00Z", wantOK: false},
		{name: "to without from", query: "?to=2026-01-08T00:00:00Z", wantOK: false},
		{name: "malformed from", query: "?from=yesterday&to=2026-01-08T00:00:00Z", wantOK: false},
		{
			name:   "inverted range",
			query:  "?from=2026-01-08T00:00:00Z&to=2026-01-01T00:00:00Z",
			wantOK: false,
		},
		{
			name:   "range wider than the ceiling",
			query:  "?from=2024-01-01T00:00:00Z&to=2026-01-01T00:00:00Z",
			wantOK: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/dashboard/workload"+tt.query, nil)
			since, until, days, ok := parseWorkloadWindow(req, "UTC")
			if ok != tt.wantOK {
				t.Fatalf("ok = %v, want %v", ok, tt.wantOK)
			}
			if !ok {
				return
			}
			if days != tt.wantDay {
				t.Errorf("days = %d, want %d", days, tt.wantDay)
			}
			if !until.After(since) {
				t.Errorf("window is empty: since=%s until=%s", since, until)
			}
		})
	}
}

// TestGetDashboardWorkloadRejectsBadWindows proves the handler surfaces a 400
// rather than reading a default window when the caller's range is unusable.
func TestGetDashboardWorkloadRejectsBadWindows(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	for _, query := range []string{
		"?from=2026-01-01T00:00:00Z",
		"?from=nope&to=2026-01-08T00:00:00Z",
		"?from=2026-01-08T00:00:00Z&to=2026-01-01T00:00:00Z",
	} {
		w := httptest.NewRecorder()
		testHandler.GetDashboardWorkload(w, newRequest(http.MethodGet, "/api/dashboard/workload"+query, nil))
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400: %s", query, w.Code, w.Body.String())
		}
	}
}

// TestGetDashboardWorkloadAttributesToRequester proves the roster is keyed by
// the person a task answers to, not by the agent that ran it: issues, comments,
// runs and tokens created by this test move the requesting member's row by
// exactly the fixture's size and nobody else's.
func TestGetDashboardWorkloadAttributesToRequester(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	// A VM and its host can have different clocks. Use the same instant
	// for every fixture, strictly inside the request's half-open window.
	now := pinDayWindowClock(t, time.Now().UTC())
	stamp := now.Add(-3 * time.Minute)

	var agentID, runtimeID string
	dbfx.QueryRow(t, `
		SELECT id, runtime_id FROM agent
		WHERE workspace_id = $1 AND runtime_id IS NOT NULL
		LIMIT 1
	`, testWorkspaceID).Scan(&agentID, &runtimeID)

	readRow := func() DashboardWorkloadPerson {
		t.Helper()
		w := httptest.NewRecorder()
		testHandler.GetDashboardWorkload(w, newRequest(http.MethodGet, "/api/dashboard/workload?days=30&tz=UTC", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", w.Code, w.Body.String())
		}
		var resp DashboardWorkloadResponse
		if err := json.NewDecoder(w.Body).Decode(&resp); err != nil {
			t.Fatalf("decode: %v", err)
		}
		for _, person := range resp.People {
			if person.UserID == testUserID {
				return person
			}
		}
		t.Fatalf("roster has no row for the fixture member %s", testUserID)
		return DashboardWorkloadPerson{}
	}

	before := readRow()

	activeIssue := dbfx.Issue(t, "workload active", testutil.Cols{
		"status":            "in_progress",
		"created_at":        stamp,
		"requester_user_id": testUserID,
	})
	doneIssue := dbfx.Issue(t, "workload done", testutil.Cols{
		"status":            "done",
		"created_at":        stamp,
		"requester_user_id": testUserID,
	})
	// The completed task exists only to make the completion metric observable;
	// it carries no run of its own.
	_ = doneIssue
	dbfx.Comment(t, activeIssue, "workload comment", testutil.Cols{"created_at": stamp})
	taskID := dbfx.Task(t, agentID, testutil.Cols{
		"issue_id":     activeIssue,
		"runtime_id":   runtimeID,
		"status":       "failed",
		"started_at":   stamp,
		"completed_at": now.Add(-time.Minute),
		"created_at":   stamp,
	})
	dbfx.Exec(t, `
		INSERT INTO task_usage (task_id, provider, model, input_tokens, output_tokens, created_at)
		VALUES ($1, 'claude', 'claude-3-5-sonnet', 100, 50, $2)
	`, taskID, stamp)
	dbfx.Cleanup(t, `DELETE FROM task_usage WHERE task_id = $1`, taskID)

	after := readRow()

	checks := []struct {
		name string
		got  int64
		want int64
	}{
		{"issues_created", after.IssuesCreated - before.IssuesCreated, 2},
		{"issues_done", after.IssuesDone - before.IssuesDone, 1},
		{"issues_active", after.IssuesActive - before.IssuesActive, 1},
		{"comments", after.Comments - before.Comments, 1},
		{"runs", after.Runs - before.Runs, 1},
		{"runs_failed", after.RunsFailed - before.RunsFailed, 1},
		{"agents", after.Agents - before.Agents, 1},
		{"tokens", after.Tokens - before.Tokens, 150},
	}
	for _, check := range checks {
		if check.got != check.want {
			t.Errorf("%s delta = %d, want %d", check.name, check.got, check.want)
		}
	}
	// Two minutes between started_at and completed_at.
	if delta := after.RunSeconds - before.RunSeconds; delta < 120 || delta > 180 {
		t.Errorf("run_seconds delta = %d, want ~120", delta)
	}

	// The roster covers every member even with no activity in the window.
	w := httptest.NewRecorder()
	testHandler.GetDashboardWorkload(w, newRequest(http.MethodGet, "/api/dashboard/workload?days=30&tz=UTC", nil))
	var resp DashboardWorkloadResponse
	if err := json.NewDecoder(w.Body).Decode(&resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if resp.Totals.Members != int64(len(resp.People)) || resp.Totals.Members == 0 {
		t.Errorf("totals.members = %d, people = %d", resp.Totals.Members, len(resp.People))
	}
	if resp.From == "" || resp.To == "" || resp.Days != 30 {
		t.Errorf("window echo = %+v", resp)
	}

	// A custom range narrows the same data: the fixtures were created now, so
	// yesterday-only must not see them.
	q := url.Values{}
	q.Set("from", time.Now().Add(-48*time.Hour).UTC().Format(time.RFC3339))
	q.Set("to", time.Now().Add(-24*time.Hour).UTC().Format(time.RFC3339))
	w2 := httptest.NewRecorder()
	testHandler.GetDashboardWorkload(w2, newRequest(http.MethodGet, "/api/dashboard/workload?"+q.Encode(), nil))
	if w2.Code != http.StatusOK {
		t.Fatalf("custom range status = %d: %s", w2.Code, w2.Body.String())
	}
	var narrowed DashboardWorkloadResponse
	if err := json.NewDecoder(w2.Body).Decode(&narrowed); err != nil {
		t.Fatalf("decode narrowed: %v", err)
	}
	for _, person := range narrowed.People {
		if person.UserID == testUserID && person.IssuesCreated != 0 {
			t.Errorf("issues_created in a past-only window = %d, want 0", person.IssuesCreated)
		}
	}
}

// Two links to one change must not multiply either person's totals. Two
// different changes of the same size must both survive de-duplication.
func TestDashboardWorkloadSharedChanges(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	other := dbfx.User(t, "Report collaborator", "report-"+testWorkspaceID+"@example.test")
	dbfx.Member(t, testWorkspaceID, other, "member")
	one := dbfx.Issue(t, "One", testutil.Cols{"requester_user_id": testUserID})
	two := dbfx.Issue(t, "Two", testutil.Cols{"requester_user_id": testUserID})
	three := dbfx.Issue(t, "Three", testutil.Cols{"requester_user_id": other})
	when := time.Date(2024, 2, 2, 12, 0, 0, 0, time.UTC)
	add := func(github bool, number int, workspace string, issues ...string) {
		t.Helper()
		prTable, linkTable := "github_pull_request", "issue_pull_request"
		fields := testutil.Cols{
			"workspace_id": workspace, "repo_owner": "example", "repo_name": "report-" + testWorkspaceID,
			"pr_number": number, "title": "Change", "state": "merged", "html_url": "https://example.test/pr",
			"pr_created_at": when, "pr_updated_at": when, "merged_at": when, "additions": 100, "deletions": 20,
		}
		if github {
			fields["installation_id"] = 123
		} else {
			prTable, linkTable = "vcs_pull_request", "issue_vcs_pull_request"
			fields["connection_id"] = testutil.Raw("gen_random_uuid()")
		}
		pr := dbfx.Insert(t, prTable, fields)
		for _, issue := range issues {
			dbfx.InsertNoID(t, linkTable, testutil.Cols{"issue_id": issue, "pull_request_id": pr}, "issue_id=$1 AND pull_request_id=$2", issue, pr)
		}
	}
	check := func(own, shared, total int64) {
		t.Helper()
		w := httptest.NewRecorder()
		testHandler.GetDashboardWorkload(w, newRequest(http.MethodGet, "/api/dashboard/workload?from=2024-02-02T00:00:00Z&to=2024-02-03T00:00:00Z", nil))
		var resp DashboardWorkloadResponse
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &resp) != nil {
			t.Fatalf("response %d %s", w.Code, w.Body.String())
		}
		want := map[string]int64{testUserID: own, other: shared}
		for _, row := range resp.People {
			if count, ok := want[row.UserID]; ok {
				if row.PRsMerged != count || row.Additions != count*100 || row.Deletions != count*20 {
					t.Errorf("member %s has %d +%d/-%d, want %d changes", row.UserID, row.PRsMerged, row.Additions, row.Deletions, count)
				}
				delete(want, row.UserID)
			}
		}
		if len(want) != 0 || resp.Totals.PRsMerged != total || resp.Totals.Additions != total*100 || resp.Totals.Deletions != total*20 {
			t.Errorf("missing %v, totals %+v, want %d changes", want, resp.Totals, total)
		}
	}
	add(true, 1, testWorkspaceID, one, two)
	check(1, 0, 1)
	add(false, 1, testWorkspaceID, one, two, three)
	check(2, 1, 2)
	add(true, 2, testWorkspaceID, two, three)
	add(false, 3, other, two)
	check(3, 2, 3)
}

func TestDashboardWorkloadRunOutcomes(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	var agentID, runtimeID string
	dbfx.QueryRow(t, `SELECT id, runtime_id FROM agent WHERE workspace_id=$1 AND runtime_id IS NOT NULL LIMIT 1`, testWorkspaceID).Scan(&agentID, &runtimeID)
	when := time.Date(2024, 2, 2, 12, 0, 0, 0, time.UTC)
	for _, status := range []string{"completed", "completed", "failed", "cancelled", "queued", "running"} {
		id := dbfx.Issue(t, "Run "+status, testutil.Cols{"requester_user_id": testUserID})
		dbfx.Task(t, agentID, testutil.Cols{"runtime_id": runtimeID, "issue_id": id, "status": status, "created_at": when})
	}
	w := httptest.NewRecorder()
	testHandler.GetDashboardWorkload(w, newRequest(http.MethodGet, "/api/dashboard/workload?from=2024-02-02T00:00:00Z&to=2024-02-03T00:00:00Z", nil))
	var data DashboardWorkloadResponse
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &data) != nil {
		t.Fatalf("response %d %s", w.Code, w.Body.String())
	}
	total := data.Totals
	if total.Runs != 6 || total.RunsSucceeded != 2 || total.RunsFailed != 1 || total.RunsCancelled != 1 || total.RunsQueued != 1 || total.RunsRunning != 1 {
		t.Errorf("outcomes = %+v", total)
	}
}

// TestGetDashboardWorkloadRecentIssues proves the work-item list ships with the
// roster, is capped, and stays non-nil for a member who has nothing in the
// window — the board renders an empty state rather than guarding for a missing
// field.
func TestGetDashboardWorkloadRecentIssues(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}

	now := pinDayWindowClock(t, time.Now().UTC())
	stamp := now.Add(-time.Hour)
	// Two past the cap so the truncation is observable.
	for index := 0; index < workloadRecentIssueLimit+2; index++ {
		dbfx.Issue(t, "workload recent item", testutil.Cols{
			"status":            "done",
			"requester_user_id": testUserID,
			"created_at":        stamp,
			"updated_at":        now,
		})
	}
	// An open task is what the backlog trend plots; a finished one only shows
	// on the days it was still open, which for these fixtures is none.
	dbfx.Issue(t, "workload open item", testutil.Cols{
		"status":            "in_progress",
		"requester_user_id": testUserID,
		"created_at":        stamp,
		"updated_at":        stamp,
	})

	w := httptest.NewRecorder()
	testHandler.GetDashboardWorkload(w, newRequest(http.MethodGet, "/api/dashboard/workload?days=30&tz=UTC", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body.String())
	}
	var resp DashboardWorkloadResponse
	if err := json.NewDecoder(w.Body).Decode(&resp); err != nil {
		t.Fatalf("decode: %v", err)
	}

	var found bool
	for _, person := range resp.People {
		// Every row ships arrays, never null.
		if person.RecentIssues == nil {
			t.Errorf("recent_issues for %s is nil", person.Name)
		}
		if person.RemainingTrend == nil {
			t.Errorf("remaining_trend for %s is nil", person.Name)
		}
		if person.UserID != testUserID {
			continue
		}
		found = true
		if len(person.RecentIssues) != workloadRecentIssueLimit {
			t.Fatalf("recent_issues = %d, want %d", len(person.RecentIssues), workloadRecentIssueLimit)
		}
		for _, issue := range person.RecentIssues {
			if issue.Identifier == "" || issue.ID == "" || issue.Title == "" {
				t.Errorf("incomplete work item: %+v", issue)
			}
			if issue.StatusCategory != "done" {
				t.Errorf("status_category = %q, want done", issue.StatusCategory)
			}
			if issue.UpdatedAt == "" || issue.CreatedAt == "" {
				t.Errorf("timestamps missing: %+v", issue)
			}
		}
		// Every row carries a full-length series even when nothing is open:
		// the chart draws one line per member, and a short array would bend it.
		if len(person.RemainingTrend) != 30 {
			t.Errorf("remaining_trend = %d points, want 30", len(person.RemainingTrend))
		}
		// The open fixture task is still on the books on the last day, so the
		// series has to end non-zero: a trend that always reads 0 would be
		// indistinguishable from a broken one.
		if last := person.RemainingTrend[len(person.RemainingTrend)-1]; last.Remaining <= 0 {
			t.Errorf("final backlog point = %d, want the open fixture task", last.Remaining)
		}
	}
	if !found {
		t.Fatalf("roster has no row for the fixture member %s", testUserID)
	}
}

// The trend chart reads the total remaining series plus one series per
// project. ProjectTrends must carry full-length, zero-filled series so a
// project with no open work on an early day reads as 0 rather than dropping
// that day from the line.
func TestDashboardWorkloadProjectRemainingTrend(t *testing.T) {
	project := newDeliveryProject(t, "Trend project", nil, "workspace")
	openID := dbfx.Issue(t, "Open trend task", testutil.Cols{
		"project_id": project,
		"status":     "todo",
		"created_at": "2024-02-26T01:00:00Z",
	})
	resp := readWorkloadPeriod(t, testUserID, "")

	var found bool
	for _, trend := range resp.ProjectTrends {
		if trend.ProjectID == nil || *trend.ProjectID != project {
			continue
		}
		found = true
		if trend.Name != "Trend project" {
			t.Errorf("project trend name = %q, want Trend project", trend.Name)
		}
		if len(trend.RemainingTrend) != len(resp.Daily) {
			t.Fatalf("project trend points = %d, want %d (daily dates)", len(trend.RemainingTrend), len(resp.Daily))
		}
		if trend.RemainingTrend[0].Date != resp.Daily[0].Date {
			t.Errorf("first project trend date = %s, want %s", trend.RemainingTrend[0].Date, resp.Daily[0].Date)
		}
		lastDaily := resp.Daily[len(resp.Daily)-1].Date
		if trend.RemainingTrend[len(trend.RemainingTrend)-1].Date != lastDaily {
			t.Errorf("last project trend date = %s, want %s", trend.RemainingTrend[len(trend.RemainingTrend)-1].Date, lastDaily)
		}
		last := trend.RemainingTrend[len(trend.RemainingTrend)-1]
		if last.Remaining < 1 {
			t.Errorf("final project remaining = %d, want the open task %s", last.Remaining, openID)
		}
	}
	if !found {
		t.Fatalf("project %s missing from project_trends (%d entries)", project, len(resp.ProjectTrends))
	}
}

// A finished task leaves the remaining-backlog series on the day it entered
// its closed category, not on its last edit: issue.updated_at moves with any
// later change. Every remaining series (workspace daily, per member, per
// project) must agree.
func TestDashboardWorkloadRemainingUsesCloseTime(t *testing.T) {
	project := newDeliveryProject(t, "Close time project", nil, "workspace")
	transition := func(id, from, to, at string) {
		dbfx.Insert(t, "activity_log", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": id,
			"action": "status_changed", "created_at": at, "details": `{"from":"` + from + `","to":"` + to + `"}`})
	}
	done := dbfx.Issue(t, "Closed then edited", testutil.Cols{"project_id": project, "status": "done",
		"created_at": "2024-02-26T01:00:00Z", "updated_at": "2024-03-01T10:00:00Z"})
	transition(done, "todo", "done", "2024-02-27T10:00:00Z")
	// Moving between closed statuses does not reopen the task.
	cancelled := dbfx.Issue(t, "Closed then cancelled", testutil.Cols{"project_id": project, "status": "cancelled",
		"created_at": "2024-02-26T01:00:00Z", "updated_at": "2024-03-01T10:00:00Z"})
	transition(cancelled, "todo", "done", "2024-02-27T10:00:00Z")
	transition(cancelled, "done", "cancelled", "2024-02-29T10:00:00Z")

	resp := readWorkloadPeriod(t, testUserID, project)
	want := func(date string) int64 {
		if date == "2024-02-26" {
			return 2
		}
		return 0
	}
	if len(resp.Daily) == 0 {
		t.Fatal("no daily series")
	}
	for _, point := range resp.Daily {
		if point.Remaining != want(point.Date) {
			t.Errorf("daily remaining on %s = %d, want %d", point.Date, point.Remaining, want(point.Date))
		}
	}
	check := func(name string, series []DashboardWorkloadTrendPoint) {
		t.Helper()
		if len(series) != len(resp.Daily) {
			t.Fatalf("%s has %d points, want %d", name, len(series), len(resp.Daily))
		}
		for _, point := range series {
			if point.Remaining != want(point.Date) {
				t.Errorf("%s remaining on %s = %d, want %d", name, point.Date, point.Remaining, want(point.Date))
			}
		}
	}
	var member, projectSeen bool
	for _, person := range resp.People {
		if person.UserID == testUserID {
			member = true
			check("member trend", person.RemainingTrend)
		}
	}
	for _, trend := range resp.ProjectTrends {
		if trend.ProjectID != nil && *trend.ProjectID == project {
			projectSeen = true
			check("project trend", trend.RemainingTrend)
		}
	}
	if !member || !projectSeen {
		t.Fatalf("missing member (%v) or project (%v) series", member, projectSeen)
	}
}

// The board queries share one SQL priority-weight and one status-category
// expression. The weight must agree with workloadPriorityWeight, which the
// risk list and the weekly report use in Go.
func TestWorkloadSQLFragmentsMatchGo(t *testing.T) {
	if testPool == nil {
		t.Skip("database not available")
	}
	for _, priority := range []string{"urgent", "high", "medium", "low", "none", "unknown", ""} {
		var got int64
		if err := testPool.QueryRow(t.Context(),
			`SELECT (`+priorityWeightSQL("$1::text")+`)::bigint`, priority).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if want := workloadPriorityWeight(priority); got != want {
			t.Errorf("SQL weight of %q = %d, Go weight = %d", priority, got, want)
		}
	}
	categories := map[string]string{
		"done": "done", "cancelled": "closed", "in_progress": "started", "in_review": "started",
		"blocked": "started", "todo": "unstarted", "backlog": "unstarted",
	}
	for status, want := range categories {
		var got string
		if err := testPool.QueryRow(t.Context(),
			`SELECT `+issueCategorySQL("$1::text", "NULL::text"), status).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("category of %q = %q, want %q", status, got, want)
		}
	}
	var catalog string
	if err := testPool.QueryRow(t.Context(),
		`SELECT `+issueCategorySQL("'todo'::text", "'started'::text")).Scan(&catalog); err != nil {
		t.Fatal(err)
	}
	if catalog != "started" {
		t.Errorf("catalog category = %q, want the catalog's started", catalog)
	}
}

// Tasks finished before the window are dropped before the per-day backlog
// count, and that must not change any series: a task closed earlier is never
// open in the window, one closed inside it still counts until it closes, and
// the project series still add up to the workspace total.
func TestDashboardWorkloadRemainingSkipsTasksClosedBeforeWindow(t *testing.T) {
	project := newDeliveryProject(t, "Long closed project", nil, "workspace")
	transition := func(id, from, to, at string) {
		dbfx.Insert(t, "activity_log", testutil.Cols{"workspace_id": testWorkspaceID, "issue_id": id,
			"action": "status_changed", "created_at": at, "details": `{"from":"` + from + `","to":"` + to + `"}`})
	}
	old := dbfx.Issue(t, "Closed long ago", testutil.Cols{"project_id": project, "status": "done",
		"created_at": "2023-01-01T00:00:00Z", "updated_at": "2023-01-02T00:00:00Z"})
	transition(old, "todo", "done", "2023-01-02T00:00:00Z")
	// Closed before the window but edited inside it: the close time decides.
	edited := dbfx.Issue(t, "Closed before, edited during", testutil.Cols{"project_id": project, "status": "done",
		"created_at": "2023-06-01T00:00:00Z", "updated_at": "2024-02-28T00:00:00Z"})
	transition(edited, "todo", "done", "2024-02-01T00:00:00Z")
	during := dbfx.Issue(t, "Closed during window", testutil.Cols{"project_id": project, "status": "done",
		"created_at": "2024-01-01T00:00:00Z", "updated_at": "2024-02-28T12:00:00Z"})
	transition(during, "todo", "done", "2024-02-28T12:00:00Z")
	dbfx.Issue(t, "Still open", testutil.Cols{"project_id": project, "status": "todo",
		"created_at": "2024-01-01T00:00:00Z"})

	resp := readWorkloadPeriod(t, testUserID, project)
	if len(resp.Daily) == 0 {
		t.Fatal("no daily series")
	}
	for _, point := range resp.Daily {
		want := int64(1)
		if point.Date < "2024-02-28" {
			want = 2
		}
		if point.Remaining != want {
			t.Errorf("daily remaining on %s = %d, want %d", point.Date, point.Remaining, want)
		}
	}
	for i, point := range resp.Daily {
		var sum int64
		for _, trend := range resp.ProjectTrends {
			sum += trend.RemainingTrend[i].Remaining
		}
		if sum != point.Remaining {
			t.Errorf("project series sum on %s = %d, daily total = %d", point.Date, sum, point.Remaining)
		}
	}
}

func TestGetDashboardWorkloadDeferCode(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	request := func(query string) DashboardWorkloadResponse {
		t.Helper()
		w := httptest.NewRecorder()
		testHandler.GetDashboardWorkload(w, newRequest(http.MethodGet, "/api/dashboard/workload?tz=UTC&"+query, nil))
		var data DashboardWorkloadResponse
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil {
			t.Fatalf("response %d: %s", w.Code, w.Body.String())
		}
		return data
	}
	first := request("days=7&code=defer")
	if first.CodeStatus != "pending" || first.CodeReposRead != 0 || len(first.People) == 0 {
		t.Fatal("deferred response did not isolate code from roster")
	}
	full := request(url.Values{"from": {first.From}, "to": {first.To}}.Encode())
	if full.From != first.From || full.To != first.To || full.CodeStatus == "pending" || full.CodeStatus == "" {
		t.Fatal("inconsistent final workload")
	}
}

func TestGetDashboardWorkloadSkipsCodeUnderProjectFilter(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	project := newDeliveryProject(t, "workload code scope", nil, "workspace")
	for _, query := range []string{"days=7&code=defer", "days=7"} {
		w := httptest.NewRecorder()
		testHandler.GetDashboardWorkload(w, newRequest(http.MethodGet, "/api/dashboard/workload?tz=UTC&project_id="+project+"&"+query, nil))
		var data DashboardWorkloadResponse
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil {
			t.Fatalf("response %d: %s", w.Code, w.Body.String())
		}
		// Repositories belong to the workspace, not the project: a project view
		// must not carry workspace-wide code volume, nor wait for it.
		if data.CodeStatus != WorkloadCodeNone || data.CodeReposConnected != 0 || data.CodeReposRead != 0 {
			t.Fatalf("%s: code reported under a project filter: %+v", query, data)
		}
	}
}
