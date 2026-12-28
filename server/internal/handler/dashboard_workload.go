package handler

import (
	"log/slog"
	"math"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// A missing price is not a zero-price record. Keep the numerator, its
// coverage and the still-unpriced usage together through every projection.
type WorkloadCost struct {
	Tokens              int64 `json:"tokens"`
	CostUsdTicks        int64 `json:"cost_usd_ticks"`
	PricedRecords       int64 `json:"priced_records"`
	UnpricedRecords     int64 `json:"unpriced_records"`
	UnpricedTokens      int64 `json:"unpriced_tokens"`
	FailedPricedRecords int64 `json:"failed_priced_records"`
	FailedTokens        int64 `json:"failed_tokens"`
	FailedCostUsdTicks  int64 `json:"failed_cost_usd_ticks"`
}

type WorkloadProjectCost struct {
	ProjectID *string `json:"project_id"`
	Name      string  `json:"name"`
	WorkloadCost
}

type WorkloadMeasures struct {
	// IssuesDone counts new issues still done at the cutoff. IssuesCompleted
	// includes older issues delivered in this period, even if reopened later.
	IssuesCreated   int64 `json:"issues_created"`
	IssuesDone      int64 `json:"issues_done"`
	IssuesCompleted int64 `json:"issues_completed"`
	IssuesCarried   int64 `json:"issues_carried"`
	IssuesReopened  int64 `json:"issues_reopened"`
	IssuesActive    int64 `json:"issues_active"`
	IssuesAssigned  int64 `json:"issues_assigned"`
	ReviewReturns   int64 `json:"review_returns"`
	Comments        int64 `json:"comments"`
	Runs            int64 `json:"runs"`
	RunsFailed      int64 `json:"runs_failed"`
	RunsSucceeded   int64 `json:"runs_succeeded"`
	RunsCancelled   int64 `json:"runs_cancelled"`
	RunsQueued      int64 `json:"runs_queued"`
	RunsRunning     int64 `json:"runs_running"`
	RunsTimed       int64 `json:"runs_timed"`
	RunsUnreported  int64 `json:"runs_unreported"`
	RunSeconds      int64 `json:"run_seconds"`
	WorkloadCost
	PRsMerged int64 `json:"prs_merged"`
	Additions int64 `json:"additions"`
	Deletions int64 `json:"deletions"`
}

// DashboardWorkloadIssue is one task a member drove, as the work-item list on
// the board shows it. It carries only what a reader needs to recognise the task
// and place it on the pipeline; nothing here is derived.
type DashboardWorkloadIssue struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Title      string `json:"title"`
	Status     string `json:"status"`
	// StatusCategory folds custom pipeline statuses into the built-in
	// categories, so the client groups tasks without shipping a status table.
	StatusCategory string `json:"status_category"`
	// Priority and its score weight make one task's value visible on the board.
	Priority       string `json:"priority"`
	PriorityWeight int64  `json:"priority_weight"`
	CreatedAt      string `json:"created_at"`
	UpdatedAt      string `json:"updated_at"`
}

// DashboardWorkloadDailyPoint is one bucket of workspace output: how many tasks
// were created, how often a task reached done, reopened or got blocked (events,
// not distinct tasks), and how much open work remained at the end of the bucket. Date is a calendar day (or an hour
// when the request asked for granularity=hour). It powers the daily dimension
// and the trend analysis (daily / weekly / monthly buckets are built from
// these days).
type DashboardWorkloadDailyPoint struct {
	Date                   string `json:"date"`
	Created                int64  `json:"created"`
	Completed              int64  `json:"completed"`
	Reopened               int64  `json:"reopened"`
	Blocked                int64  `json:"blocked"`
	Remaining              int64  `json:"remaining"`
	PriorityScoreCreated   int64  `json:"priority_score_created"`
	PriorityScoreCompleted int64  `json:"priority_score_completed"`
}

// Priority weights: a task's value grows with how urgent it is. None is not
// worthless, so it still scores 1 instead of disappearing from the ranking.
func workloadPriorityWeight(priority string) int64 {
	switch priority {
	case "urgent":
		return 5
	case "high":
		return 4
	case "medium":
		return 3
	case "low":
		return 2
	default:
		return 1
	}
}

// priorityWeightSQL is workloadPriorityWeight as a SQL expression over col,
// shared by every query that scores tasks so the weights live in one place.
func priorityWeightSQL(col string) string {
	return `CASE ` + col + ` WHEN 'urgent' THEN 5 WHEN 'high' THEN 4
                           WHEN 'medium' THEN 3 WHEN 'low' THEN 2 ELSE 1 END`
}

// issueCategorySQL is a task's status category: the workspace catalog's
// category (catalogCol, NULL when the catalog lacks the key), else the
// built-in category of the status in statusCol. The board queries share it so
// a new built-in status is mapped in one place.
func issueCategorySQL(statusCol, catalogCol string) string {
	return `COALESCE(` + catalogCol + `,
               CASE ` + statusCol + `
                   WHEN 'done' THEN 'done'
                   WHEN 'cancelled' THEN 'closed'
                   WHEN 'in_progress' THEN 'started'
                   WHEN 'in_review' THEN 'started'
                   WHEN 'blocked' THEN 'started'
                   ELSE 'unstarted'
               END)`
}

// WorkloadGranularity is the time bucket of the workload trend series: one
// calendar day in the viewer's zone, or one hour for the single-day range,
// where a daily bucket would leave the trend with a single point.
type WorkloadGranularity string

const (
	WorkloadGranularityDay  WorkloadGranularity = "day"
	WorkloadGranularityHour WorkloadGranularity = "hour"
)

// parseWorkloadGranularity reads `?granularity=day|hour`. A missing value is
// the daily series; anything else is rejected rather than guessed.
func parseWorkloadGranularity(r *http.Request) (WorkloadGranularity, bool) {
	switch WorkloadGranularity(r.URL.Query().Get("granularity")) {
	case "", WorkloadGranularityDay:
		return WorkloadGranularityDay, true
	case WorkloadGranularityHour:
		return WorkloadGranularityHour, true
	default:
		return "", false
	}
}

// DashboardWorkloadTrendPoint is one bucket of a member's open backlog,
// counted at the end of that day (or hour) in the viewer's zone. It is
// reconstructed from the tasks that exist now, so it is a faithful history of
// what is still on the books and not a recorded snapshot: a task finished
// later at day N is absent from day N. Date is `YYYY-MM-DD` for daily buckets
// and `YYYY-MM-DDTHH:00` (local wall time) for hourly ones.
type DashboardWorkloadTrendPoint struct {
	Date      string `json:"date"`
	Remaining int64  `json:"remaining"`
}

