package platformusage

import "sort"

// Risk is the single risk label a project row carries. The rules follow the
// delivery board (packages/views/boards/delivery-board/delivery-model.ts): a
// finished or cancelled project has no risk; a started project with no task is
// started_without_task; a project past its due date with tasks is overdue; a
// project with blocked tasks is blocked_or_failed. When several apply the
// first in that order is the label.
type Risk string

const (
	RiskNone               Risk = "none"
	RiskOverdue            Risk = "overdue"
	RiskBlockedOrFailed    Risk = "blocked_or_failed"
	RiskStartedWithoutTask Risk = "started_without_task"
)

// riskRank orders risks from most to least urgent.
func riskRank(risk Risk) int {
	switch risk {
	case RiskOverdue:
		return 0
	case RiskBlockedOrFailed:
		return 1
	case RiskStartedWithoutTask:
		return 2
	default:
		return 3
	}
}

// ProjectRiskInput is what the risk rules read from one project.
type ProjectRiskInput struct {
	Status        string
	StartDate     string // YYYY-MM-DD, empty when unset
	DueDate       string // YYYY-MM-DD, empty when unset
	Issues        int64
	DoneIssues    int64
	BlockedIssues int64
}

// ProjectRisk names one project's risk as of `today` (YYYY-MM-DD in the
// report's timezone).
func ProjectRisk(project ProjectRiskInput, today string) Risk {
	if project.Status == "cancelled" || project.Status == "completed" {
		return RiskNone
	}
	if project.Issues > 0 && project.DoneIssues >= project.Issues {
		return RiskNone
	}
	hasTasks := project.Issues > 0
	if project.DueDate != "" && project.DueDate < today && hasTasks {
		return RiskOverdue
	}
	if project.BlockedIssues > 0 {
		return RiskBlockedOrFailed
	}
	if project.StartDate != "" && project.StartDate <= today && !hasTasks {
		return RiskStartedWithoutTask
	}
	return RiskNone
}

// ProjectRow is one line of the project progress list.
type ProjectRow struct {
	WorkspaceID   string  `json:"workspace_id"`
	WorkspaceName string  `json:"workspace_name"`
	ProjectID     string  `json:"project_id"`
	ProjectName   string  `json:"project_name"`
	OwnerName     string  `json:"owner_name"`
	Status        string  `json:"status"`
	DueDate       *string `json:"due_date"`
	IssuesTotal   int64   `json:"issues_total"`
	IssuesDone    int64   `json:"issues_done"`
	Risk          Risk    `json:"risk"`
}

// SortProjectRows orders rows by risk first (overdue, blocked, started without
// task, none), then by due date ascending (rows without a due date last), then
// by project name so the order is stable.
func SortProjectRows(rows []ProjectRow) {
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if ra, rb := riskRank(a.Risk), riskRank(b.Risk); ra != rb {
			return ra < rb
		}
		ad, bd := "", ""
		if a.DueDate != nil {
			ad = *a.DueDate
		}
		if b.DueDate != nil {
			bd = *b.DueDate
		}
		if (ad == "") != (bd == "") {
			return bd == ""
		}
		if ad != bd {
			return ad < bd
		}
		if a.ProjectName != b.ProjectName {
			return a.ProjectName < b.ProjectName
		}
		return a.ProjectID < b.ProjectID
	})
}
