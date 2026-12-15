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
		"requester_user_id": testUserID,
	})
	doneIssue := dbfx.Issue(t, "workload done", testutil.Cols{
		"status":            "done",
		"requester_user_id": testUserID,
	})
	// The completed task exists only to make the completion metric observable;
	// it carries no run of its own.
	_ = doneIssue
	dbfx.Comment(t, activeIssue, "workload comment")
	taskID := dbfx.Task(t, agentID, testutil.Cols{
		"issue_id":     activeIssue,
		"runtime_id":   runtimeID,
		"status":       "failed",
		"started_at":   testutil.Raw("now() - interval '3 minutes'"),
		"completed_at": testutil.Raw("now() - interval '1 minute'"),
		"created_at":   testutil.Raw("now()"),
	})
	dbfx.Exec(t, `
		INSERT INTO task_usage (task_id, provider, model, input_tokens, output_tokens, created_at)
		VALUES ($1, 'claude', 'claude-3-5-sonnet', 100, 50, now())
	`, taskID)
	t.Cleanup(func() {
		testPool.Exec(t.Context(), `DELETE FROM task_usage WHERE task_id = $1`, taskID)
	})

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