// DashboardWorkloadPerson attributes work to the requester. A direct human
// creation without a requester uses its creator. Missing and former members
// have their own bucket and never get reassigned to the person viewing it.
type DashboardWorkloadPerson struct {
	MemberID  string  `json:"member_id"`
	UserID    string  `json:"user_id"`
	Name      string  `json:"name"`
	AvatarURL *string `json:"avatar_url"`
	Role      string  `json:"role"`
	Agents    int64   `json:"agents"`
	WorkloadMeasures
	// Code volume the member authored in the workspace's connected
	// repositories: the commits they wrote, the merges they opened, and the
	// lines those changed together. This is independent of the PR block above,
	// which only counts merges already linked to a task — a workspace whose
	// work lands through merged branches has code here long before its first
	// linked pull request.
	Commits       int64 `json:"commits"`
	CodeMerges    int64 `json:"code_merges"`
	CodeAdditions int64 `json:"code_additions"`
	CodeDeletions int64 `json:"code_deletions"`
	// Distinct connected repositories the member committed to in the window.
	CodeRepos int64 `json:"code_repos"`
	// The member's most recently updated tasks in the window, newest first.
	// Capped at workloadRecentIssueLimit so the response stays one page.
	RecentIssues []DashboardWorkloadIssue `json:"recent_issues"`
	// One point per day of the window: how many of the member's tasks were
	// still open at the end of that day.
	RemainingTrend []DashboardWorkloadTrendPoint `json:"remaining_trend"`
	// Priority-weighted contribution scores: the sum of task weights for work
	// created, still done at the cutoff, and completed in the window. This is
	// the value-based score the board ranks people by, instead of raw counts.
	PriorityScore          int64 `json:"priority_score"`
	PriorityScoreDone      int64 `json:"priority_score_done"`
	PriorityScoreCompleted int64 `json:"priority_score_completed"`
}

type DashboardWorkloadTotals struct {
	Members int64 `json:"members"`
	WorkloadMeasures
	Commits                int64 `json:"commits"`
	CodeMerges             int64 `json:"code_merges"`
	CodeAdditions          int64 `json:"code_additions"`
	CodeDeletions          int64 `json:"code_deletions"`
	PriorityScore          int64 `json:"priority_score"`
	PriorityScoreDone      int64 `json:"priority_score_done"`
	PriorityScoreCompleted int64 `json:"priority_score_completed"`
}

// WorkloadProjectTrend is one project's remaining open-task series over the
// window, oldest day first. It is the project-level counterpart of Daily's
// workspace remaining count, so the board can plot the total and each project
// on the same dates.
type WorkloadProjectTrend struct {
	ProjectID      *string                       `json:"project_id"`
	Name           string                        `json:"name"`
	RemainingTrend []DashboardWorkloadTrendPoint `json:"remaining_trend"`
}

type DashboardWorkloadResponse struct {
	From         string                    `json:"from"`
	To           string                    `json:"to"`
	GeneratedAt  string                    `json:"generated_at"`
	Days         int                       `json:"days"`
	People       []DashboardWorkloadPerson `json:"people"`
	Unattributed *WorkloadMeasures         `json:"unattributed,omitempty"`
	Projects     []WorkloadProjectCost     `json:"projects"`
	Totals       DashboardWorkloadTotals   `json:"totals"`
	// How the code block was filled: "ok" when every configured repository was
	// read, "partial" when some failed, "unavailable" when none could be read,
	// "none" when the workspace has no connected repository. The client shows
	// the code columns as missing rather than zero in the last two cases.
	CodeStatus string `json:"code_status"`
	// CodeReposConnected counts the repositories the workspace connected, and
	// CodeReposRead how many of them actually answered. The pair is what lets
	// the board say "1 of 3 repositories" instead of implying the numbers are
	// complete when a code host was never readable.
	CodeReposConnected int `json:"code_repos_connected"`
	CodeReposRead      int `json:"code_repos_read"`
	// CodeRefreshedAt is the server-side cache time of the code figures
	// (whole hour), not the time this page was opened.
	CodeRefreshedAt string `json:"code_refreshed_at,omitempty"`
	// Daily is the workspace's day-by-day series across the window, oldest
	// first. A failed read leaves it empty rather than failing the board.
	// With granularity=hour the buckets are hours of the single-day window.
	Daily []DashboardWorkloadDailyPoint `json:"daily"`
	// ProjectTrends carries each visible project's remaining open tasks per
	// day (or hour), matching Daily's dates. The total series is
	// Daily.Remaining; this list breaks it down by project.
	ProjectTrends []WorkloadProjectTrend `json:"project_trends"`
	// Granularity is the bucket size of Daily, ProjectTrends and each
	// member's RemainingTrend: "day" (default) or "hour". An older server
	// omits it and the client reads "day".
	Granularity WorkloadGranularity `json:"granularity"`
	// UsageByModel is the per-(member, project, provider, model, failed)
	// token breakdown behind the roster and project costs. Provider + model
	// and the priced/uncosted split stay on the wire so the client prices
	// every token with the same rate table and custom pricing the usage
	// board uses (参考费用), not only the provider-reported cost.
	UsageByModel []WorkloadUsageRow `json:"usage_by_model"`
}

// WorkloadUsageRow is one usage bucket behind the workload board. UserID is
// empty and ProjectID nil for the unattributed / no-project buckets, matching
// the People and Projects entries they belong to.
type WorkloadUsageRow struct {
	UserID                   string  `json:"user_id"`
	ProjectID                *string `json:"project_id"`
	Provider                 string  `json:"provider"`
	Model                    string  `json:"model"`
	Failed                   bool    `json:"failed"`
	InputTokens              int64   `json:"input_tokens"`
	OutputTokens             int64   `json:"output_tokens"`
	CacheReadTokens          int64   `json:"cache_read_tokens"`
	CacheWriteTokens         int64   `json:"cache_write_tokens"`
	CostUSDTicks             int64   `json:"cost_usd_ticks"`
	UncostedInputTokens      int64   `json:"uncosted_input_tokens"`
	UncostedOutputTokens     int64   `json:"uncosted_output_tokens"`
	UncostedCacheReadTokens  int64   `json:"uncosted_cache_read_tokens"`
	UncostedCacheWriteTokens int64   `json:"uncosted_cache_write_tokens"`
	// Records is how many task_usage rows this bucket holds, and
	// UncostedRecords how many of them carry no provider-reported cost.
	// They let the client count pricing coverage the same way it prices the
	// tokens: a record is covered when the provider reported its cost or the
	// model has a rate in the rate table (including custom pricing).
	Records         int64 `json:"records"`
	UncostedRecords int64 `json:"uncosted_records"`
}

// parseWorkloadWindow resolves the window this request asks for. An explicit
// from/to pair wins; otherwise it mirrors the per-agent rollups: exactly N
// calendar days ending now, cut at start-of-day in the viewer's zone.
func parseWorkloadWindow(r *http.Request, tzName string) (since, until time.Time, days int, ok bool) {
	q := r.URL.Query()
	fromRaw, toRaw := q.Get("from"), q.Get("to")
	if fromRaw != "" || toRaw != "" {
		if fromRaw == "" || toRaw == "" {
			return time.Time{}, time.Time{}, 0, false
		}
		from, err := time.Parse(time.RFC3339, fromRaw)
		if err != nil {
			return time.Time{}, time.Time{}, 0, false
		}
		to, err := time.Parse(time.RFC3339, toRaw)
		if err != nil || !to.After(from) {
			return time.Time{}, time.Time{}, 0, false
		}
		// A custom range is bounded by the same ceiling as `days`, so a
		// hand-crafted URL cannot scan years of history.
		start := from.In(loadViewingLocation(tzName))
		if to.After(start.AddDate(0, 0, maxDaysParam)) {
			return time.Time{}, time.Time{}, 0, false
		}
		// Count calendar days, including 23- and 25-hour days. Correct the
		// duration estimate around clock changes before rounding a partial day up.
		span := max(1, int(math.Ceil(to.Sub(from).Hours()/24)))
		for span > 1 && !to.After(start.AddDate(0, 0, span-1)) {
			span--
		}
		for to.After(start.AddDate(0, 0, span)) {
			span++
		}
		return from.UTC(), to.UTC(), span, true
	}
	days = parseDaysParam(r, 30, maxDaysParam)
	loc := loadViewingLocation(tzName)
	now := dayWindowNow()
	return sinceFromDays(now, days-1, loc), now, days, true
}

