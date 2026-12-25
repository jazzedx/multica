package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestParseWorkloadGranularity(t *testing.T) {
	tests := []struct {
		query string
		want  WorkloadGranularity
		ok    bool
	}{
		{query: "", want: WorkloadGranularityDay, ok: true},
		{query: "?granularity=day", want: WorkloadGranularityDay, ok: true},
		{query: "?granularity=hour", want: WorkloadGranularityHour, ok: true},
		{query: "?granularity=week", want: "", ok: false},
	}
	for _, tt := range tests {
		req := httptest.NewRequest(http.MethodGet, "/api/dashboard/workload"+tt.query, nil)
		got, ok := parseWorkloadGranularity(req)
		if ok != tt.ok || got != tt.want {
			t.Errorf("%q: got (%q, %v), want (%q, %v)", tt.query, got, ok, tt.want, tt.ok)
		}
	}
}

// The "daily" range is a single day; bucketing it by day leaves one point and
// no trend. granularity=hour must produce hourly buckets for the workspace
// series, each project's series and each member's remaining series, all
// zero-filled across the window.
func TestDashboardWorkloadHourlyGranularity(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	project := newDeliveryProject(t, "Hourly trend project", nil, "workspace")
	dbfx.Issue(t, "Open hourly task", testutil.Cols{
		"project_id": project, "status": "todo", "created_at": "2024-02-26T01:30:00Z",
	})
	closed := dbfx.Issue(t, "Closed hourly task", testutil.Cols{
		"project_id": project, "status": "done", "created_at": "2024-02-26T01:30:00Z",
	})
	dbfx.Insert(t, "activity_log", testutil.Cols{
		"workspace_id": testWorkspaceID, "issue_id": closed, "action": "status_changed",
		"created_at": "2024-02-26T12:00:00Z", "details": `{"from":"todo","to":"done"}`,
	})

	resp := testutil.Decode[DashboardWorkloadResponse](t, testHandler.GetDashboardWorkload,
		asUser(newRequest(http.MethodGet,
			"/api/dashboard/workload?from=2024-02-26T00:00:00Z&to=2024-02-26T13:30:00Z&tz=UTC&granularity=hour&project_id="+project,
			nil), testUserID),
		http.StatusOK)

	if resp.Granularity != WorkloadGranularityHour {
		t.Fatalf("granularity = %q, want hour", resp.Granularity)
	}
	if len(resp.Daily) != 14 {
		t.Fatalf("hourly points = %d, want 14 (00:00..13:00)", len(resp.Daily))
	}
	if resp.Daily[0].Date != "2024-02-26T00:00" || resp.Daily[13].Date != "2024-02-26T13:00" {
		t.Errorf("hourly dates = %s .. %s, want 2024-02-26T00:00 .. 2024-02-26T13:00", resp.Daily[0].Date, resp.Daily[13].Date)
	}
	wantRemaining := func(hour string) int64 {
		switch {
		case hour < "2024-02-26T01:00":
			return 0
		case hour < "2024-02-26T12:00":
			return 2
		default:
			return 1
		}
	}
	for _, point := range resp.Daily {
		if want := wantRemaining(point.Date); point.Remaining != want {
			t.Errorf("daily remaining on %s = %d, want %d", point.Date, point.Remaining, want)
		}
	}
	if resp.Daily[1].Created != 2 || resp.Daily[12].Completed != 1 {
		t.Errorf("created in 01:00 = %d (want 2), completed in 12:00 = %d (want 1)", resp.Daily[1].Created, resp.Daily[12].Completed)
	}

	var foundProject bool
	for _, trend := range resp.ProjectTrends {
		if trend.ProjectID == nil || *trend.ProjectID != project {
			continue
		}
		foundProject = true
		if len(trend.RemainingTrend) != len(resp.Daily) {
			t.Fatalf("project hourly points = %d, want %d", len(trend.RemainingTrend), len(resp.Daily))
		}
		for i, point := range trend.RemainingTrend {
			if point.Date != resp.Daily[i].Date || point.Remaining != resp.Daily[i].Remaining {
				t.Errorf("project point %d = %+v, daily = %+v", i, point, resp.Daily[i])
			}
		}
	}
	if !foundProject {
		t.Fatalf("project %s missing from hourly project_trends", project)
	}

	var foundMember bool
	for _, person := range resp.People {
		if person.UserID != testUserID {
			continue
		}
		foundMember = true
		if len(person.RemainingTrend) != len(resp.Daily) {
			t.Fatalf("member hourly points = %d, want %d", len(person.RemainingTrend), len(resp.Daily))
		}
		if person.RemainingTrend[0].Date != resp.Daily[0].Date {
			t.Errorf("member first date = %s, want %s", person.RemainingTrend[0].Date, resp.Daily[0].Date)
		}
	}
	if !foundMember {
		t.Fatalf("member %s missing from hourly roster", testUserID)
	}
}

// An hourly series only makes sense over a short window; a bad granularity
// value or an hourly multi-day range is rejected rather than guessed.
func TestGetDashboardWorkloadRejectsBadGranularity(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	for _, query := range []string{
		"granularity=week",
		"granularity=hour&days=7",
	} {
		w := httptest.NewRecorder()
		testHandler.GetDashboardWorkload(w, newRequest(http.MethodGet, "/api/dashboard/workload?"+query, nil))
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400: %s", query, w.Code, w.Body.String())
		}
	}
}

// The hourly buckets are local wall-clock hours in the viewer's zone: a
// Shanghai morning requested in UTC instants must label 00:00..13:00 local,
// not 16:00..05:00.
func TestDashboardWorkloadHourlyGranularityUsesViewerZone(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	project := newDeliveryProject(t, "Hourly zone project", nil, "workspace")
	dbfx.Issue(t, "Zone task", testutil.Cols{
		"project_id": project, "status": "todo", "created_at": "2024-02-25T17:30:00Z",
	})
	resp := testutil.Decode[DashboardWorkloadResponse](t, testHandler.GetDashboardWorkload,
		asUser(newRequest(http.MethodGet,
			"/api/dashboard/workload?from=2024-02-25T16:00:00Z&to=2024-02-26T05:30:00Z&tz=Asia/Shanghai&granularity=hour&project_id="+project,
			nil), testUserID),
		http.StatusOK)
	if len(resp.Daily) != 14 {
		t.Fatalf("hourly points = %d, want 14", len(resp.Daily))
	}
	if resp.Daily[0].Date != "2024-02-26T00:00" || resp.Daily[13].Date != "2024-02-26T13:00" {
		t.Errorf("hourly dates = %s .. %s, want local 2024-02-26T00:00 .. 2024-02-26T13:00", resp.Daily[0].Date, resp.Daily[13].Date)
	}
	// Created at 01:30 local → the 01:00 bucket has one open task.
	if resp.Daily[0].Remaining != 0 || resp.Daily[1].Remaining != 1 || resp.Daily[1].Created != 1 {
		t.Errorf("local 00:00 remaining=%d, 01:00 remaining=%d created=%d, want 0, 1, 1",
			resp.Daily[0].Remaining, resp.Daily[1].Remaining, resp.Daily[1].Created)
	}
}
