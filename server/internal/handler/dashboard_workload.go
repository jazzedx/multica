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
}

type DashboardWorkloadTotals struct {
	Members int64 `json:"members"`
	WorkloadMeasures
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