// GetDashboardWorkload serves GET /api/dashboard/workload.
func (h *Handler) GetDashboardWorkload(w http.ResponseWriter, r *http.Request) {
	workspaceID := h.resolveWorkspaceID(r)
	member, ok := h.workspaceMember(w, r, workspaceID)
	if !ok {
		return
	}
	since, until, days, ok := parseWorkloadWindow(r, h.resolveViewingTZ(r))
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid workload window: pass days=1..365 or a from/to RFC3339 pair")
		return
	}
	granularity, ok := parseWorkloadGranularity(r)
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid workload granularity: pass granularity=day or granularity=hour")
		return
	}
	// An hourly series is only meaningful over a short window; the board asks
	// for it on the single-day ("daily") range, where a daily bucket has one
	// point and no trend. Refuse it for a multi-day range rather than returning
	// hundreds of hourly buckets.
	if granularity == WorkloadGranularityHour && days > 2 {
		writeError(w, http.StatusBadRequest, "granularity=hour requires a window of at most two days")
		return
	}
	generatedAt := dayWindowNow().UTC()
	if until.After(generatedAt) {
		until = generatedAt
	}
	if !until.After(since) {
		writeError(w, http.StatusBadRequest, "workload range begins in the future")
		return
	}
	project, ok := parseProjectIDParam(w, r)
	if !ok {
		return
	}
	// The board already has its roster and only asks for the part that waits on
	// code hosts; none of the task reads below is needed for it.
	if r.URL.Query().Get("code") == "only" {
		h.writeWorkloadCodeOnly(w, r, member, since, until, project.Valid)
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}
	restricted, ok := h.issueWorkHiddenAgents(w, r, workspaceID, member.Role)
	if !ok {
		return
	}
	ids := make([]pgtype.UUID, 0, len(restricted))
	for id := range restricted {
		ids = append(ids, parseUUID(id))
	}
	rows, err := h.Queries.ListDashboardWorkload(r.Context(), db.ListDashboardWorkloadParams{
		WorkspaceID: member.WorkspaceID, ProjectID: project, HiddenProjectIds: hidden.Param(), HiddenAgentIds: ids,
		Since: pgtype.Timestamptz{Time: since, Valid: true}, Until: pgtype.Timestamptz{Time: until, Valid: true},
	})
	if err != nil {
		slog.Warn("workload unavailable", "workspace_id", workspaceID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to load workload")
		return
	}
	resp := DashboardWorkloadResponse{From: since.UTC().Format(time.RFC3339Nano), To: until.UTC().Format(time.RFC3339Nano),
		GeneratedAt: generatedAt.Format(time.RFC3339Nano), Days: days, Granularity: granularity,
		People: []DashboardWorkloadPerson{}, Projects: []WorkloadProjectCost{}, ProjectTrends: []WorkloadProjectTrend{}, UsageByModel: []WorkloadUsageRow{}}
	for _, row := range rows {
		resp.add(row)
	}
	resp.Totals.Members = int64(len(resp.People))

	// The work items and the backlog trend are separate round trips on
	// purpose: folding them into the roster aggregate would multiply its joins
	// and turn one snapshot into a row explosion. Neither is fatal — a board
	// that cannot list a member's tasks still shows the member.
	//
	// The code sweep waits on code hosts for up to workloadCodeBudget while
	// the rest are database reads, so it runs beside them instead of before
	// them. It only reads the request, and its result is folded into resp
	// after both are done, so the goroutine shares nothing it writes.
	var code workloadCodeResult
	codeDone := make(chan struct{})
	go func() {
		defer close(codeDone)
		// Code volume is read from the workspace's repositories, which are not
		// tied to a project. Under a project filter it would be a workspace
		// figure under a project title, so the board hides the columns.
		if project.Valid {
			code.status = WorkloadCodeNone
			return
		}
		// The interactive board can paint its roster without waiting on
		// external hosts. Exports and older clients still get one full report.
		if r.URL.Query().Get("code") == "defer" {
			code.status = "pending"
			return
		}
		code = h.loadWorkloadCode(r, member, since, until)
	}()
	h.attachWorkloadUsageByModel(r, &resp, member, since, until, project, hidden, ids)
	h.attachWorkloadWorkItems(r, &resp, member, since, until, project, hidden, granularity)
	h.attachWorkloadInsights(r, &resp, member, since, until, project, hidden, granularity)
	<-codeDone
	code.apply(&resp)
	writeJSON(w, http.StatusOK, resp)
}

func (r *DashboardWorkloadResponse) add(row db.ListDashboardWorkloadRow) {
	cost := WorkloadCost{Tokens: row.Tokens, CostUsdTicks: row.CostUsdTicks, PricedRecords: row.PricedRecords,
		UnpricedRecords: row.UnpricedRecords, UnpricedTokens: row.UnpricedTokens, FailedTokens: row.FailedTokens, FailedPricedRecords: row.FailedPricedRecords, FailedCostUsdTicks: row.FailedCostUsdTicks}
	if row.Kind == "project" {
		p := WorkloadProjectCost{Name: row.Name, WorkloadCost: cost}
		if row.SubjectID != projectaccess.NoProject {
			p.ProjectID = uuidToPtr(row.SubjectID)
		}
		r.Projects = append(r.Projects, p)
		return
	}
	m := WorkloadMeasures{IssuesCreated: row.IssuesCreated, IssuesDone: row.IssuesDone, IssuesCompleted: row.IssuesCompleted, IssuesCarried: row.IssuesCarried,
		IssuesActive: row.IssuesActive, IssuesReopened: row.IssuesReopened, IssuesAssigned: row.IssuesAssigned,
		ReviewReturns: row.ReviewReturns, Comments: row.Comments,
		Runs: row.Runs, RunsFailed: row.RunsFailed, RunsSucceeded: row.RunsSucceeded, RunsCancelled: row.RunsCancelled,
		RunsQueued: row.RunsQueued, RunsRunning: row.RunsRunning, RunsTimed: row.RunsTimed, RunsUnreported: row.RunsUnreported,
		RunSeconds: row.RunSeconds, WorkloadCost: cost,
		PRsMerged: row.PrsMerged, Additions: row.Additions, Deletions: row.Deletions}
	if row.Kind == "unattributed" {
		if m != (WorkloadMeasures{}) {
			r.Unattributed = &m
		}
	} else {
		p := DashboardWorkloadPerson{MemberID: row.MemberID, UserID: uuidToString(row.SubjectID), Name: row.Name, Role: row.Role,
			Agents: row.Agents, WorkloadMeasures: m}
		if row.AvatarUrl != "" {
			p.AvatarURL = &row.AvatarUrl
		}
		r.People = append(r.People, p)
	}
	t := &r.Totals
	t.IssuesCreated += m.IssuesCreated
	t.IssuesDone += m.IssuesDone
	t.IssuesCompleted += m.IssuesCompleted
	t.IssuesCarried += m.IssuesCarried
	t.IssuesActive += m.IssuesActive
	t.IssuesAssigned += m.IssuesAssigned
	t.IssuesReopened += m.IssuesReopened
	t.ReviewReturns += m.ReviewReturns
	t.Comments += m.Comments
	t.Runs += m.Runs
	t.RunsFailed += m.RunsFailed
	t.RunsSucceeded += m.RunsSucceeded
	t.RunsCancelled += m.RunsCancelled
	t.RunsQueued += m.RunsQueued
	t.RunsRunning += m.RunsRunning
	t.RunsTimed += m.RunsTimed
	t.RunsUnreported += m.RunsUnreported
	t.RunSeconds += m.RunSeconds
	t.Tokens += m.Tokens
	t.CostUsdTicks += m.CostUsdTicks
	t.PricedRecords += m.PricedRecords
	t.UnpricedRecords += m.UnpricedRecords
	t.UnpricedTokens += m.UnpricedTokens
	t.FailedTokens += m.FailedTokens
	t.FailedPricedRecords += m.FailedPricedRecords
	t.FailedCostUsdTicks += m.FailedCostUsdTicks
	// Shared changes are deduplicated for the whole team in the query.
	t.PRsMerged, t.Additions, t.Deletions = row.TeamMerged, row.TeamAdditions, row.TeamDeletions
}

