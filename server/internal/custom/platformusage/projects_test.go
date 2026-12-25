package platformusage

import "testing"

func strptr(s string) *string { return &s }

func TestProjectRisk(t *testing.T) {
	const today = "2026-12-24"
	cases := []struct {
		name    string
		project ProjectRiskInput
		want    Risk
	}{
		{"completed project has no risk", ProjectRiskInput{Status: "completed", DueDate: "2026-12-01"}, RiskNone},
		{"cancelled project has no risk", ProjectRiskInput{Status: "cancelled", BlockedIssues: 3}, RiskNone},
		{"all tasks done has no risk", ProjectRiskInput{Status: "in_progress", DueDate: "2026-12-01", Issues: 4, DoneIssues: 4}, RiskNone},
		{"overdue beats blocked", ProjectRiskInput{Status: "in_progress", DueDate: "2026-12-20", Issues: 4, DoneIssues: 1, BlockedIssues: 2}, RiskOverdue},
		{"due today is not overdue", ProjectRiskInput{Status: "in_progress", DueDate: "2026-12-24", Issues: 4, DoneIssues: 1}, RiskNone},
		{"blocked beats started without task", ProjectRiskInput{Status: "in_progress", StartDate: "2026-12-01", Issues: 4, DoneIssues: 1, BlockedIssues: 1}, RiskBlockedOrFailed},
		{"started without task", ProjectRiskInput{Status: "in_progress", StartDate: "2026-12-24"}, RiskStartedWithoutTask},
		{"start date in the future is not started", ProjectRiskInput{Status: "planned", StartDate: "2026-12-25"}, RiskNone},
		{"healthy project", ProjectRiskInput{Status: "in_progress", StartDate: "2026-12-01", DueDate: "2026-12-30", Issues: 5, DoneIssues: 2}, RiskNone},
	}
	for _, tc := range cases {
		if got := ProjectRisk(tc.project, today); got != tc.want {
			t.Errorf("%s: ProjectRisk = %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestSortProjectRows(t *testing.T) {
	rows := []ProjectRow{
		{ProjectID: "a", ProjectName: "Alpha", Risk: RiskNone, DueDate: strptr("2026-12-01")},
		{ProjectID: "b", ProjectName: "Beta", Risk: RiskOverdue, DueDate: strptr("2026-12-20")},
		{ProjectID: "c", ProjectName: "Gamma", Risk: RiskBlockedOrFailed, DueDate: nil},
		{ProjectID: "d", ProjectName: "Delta", Risk: RiskOverdue, DueDate: strptr("2026-12-10")},
		{ProjectID: "e", ProjectName: "Epsilon", Risk: RiskStartedWithoutTask, DueDate: nil},
	}
	SortProjectRows(rows)
	got := make([]string, len(rows))
	for i, row := range rows {
		got[i] = row.ProjectID
	}
	want := []string{"d", "b", "c", "e", "a"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("order = %v, want %v", got, want)
		}
	}
}
