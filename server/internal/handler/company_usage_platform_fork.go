package handler

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/platformusage"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Platform management board (VTX-380): the parameters, the previous-period
// comparison, the per-workspace commit origins and the project rows the board
// adds on top of the company usage report (VTX-310). All rules live in
// server/internal/custom/platformusage; this file is the handler adapter.

// companyOriginTimeout bounds the commit-origin sweep. A workspace whose code
// host does not answer within it simply has no origin summary, and the board
// names that part unavailable instead of showing a zero.
const companyOriginTimeout = 20 * time.Second

// CompanyComparisonDaily is one day of the previous period's trend lines.
type CompanyComparisonDaily struct {
	Date            string `json:"date"`
	ActiveMembers   *int64 `json:"active_members"`
	IssuesCreated   *int64 `json:"issues_created"`
	IssuesCompleted *int64 `json:"issues_completed"`
	Commits         *int64 `json:"commits"`
}

// CompanyComparison is the same report one period earlier: the figures the
// KPI band compares against and the dashed line of the trend chart. A nil
// field could not be read and must show as unavailable, never as zero.
type CompanyComparison struct {
	From              string                   `json:"from"`
	To                string                   `json:"to"`
	ActiveMembers     *int64                   `json:"active_members"`
	TasksCreated      *int64                   `json:"tasks_created"`
	TasksCompleted    *int64                   `json:"tasks_completed"`
	Runs              *int64                   `json:"runs"`
	RunsSucceeded     *int64                   `json:"runs_succeeded"`
	CostUsdTicks      *int64                   `json:"cost_usd_ticks"`
	AttentionProjects *int64                   `json:"attention_projects"`
	BlockedTasks      *int64                   `json:"blocked_tasks"`
	Daily             []CompanyComparisonDaily `json:"daily"`
}

// companyDailyCommits is one workspace's commit count on one day.
type companyDailyCommits struct {
	workspaceID string
	day         string
	commits     int64
}

// companyBlockedTasks is one workspace's count of tasks created in the
// period that are blocked now.
type companyBlockedTasks struct {
	workspaceID string
	total       int64
}

// companyComparisonStats carries the previous period's measures. Each is
// independent so one failed read leaves only its own field nil.
type companyComparisonStats struct {
	runs          companyStatsMeasure[[]companyAgentRun]
	outcomes      companyStatsMeasure[[]companyIssueOutcome]
	completions   companyStatsMeasure[[]companyIssueCompletion]
	models        companyStatsMeasure[[]companyModelUsage]
	projectDetail companyStatsMeasure[[]companyWorkspaceProjectDetail]
	blocked       companyStatsMeasure[[]companyBlockedTasks]
	commitsDaily  companyStatsMeasure[[]companyDailyCommits]
}

// companyCurrentExtras are the extra current-period measures the board reads:
// the daily commit line of the trend chart and the blocked task count of the
// attention KPI.
type companyCurrentExtras struct {
	blocked      companyStatsMeasure[[]companyBlockedTasks]
	commitsDaily companyStatsMeasure[[]companyDailyCommits]
}

// filterCompanyWorkspaces keeps the workspaces of the chosen company and scope.
func filterCompanyWorkspaces(
	workspaces []db.ListCompanyWorkspacesRow,
	company platformusage.Company,
	scope platformusage.Scope,
	viewerWorkspaceIDs []string,
) []db.ListCompanyWorkspacesRow {
	all := make([]string, len(workspaces))
	for i, ws := range workspaces {
		all[i] = uuidToString(ws.ID)
	}
	allowed := make(map[string]struct{})
	for _, id := range scope.WorkspaceIDs(all, viewerWorkspaceIDs) {
		allowed[id] = struct{}{}
	}
	out := make([]db.ListCompanyWorkspacesRow, 0, len(workspaces))
	for _, ws := range workspaces {
		if _, ok := allowed[uuidToString(ws.ID)]; !ok {
			continue
		}
		if !company.Matches(ws.OwnerEmail) {
			continue
		}
		out = append(out, ws)
	}
	return out
}