// attachWorkloadUsageByModel fills the per-model usage breakdown behind the
// roster and project costs. Like the work items, a failure here leaves the
// list empty rather than failing the board: the roster itself answered.
func (h *Handler) attachWorkloadUsageByModel(
	r *http.Request,
	resp *DashboardWorkloadResponse,
	member db.Member,
	since, until time.Time,
	project pgtype.UUID,
	hidden projectaccess.Hidden,
	hiddenAgents []pgtype.UUID,
) {
	rows, err := h.Queries.ListDashboardWorkloadUsage(r.Context(), db.ListDashboardWorkloadUsageParams{
		WorkspaceID: member.WorkspaceID, ProjectID: project, HiddenProjectIds: hidden.Param(), HiddenAgentIds: hiddenAgents,
		Since: pgtype.Timestamptz{Time: since, Valid: true}, Until: pgtype.Timestamptz{Time: until, Valid: true},
	})
	if err != nil {
		slog.Warn("workload usage by model unavailable", "workspace_id", uuidToString(member.WorkspaceID), "error", err)
		return
	}
	out := make([]WorkloadUsageRow, 0, len(rows))
	for _, row := range rows {
		u := WorkloadUsageRow{
			Provider: row.Provider, Model: row.Model, Failed: row.Failed,
			InputTokens: row.InputTokens, OutputTokens: row.OutputTokens,
			CacheReadTokens: row.CacheReadTokens, CacheWriteTokens: row.CacheWriteTokens,
			CostUSDTicks:        row.CostUsdTicks,
			UncostedInputTokens: row.UncostedInputTokens, UncostedOutputTokens: row.UncostedOutputTokens,
			UncostedCacheReadTokens: row.UncostedCacheReadTokens, UncostedCacheWriteTokens: row.UncostedCacheWriteTokens,
			Records: row.Records, UncostedRecords: row.UncostedRecords,
		}
		if row.UserID != noProjectSQL {
			u.UserID = row.UserID
		}
		if row.ProjectID != noProjectSQL {
			projectID := row.ProjectID
			u.ProjectID = &projectID
		}
		out = append(out, u)
	}
	resp.UsageByModel = out
}

// workloadRecentIssueLimit is how many work items one member's row carries.
// The board shows them by default, so this is a display budget rather than a
// cap on what the member did — the roster counts remain the authoritative total.
const workloadRecentIssueLimit = 10

// workloadRecentIssuesSQL resolves each member's most recently updated tasks in
// the window. It reads the same `visible` scope as the roster so a hidden
// project or a project filter cannot leak a task the caller may not see, and
// attributes it the same way as the roster: requester first, then the human
// behind the task's first run (or its origin task), then a direct member
// creator.
//
// $1 workspace, $2 window start, $3 window end, $4 limit, $5 project filter,
// $6 hidden project ids.
var workloadRecentIssuesSQL = `
WITH win AS (
    SELECT $2::timestamptz AS since, $3::timestamptz AS until,
           '00000000-0000-0000-0000-000000000000'::uuid AS missing
), roster AS (
    SELECT m.id, m.user_id
    FROM member m JOIN "user" u ON u.id = m.user_id
    WHERE m.workspace_id = $1::uuid AND u.kind = 'human'
), visible AS (
    SELECT i.id, i.number, i.title, i.status, i.priority, i.created_at, i.updated_at, i.workspace_id,
           COALESCE(m.user_id, win.missing) AS user_id
    FROM issue i CROSS JOIN win
    LEFT JOIN roster m ON m.user_id = COALESCE(
        i.requester_user_id,
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t WHERE t.issue_id = i.id
         ORDER BY t.created_at, t.id LIMIT 1),
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t
         WHERE t.id = i.origin_id AND i.origin_type IN ('agent_create', 'quick_create')),
        CASE WHEN i.creator_type = 'member' THEN i.creator_id END)
    WHERE i.workspace_id = $1::uuid
      AND ($5::uuid IS NULL OR i.project_id = $5::uuid)
      AND ($6::uuid[] IS NULL OR
           NOT (COALESCE(i.project_id, win.missing) = ANY($6::uuid[])))
), st AS (
    SELECT key, category FROM issue_status WHERE workspace_id = $1::uuid
), ranked AS (
    SELECT v.user_id, v.id,
           COALESCE(NULLIF(w.issue_prefix, ''), '') || '-' || v.number::text AS identifier,
           v.title, v.status, v.priority,
           ` + issueCategorySQL("v.status", "s.category") + ` AS category,
           v.created_at, v.updated_at,
           row_number() OVER (
               PARTITION BY v.user_id
               ORDER BY v.updated_at DESC, v.number DESC
           ) AS rn
    FROM visible v
    JOIN workspace w ON w.id = v.workspace_id
    LEFT JOIN st s ON s.key = v.status
    CROSS JOIN win
    WHERE v.created_at >= win.since AND v.created_at < win.until
      AND v.user_id <> win.missing
)
SELECT user_id::text, id::text, identifier, title, status, priority, category,
       created_at, updated_at
FROM ranked
WHERE rn <= $4
ORDER BY user_id, rn
`

// workloadClosedCTE resolves when each finished task entered its current
// done/closed category: the latest status change into that category from an
// open one. issue.updated_at moves on every later edit, so it is only the
// fallback for tasks without recorded status history. The remaining-backlog
// series use it so a task closed on day N and edited on day M is not counted
// as open in between. A task last edited before the window start ($2) was
// closed by then as well, so only tasks touched since are looked up. It needs
// a cat CTE (id, updated_at, category) and the workspace status catalog st.
const workloadClosedCTE = `closed AS (
    SELECT c.id, CASE WHEN c.updated_at < $2::timestamptz THEN c.updated_at ELSE COALESCE((
        SELECT max(a.created_at)
        FROM activity_log a
        LEFT JOIN st ns ON ns.key = a.details->>'to'
        LEFT JOIN st os ON os.key = a.details->>'from'
        WHERE a.issue_id = c.id AND a.action = 'status_changed'
          AND COALESCE(ns.category, CASE a.details->>'to'
                  WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) IN ('done', 'closed')
          AND COALESCE(os.category, CASE a.details->>'from'
                  WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END, 'open') NOT IN ('done', 'closed')
    ), c.updated_at) END AS closed_at
    FROM cat c
    WHERE c.category IN ('done', 'closed')
)`

