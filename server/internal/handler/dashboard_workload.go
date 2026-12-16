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
	CreatedAt      string `json:"created_at"`
	UpdatedAt      string `json:"updated_at"`
}

// DashboardWorkloadTrendPoint is one day of a member's open backlog, counted at
// the end of that day in the viewer's zone. It is reconstructed from the tasks
// that exist now, so it is a faithful history of what is still on the books and
// not a recorded snapshot: a task finished later at day N is absent from day N.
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
}

type DashboardWorkloadTotals struct {
	Members int64 `json:"members"`
	WorkloadMeasures
	Commits       int64 `json:"commits"`
	CodeMerges    int64 `json:"code_merges"`
	CodeAdditions int64 `json:"code_additions"`
	CodeDeletions int64 `json:"code_deletions"`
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
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}
	restricted, ok := h.dashboardRestrictedAgents(w, r, workspaceID, member.Role)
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
		GeneratedAt: generatedAt.Format(time.RFC3339Nano), Days: days,
		People: []DashboardWorkloadPerson{}, Projects: []WorkloadProjectCost{}}
	for _, row := range rows {
		resp.add(row)
	}
	resp.Totals.Members = int64(len(resp.People))

	// The work items and the backlog trend are separate round trips on
	// purpose: folding them into the roster aggregate would multiply its joins
	// and turn one snapshot into a row explosion. Neither is fatal — a board
	// that cannot list a member's tasks still shows the member.
	h.attachWorkloadWorkItems(r, &resp, member, since, until, project, hidden)
	h.attachWorkloadCode(r, &resp, member, since, until)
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

// workloadRecentIssueLimit is how many work items one member's row carries.
// The board shows them by default, so this is a display budget rather than a
// cap on what the member did — the roster counts remain the authoritative total.
const workloadRecentIssueLimit = 10

// workloadRecentIssuesSQL resolves each member's most recently updated tasks in
// the window. It reads the same `visible` scope as the roster so a hidden
// project or a project filter cannot leak a task the caller may not see, and
// attributes it the same way: requester first, then a direct human creator.
//
// $1 workspace, $2 window start, $3 window end, $4 limit, $5 project filter,
// $6 hidden project ids.
const workloadRecentIssuesSQL = `
WITH win AS (
    SELECT $2::timestamptz AS since, $3::timestamptz AS until,
           '00000000-0000-0000-0000-000000000000'::uuid AS missing
), roster AS (
    SELECT m.id, m.user_id
    FROM member m JOIN "user" u ON u.id = m.user_id
    WHERE m.workspace_id = $1::uuid AND u.kind = 'human'
), visible AS (
    SELECT i.id, i.number, i.title, i.status, i.created_at, i.updated_at, i.workspace_id,
           COALESCE(m.user_id, win.missing) AS user_id
    FROM issue i CROSS JOIN win
    LEFT JOIN roster m ON m.user_id = COALESCE(i.requester_user_id,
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
           v.title, v.status,
           COALESCE(s.category,
               CASE v.status
                   WHEN 'done' THEN 'done'
                   WHEN 'cancelled' THEN 'closed'
                   WHEN 'in_progress' THEN 'started'
                   WHEN 'in_review' THEN 'started'
                   WHEN 'blocked' THEN 'started'
                   ELSE 'unstarted'
               END) AS category,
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
SELECT user_id::text, id::text, identifier, title, status, category,
       created_at, updated_at
FROM ranked
WHERE rn <= $4
ORDER BY user_id, rn
`