// readCompanyWorkspacePeople counts the distinct human members of the given
// workspaces, so a company or scope filter also narrows the roster.
func (h *Handler) readCompanyWorkspacePeople(ctx context.Context, workspaceIDs []pgtype.UUID) (int64, error) {
	var people int64
	err := h.DB.QueryRow(ctx, `SELECT count(DISTINCT m.user_id)::bigint
		FROM member m JOIN "user" u ON u.id = m.user_id
		WHERE u.kind = 'human' AND m.workspace_id = ANY($1::uuid[])`, workspaceIDs).Scan(&people)
	if err != nil {
		return 0, fmt.Errorf("count company workspace members: %w", err)
	}
	return people, nil
}

// readCompanyDailyCommits reads commits per workspace and day from the cached
// repository history the code measures already count.
func readCompanyDailyCommits(ctx context.Context, tx pgx.Tx, workspaceIDs []pgtype.UUID, tz string, since, until pgtype.Timestamptz) ([]companyDailyCommits, error) {
	rows, err := tx.Query(ctx, `SELECT workspace_id::text,
	       to_char(committed_at AT TIME ZONE $2::text, 'YYYY-MM-DD')::text AS day,
	       count(*)::bigint
	FROM commits
	WHERE workspace_id = ANY($1::uuid[])
	  AND committed_at >= $3::timestamptz AND committed_at < $4::timestamptz
	GROUP BY 1, 2`, workspaceIDs, tz, since, until)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []companyDailyCommits
	for rows.Next() {
		var item companyDailyCommits
		if err := rows.Scan(&item.workspaceID, &item.day, &item.commits); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// readCompanyBlockedTasks counts the tasks created in the window whose status
// is blocked now.
func readCompanyBlockedTasks(ctx context.Context, tx pgx.Tx, workspaceIDs []pgtype.UUID, since, until pgtype.Timestamptz) ([]companyBlockedTasks, error) {
	rows, err := tx.Query(ctx, `SELECT i.workspace_id::text, count(*)::bigint
	FROM issue i
	LEFT JOIN issue_status s ON s.workspace_id = i.workspace_id AND s.key = i.status
	WHERE i.workspace_id = ANY($1::uuid[])
	  AND i.created_at >= $2::timestamptz AND i.created_at < $3::timestamptz
	  AND COALESCE(s.category, CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'blocked'
	GROUP BY 1`, workspaceIDs, since, until)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []companyBlockedTasks
	for rows.Next() {
		var item companyBlockedTasks
		if err := rows.Scan(&item.workspaceID, &item.total); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// loadCompanyCurrentExtras reads the current period's blocked tasks and daily
// commits side by side with the other measures.
func (h *Handler) loadCompanyCurrentExtras(ctx context.Context, workspaceIDs []pgtype.UUID, tz string, since, until pgtype.Timestamptz) companyCurrentExtras {
	var out companyCurrentExtras
	var wg sync.WaitGroup
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.blocked, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyBlockedTasks, error) {
		return readCompanyBlockedTasks(ctx, tx, workspaceIDs, since, until)
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.commitsDaily, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyDailyCommits, error) {
		return readCompanyDailyCommits(ctx, tx, workspaceIDs, tz, since, until)
	})
	wg.Wait()
	return out
}

// loadCompanyComparison reads the previous period's figures, reusing the same
// aggregation functions over the shifted window.
func (h *Handler) loadCompanyComparison(
	ctx context.Context,
	workspaceIDs []pgtype.UUID,
	tz string,
	since, until pgtype.Timestamptz,
	today pgtype.Date,
) (companyActivityMeasures, companyComparisonStats) {
	activity := h.loadCompanyActivityMeasures(ctx, workspaceIDs, tz, since, until)
	var stats companyComparisonStats
	var wg sync.WaitGroup
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &stats.runs, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyAgentRun, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyAgentRuns(ctx, db.ListCompanyAgentRunsParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyAgentRun, len(rows))
		for i, row := range rows {
			items[i] = companyAgentRun{workspaceID: uuidToString(row.WorkspaceID), day: row.Day, status: row.Status, total: row.Total}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &stats.outcomes, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyIssueOutcome, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyIssueOutcomes(ctx, db.ListCompanyIssueOutcomesParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyIssueOutcome, len(rows))
		for i, row := range rows {
			items[i] = companyIssueOutcome{workspaceID: uuidToString(row.WorkspaceID), day: row.Day, created: row.Created, done: row.Done, closed: row.Closed}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &stats.completions, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyIssueCompletion, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyIssueCompletions(ctx, db.ListCompanyIssueCompletionsParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyIssueCompletion, len(rows))
		for i, row := range rows {
			items[i] = companyIssueCompletion{workspaceID: uuidToString(row.WorkspaceID), day: row.Day, completed: row.Completed}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &stats.models, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyModelUsage, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyModelUsage(ctx, db.ListCompanyModelUsageParams{
			WorkspaceIds: workspaceIDs, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyModelUsage, len(rows))
		for i, row := range rows {
			items[i] = companyModelUsage{
				provider: row.Provider, model: row.Model,
				inputTokens: row.InputTokens, outputTokens: row.OutputTokens,
				cacheReadTokens: row.CacheReadTokens, cacheWriteTokens: row.CacheWriteTokens,
				costUsdTicks:        row.CostUsdTicks,
				uncostedInputTokens: row.UncostedInputTokens, uncostedOutputTokens: row.UncostedOutputTokens,
				uncostedCacheReadTokens: row.UncostedCacheReadTokens, uncostedCacheWriteTokens: row.UncostedCacheWriteTokens,
			}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &stats.projectDetail, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceProjectDetail, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyWorkspaceProjectDetails(ctx, db.ListCompanyWorkspaceProjectDetailsParams{
			WorkspaceIds: workspaceIDs, Today: today,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyWorkspaceProjectDetail, len(rows))
		for i, row := range rows {
			var dueDate *string
			if row.DueDate.Valid {
				formatted := row.DueDate.Time.Format(time.DateOnly)
				dueDate = &formatted
			}
			items[i] = companyWorkspaceProjectDetail{
				workspaceID: uuidToString(row.WorkspaceID), id: uuidToString(row.ID), title: row.Title,
				status: row.Status, leadName: row.LeadName, dueDate: dueDate,
				issues: row.Issues, doneIssues: row.DoneIssues, blockedIssues: row.BlockedIssues, overdueIssues: row.OverdueIssues,
			}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &stats.blocked, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyBlockedTasks, error) {
		return readCompanyBlockedTasks(ctx, tx, workspaceIDs, since, until)
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &stats.commitsDaily, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyDailyCommits, error) {
		return readCompanyDailyCommits(ctx, tx, workspaceIDs, tz, since, until)
	})
	wg.Wait()
	return activity, stats
}

// buildCompanyComparison folds the previous period's measures into the
// comparison block. Any failed measure leaves only its own fields nil.
func buildCompanyComparison(
	dates []string,
	activity companyActivityMeasures,
	stats companyComparisonStats,
	today string,
) CompanyComparison {
	out := CompanyComparison{From: dates[0], To: dates[len(dates)-1]}
	dayIndex := make(map[string]int, len(dates))
	for i, date := range dates {
		dayIndex[date] = i
	}
	out.Daily = make([]CompanyComparisonDaily, len(dates))
	for i, date := range dates {
		out.Daily[i].Date = date
	}

	// Active members need every activity measure: with one missing the count
	// would be too low.
	active := map[string]struct{}{}
	activeByDay := make([]map[string]struct{}, len(dates))
	complete := true
	for _, measure := range []companyActivityMeasure{activity.chats, activity.messages, activity.issues, activity.comments} {
		if measure.err != nil {
			complete = false
			continue
		}
		for _, row := range measure.rows {
			if row.fromGroup {
				continue
			}
			di, known := dayIndex[row.day]
			if !known {
				continue
			}
			active[row.userID] = struct{}{}
			if activeByDay[di] == nil {
				activeByDay[di] = map[string]struct{}{}
			}
			activeByDay[di][row.userID] = struct{}{}
		}
	}
	if complete {
		total := int64(len(active))
		out.ActiveMembers = &total
		for i := range out.Daily {
			count := int64(len(activeByDay[i]))
			out.Daily[i].ActiveMembers = &count
		}
	}
	if activity.issues.err == nil {
		total := int64(0)
		for i := range out.Daily {
			day := int64(0)
			out.Daily[i].IssuesCreated = &day
		}
		for _, row := range activity.issues.rows {
			if row.fromGroup {
				continue
			}
			di, known := dayIndex[row.day]
			if !known {
				continue
			}
			total += row.total
			*out.Daily[di].IssuesCreated += row.total
		}
		out.TasksCreated = &total
	}
	if stats.outcomes.err == nil {
		total := int64(0)
		for _, row := range stats.outcomes.rows {
			total += row.created
		}
		out.TasksCreated = &total
	}
	if stats.completions.err == nil {
		total := int64(0)
		for i := range out.Daily {
			day := int64(0)
			out.Daily[i].IssuesCompleted = &day
		}
		for _, row := range stats.completions.rows {
			di, known := dayIndex[row.day]
			if !known {
				continue
			}
			total += row.completed
			*out.Daily[di].IssuesCompleted += row.completed
		}
		out.TasksCompleted = &total
	}
	if stats.runs.err == nil {
		total, succeeded := int64(0), int64(0)
		for _, row := range stats.runs.rows {
			total += row.total
			if row.status == "completed" {
				succeeded += row.total
			}
		}
		out.Runs = &total
		out.RunsSucceeded = &succeeded
	}
	if stats.models.err == nil {
		ticks := int64(0)
		for _, row := range stats.models.rows {
			ticks += row.costUsdTicks
		}
		out.CostUsdTicks = &ticks
	}
	if stats.projectDetail.err == nil {
		attention := int64(0)
		for _, row := range stats.projectDetail.rows {
			risk := platformusage.ProjectRisk(platformusage.ProjectRiskInput{
				Status:        row.status,
				DueDate:       derefString(row.dueDate),
				Issues:        row.issues,
				DoneIssues:    row.doneIssues,
				BlockedIssues: row.blockedIssues,
			}, today)
			if risk != platformusage.RiskNone {
				attention++
			}
		}
		out.AttentionProjects = &attention
	}
	if stats.blocked.err == nil {
		blocked := int64(0)
		for _, row := range stats.blocked.rows {
			blocked += row.total
		}
		out.BlockedTasks = &blocked
	}
	if stats.commitsDaily.err == nil {
		for i := range out.Daily {
			day := int64(0)
			out.Daily[i].Commits = &day
		}
		for _, row := range stats.commitsDaily.rows {
			di, known := dayIndex[row.day]
			if !known {
				continue
			}
			*out.Daily[di].Commits += row.commits
		}
	}
	return out
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

// companyProjectRow is one project of the project progress list, with the
// start date the risk rule needs.
type companyProjectRow struct {
	workspaceID   string
	projectID     string
	title         string
	status        string
	startDate     string
	dueDate       string
	leadName      string
	issues        int64
	doneIssues    int64
	blockedIssues int64
}

// loadCompanyProjectRows reads the non-archived projects of the given
// workspaces with their task progress, the same definition as
// ListCompanyWorkspaceProjectDetails plus the start date.
func (h *Handler) loadCompanyProjectRows(ctx context.Context, workspaceIDs []pgtype.UUID, today pgtype.Date) ([]companyProjectRow, error) {
	rows, err := h.DB.Query(ctx, `WITH projects AS (
    SELECT p.workspace_id, p.id, p.title, p.status, p.start_date, p.due_date,
           CASE
               WHEN p.lead_type = 'member' THEN COALESCE(u.name, '')
               WHEN p.lead_type = 'agent' THEN COALESCE(a.name, '')
               ELSE ''
           END::text AS lead_name
    FROM project p
    LEFT JOIN "user" u ON p.lead_type = 'member' AND u.id = p.lead_id
    LEFT JOIN agent a ON p.lead_type = 'agent' AND a.id = p.lead_id
    WHERE p.workspace_id = ANY($1::uuid[])
      AND p.archived_at IS NULL
), project_issues AS (
    SELECT pr.workspace_id, pr.id AS project_id,
           count(i.id)::bigint AS issues,
           count(i.id) FILTER (
               WHERE COALESCE(s.category,
                   CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'done'
           )::bigint AS done_issues,
           count(i.id) FILTER (
               WHERE COALESCE(s.category,
                   CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'blocked'
           )::bigint AS blocked_issues
    FROM projects pr
    JOIN issue i ON i.project_id = pr.id AND i.workspace_id = pr.workspace_id
    LEFT JOIN issue_status s ON s.workspace_id = i.workspace_id AND s.key = i.status
    GROUP BY pr.workspace_id, pr.id
)
SELECT pr.workspace_id::text,
       pr.id::text,
       pr.title,
       pr.status,
       COALESCE(to_char(pr.start_date, 'YYYY-MM-DD'), '')::text,
       COALESCE(to_char(pr.due_date, 'YYYY-MM-DD'), '')::text,
       pr.lead_name,
       COALESCE(pi.issues, 0)::bigint,
       COALESCE(pi.done_issues, 0)::bigint,
       COALESCE(pi.blocked_issues, 0)::bigint
FROM projects pr
LEFT JOIN project_issues pi ON pi.workspace_id = pr.workspace_id AND pi.project_id = pr.id
ORDER BY pr.workspace_id, pr.title, pr.id`, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []companyProjectRow
	for rows.Next() {
		var item companyProjectRow
		if err := rows.Scan(&item.workspaceID, &item.projectID, &item.title, &item.status,
			&item.startDate, &item.dueDate, &item.leadName,
			&item.issues, &item.doneIssues, &item.blockedIssues); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// buildCompanyProjectRows folds the project reads into the sorted project list
// with each project's single risk label.
func buildCompanyProjectRows(
	rows []companyProjectRow,
	workspaceNames map[string]string,
	today string,
) []platformusage.ProjectRow {
	out := make([]platformusage.ProjectRow, 0, len(rows))
	for _, row := range rows {
		var due *string
		if row.dueDate != "" {
			value := row.dueDate
			due = &value
		}
		out = append(out, platformusage.ProjectRow{
			WorkspaceID:   row.workspaceID,
			WorkspaceName: workspaceNames[row.workspaceID],
			ProjectID:     row.projectID,
			ProjectName:   row.title,
			OwnerName:     row.leadName,
			Status:        row.status,
			DueDate:       due,
			IssuesTotal:   row.issues,
			IssuesDone:    row.doneIssues,
			Risk: platformusage.ProjectRisk(platformusage.ProjectRiskInput{
				Status:        row.status,
				StartDate:     row.startDate,
				DueDate:       row.dueDate,
				Issues:        row.issues,
				DoneIssues:    row.doneIssues,
				BlockedIssues: row.blockedIssues,
			}, today),
		})
	}
	platformusage.SortProjectRows(out)
	return out
}

// loadCompanyWorkspaceOrigins reads each workspace's commit origins over the
// period, reusing the code pipeline board's evidence chain (the same task
// windows, push ranges and origin classes). The sweep is bounded by
// companyOriginTimeout; when it does not finish, or any workspace's code host
// fails, the origins are unavailable rather than partial.
func (h *Handler) loadCompanyWorkspaceOrigins(
	ctx context.Context,
	workspaceIDs []pgtype.UUID,
	since, until time.Time,
) map[string]platformusage.OriginCounts {
	originCtx, cancel := context.WithTimeout(ctx, companyOriginTimeout)
	defer cancel()
	out := make(map[string]platformusage.OriginCounts, len(workspaceIDs))
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)
	failed := false
	for _, ws := range workspaceIDs {
		wg.Add(1)
		go func(ws pgtype.UUID) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-originCtx.Done():
				mu.Lock()
				failed = true
				mu.Unlock()
				return
			}
			defer func() { <-sem }()
			counts, err := h.companyWorkspaceOrigin(originCtx, ws, since, until)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				slog.Warn("company workspace origin unavailable", "workspace", uuidToString(ws), "error", err)
				failed = true
				return
			}
			out[uuidToString(ws)] = counts
		}(ws)
	}
	wg.Wait()
	if failed || originCtx.Err() != nil {
		return nil
	}
	return out
}

// companyWorkspaceOrigin sums one workspace's commits by origin class.
func (h *Handler) companyWorkspaceOrigin(ctx context.Context, ws pgtype.UUID, since, until time.Time) (platformusage.OriginCounts, error) {
	var total platformusage.OriginCounts
	sources, err := h.workspaceActivitySources(ctx, ws)
	if err != nil {
		return total, err
	}
	for _, source := range sources {
		client, done, err := h.activityClient(ctx, source)
		if err != nil {
			done()
			return total, err
		}
		history, err := client.History(ctx, since, until)
		if err == nil {
			_ = h.attributeActivity(ctx, ws, client, &history)
			if originErr := h.classifyActivityOrigin(ctx, ws, client, source.ID, since, until, &history); originErr != nil {
				err = originErr
			}
		}
		done()
		if err != nil {
			return total, err
		}
		for _, commit := range history.Commits {
			if commit.Upstream {
				continue
			}
			total.Total++
			switch commit.Origin {
			case repoactivity.OriginMultica:
				total.Multica++
			case repoactivity.OriginMulticaInferred:
				total.MulticaInferred++
			case repoactivity.OriginAiOutside:
				total.AiOutside++
			default:
				total.Other++
			}
		}
	}
	total.Finish()
	return total, nil
}

// sortWorkspaceRowsByMembers keeps the report rows in a stable order: most
// members first, then by name.
func sortWorkspaceRowsByMembers(rows []db.ListCompanyWorkspacesRow) {
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Members != rows[j].Members {
			return rows[i].Members > rows[j].Members
		}
		return rows[i].Name < rows[j].Name
	})
}

// writeCompanyBadRequest reports an invalid company/scope parameter.
func writeCompanyBadRequest(w http.ResponseWriter, message string) {
	writeError(w, http.StatusBadRequest, message)
}

// applyCompanyCurrentExtras fills the current period's daily commit line and
// blocked task count. A failed measure leaves its field nil.
func applyCompanyCurrentExtras(resp *CompanyMemberActivityResponse, extras companyCurrentExtras) {
	if extras.blocked.err == nil {
		blocked := int64(0)
		byWorkspace := make(map[string]int64, len(extras.blocked.rows))
		for _, row := range extras.blocked.rows {
			blocked += row.total
			byWorkspace[row.workspaceID] = row.total
		}
		resp.Tasks.Blocked = &blocked
		for i := range resp.Workspaces {
			value := byWorkspace[resp.Workspaces[i].ID]
			resp.Workspaces[i].Tasks.Blocked = &value
		}
	}
	if extras.commitsDaily.err == nil {
		dayIndex := make(map[string]int, len(resp.Daily))
		for i := range resp.Daily {
			dayIndex[resp.Daily[i].Date] = i
			zero := int64(0)
			resp.Daily[i].Commits = &zero
		}
		for _, row := range extras.commitsDaily.rows {
			if di, known := dayIndex[row.day]; known {
				*resp.Daily[di].Commits += row.commits
			}
		}
	}
}