// workloadLiveCTE keeps the tasks that can be open on some day of the window:
// a task closed before the window start ($2) is closed on every day of it.
// Dropping those before the per-day cross join keeps the backlog series from
// scaling with every task the workspace ever finished. It needs the cat and
// closed CTEs and exposes cat's columns plus closed_at.
const workloadLiveCTE = `live AS (
    SELECT c.*, x.closed_at
    FROM cat c
    LEFT JOIN closed x ON x.id = c.id
    WHERE x.closed_at IS NULL OR x.closed_at >= $2::timestamptz
)`

// workloadBucketSpec is the SQL and Go shape of one trend bucket: a calendar
// day or an hour in the viewer's zone. Every trend query (member, workspace
// and project series) is built from it, so the three stay in step for both
// granularities.
type workloadBucketSpec struct {
	// series is the CTE body producing one local bucket start named `bucket`.
	series string
	// of maps a timestamptz column to its local bucket start.
	of func(col string) string
	// end maps a bucket column to the timestamptz at which the bucket ends.
	end func(col string) string
	// layout formats a scanned bucket start as the API `date` string.
	layout string
}

func workloadBucket(g WorkloadGranularity) workloadBucketSpec {
	if g == WorkloadGranularityHour {
		return workloadBucketSpec{
			series: `SELECT hour::timestamp AS bucket
    FROM generate_series(
        date_trunc('hour', ($2::timestamptz AT TIME ZONE $4::text)),
        date_trunc('hour', ($3::timestamptz AT TIME ZONE $4::text)),
        interval '1 hour'
    ) AS hour`,
			of: func(col string) string {
				return "date_trunc('hour', " + col + " AT TIME ZONE $4::text)"
			},
			end: func(col string) string {
				return "((" + col + " + interval '1 hour') AT TIME ZONE $4::text)"
			},
			layout: "2006-01-02T15:04",
		}
	}
	return workloadBucketSpec{
		series: `SELECT day::date AS bucket
    FROM generate_series(
        (($2::timestamptz AT TIME ZONE $4::text)::date)::timestamp,
        (($3::timestamptz AT TIME ZONE $4::text)::date)::timestamp,
        interval '1 day'
    ) AS day`,
		of: func(col string) string {
			return "((" + col + " AT TIME ZONE $4::text)::date)"
		},
		end: func(col string) string {
			return "((" + col + " + 1)::timestamp AT TIME ZONE $4::text)"
		},
		layout: time.DateOnly,
	}
}

// workloadTrendSQLFor counts each member's open backlog at the close of every
// bucket (day, or hour for the single-day range) in the window. It reads the
// tasks that exist now, so the series is a reconstruction rather than a
// recorded snapshot: a task that was still open on day N and finished on day
// M > N shows on N and disappears afterwards, which is exactly the shape a
// remaining-work trend should have.
//
// $1 workspace, $2 window start, $3 window end, $4 viewer zone, $5 project
// filter, $6 hidden project ids.
func workloadTrendSQLFor(g WorkloadGranularity) string {
	b := workloadBucket(g)
	return `
WITH win AS (
    SELECT $2::timestamptz AS since, $3::timestamptz AS until,
           '00000000-0000-0000-0000-000000000000'::uuid AS missing
), roster AS (
    SELECT m.user_id
    FROM member m JOIN "user" u ON u.id = m.user_id
    WHERE m.workspace_id = $1::uuid AND u.kind = 'human'
), visible AS (
    SELECT i.id, i.status, i.created_at, i.updated_at,
           COALESCE(m.user_id, win.missing) AS user_id
    FROM issue i CROSS JOIN win
    LEFT JOIN roster m ON m.user_id = COALESCE(
        i.requester_user_id,
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t WHERE t.issue_id = i.id
         ORDER BY t.created_at, t.id LIMIT 1),
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t
         WHERE t.id = i.origin_id AND i.origin_type IN ('agent_create', 'quick_create')),
        CASE WHEN i.creator_type = 'member' THEN i.creator_id END)
    WHERE i.workspace_id = $1::uuid
      AND ($5::uuid IS NULL OR i.project_id = $5::uuid)
      AND ($6::uuid[] IS NULL OR
           NOT (COALESCE(i.project_id, win.missing) = ANY($6::uuid[])))
), st AS (
    SELECT key, category FROM issue_status WHERE workspace_id = $1::uuid
), cat AS (
    SELECT v.id, v.user_id, v.created_at, v.updated_at,
           ` + issueCategorySQL("v.status", "s.category") + ` AS category
    FROM visible v CROSS JOIN win
    LEFT JOIN st s ON s.key = v.status
    WHERE v.user_id <> win.missing
), ` + workloadClosedCTE + `, ` + workloadLiveCTE + `, buckets AS (
    ` + b.series + `
)
SELECT c.user_id::text, d.bucket, count(*)::bigint
FROM live c
CROSS JOIN buckets d
WHERE c.created_at < ` + b.end("d.bucket") + `
  AND NOT COALESCE(c.closed_at < ` + b.end("d.bucket") + `, false)
GROUP BY 1, 2
ORDER BY 1, 2
`
}

// attachWorkloadWorkItems fills each member's capped work-item list and their
// remaining-backlog series. A failure here leaves both empty rather than
// failing the board, because the roster itself answered.
func (h *Handler) attachWorkloadWorkItems(
	r *http.Request,
	resp *DashboardWorkloadResponse,
	member db.Member,
	since, until time.Time,
	project pgtype.UUID,
	hidden projectaccess.Hidden,
	granularity WorkloadGranularity,
) {
	if len(resp.People) == 0 {
		return
	}
	issues, err := h.listWorkloadRecentIssues(r, member.WorkspaceID, since, until, project, hidden)
	if err != nil {
		slog.Warn("workload work items unavailable", "workspace_id", member.WorkspaceID, "error", err)
		issues = nil
	}
	tz := h.resolveViewingTZ(r)
	trend, err := h.listWorkloadTrend(r, member.WorkspaceID, since, until, tz, project, hidden, granularity)
	if err != nil {
		slog.Warn("workload trend unavailable", "workspace_id", member.WorkspaceID, "error", err)
		trend = nil
	}
	for i := range resp.People {
		person := &resp.People[i]
		person.RecentIssues = issues[person.UserID]
		if person.RecentIssues == nil {
			person.RecentIssues = []DashboardWorkloadIssue{}
		}
		person.RemainingTrend = trend[person.UserID]
		if person.RemainingTrend == nil {
			person.RemainingTrend = []DashboardWorkloadTrendPoint{}
		}
	}
}