// workloadTrendSQL counts each member's open backlog at the close of every day
// in the window. It reads the tasks that exist now, so the series is a
// reconstruction rather than a recorded snapshot: a task that was still open on
// day N and finished on day M > N shows on N and disappears afterwards, which
// is exactly the shape a remaining-work trend should have.
//
// $1 workspace, $2 window start, $3 window end, $4 viewer zone, $5 project
// filter, $6 hidden project ids.
const workloadTrendSQL = `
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
    LEFT JOIN roster m ON m.user_id = COALESCE(i.requester_user_id,
        CASE WHEN i.creator_type = 'member' THEN i.creator_id END)
    WHERE i.workspace_id = $1::uuid
      AND ($5::uuid IS NULL OR i.project_id = $5::uuid)
      AND ($6::uuid[] IS NULL OR
           NOT (COALESCE(i.project_id, win.missing) = ANY($6::uuid[])))
), st AS (
    SELECT key, category FROM issue_status WHERE workspace_id = $1::uuid
), days AS (
    SELECT day::date AS day
    FROM generate_series(
        (($2::timestamptz AT TIME ZONE $4::text)::date)::timestamp,
        (($3::timestamptz AT TIME ZONE $4::text)::date)::timestamp,
        interval '1 day'
    ) AS day
)
SELECT v.user_id::text, d.day, count(*)::bigint
FROM visible v
CROSS JOIN days d
LEFT JOIN st s ON s.key = v.status
CROSS JOIN win
WHERE v.user_id <> win.missing
  AND v.created_at < ((d.day + 1)::timestamp AT TIME ZONE $4::text)
  AND NOT (
      COALESCE(s.category,
          CASE v.status
              WHEN 'done' THEN 'done'
              WHEN 'cancelled' THEN 'closed'
              WHEN 'in_progress' THEN 'started'
              WHEN 'in_review' THEN 'started'
              WHEN 'blocked' THEN 'started'
              ELSE 'unstarted'
          END) IN ('done', 'closed')
      AND v.updated_at < ((d.day + 1)::timestamp AT TIME ZONE $4::text)
  )
GROUP BY 1, 2
ORDER BY 1, 2
`

// attachWorkloadWorkItems fills each member's capped work-item list and their
// daily remaining-backlog series. A failure here leaves both empty rather than
// failing the board, because the roster itself answered.
func (h *Handler) attachWorkloadWorkItems(
	r *http.Request,
	resp *DashboardWorkloadResponse,
	member db.Member,
	since, until time.Time,
	project pgtype.UUID,
	hidden projectaccess.Hidden,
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
	trend, err := h.listWorkloadTrend(r, member.WorkspaceID, since, until, tz, project, hidden)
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
			&issue.StatusCategory,
			&createdAt,
			&updatedAt,
		); err != nil {
			return nil, err
		}
		issue.CreatedAt = createdAt.UTC().Format(time.RFC3339)
		issue.UpdatedAt = updatedAt.UTC().Format(time.RFC3339)
		byUser[userID] = append(byUser[userID], issue)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return byUser, nil
}

// listWorkloadTrend folds the per-day backlog counts into one series per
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
) (map[string][]DashboardWorkloadTrendPoint, error) {
	rows, err := h.DB.Query(r.Context(), workloadTrendSQL,
		workspaceID, since, until, tz, project, hidden.Param())
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	seen := map[string]map[string]int64{}
	for rows.Next() {
		var userID string
		var day time.Time
		var remaining int64
		if err := rows.Scan(&userID, &day, &remaining); err != nil {
			return nil, err
		}
		if seen[userID] == nil {
			seen[userID] = map[string]int64{}
		}
		seen[userID][day.Format(time.DateOnly)] = remaining
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	days := workloadTrendDays(since, until, tz)
	if len(days) == 0 {
		return map[string][]DashboardWorkloadTrendPoint{}, nil
	}
	out := make(map[string][]DashboardWorkloadTrendPoint, len(seen))
	for userID, byDay := range seen {
		series := make([]DashboardWorkloadTrendPoint, 0, len(days))
		for _, day := range days {
			series = append(series, DashboardWorkloadTrendPoint{Date: day, Remaining: byDay[day]})
		}
		out[userID] = series
	}
	return out, nil
}

// workloadTrendDays lists the window's calendar days in the viewer's zone,
// matching the series the query generates.
func workloadTrendDays(since, until time.Time, tz string) []string {
	loc := loadViewingLocation(tz)
	start := since.In(loc)
	end := until.In(loc)
	day := time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, loc)
	last := time.Date(end.Year(), end.Month(), end.Day(), 0, 0, 0, 0, loc)
	days := make([]string, 0, 31)
	for !day.After(last) && len(days) < maxDaysParam+1 {
		days = append(days, day.Format(time.DateOnly))
		day = day.AddDate(0, 0, 1)
	}
	return days
}

// attachWorkloadCode folds the workspace's connected repositories onto the
// members who authored their commits. It is best effort by design: a code host
// that is slow or refused leaves the block absent and the roster intact.
func (h *Handler) attachWorkloadCode(
	r *http.Request,
	resp *DashboardWorkloadResponse,
	member db.Member,
	since, until time.Time,
) {
	totals, status, connected, read := h.listWorkloadCode(r.Context(), r, member.WorkspaceID, member, since, until)
	resp.CodeStatus = status
	resp.CodeReposConnected = connected
	resp.CodeReposRead = read
	if len(totals) == 0 {
		return
	}
	for i := range resp.People {
		person := &resp.People[i]
		code := totals[person.UserID]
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