// listWorkloadRecentIssues loads the capped work-item list per member, keyed by
// user id. Members with no tasks in the window are simply absent from the map.
func (h *Handler) listWorkloadRecentIssues(
	r *http.Request,
	workspaceID pgtype.UUID,
	since, until time.Time,
	project pgtype.UUID,
	hidden projectaccess.Hidden,
) (map[string][]DashboardWorkloadIssue, error) {
	rows, err := h.DB.Query(r.Context(), workloadRecentIssuesSQL,
		workspaceID, since, until, workloadRecentIssueLimit, project, hidden.Param())
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	byUser := make(map[string][]DashboardWorkloadIssue)
	for rows.Next() {
		var userID string
		var issue DashboardWorkloadIssue
		var createdAt, updatedAt time.Time
		if err := rows.Scan(
			&userID,
			&issue.ID,
			&issue.Identifier,
			&issue.Title,
			&issue.Status,
			&issue.Priority,
			&issue.StatusCategory,
			&createdAt,
			&updatedAt,
		); err != nil {
			return nil, err
		}
		issue.PriorityWeight = workloadPriorityWeight(issue.Priority)
		issue.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		issue.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
		byUser[userID] = append(byUser[userID], issue)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return byUser, nil
}

// listWorkloadTrend folds the per-bucket backlog counts into one series per
// member, zero-filled across the window, so a flat line reads as "nothing
// open" rather than "no data". A member the query never returned still gets a
// full-length series: the chart draws one line per person, and a missing array
// would bend it or drop it.
func (h *Handler) listWorkloadTrend(
	r *http.Request,
	workspaceID pgtype.UUID,
	since, until time.Time,
	tz string,
	project pgtype.UUID,
	hidden projectaccess.Hidden,
	granularity WorkloadGranularity,
) (map[string][]DashboardWorkloadTrendPoint, error) {
	b := workloadBucket(granularity)
	rows, err := h.DB.Query(r.Context(), workloadTrendSQLFor(granularity),
		workspaceID, since, until, tz, project, hidden.Param())
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	seen := map[string]map[string]int64{}
	for rows.Next() {
		var userID string
		var bucket time.Time
		var remaining int64
		if err := rows.Scan(&userID, &bucket, &remaining); err != nil {
			return nil, err
		}
		if seen[userID] == nil {
			seen[userID] = map[string]int64{}
		}
		seen[userID][bucket.Format(b.layout)] = remaining
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	buckets := workloadTrendBuckets(since, until, tz, granularity)
	if len(buckets) == 0 {
		return map[string][]DashboardWorkloadTrendPoint{}, nil
	}
	out := make(map[string][]DashboardWorkloadTrendPoint, len(seen))
	for userID, byBucket := range seen {
		series := make([]DashboardWorkloadTrendPoint, 0, len(buckets))
		for _, bucket := range buckets {
			series = append(series, DashboardWorkloadTrendPoint{Date: bucket, Remaining: byBucket[bucket]})
		}
		out[userID] = series
	}
	return out, nil
}

// workloadTrendBuckets lists the window's calendar days (or hours for the
// hourly granularity) in the viewer's zone, matching the series the queries
// generate.
func workloadTrendBuckets(since, until time.Time, tz string, g WorkloadGranularity) []string {
	loc := loadViewingLocation(tz)
	start := since.In(loc)
	end := until.In(loc)
	if g == WorkloadGranularityHour {
		hour := time.Date(start.Year(), start.Month(), start.Day(), start.Hour(), 0, 0, 0, loc)
		last := time.Date(end.Year(), end.Month(), end.Day(), end.Hour(), 0, 0, 0, loc)
		buckets := make([]string, 0, 24)
		for !hour.After(last) && len(buckets) < maxWorkloadHourBuckets {
			buckets = append(buckets, hour.Format("2006-01-02T15:04"))
			hour = hour.Add(time.Hour)
		}
		return buckets
	}
	day := time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, loc)
	last := time.Date(end.Year(), end.Month(), end.Day(), 0, 0, 0, 0, loc)
	days := make([]string, 0, 31)
	for !day.After(last) && len(days) < maxDaysParam+1 {
		days = append(days, day.Format(time.DateOnly))
		day = day.AddDate(0, 0, 1)
	}
	return days
}

// maxWorkloadHourBuckets caps the hourly series (two days plus DST slack).
const maxWorkloadHourBuckets = 2*24 + 2

// workloadCodeResult is the code sweep's answer, held until it is folded
// into the response.
type workloadCodeResult struct {
	totals      map[string]*workloadCodeTotals
	status      string
	connected   int
	read        int
	refreshedAt time.Time
}

// loadWorkloadCode sweeps the workspace's connected repositories for the
// members who authored their commits. It is best effort by design: a code host
// that is slow or refused leaves the block absent and the roster intact.
func (h *Handler) loadWorkloadCode(
	r *http.Request,
	member db.Member,
	since, until time.Time,
) workloadCodeResult {
	totals, status, connected, read, refreshed := h.listWorkloadCode(r.Context(), r, member.WorkspaceID, member, since, until)
	return workloadCodeResult{totals: totals, status: status, connected: connected, read: read, refreshedAt: refreshed}
}

// apply folds the sweep onto the roster rows and totals.
func (c workloadCodeResult) apply(resp *DashboardWorkloadResponse) {
	resp.CodeStatus = c.status
	resp.CodeReposConnected = c.connected
	resp.CodeReposRead = c.read
	if !c.refreshedAt.IsZero() {
		resp.CodeRefreshedAt = c.refreshedAt.UTC().Format(time.RFC3339)
	}
	if len(c.totals) == 0 {
		return
	}
	for i := range resp.People {
		person := &resp.People[i]
		code := c.totals[person.UserID]
		if code == nil {
			continue
		}
		person.Commits = code.commits
		person.CodeMerges = code.merges
		person.CodeAdditions = code.additions
		person.CodeDeletions = code.deletions
		person.CodeRepos = int64(len(code.repos))
		t := &resp.Totals
		t.Commits += code.commits
		t.CodeMerges += code.merges
		t.CodeAdditions += code.additions
		t.CodeDeletions += code.deletions
	}
}

// workloadPrioritySQL sums priority-weighted contribution scores per member
// over the window. The attribution (requester, first run/origin task, direct
// member creator) and the completed/done definitions mirror
// ListDashboardWorkload so the weighted ranking never disagrees with the counts
// beside it.
//
// $1 workspace, $2 window start, $3 window end, $4 project filter,
// $5 hidden project ids.
var workloadPrioritySQL = `
WITH win AS (
    SELECT $2::timestamptz AS since, $3::timestamptz AS until,
           '00000000-0000-0000-0000-000000000000'::uuid AS missing
), roster AS MATERIALIZED (
    SELECT m.id, m.user_id
    FROM member m JOIN "user" u ON u.id = m.user_id
    WHERE m.workspace_id = $1::uuid AND u.kind = 'human'
), visible AS MATERIALIZED (
    SELECT i.id, i.status, i.priority, i.created_at,
           COALESCE(m.user_id, win.missing) AS user_id
    FROM issue i CROSS JOIN win
    LEFT JOIN roster m ON m.user_id = COALESCE(
        i.requester_user_id,
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t WHERE t.issue_id = i.id
         ORDER BY t.created_at, t.id LIMIT 1),
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t
         WHERE t.id = i.origin_id AND i.origin_type IN ('agent_create', 'quick_create')),
        CASE WHEN i.creator_type = 'member' THEN i.creator_id END)
    WHERE i.workspace_id = $1::uuid
      AND ($4::uuid IS NULL OR i.project_id = $4::uuid)
      AND ($5::uuid[] IS NULL OR
           NOT (COALESCE(i.project_id, win.missing) = ANY($5::uuid[])))
), catalog AS (
    SELECT key, category FROM issue_status WHERE workspace_id = $1::uuid
), moves AS (
    -- No upper bound: the first change after the cutoff gives the state at
    -- the cutoff, exactly as in ListDashboardWorkload.
    SELECT a.issue_id, a.id, a.created_at, a.details->>'from' AS old_key, a.details->>'to' AS new_key
    FROM activity_log a CROSS JOIN win
    WHERE a.workspace_id = $1::uuid AND a.action = 'status_changed'
      AND a.created_at >= win.since
), history AS (
    SELECT e.issue_id,
        (array_agg(e.old_key ORDER BY e.created_at, e.id)
            FILTER (WHERE e.created_at >= win.until AND e.old_key <> ''))[1] AS at_cutoff,
        (array_agg(e.old_key ORDER BY e.created_at, e.id)
            FILTER (WHERE e.old_key <> ''))[1] AS initial_key,
        bool_or(e.created_at < win.until AND (e.new_key = 'done' OR new_status.category = 'done')
          AND NOT COALESCE(e.old_key = 'done' OR old_status.category = 'done', false)) AS completed
    FROM moves e CROSS JOIN win
    LEFT JOIN catalog new_status ON new_status.key = e.new_key
    LEFT JOIN catalog old_status ON old_status.key = e.old_key
    GROUP BY e.issue_id
), outcomes AS (
    SELECT i.user_id,
           ` + priorityWeightSQL("i.priority") + ` AS weight,
           i.created_at >= win.since AS created,
           COALESCE(s.category, CASE COALESCE(h.at_cutoff, i.status)
               WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' ELSE 'open' END) AS state,
           COALESCE(h.completed, false) AS completed,
           (h.initial_key = 'done' OR initial.category = 'done') AS born_done
    FROM visible i CROSS JOIN win
    LEFT JOIN history h ON h.issue_id = i.id
    LEFT JOIN catalog s ON s.key = COALESCE(h.at_cutoff, i.status)
    LEFT JOIN catalog initial ON initial.key = h.initial_key
    WHERE i.user_id <> win.missing
      AND i.created_at < win.until AND (i.created_at >= win.since OR h.completed)
)
SELECT user_id::text,
       COALESCE(sum(weight) FILTER (WHERE created), 0)::bigint AS score_created,
       COALESCE(sum(weight) FILTER (WHERE created AND state = 'done'), 0)::bigint AS score_done,
       COALESCE(sum(weight) FILTER (WHERE completed OR (created AND (born_done OR state = 'done'))), 0)::bigint AS score_completed
FROM outcomes
GROUP BY user_id
`

// workloadDailySQLFor builds the workspace-wide output series in the viewer's
// zone: created, completed, reopened, newly blocked, weighted scores and the
// open backlog at the end of each bucket (day, or hour for the single-day
// range). It uses the workload SQL's status-transition definitions, but
// "completed" and "reopened" count events: a task completed, reopened and
// completed again adds two completions. The roster's issues_completed counts
// distinct tasks and includes tasks created as done, which have no transition
// and are absent here, so the summed series need not match it.
//
// $1 workspace, $2 window start, $3 window end, $4 viewer zone,
// $5 project filter, $6 hidden project ids.
func workloadDailySQLFor(g WorkloadGranularity) string {
	b := workloadBucket(g)
	return `
WITH win AS (
    SELECT $2::timestamptz AS since, $3::timestamptz AS until,
           '00000000-0000-0000-0000-000000000000'::uuid AS missing
), visible AS MATERIALIZED (
    SELECT i.id, i.status, i.priority, i.created_at, i.updated_at,
           COALESCE(i.project_id, win.missing) AS project_id
    FROM issue i CROSS JOIN win
    WHERE i.workspace_id = $1::uuid
      AND ($5::uuid IS NULL OR i.project_id = $5::uuid)
      AND ($6::uuid[] IS NULL OR
           NOT (COALESCE(i.project_id, win.missing) = ANY($6::uuid[])))
), st AS (
    SELECT key, category FROM issue_status WHERE workspace_id = $1::uuid
), cat AS (
    SELECT v.id, v.status, v.priority, v.created_at, v.updated_at,
           ` + issueCategorySQL("v.status", "s.category") + ` AS category
    FROM visible v LEFT JOIN st s ON s.key = v.status
), moves AS (
    SELECT a.issue_id, a.created_at, a.details->>'from' AS old_key, a.details->>'to' AS new_key
    FROM activity_log a JOIN visible v ON v.id = a.issue_id CROSS JOIN win
    WHERE a.workspace_id = $1::uuid AND a.action = 'status_changed'
      AND a.created_at >= win.since AND a.created_at < win.until
), events AS (
    SELECT m.created_at,
           ((m.new_key = 'done' OR ns.category = 'done')
             AND NOT COALESCE(m.old_key = 'done' OR os.category = 'done', false)) AS completed,
           ((m.old_key = 'done' OR os.category = 'done')
             AND NOT COALESCE(m.new_key = 'done' OR ns.category = 'done', false)) AS reopened,
           (m.new_key = 'blocked') AS blocked,
           ` + priorityWeightSQL("v.priority") + ` AS weight
    FROM moves m JOIN visible v ON v.id = m.issue_id
    LEFT JOIN st ns ON ns.key = m.new_key
    LEFT JOIN st os ON os.key = m.old_key
), buckets AS (
    ` + b.series + `
), created AS (
    SELECT ` + b.of("v.created_at") + ` AS bucket,
           count(*)::bigint AS n,
           sum(` + priorityWeightSQL("v.priority") + `)::bigint AS score
    FROM visible v CROSS JOIN win
    WHERE v.created_at >= win.since AND v.created_at < win.until
    GROUP BY 1
), completed AS (
    SELECT ` + b.of("e.created_at") + ` AS bucket,
           count(*)::bigint AS n, sum(e.weight)::bigint AS score
    FROM events e WHERE e.completed GROUP BY 1
), reopened AS (
    SELECT ` + b.of("e.created_at") + ` AS bucket, count(*)::bigint AS n
    FROM events e WHERE e.reopened GROUP BY 1
), blocked AS (
    SELECT ` + b.of("e.created_at") + ` AS bucket, count(*)::bigint AS n
    FROM events e WHERE e.blocked GROUP BY 1
), ` + workloadClosedCTE + `, ` + workloadLiveCTE + `, remaining AS (
    SELECT d.bucket, count(*)::bigint AS n
    FROM buckets d CROSS JOIN live c
    WHERE c.created_at < ` + b.end("d.bucket") + `
      AND NOT COALESCE(c.closed_at < ` + b.end("d.bucket") + `, false)
    GROUP BY d.bucket
)
SELECT d.bucket,
       COALESCE(cr.n, 0)::bigint, COALESCE(cr.score, 0)::bigint,
       COALESCE(co.n, 0)::bigint, COALESCE(co.score, 0)::bigint,
       COALESCE(re.n, 0)::bigint, COALESCE(bl.n, 0)::bigint, COALESCE(rm.n, 0)::bigint
FROM buckets d
LEFT JOIN created cr ON cr.bucket = d.bucket
LEFT JOIN completed co ON co.bucket = d.bucket
LEFT JOIN reopened re ON re.bucket = d.bucket
LEFT JOIN blocked bl ON bl.bucket = d.bucket
LEFT JOIN remaining rm ON rm.bucket = d.bucket
ORDER BY d.bucket
`
}

// workloadProjectTrendSQLFor counts each project's remaining open tasks at the
// close of every bucket in the window. It uses the same open-task definition
// as workloadDailySQLFor's remaining count, so summing the project series
// reproduces the total. Tasks outside every project fall into the NULL project
// bucket.
//
// $1 workspace, $2 window start, $3 window end, $4 viewer zone,
// $5 project filter, $6 hidden project ids.
func workloadProjectTrendSQLFor(g WorkloadGranularity) string {
	b := workloadBucket(g)
	return `
WITH win AS (
    SELECT $2::timestamptz AS since, $3::timestamptz AS until,
           '00000000-0000-0000-0000-000000000000'::uuid AS missing
), visible AS MATERIALIZED (
    SELECT i.id, i.status, i.created_at, i.updated_at, i.project_id
    FROM issue i CROSS JOIN win
    WHERE i.workspace_id = $1::uuid
      AND ($5::uuid IS NULL OR i.project_id = $5::uuid)
      AND ($6::uuid[] IS NULL OR
           NOT (COALESCE(i.project_id, win.missing) = ANY($6::uuid[])))
), st AS (
    SELECT key, category FROM issue_status WHERE workspace_id = $1::uuid
), cat AS (
    SELECT v.id, v.project_id, v.created_at, v.updated_at,
           ` + issueCategorySQL("v.status", "s.category") + ` AS category
    FROM visible v LEFT JOIN st s ON s.key = v.status
), ` + workloadClosedCTE + `, ` + workloadLiveCTE + `, buckets AS (
    ` + b.series + `
)
SELECT c.project_id::text, COALESCE(p.title, ''), d.bucket, count(*)::bigint
FROM buckets d
CROSS JOIN live c
LEFT JOIN project p ON p.id = c.project_id AND p.workspace_id = $1::uuid
WHERE c.created_at < ` + b.end("d.bucket") + `
  AND NOT COALESCE(c.closed_at < ` + b.end("d.bucket") + `, false)
GROUP BY 1, 2, 3
ORDER BY 1, 3
`
}

// attachWorkloadInsights adds the priority-weighted scores and the output
// series. Both are best effort: a failed read leaves zeros or an empty series
// instead of failing the roster that already answered.
func (h *Handler) attachWorkloadInsights(
	r *http.Request,
	resp *DashboardWorkloadResponse,
	member db.Member,
	since, until time.Time,
	project pgtype.UUID,
	hidden projectaccess.Hidden,
	granularity WorkloadGranularity,
) {
	resp.Daily = []DashboardWorkloadDailyPoint{}
	if rows, err := h.DB.Query(r.Context(), workloadPrioritySQL,
		member.WorkspaceID, since, until, project, hidden.Param()); err != nil {
		slog.Warn("workload priority scores unavailable", "workspace_id", member.WorkspaceID, "error", err)
	} else {
		defer rows.Close()
		for rows.Next() {
			var userID string
			var created, done, completed int64
			if err := rows.Scan(&userID, &created, &done, &completed); err != nil {
				slog.Warn("workload priority scores scan failed", "error", err)
				break
			}
			resp.Totals.PriorityScore += created
			resp.Totals.PriorityScoreDone += done
			resp.Totals.PriorityScoreCompleted += completed
			for i := range resp.People {
				if resp.People[i].UserID == userID {
					resp.People[i].PriorityScore = created
					resp.People[i].PriorityScoreDone = done
					resp.People[i].PriorityScoreCompleted = completed
					break
				}
			}
		}
		if err := rows.Err(); err != nil {
			slog.Warn("workload priority scores read failed", "error", err)
		}
	}

	tz := h.resolveViewingTZ(r)
	b := workloadBucket(granularity)
	dayRows, err := h.DB.Query(r.Context(), workloadDailySQLFor(granularity),
		member.WorkspaceID, since, until, tz, project, hidden.Param())
	if err != nil {
		slog.Warn("workload daily series unavailable", "workspace_id", member.WorkspaceID, "error", err)
		return
	}
	defer dayRows.Close()
	for dayRows.Next() {
		var bucket time.Time
		var point DashboardWorkloadDailyPoint
		if err := dayRows.Scan(&bucket, &point.Created, &point.PriorityScoreCreated,
			&point.Completed, &point.PriorityScoreCompleted,
			&point.Reopened, &point.Blocked, &point.Remaining); err != nil {
			slog.Warn("workload daily series scan failed", "error", err)
			break
		}
		point.Date = bucket.Format(b.layout)
		resp.Daily = append(resp.Daily, point)
	}
	if err := dayRows.Err(); err != nil {
		slog.Warn("workload daily series read failed", "error", err)
	}
	h.attachWorkloadProjectTrends(r, resp, member, since, until, tz, project, hidden, granularity)
}

// attachWorkloadProjectTrends fills each project's remaining-open-task series,
// zero-filled across the window. A failed read leaves the list empty rather
// than failing the board.
func (h *Handler) attachWorkloadProjectTrends(
	r *http.Request,
	resp *DashboardWorkloadResponse,
	member db.Member,
	since, until time.Time,
	tz string,
	project pgtype.UUID,
	hidden projectaccess.Hidden,
	granularity WorkloadGranularity,
) {
	resp.ProjectTrends = []WorkloadProjectTrend{}
	b := workloadBucket(granularity)
	bucketLabels := workloadTrendBuckets(since, until, tz, granularity)
	if len(bucketLabels) == 0 {
		return
	}
	rows, err := h.DB.Query(r.Context(), workloadProjectTrendSQLFor(granularity),
		member.WorkspaceID, since, until, tz, project, hidden.Param())
	if err != nil {
		slog.Warn("workload project trend unavailable", "workspace_id", member.WorkspaceID, "error", err)
		return
	}
	defer rows.Close()

	type projectBucket struct {
		id    string
		name  string
		byDay map[string]int64
	}
	byProject := map[string]*projectBucket{}
	order := []string{}
	for rows.Next() {
		var projectID *string
		var name string
		var day time.Time
		var remaining int64
		if err := rows.Scan(&projectID, &name, &day, &remaining); err != nil {
			slog.Warn("workload project trend scan failed", "error", err)
			break
		}
		key := ""
		if projectID != nil {
			key = *projectID
		}
		bucket := byProject[key]
		if bucket == nil {
			bucket = &projectBucket{id: key, name: name, byDay: map[string]int64{}}
			byProject[key] = bucket
			order = append(order, key)
		}
		bucket.byDay[day.Format(b.layout)] = remaining
	}
	if err := rows.Err(); err != nil {
		slog.Warn("workload project trend read failed", "error", err)
		return
	}
	if len(order) == 0 {
		return
	}
	// Project titles come with the series; the no-project bucket has no row
	// and reaches the client with an empty name, which the board labels with
	// its own "no project" wording.
	out := make([]WorkloadProjectTrend, 0, len(order))
	for _, key := range order {
		bucket := byProject[key]
		series := make([]DashboardWorkloadTrendPoint, 0, len(bucketLabels))
		for _, label := range bucketLabels {
			series = append(series, DashboardWorkloadTrendPoint{Date: label, Remaining: bucket.byDay[label]})
		}
		entry := WorkloadProjectTrend{Name: bucket.name, RemainingTrend: series}
		if key != "" {
			id := key
			entry.ProjectID = &id
		}
		out = append(out, entry)
	}
	resp.ProjectTrends = out
}
