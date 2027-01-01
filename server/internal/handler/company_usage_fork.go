package handler

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/platformusage"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Company usage (VTX-310): the member activity of every workspace in the
// instance, folded into one company view for the company admins (the owners
// and admins of the admin workspace). Same measures and the same definitions
// as dashboard_member_activity_fork.go; counts only, never content.

// CompanyAccessResponse is GET /api/company/access: whether the current
// workspace shows the company usage entry to this viewer.
type CompanyAccessResponse struct {
	Available bool `json:"available"`
}

// CompanyAdminWorkspaceRef names the workspace whose owners and admins are
// the company admins.
type CompanyAdminWorkspaceRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Slug string `json:"slug"`
}

// CompanyMemberActivityTotals is the company-wide sum. Nil on a measure
// means it could not be read and must show as unavailable, never as zero.
type CompanyMemberActivityTotals struct {
	// Workspaces is how many workspaces the figures cover.
	Workspaces int64 `json:"workspaces"`
	// Members is the roster across workspaces, each person once.
	Members int64 `json:"members"`
	// ActiveMembers needs every measure: with one missing it would be too low.
	ActiveMembers *int64 `json:"active_members"`
	MemberActivityCounts
	GroupChannelMessages *int64 `json:"group_channel_messages"`
}

// CompanyMemberActivityDay is one day of the company trend. Commits is the
// cached repository history's commit count for the day, the last line of the
// trend chart.
type CompanyMemberActivityDay struct {
	Date          string `json:"date"`
	ActiveMembers *int64 `json:"active_members"`
	Commits       *int64 `json:"commits"`
	MemberActivityCounts
}

// CompanyWorkspaceAgents is one workspace's agent usage in the detail table.
// Nil on a figure means it could not be read.
type CompanyWorkspaceAgents struct {
	Total     *int64 `json:"total"`
	Runs      *int64 `json:"runs"`
	Succeeded *int64 `json:"runs_succeeded"`
	Failed    *int64 `json:"runs_failed"`
	Cancelled *int64 `json:"runs_cancelled"`
}

// CompanyWorkspaceTasks is one workspace's task outcomes. Done/closed count
// tasks created in the period by their state at the period end; Completed
// counts every task that entered a done status during the period by
// completion time, including tasks created earlier.
type CompanyWorkspaceTasks struct {
	Created   *int64 `json:"created"`
	Done      *int64 `json:"done"`
	Closed    *int64 `json:"closed"`
	Completed *int64 `json:"completed"`
	// Blocked counts the tasks created in the period that are blocked now;
	// nil when the read failed.
	Blocked *int64 `json:"blocked"`
	// Daily is the workspace's task creation and completion trend; its date
	// axis matches the company-wide Tasks.Daily. A failed read leaves the field
	// nil, never zero.
	Daily []CompanyTaskDay `json:"daily"`
}

// CompanyWorkspaceCode is one workspace's connected repositories and the
// committed lines the cached repository history holds for the period.
type CompanyWorkspaceCode struct {
	Repositories *int64 `json:"repositories"`
	Commits      *int64 `json:"commits"`
	Additions    *int64 `json:"additions"`
	Deletions    *int64 `json:"deletions"`
	// RefreshedAt is when the cached repository history behind these figures
	// was last read from the code host.
	RefreshedAt *string `json:"refreshed_at"`
}

// CompanyWorkspaceProjects is one workspace's project progress: live projects
// by status and the task completion of the tasks inside them. Nil on a figure
// means it could not be read.
type CompanyWorkspaceProjects struct {
	Total      *int64 `json:"total"`
	Active     *int64 `json:"active"`
	Completed  *int64 `json:"completed"`
	Issues     *int64 `json:"issues"`
	DoneIssues *int64 `json:"done_issues"`
}

// CompanyWorkspaceProjectDetail is one project row in the workspace detail's
// project and task list: status, lead, due date and task progress. Blocked
// counts tasks in a blocked status category, overdue counts open tasks past
// their due date as of the report's local today.
type CompanyWorkspaceProjectDetail struct {
	ID            string  `json:"id"`
	Title         string  `json:"title"`
	Status        string  `json:"status"`
	LeadName      string  `json:"lead_name"`
	DueDate       *string `json:"due_date"`
	Issues        int64   `json:"issues"`
	DoneIssues    int64   `json:"done_issues"`
	BlockedIssues int64   `json:"blocked_issues"`
	OverdueIssues int64   `json:"overdue_issues"`
}

// CompanyWorkspaceUsageDay is one day of the workspace's provider/model usage
// for the workspace detail's usage trend. The day is cut in the report's
// timezone.
type CompanyWorkspaceUsageDay struct {
	Date string `json:"date"`
	CompanyModelUsage
}

// CompanyWorkspaceAgentUsage is one agent's provider/model usage inside one
// workspace. AgentName is empty for an agent that no longer exists.
type CompanyWorkspaceAgentUsage struct {
	AgentID   string `json:"agent_id"`
	AgentName string `json:"agent_name"`
	CompanyModelUsage
}

// CompanyWorkspaceProjectUsage is one project's provider/model usage inside
// one workspace. ProjectID is empty for usage outside any project.
type CompanyWorkspaceProjectUsage struct {
	ProjectID    string `json:"project_id"`
	ProjectTitle string `json:"project_title"`
	CompanyModelUsage
}

// CompanyWorkspaceMemberModel is one accountable member's provider/model usage
// inside one workspace. UserID/UserName are empty for unattributed runs.
type CompanyWorkspaceMemberModel struct {
	UserID   string `json:"user_id"`
	UserName string `json:"user_name"`
	CompanyModelUsage
}

// CompanyWorkspaceMemberStat is one accountable member's task, contribution,
// comment and agent-run figures inside one workspace, mirroring the delivery
// board's member detail.
type CompanyWorkspaceMemberStat struct {
	UserID   string `json:"user_id"`
	UserName string `json:"user_name"`
	// Email and Name are the member account's email and display name (the
	// Chinese name when the account has one), for admins syncing user data.
	Email                  string `json:"email"`
	Name                   string `json:"name"`
	IssuesCreated          int64  `json:"issues_created"`
	IssuesDone             int64  `json:"issues_done"`
	IssuesCompleted        int64  `json:"issues_completed"`
	PriorityScore          int64  `json:"priority_score"`
	PriorityScoreCompleted int64  `json:"priority_score_completed"`
	Comments               int64  `json:"comments"`
	Runs                   int64  `json:"runs"`
	RunsSucceeded          int64  `json:"runs_succeeded"`
	RunsFailed             int64  `json:"runs_failed"`
}

// CompanyWorkspaceMemberCode is one member's authored repository volume in
// the period, matched from the cached repository history by git author.
type CompanyWorkspaceMemberCode struct {
	UserID       string `json:"user_id"`
	Commits      int64  `json:"commits"`
	Additions    int64  `json:"additions"`
	Deletions    int64  `json:"deletions"`
	Repositories int64  `json:"repositories"`
}

// CompanyMemberActivityWorkspace is one workspace's line in the detail table.
type CompanyMemberActivityWorkspace struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Slug          string `json:"slug"`
	Members       int64  `json:"members"`
	ActiveMembers *int64 `json:"active_members"`
	MemberActivityCounts
	LastActiveOn *string `json:"last_active_on"`
	// OwnerEmail is the earliest workspace owner's email; empty when there is
	// no owner row. The page groups workspaces into companies by its domain.
	OwnerEmail string `json:"owner_email"`
	// OwnerName is the earliest workspace owner's display name; empty when
	// there is no owner row or the owner has no name.
	OwnerName string `json:"owner_name"`
	// ViewerRole is the viewer's role in this workspace, nil when the viewer
	// is not a member; the page only links into workspaces the viewer can open.
	ViewerRole *string                `json:"viewer_role"`
	Agents     CompanyWorkspaceAgents `json:"agents"`
	Tasks      CompanyWorkspaceTasks  `json:"tasks"`
	// Models is this workspace's provider/model usage rows, nil when the
	// read failed (unavailable) and empty when the workspace had no usage.
	Models []CompanyModelUsage `json:"models"`
	// MemberModels is the same usage split by accountable member, nil when
	// the read failed and empty when the workspace had no usage.
	MemberModels []CompanyWorkspaceMemberModel `json:"member_models"`
	// MemberStats is the per-member task, contribution, comment and run
	// breakdown, nil when read failed and empty when the workspace has no
	// human members.
	MemberStats []CompanyWorkspaceMemberStat `json:"member_stats"`
	// MemberCode is the per-member repository volume from cached history, nil
	// when the read failed.
	MemberCode []CompanyWorkspaceMemberCode `json:"member_code"`
	Projects   CompanyWorkspaceProjects     `json:"projects"`
	Code       CompanyWorkspaceCode         `json:"code"`
	// ProjectDetails is the workspace's non-archived projects with their task
	// progress, one row per project; nil when the read failed and empty when
	// the workspace has no projects.
	ProjectDetails []CompanyWorkspaceProjectDetail `json:"project_details"`
	// UsageDaily is this workspace's per-day provider/model usage, nil when
	// the read failed and empty when the workspace had no usage.
	UsageDaily []CompanyWorkspaceUsageDay `json:"usage_daily"`
	// UsageAgents is this workspace's per-agent provider/model usage, nil when
	// the read failed and empty when the workspace had no usage.
	UsageAgents []CompanyWorkspaceAgentUsage `json:"usage_agents"`
	// UsageProjects is this workspace's per-project provider/model usage, nil
	// when the read failed and empty when the workspace had no usage.
	UsageProjects []CompanyWorkspaceProjectUsage `json:"usage_projects"`
	// Origin is this workspace's commits of the period split by origin class,
	// nil when the sweep could not read its code host (unavailable).
	Origin *platformusage.OriginCounts `json:"origin"`
}

// CompanyAgentDay is one day of the agent run trend.
type CompanyAgentDay struct {
	Date      string `json:"date"`
	Runs      *int64 `json:"runs"`
	Succeeded *int64 `json:"runs_succeeded"`
	Failed    *int64 `json:"runs_failed"`
	Cancelled *int64 `json:"runs_cancelled"`
}

// CompanyAgentUsage is the company-wide agent count and run outcomes.
type CompanyAgentUsage struct {
	Total     *int64            `json:"total"`
	Runs      *int64            `json:"runs"`
	Succeeded *int64            `json:"runs_succeeded"`
	Failed    *int64            `json:"runs_failed"`
	Cancelled *int64            `json:"runs_cancelled"`
	Daily     []CompanyAgentDay `json:"daily"`
}

// CompanyTaskDay is one day of the task creation and completion trend.
type CompanyTaskDay struct {
	Date      string `json:"date"`
	Created   *int64 `json:"created"`
	Completed *int64 `json:"completed"`
}

// CompanyTaskUsage is the company-wide task creation and completion figures.
// Blocked counts the tasks created in the period that are blocked now; nil
// when the read failed.
type CompanyTaskUsage struct {
	Created   *int64           `json:"created"`
	Done      *int64           `json:"done"`
	Closed    *int64           `json:"closed"`
	Completed *int64           `json:"completed"`
	Blocked   *int64           `json:"blocked"`
	Daily     []CompanyTaskDay `json:"daily"`
}

// CompanyModelUsage is one provider/model's tokens and reported cost across
// all workspaces. The uncosted split lets the client price the rest with its
// rate table while the provider-reported cost stays exact.
type CompanyModelUsage struct {
	Provider                 string `json:"provider"`
	Model                    string `json:"model"`
	InputTokens              int64  `json:"input_tokens"`
	OutputTokens             int64  `json:"output_tokens"`
	CacheReadTokens          int64  `json:"cache_read_tokens"`
	CacheWriteTokens         int64  `json:"cache_write_tokens"`
	CostUsdTicks             int64  `json:"cost_usd_ticks"`
	UncostedInputTokens      int64  `json:"uncosted_input_tokens"`
	UncostedOutputTokens     int64  `json:"uncosted_output_tokens"`
	UncostedCacheReadTokens  int64  `json:"uncosted_cache_read_tokens"`
	UncostedCacheWriteTokens int64  `json:"uncosted_cache_write_tokens"`
}

// CompanyCodeUsage is the company-wide repository count and code volume.
type CompanyCodeUsage struct {
	Repositories *int64  `json:"repositories"`
	Commits      *int64  `json:"commits"`
	Additions    *int64  `json:"additions"`
	Deletions    *int64  `json:"deletions"`
	RefreshedAt  *string `json:"refreshed_at"`
}

// CompanyMemberActivityResponse is GET /api/company/member-activity.
type CompanyMemberActivityResponse struct {
	Days           int                      `json:"days"`
	Timezone       string                   `json:"timezone"`
	From           string                   `json:"from"`
	To             string                   `json:"to"`
	GeneratedAt    string                   `json:"generated_at"`
	AdminWorkspace CompanyAdminWorkspaceRef `json:"admin_workspace"`
	// Company and Scope echo the filters the report was computed for.
	Company    string                           `json:"company"`
	Scope      string                           `json:"scope"`
	Totals     CompanyMemberActivityTotals      `json:"totals"`
	Daily      []CompanyMemberActivityDay       `json:"daily"`
	Workspaces []CompanyMemberActivityWorkspace `json:"workspaces"`
	Agents     CompanyAgentUsage                `json:"agents"`
	Tasks      CompanyTaskUsage                 `json:"tasks"`
	Models     []CompanyModelUsage              `json:"models"`
	Code       CompanyCodeUsage                 `json:"code"`
	// Comparison is the same report one period earlier (VTX-380).
	Comparison *CompanyComparison `json:"comparison"`
	// ProjectRows is every non-archived project of the covered workspaces,
	// sorted by risk (VTX-380).
	ProjectRows []platformusage.ProjectRow `json:"project_rows"`
	// KPIs is the shared seven-cell KPI band of the three boards (VTX-601).
	KPIs []AiDeliveryKpi `json:"kpis"`
	// ModelsTotal is the all-time model usage behind the cost KPI's
	// cumulative figure; TodayMerged is the selected period's merged changes.
	ModelsTotal []CompanyModelUsage `json:"models_total"`
	TodayMerged int64               `json:"today_merged"`
}

// companyActivityCount is one person's count of one measure on one day in one
// workspace.
type companyActivityCount struct {
	workspaceID string
	userID      string
	day         string
	fromGroup   bool
	total       int64
}

type companyActivityMeasure struct {
	rows []companyActivityCount
	err  error
}

type companyActivityMeasures struct {
	chats, messages, issues, comments companyActivityMeasure
	stats                             companyStatsMeasures
}

// companyStatsMeasures carries the agent, task, model and code reads of the
// overview. Each is independent: one that fails leaves its section nil
// (unavailable) and the rest of the report standing.
type companyStatsMeasures struct {
	agentCounts        companyStatsMeasure[[]companyAgentCount]
	agentRuns          companyStatsMeasure[[]companyAgentRun]
	issueOutcomes      companyStatsMeasure[[]companyIssueOutcome]
	issueCompletions   companyStatsMeasure[[]companyIssueCompletion]
	models             companyStatsMeasure[[]companyModelUsage]
	workspaceModels    companyStatsMeasure[[]companyWorkspaceModelUsage]
	memberModels       companyStatsMeasure[[]companyWorkspaceMemberModelUsage]
	projects           companyStatsMeasure[[]companyWorkspaceProject]
	projectDetails     companyStatsMeasure[[]companyWorkspaceProjectDetail]
	usageDaily         companyStatsMeasure[[]companyWorkspaceUsageDay]
	usageAgents        companyStatsMeasure[[]companyWorkspaceAgentUsage]
	usageProjects      companyStatsMeasure[[]companyWorkspaceProjectUsage]
	repositories       companyStatsMeasure[[]companyRepositoryCount]
	code               companyStatsMeasure[[]companyCodeStat]
	codeRefreshed      companyStatsMeasure[[]companyCodeRefreshed]
	memberTasks        companyStatsMeasure[[]companyWorkspaceMemberTask]
	memberIdentities   companyStatsMeasure[[]companyMemberIdentity]
	memberCode         companyStatsMeasure[[]companyWorkspaceMemberCodeRow]
	codeAuthorBindings companyStatsMeasure[[]companyCodeAuthorBinding]
}

type companyStatsMeasure[T any] struct {
	rows T
	err  error
}

type companyAgentCount struct {
	workspaceID string
	total       int64
}

type companyAgentRun struct {
	workspaceID string
	day         string
	status      string
	total       int64
}

type companyIssueOutcome struct {
	workspaceID string
	day         string
	created     int64
	done        int64
	closed      int64
}

type companyIssueCompletion struct {
	workspaceID string
	day         string
	completed   int64
}

type companyModelUsage struct {
	provider                 string
	model                    string
	inputTokens              int64
	outputTokens             int64
	cacheReadTokens          int64
	cacheWriteTokens         int64
	costUsdTicks             int64
	uncostedInputTokens      int64
	uncostedOutputTokens     int64
	uncostedCacheReadTokens  int64
	uncostedCacheWriteTokens int64
}

type companyWorkspaceModelUsage struct {
	workspaceID string
	usage       companyModelUsage
}

type companyWorkspaceMemberModelUsage struct {
	workspaceID string
	userID      string
	userName    string
	usage       companyModelUsage
}

type companyWorkspaceProject struct {
	workspaceID string
	total       int64
	active      int64
	completed   int64
	issues      int64
	doneIssues  int64
}

type companyWorkspaceProjectDetail struct {
	workspaceID   string
	id            string
	title         string
	status        string
	leadName      string
	dueDate       *string
	issues        int64
	doneIssues    int64
	blockedIssues int64
	overdueIssues int64
}

type companyWorkspaceUsageDay struct {
	workspaceID string
	day         string
	usage       companyModelUsage
}

type companyWorkspaceAgentUsage struct {
	workspaceID string
	agentID     string
	agentName   string
	usage       companyModelUsage
}

type companyWorkspaceProjectUsage struct {
	workspaceID  string
	projectID    string
	projectTitle string
	usage        companyModelUsage
}

type companyRepositoryCount struct {
	workspaceID string
	total       int64
}

type companyCodeStat struct {
	workspaceID string
	commits     int64
	additions   int64
	deletions   int64
}

type companyCodeRefreshed struct {
	workspaceID string
	refreshedAt time.Time
}

type companyWorkspaceMemberTask struct {
	workspaceID            string
	userID                 string
	userName               string
	userEmail              string
	issuesCreated          int64
	issuesDone             int64
	issuesCompleted        int64
	priorityScore          int64
	priorityScoreCompleted int64
	comments               int64
	runs                   int64
	runsSucceeded          int64
	runsFailed             int64
}

type companyMemberIdentity struct {
	workspaceID string
	userID      string
	name        string
	email       string
	gitName     string
	gitEmail    string
	githubLogin string
}

type companyWorkspaceMemberCodeRow struct {
	workspaceID  string
	repositoryID string
	author       string
	authorEmail  string
	commits      int64
	additions    int64
	deletions    int64
}

// GetCompanyAccess reports whether the viewer may enter the board.
// Guest and machine credentials are not eligible.
func (h *Handler) GetCompanyAccess(w http.ResponseWriter, r *http.Request) {
	access, err := h.boardAccess(r)
	if err != nil {
		slog.Warn("company access unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to check company access")
		return
	}
	writeJSON(w, http.StatusOK, CompanyAccessResponse{Available: access.allowed()})
}

// GetCompanyMemberActivity serves GET /api/company/member-activity: the
// company-wide totals, daily trend and per-workspace detail, filtered by the
// `company` and `scope` parameters and cut over `days`. Only platform
// administrators can see more than the current workspace.
func (h *Handler) GetCompanyMemberActivity(w http.ResponseWriter, r *http.Request) {
	access, err := h.boardAccess(r)
	if err != nil {
		slog.Warn("company member activity denied", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load company member activity")
		return
	}
	if !access.allowed() {
		writeError(w, http.StatusForbidden, "workspace member required")
		return
	}
	admin, _, err := h.companyAdminWorkspace(r.Context())
	if err != nil {
		slog.Warn("company admin workspace unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load company member activity")
		return
	}
	days := memberActivityDefaultDays
	if raw := r.URL.Query().Get("days"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > memberActivityMaxDays {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("days must be between 1 and %d", memberActivityMaxDays))
			return
		}
		days = parsed
	}
	company, ok := platformusage.ParseCompany(r.URL.Query().Get("company"))
	if !ok {
		writeCompanyBadRequest(w, "company must be one of all, poisson, hustcad, other")
		return
	}
	if !access.canViewAllWorkspaces() {
		// A non-administrator only ever sees the request workspace, so the
		// cross-workspace company filter does not narrow it.
		company = platformusage.CompanyAll
	}
	ctx := access.view.Context(r.Context())
	allWorkspaces, err := h.Queries.ListCompanyWorkspaces(ctx)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("company workspaces unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load company member activity")
		return
	}
	knownWorkspaces := make(map[string]struct{}, len(allWorkspaces))
	for _, ws := range allWorkspaces {
		knownWorkspaces[uuidToString(ws.ID)] = struct{}{}
	}
	var scope platformusage.Scope
	if access.canViewAllWorkspaces() {
		scope, ok = platformusage.ParseScope(r.URL.Query().Get("scope"), knownWorkspaces)
		if !ok {
			writeCompanyBadRequest(w, "scope must be all, mine or a workspace id")
			return
		}
	} else {
		if access.WorkspaceID == "" {
			writeError(w, http.StatusForbidden, "workspace member required")
			return
		}
		scope = platformusage.Scope{Kind: platformusage.ScopeWorkspace, WorkspaceID: access.WorkspaceID}
	}
	viewerUUID, err := util.ParseUUID(requestUserID(r))
	if err != nil {
		writeError(w, http.StatusForbidden, "workspace member required")
		return
	}
	roles, err := h.Queries.ListUserWorkspaceRoles(ctx, viewerUUID)
	if err != nil {
		if writeQueryCancellation(w, r, err) {
			return
		}
		slog.Warn("company viewer roles unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load company member activity")
		return
	}
	viewerRoles := make(map[string]string, len(roles))
	viewerWorkspaceIDs := make([]string, 0, len(roles))
	for _, row := range roles {
		id := uuidToString(row.WorkspaceID)
		viewerRoles[id] = row.Role
		viewerWorkspaceIDs = append(viewerWorkspaceIDs, id)
	}
	workspaces := filterCompanyWorkspaces(allWorkspaces, company, scope, viewerWorkspaceIDs)
	sortWorkspaceRowsByMembers(workspaces)

	tz := h.resolveViewingTZ(r)
	loc := loadViewingLocation(tz)
	now := dayWindowNow()
	since := sinceFromDays(now, days-1, loc)
	// The archive behind the code volume fills in the background for the
	// workspaces this viewer can enter, so the overview does not stay empty
	// until every repository's activity page has been opened once.
	for id, role := range viewerRoles {
		if role == "" || role == "guest" {
			continue
		}
		if !access.canViewAllWorkspaces() && id != access.WorkspaceID {
			continue
		}
		if wsID, err := parseUUIDLoose(id); err == nil {
			// Align with the code activity page's calendar-day range so the
			// warmed snapshots also serve the pipeline board's window.
			lastDay := since.In(loc).AddDate(0, 0, days-1)
			dayEnd := time.Date(lastDay.Year(), lastDay.Month(), lastDay.Day(), 0, 0, 0, 0, loc).AddDate(0, 0, 1)
			h.triggerCompanyCodeWarm(wsID, since, dayEnd)
		}
	}
	workspaceIDs := make([]pgtype.UUID, len(workspaces))
	for i, ws := range workspaces {
		workspaceIDs[i] = ws.ID
	}
	sinceTs := pgtype.Timestamptz{Time: since, Valid: true}
	untilTs := pgtype.Timestamptz{Time: now, Valid: true}
	local := now.In(loc)
	today := pgtype.Date{
		Time:  time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC),
		Valid: true,
	}
	measures := h.loadCompanyActivityMeasures(ctx, workspaceIDs, tz, sinceTs, untilTs)
	measures.stats = h.loadCompanyStatsMeasures(ctx, workspaceIDs, tz, sinceTs, untilTs, today)
	extras := h.loadCompanyCurrentExtras(ctx, workspaceIDs, tz, sinceTs, untilTs)
	if err := ctx.Err(); err != nil && writeQueryCancellation(w, r, err) {
		return
	}
	for name, err := range map[string]error{
		"chats_started": measures.chats.err, "messages_sent": measures.messages.err,
		"issues_created": measures.issues.err, "comments": measures.comments.err,
		"agent_counts": measures.stats.agentCounts.err, "agent_runs": measures.stats.agentRuns.err,
		"issue_outcomes": measures.stats.issueOutcomes.err, "issue_completions": measures.stats.issueCompletions.err,
		"models": measures.stats.models.err, "workspace_models": measures.stats.workspaceModels.err,
		"member_models": measures.stats.memberModels.err, "projects": measures.stats.projects.err,
		"project_details": measures.stats.projectDetails.err,
		"usage_daily":     measures.stats.usageDaily.err, "usage_agents": measures.stats.usageAgents.err,
		"usage_projects": measures.stats.usageProjects.err,
		"repositories":   measures.stats.repositories.err,
		"code":           measures.stats.code.err,
		"code_refreshed": measures.stats.codeRefreshed.err,
		"member_tasks":   measures.stats.memberTasks.err, "member_identities": measures.stats.memberIdentities.err,
		"member_code":   measures.stats.memberCode.err,
		"blocked_tasks": extras.blocked.err, "daily_commits": extras.commitsDaily.err,
	} {
		if err != nil {
			slog.Warn("company overview measure unavailable", append(logger.RequestAttrs(r), "measure", name, "error", err)...)
		}
	}

	dates := make([]string, days)
	for i := range dates {
		dates[i] = since.AddDate(0, 0, i).Format(time.DateOnly)
	}
	people := int64(0)
	if len(workspaceIDs) > 0 {
		people, err = h.readCompanyWorkspacePeople(ctx, workspaceIDs)
		if err != nil {
			if writeQueryCancellation(w, r, err) {
				return
			}
			slog.Warn("company roster unavailable", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to load company member activity")
			return
		}
	}
	resp := buildCompanyMemberActivity(workspaces, people, viewerRoles, dates, measures)
	applyCompanyCurrentExtras(&resp, extras)
	kpiData := h.readPlatformBoardKpis(ctx, workspaceIDs, tz, loc, now, since, days, resp.Totals.ActiveMembers, resp.Totals.Members)
	resp.KPIs = kpiData.KPIs
	resp.ModelsTotal = kpiData.ModelsTotal
	resp.TodayMerged = kpiData.TodayMerged
	resp.Company = string(company)
	resp.Scope = scope.Echo()
	resp.Timezone = tz
	resp.GeneratedAt = now.UTC().Format(time.RFC3339)
	if access.canViewAllWorkspaces() || uuidToString(admin.ID) == access.WorkspaceID {
		resp.AdminWorkspace = CompanyAdminWorkspaceRef{ID: uuidToString(admin.ID), Name: admin.Name, Slug: admin.Slug}
	}

	// The previous period, same length, ending where this one starts.
	prevUntil := since
	prevSince := since.AddDate(0, 0, -days)
	prevDates := make([]string, days)
	for i := range prevDates {
		prevDates[i] = prevSince.AddDate(0, 0, i).Format(time.DateOnly)
	}
	prevSinceTs := pgtype.Timestamptz{Time: prevSince, Valid: true}
	prevUntilTs := pgtype.Timestamptz{Time: prevUntil, Valid: true}
	prevActivity, prevStats := h.loadCompanyComparison(ctx, workspaceIDs, tz, prevSinceTs, prevUntilTs, today)
	comparison := buildCompanyComparison(prevDates, prevActivity, prevStats, today.Time.Format(time.DateOnly))
	resp.Comparison = &comparison

	if projectRows, err := h.loadCompanyProjectRows(ctx, workspaceIDs, today); err != nil {
		slog.Warn("company project rows unavailable", append(logger.RequestAttrs(r), "error", err)...)
		resp.ProjectRows = nil
	} else {
		names := make(map[string]string, len(workspaces))
		for _, ws := range workspaces {
			names[uuidToString(ws.ID)] = ws.Name
		}
		resp.ProjectRows = buildCompanyProjectRows(projectRows, names, today.Time.Format(time.DateOnly))
	}

	if origins := h.loadCompanyWorkspaceOrigins(ctx, workspaceIDs, since, now); origins != nil {
		for i := range resp.Workspaces {
			if counts, ok := origins[resp.Workspaces[i].ID]; ok {
				value := counts
				resp.Workspaces[i].Origin = &value
			}
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// loadCompanyActivityMeasures reads the four measures side by side, each in
// its own read-only transaction with its own statement timeout, so one that
// fails or times out leaves the others standing.
func (h *Handler) loadCompanyActivityMeasures(
	ctx context.Context,
	workspaceIDs []pgtype.UUID,
	tz string,
	since, until pgtype.Timestamptz,
) companyActivityMeasures {
	var out companyActivityMeasures
	var wg sync.WaitGroup
	read := func(dst *companyActivityMeasure, query func(context.Context, pgx.Tx) ([]companyActivityCount, error)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			dst.rows, dst.err = h.readCompanyActivity(ctx, memberActivityStatementTimeout, query)
		}()
	}
	read(&out.chats, func(ctx context.Context, tx pgx.Tx) ([]companyActivityCount, error) {
		rows, err := h.Queries.WithTx(platformusage.Totals(tx)).ListCompanyMemberActivityChats(ctx, db.ListCompanyMemberActivityChatsParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		return mapCompanyActivity(rows, func(r db.ListCompanyMemberActivityChatsRow) companyActivityCount {
			return companyActivityCount{workspaceID: uuidToString(r.WorkspaceID), userID: uuidToString(r.UserID), day: r.Day, total: r.Total}
		}), err
	})
	read(&out.messages, func(ctx context.Context, tx pgx.Tx) ([]companyActivityCount, error) {
		rows, err := h.Queries.WithTx(platformusage.Totals(tx)).ListCompanyMemberActivityMessages(ctx, db.ListCompanyMemberActivityMessagesParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		return mapCompanyActivity(rows, func(r db.ListCompanyMemberActivityMessagesRow) companyActivityCount {
			return companyActivityCount{workspaceID: uuidToString(r.WorkspaceID), userID: uuidToString(r.UserID), day: r.Day, fromGroup: r.FromGroup, total: r.Total}
		}), err
	})
	read(&out.issues, func(ctx context.Context, tx pgx.Tx) ([]companyActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyMemberActivityIssues(ctx, db.ListCompanyMemberActivityIssuesParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		return mapCompanyActivity(rows, func(r db.ListCompanyMemberActivityIssuesRow) companyActivityCount {
			return companyActivityCount{workspaceID: uuidToString(r.WorkspaceID), userID: uuidToString(r.UserID), day: r.Day, total: r.Total}
		}), err
	})
	read(&out.comments, func(ctx context.Context, tx pgx.Tx) ([]companyActivityCount, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyMemberActivityComments(ctx, db.ListCompanyMemberActivityCommentsParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		return mapCompanyActivity(rows, func(r db.ListCompanyMemberActivityCommentsRow) companyActivityCount {
			return companyActivityCount{workspaceID: uuidToString(r.WorkspaceID), userID: uuidToString(r.UserID), day: r.Day, total: r.Total}
		}), err
	})
	wg.Wait()
	return out
}

func mapCompanyActivity[T any](rows []T, convert func(T) companyActivityCount) []companyActivityCount {
	out := make([]companyActivityCount, len(rows))
	for i, row := range rows {
		out[i] = convert(row)
	}
	return out
}

// readCompanyActivity runs one measure in a read-only transaction with its own
// statement timeout. SET LOCAL ends with the transaction, so neither setting
// follows the connection back to the pool.
func (h *Handler) readCompanyActivity(
	ctx context.Context,
	timeout time.Duration,
	query func(context.Context, pgx.Tx) ([]companyActivityCount, error),
) ([]companyActivityCount, error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin company activity tx: %w", err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := tx.Exec(ctx, fmt.Sprintf("SET LOCAL statement_timeout = %d", timeout.Milliseconds())); err != nil {
		return nil, fmt.Errorf("set company activity statement_timeout: %w", err)
	}
	if _, err := tx.Exec(ctx, "SET LOCAL transaction_read_only = on"); err != nil {
		return nil, fmt.Errorf("set company activity transaction_read_only: %w", err)
	}
	return platformusage.ReadMeasure(ctx, tx, query)
}

// loadCompanyStatsMeasures reads the agent, task, model and code figures side
// by side, each in its own read-only transaction with its own statement
// timeout, so one that fails or times out leaves the others standing.
func (h *Handler) loadCompanyStatsMeasures(
	ctx context.Context,
	workspaceIDs []pgtype.UUID,
	tz string,
	since, until pgtype.Timestamptz,
	today pgtype.Date,
) companyStatsMeasures {
	var out companyStatsMeasures
	var wg sync.WaitGroup
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.agentCounts, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyAgentCount, error) {
		rows, err := h.Queries.WithTx(platformusage.Totals(tx)).ListCompanyAgentCounts(ctx, workspaceIDs)
		if err != nil {
			return nil, err
		}
		items := make([]companyAgentCount, len(rows))
		for i, row := range rows {
			items[i] = companyAgentCount{workspaceID: uuidToString(row.WorkspaceID), total: row.Total}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.agentRuns, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyAgentRun, error) {
		rows, err := h.Queries.WithTx(platformusage.Totals(tx)).ListCompanyAgentRuns(ctx, db.ListCompanyAgentRunsParams{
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
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.issueOutcomes, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyIssueOutcome, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyIssueOutcomes(ctx, db.ListCompanyIssueOutcomesParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyIssueOutcome, len(rows))
		for i, row := range rows {
			items[i] = companyIssueOutcome{
				workspaceID: uuidToString(row.WorkspaceID), day: row.Day,
				created: row.Created, done: row.Done, closed: row.Closed,
			}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.issueCompletions, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyIssueCompletion, error) {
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
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.models, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyModelUsage, error) {
		rows, err := h.Queries.WithTx(platformusage.Totals(tx)).ListCompanyModelUsage(ctx, db.ListCompanyModelUsageParams{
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
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.workspaceModels, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceModelUsage, error) {
		rows, err := h.Queries.WithTx(platformusage.Totals(tx)).ListCompanyWorkspaceModelUsage(ctx, db.ListCompanyWorkspaceModelUsageParams{
			WorkspaceIds: workspaceIDs, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyWorkspaceModelUsage, len(rows))
		for i, row := range rows {
			items[i] = companyWorkspaceModelUsage{
				workspaceID: uuidToString(row.WorkspaceID),
				usage: companyModelUsage{
					provider: row.Provider, model: row.Model,
					inputTokens: row.InputTokens, outputTokens: row.OutputTokens,
					cacheReadTokens: row.CacheReadTokens, cacheWriteTokens: row.CacheWriteTokens,
					costUsdTicks:        row.CostUsdTicks,
					uncostedInputTokens: row.UncostedInputTokens, uncostedOutputTokens: row.UncostedOutputTokens,
					uncostedCacheReadTokens: row.UncostedCacheReadTokens, uncostedCacheWriteTokens: row.UncostedCacheWriteTokens,
				},
			}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.memberModels, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceMemberModelUsage, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyWorkspaceMemberModelUsage(ctx, db.ListCompanyWorkspaceMemberModelUsageParams{
			WorkspaceIds: workspaceIDs, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyWorkspaceMemberModelUsage, len(rows))
		for i, row := range rows {
			item := companyWorkspaceMemberModelUsage{
				workspaceID: uuidToString(row.WorkspaceID),
				userName:    row.UserName,
				usage: companyModelUsage{
					provider: row.Provider, model: row.Model,
					inputTokens: row.InputTokens, outputTokens: row.OutputTokens,
					cacheReadTokens: row.CacheReadTokens, cacheWriteTokens: row.CacheWriteTokens,
					costUsdTicks:        row.CostUsdTicks,
					uncostedInputTokens: row.UncostedInputTokens, uncostedOutputTokens: row.UncostedOutputTokens,
					uncostedCacheReadTokens: row.UncostedCacheReadTokens, uncostedCacheWriteTokens: row.UncostedCacheWriteTokens,
				},
			}
			if row.UserID.Valid {
				item.userID = uuidToString(row.UserID)
			}
			items[i] = item
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.projects, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceProject, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyWorkspaceProjects(ctx, workspaceIDs)
		if err != nil {
			return nil, err
		}
		items := make([]companyWorkspaceProject, len(rows))
		for i, row := range rows {
			items[i] = companyWorkspaceProject{
				workspaceID: uuidToString(row.WorkspaceID),
				total:       row.Total, active: row.Active, completed: row.Completed,
				issues: row.Issues, doneIssues: row.DoneIssues,
			}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.projectDetails, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceProjectDetail, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyWorkspaceProjectDetails(ctx, db.ListCompanyWorkspaceProjectDetailsParams{
			WorkspaceIds: workspaceIDs, Today: today,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyWorkspaceProjectDetail, len(rows))
		for i, row := range rows {
			item := companyWorkspaceProjectDetail{
				workspaceID: uuidToString(row.WorkspaceID), id: uuidToString(row.ID),
				title: row.Title, status: row.Status, leadName: row.LeadName,
				issues: row.Issues, doneIssues: row.DoneIssues,
				blockedIssues: row.BlockedIssues, overdueIssues: row.OverdueIssues,
			}
			if row.DueDate.Valid {
				dueDate := row.DueDate.Time.Format(time.DateOnly)
				item.dueDate = &dueDate
			}
			items[i] = item
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.usageDaily, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceUsageDay, error) {
		rows, err := h.Queries.WithTx(platformusage.Totals(tx)).ListCompanyWorkspaceUsageDaily(ctx, db.ListCompanyWorkspaceUsageDailyParams{
			WorkspaceIds: workspaceIDs, Tz: tz, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyWorkspaceUsageDay, len(rows))
		for i, row := range rows {
			items[i] = companyWorkspaceUsageDay{
				workspaceID: uuidToString(row.WorkspaceID), day: row.Day,
				usage: companyModelUsage{
					provider: row.Provider, model: row.Model,
					inputTokens: row.InputTokens, outputTokens: row.OutputTokens,
					cacheReadTokens: row.CacheReadTokens, cacheWriteTokens: row.CacheWriteTokens,
					costUsdTicks:             row.CostUsdTicks,
					uncostedInputTokens:      row.UncostedInputTokens,
					uncostedOutputTokens:     row.UncostedOutputTokens,
					uncostedCacheReadTokens:  row.UncostedCacheReadTokens,
					uncostedCacheWriteTokens: row.UncostedCacheWriteTokens,
				},
			}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.usageAgents, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceAgentUsage, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyWorkspaceUsageByAgent(ctx, db.ListCompanyWorkspaceUsageByAgentParams{
			WorkspaceIds: workspaceIDs, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyWorkspaceAgentUsage, len(rows))
		for i, row := range rows {
			items[i] = companyWorkspaceAgentUsage{
				workspaceID: uuidToString(row.WorkspaceID), agentID: uuidToString(row.AgentID), agentName: row.AgentName,
				usage: companyModelUsage{
					provider: row.Provider, model: row.Model,
					inputTokens: row.InputTokens, outputTokens: row.OutputTokens,
					cacheReadTokens: row.CacheReadTokens, cacheWriteTokens: row.CacheWriteTokens,
					costUsdTicks:             row.CostUsdTicks,
					uncostedInputTokens:      row.UncostedInputTokens,
					uncostedOutputTokens:     row.UncostedOutputTokens,
					uncostedCacheReadTokens:  row.UncostedCacheReadTokens,
					uncostedCacheWriteTokens: row.UncostedCacheWriteTokens,
				},
			}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.usageProjects, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceProjectUsage, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyWorkspaceUsageByProject(ctx, db.ListCompanyWorkspaceUsageByProjectParams{
			WorkspaceIds: workspaceIDs, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyWorkspaceProjectUsage, len(rows))
		for i, row := range rows {
			item := companyWorkspaceProjectUsage{
				workspaceID: uuidToString(row.WorkspaceID), projectTitle: row.ProjectTitle,
				usage: companyModelUsage{
					provider: row.Provider, model: row.Model,
					inputTokens: row.InputTokens, outputTokens: row.OutputTokens,
					cacheReadTokens: row.CacheReadTokens, cacheWriteTokens: row.CacheWriteTokens,
					costUsdTicks:             row.CostUsdTicks,
					uncostedInputTokens:      row.UncostedInputTokens,
					uncostedOutputTokens:     row.UncostedOutputTokens,
					uncostedCacheReadTokens:  row.UncostedCacheReadTokens,
					uncostedCacheWriteTokens: row.UncostedCacheWriteTokens,
				},
			}
			if row.ProjectID.Valid {
				item.projectID = uuidToString(row.ProjectID)
			}
			items[i] = item
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.repositories, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyRepositoryCount, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyWorkspaceRepositoryCounts(ctx, workspaceIDs)
		if err != nil {
			return nil, err
		}
		items := make([]companyRepositoryCount, len(rows))
		for i, row := range rows {
			items[i] = companyRepositoryCount{workspaceID: uuidToString(row.WorkspaceID), total: row.Total}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.code, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyCodeStat, error) {
		return listCompanyRepositoryCodeStats(ctx, tx, workspaceIDs, since, until)
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.codeRefreshed, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyCodeRefreshed, error) {
		// The code figures are served from the activity snapshots, so their
		// refresh time is the snapshot's hourly refresh time. The raw commit
		// archive is written by any load (including a page open) and is not
		// the cache clock the board displays.
		rows, err := tx.Query(ctx, `SELECT workspace_id::text, max(date_trunc('hour', refreshed_at))::timestamptz
			FROM repository_activity_snapshots
			WHERE workspace_id = ANY($1::uuid[]) GROUP BY 1`, workspaceIDs)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var items []companyCodeRefreshed
		for rows.Next() {
			var item companyCodeRefreshed
			if err := rows.Scan(&item.workspaceID, &item.refreshedAt); err != nil {
				return nil, err
			}
			items = append(items, item)
		}
		return items, rows.Err()
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.memberTasks, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceMemberTask, error) {
		rows, err := h.Queries.WithTx(tx).ListCompanyWorkspaceMemberTasks(ctx, db.ListCompanyWorkspaceMemberTasksParams{
			WorkspaceIds: workspaceIDs, Since: since, Until: until,
		})
		if err != nil {
			return nil, err
		}
		items := make([]companyWorkspaceMemberTask, len(rows))
		for i, row := range rows {
			items[i] = companyWorkspaceMemberTask{
				workspaceID: uuidToString(row.WorkspaceID), userID: row.UserID, userName: row.UserName,
				userEmail:     row.UserEmail,
				issuesCreated: row.IssuesCreated, issuesDone: row.IssuesDone, issuesCompleted: row.IssuesCompleted,
				priorityScore: row.PriorityScore, priorityScoreCompleted: row.PriorityScoreCompleted,
				comments: row.Comments, runs: row.Runs, runsSucceeded: row.RunsSucceeded, runsFailed: row.RunsFailed,
			}
		}
		return items, nil
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.memberIdentities, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyMemberIdentity, error) {
		return listCompanyMemberIdentities(ctx, tx, workspaceIDs)
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.memberCode, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyWorkspaceMemberCodeRow, error) {
		return listCompanyWorkspaceMemberCode(ctx, tx, workspaceIDs, since, until)
	})
	loadCompanyStat(ctx, h, memberActivityStatementTimeout, &out.codeAuthorBindings, &wg, func(ctx context.Context, tx pgx.Tx) ([]companyCodeAuthorBinding, error) {
		return listCompanyCodeAuthorBindings(ctx, tx, workspaceIDs)
	})
	wg.Wait()
	return out
}

func loadCompanyStat[T any](
	ctx context.Context,
	h *Handler,
	timeout time.Duration,
	dst *companyStatsMeasure[[]T],
	wg *sync.WaitGroup,
	query func(context.Context, pgx.Tx) ([]T, error),
) {
	wg.Add(1)
	go func() {
		defer wg.Done()
		dst.rows, dst.err = readCompanyStat(ctx, h, timeout, query)
	}()
}

func readCompanyStat[T any](
	ctx context.Context,
	h *Handler,
	timeout time.Duration,
	query func(context.Context, pgx.Tx) ([]T, error),
) ([]T, error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin company stats tx: %w", err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	if _, err := tx.Exec(ctx, fmt.Sprintf("SET LOCAL statement_timeout = %d", timeout.Milliseconds())); err != nil {
		return nil, fmt.Errorf("set company stats statement_timeout: %w", err)
	}
	if _, err := tx.Exec(ctx, "SET LOCAL transaction_read_only = on"); err != nil {
		return nil, fmt.Errorf("set company stats transaction_read_only: %w", err)
	}
	return platformusage.ReadMeasure(ctx, tx, query)
}

// buildCompanyMemberActivity folds the measures into the response: per
// workspace, per day and in total. Counts add up across workspaces; active
// members are distinct people, so someone active in two workspaces counts
// once in the total and once per day, and once in each workspace they used.
// A measure that could not be read is nil everywhere, and so are the active
// member figures that need it.
func buildCompanyMemberActivity(
	workspaces []db.ListCompanyWorkspacesRow,
	people int64,
	viewerRoles map[string]string,
	dates []string,
	m companyActivityMeasures,
) CompanyMemberActivityResponse {
	resp := CompanyMemberActivityResponse{
		Days: len(dates), From: dates[0], To: dates[len(dates)-1],
		Totals:     CompanyMemberActivityTotals{Workspaces: int64(len(workspaces)), Members: people},
		Daily:      make([]CompanyMemberActivityDay, len(dates)),
		Workspaces: make([]CompanyMemberActivityWorkspace, len(workspaces)),
		Agents:     CompanyAgentUsage{Daily: make([]CompanyAgentDay, len(dates))},
		Tasks:      CompanyTaskUsage{Daily: make([]CompanyTaskDay, len(dates))},
	}
	index := make(map[string]int, len(workspaces))
	for i, ws := range workspaces {
		id := uuidToString(ws.ID)
		index[id] = i
		row := CompanyMemberActivityWorkspace{
			ID: id, Name: ws.Name, Slug: ws.Slug, Members: ws.Members,
			OwnerEmail: ws.OwnerEmail, OwnerName: ws.OwnerName,
		}
		if role, ok := viewerRoles[id]; ok {
			row.ViewerRole = &role
		}
		resp.Workspaces[i] = row
	}
	dayIndex := make(map[string]int, len(dates))
	for i, date := range dates {
		dayIndex[date] = i
		resp.Daily[i].Date = date
		resp.Agents.Daily[i].Date = date
		resp.Tasks.Daily[i].Date = date
	}

	complete := true
	// activePeople is everyone with a counted action in the period;
	// activeByDay and activeInWorkspace are the same set cut by day and by
	// workspace. A person appears once in each set, whatever they did.
	activePeople := map[string]struct{}{}
	activeByDay := make([]map[string]struct{}, len(dates))
	activeInWorkspace := make([]map[string]struct{}, len(workspaces))
	lastDay := make([]string, len(workspaces))

	tally := func(measure companyActivityMeasure, field func(*MemberActivityCounts) **int64) {
		if measure.err != nil {
			complete = false
			return
		}
		total := new(int64)
		*field(&resp.Totals.MemberActivityCounts) = total
		for i := range resp.Daily {
			*field(&resp.Daily[i].MemberActivityCounts) = new(int64)
		}
		for i := range resp.Workspaces {
			*field(&resp.Workspaces[i].MemberActivityCounts) = new(int64)
		}
		for _, row := range measure.rows {
			if row.fromGroup {
				continue
			}
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			di, known := dayIndex[row.day]
			if !known {
				continue
			}
			*total += row.total
			**field(&resp.Daily[di].MemberActivityCounts) += row.total
			**field(&resp.Workspaces[wi].MemberActivityCounts) += row.total
			activePeople[row.userID] = struct{}{}
			if activeByDay[di] == nil {
				activeByDay[di] = map[string]struct{}{}
			}
			activeByDay[di][row.userID] = struct{}{}
			if activeInWorkspace[wi] == nil {
				activeInWorkspace[wi] = map[string]struct{}{}
			}
			activeInWorkspace[wi][row.userID] = struct{}{}
			lastDay[wi] = max(lastDay[wi], row.day)
		}
	}
	tally(m.chats, func(c *MemberActivityCounts) **int64 { return &c.ChatsStarted })
	tally(m.messages, func(c *MemberActivityCounts) **int64 { return &c.MessagesSent })
	tally(m.issues, func(c *MemberActivityCounts) **int64 { return &c.IssuesCreated })
	tally(m.comments, func(c *MemberActivityCounts) **int64 { return &c.Comments })

	if m.messages.err == nil {
		var group int64
		for _, row := range m.messages.rows {
			if row.fromGroup {
				group += row.total
			}
		}
		resp.Totals.GroupChannelMessages = &group
	}
	if complete {
		active := int64(len(activePeople))
		resp.Totals.ActiveMembers = &active
		for i := range resp.Daily {
			count := int64(len(activeByDay[i]))
			resp.Daily[i].ActiveMembers = &count
		}
		for i := range resp.Workspaces {
			count := int64(len(activeInWorkspace[i]))
			resp.Workspaces[i].ActiveMembers = &count
			if lastDay[i] != "" {
				day := lastDay[i]
				resp.Workspaces[i].LastActiveOn = &day
			}
		}
	}
	foldCompanyStats(&resp, index, dayIndex, m.stats)
	return resp
}

func companyModelUsageResponse(row companyModelUsage) CompanyModelUsage {
	return CompanyModelUsage{
		Provider: row.provider, Model: row.model,
		InputTokens: row.inputTokens, OutputTokens: row.outputTokens,
		CacheReadTokens: row.cacheReadTokens, CacheWriteTokens: row.cacheWriteTokens,
		CostUsdTicks:        row.costUsdTicks,
		UncostedInputTokens: row.uncostedInputTokens, UncostedOutputTokens: row.uncostedOutputTokens,
		UncostedCacheReadTokens: row.uncostedCacheReadTokens, UncostedCacheWriteTokens: row.uncostedCacheWriteTokens,
	}
}

// foldCompanyStats adds the agent, task, model and code figures to the
// response. A measure that failed is left nil everywhere it appears, so the
// page can name it unavailable instead of showing a zero it did not read.
func foldCompanyStats(
	resp *CompanyMemberActivityResponse,
	index map[string]int,
	dayIndex map[string]int,
	stats companyStatsMeasures,
) {
	resp.Models = nil
	if stats.agentCounts.err == nil {
		total := new(int64)
		resp.Agents.Total = total
		for i := range resp.Workspaces {
			resp.Workspaces[i].Agents.Total = new(int64)
		}
		for _, row := range stats.agentCounts.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			*total += row.total
			*resp.Workspaces[wi].Agents.Total += row.total
		}
	}
	if stats.agentRuns.err == nil {
		resp.Agents.Runs, resp.Agents.Succeeded = new(int64), new(int64)
		resp.Agents.Failed, resp.Agents.Cancelled = new(int64), new(int64)
		for i := range resp.Workspaces {
			w := &resp.Workspaces[i].Agents
			w.Runs, w.Succeeded, w.Failed, w.Cancelled = new(int64), new(int64), new(int64), new(int64)
		}
		for i := range resp.Agents.Daily {
			d := &resp.Agents.Daily[i]
			d.Runs, d.Succeeded, d.Failed, d.Cancelled = new(int64), new(int64), new(int64), new(int64)
		}
		for _, row := range stats.agentRuns.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			di, known := dayIndex[row.day]
			if !known {
				continue
			}
			w, d := &resp.Workspaces[wi].Agents, &resp.Agents.Daily[di]
			*resp.Agents.Runs += row.total
			*w.Runs += row.total
			*d.Runs += row.total
			switch row.status {
			case "completed":
				*resp.Agents.Succeeded += row.total
				*w.Succeeded += row.total
				*d.Succeeded += row.total
			case "failed":
				*resp.Agents.Failed += row.total
				*w.Failed += row.total
				*d.Failed += row.total
			case "cancelled":
				*resp.Agents.Cancelled += row.total
				*w.Cancelled += row.total
				*d.Cancelled += row.total
			}
		}
	}
	// ensureTaskDays gives a workspace its day axis on first use, so the
	// outcome and completion reads can each fill their own field even when the
	// other failed.
	ensureTaskDays := func(t *CompanyWorkspaceTasks) {
		if t.Daily != nil {
			return
		}
		t.Daily = make([]CompanyTaskDay, len(resp.Tasks.Daily))
		for i := range resp.Tasks.Daily {
			t.Daily[i].Date = resp.Tasks.Daily[i].Date
		}
	}
	if stats.issueOutcomes.err == nil {
		resp.Tasks.Created, resp.Tasks.Done, resp.Tasks.Closed = new(int64), new(int64), new(int64)
		for i := range resp.Workspaces {
			t := &resp.Workspaces[i].Tasks
			t.Created, t.Done, t.Closed = new(int64), new(int64), new(int64)
			ensureTaskDays(t)
			for j := range t.Daily {
				t.Daily[j].Created = new(int64)
			}
		}
		for i := range resp.Tasks.Daily {
			resp.Tasks.Daily[i].Created = new(int64)
		}
		for _, row := range stats.issueOutcomes.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			di, known := dayIndex[row.day]
			if !known {
				continue
			}
			t := &resp.Workspaces[wi].Tasks
			*resp.Tasks.Created += row.created
			*resp.Tasks.Done += row.done
			*resp.Tasks.Closed += row.closed
			*t.Created += row.created
			*t.Done += row.done
			*t.Closed += row.closed
			*resp.Tasks.Daily[di].Created += row.created
			*t.Daily[di].Created += row.created
		}
	}
	if stats.issueCompletions.err == nil {
		resp.Tasks.Completed = new(int64)
		for i := range resp.Workspaces {
			t := &resp.Workspaces[i].Tasks
			t.Completed = new(int64)
			ensureTaskDays(t)
			for j := range t.Daily {
				if t.Daily[j].Completed == nil {
					t.Daily[j].Completed = new(int64)
				}
			}
		}
		for i := range resp.Tasks.Daily {
			resp.Tasks.Daily[i].Completed = new(int64)
		}
		for _, row := range stats.issueCompletions.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			di, known := dayIndex[row.day]
			if !known {
				continue
			}
			*resp.Tasks.Completed += row.completed
			*resp.Workspaces[wi].Tasks.Completed += row.completed
			*resp.Tasks.Daily[di].Completed += row.completed
			*resp.Workspaces[wi].Tasks.Daily[di].Completed += row.completed
		}
	}
	if stats.models.err == nil {
		resp.Models = make([]CompanyModelUsage, len(stats.models.rows))
		for i, row := range stats.models.rows {
			resp.Models[i] = companyModelUsageResponse(row)
		}
	}
	if stats.workspaceModels.err == nil {
		for i := range resp.Workspaces {
			resp.Workspaces[i].Models = make([]CompanyModelUsage, 0)
		}
		for _, row := range stats.workspaceModels.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			resp.Workspaces[wi].Models = append(resp.Workspaces[wi].Models, companyModelUsageResponse(row.usage))
		}
	}
	if stats.memberModels.err == nil {
		for i := range resp.Workspaces {
			resp.Workspaces[i].MemberModels = make([]CompanyWorkspaceMemberModel, 0)
		}
		for _, row := range stats.memberModels.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			item := CompanyWorkspaceMemberModel{UserID: row.userID, UserName: row.userName}
			item.CompanyModelUsage = companyModelUsageResponse(row.usage)
			resp.Workspaces[wi].MemberModels = append(resp.Workspaces[wi].MemberModels, item)
		}
	}
	if stats.memberTasks.err == nil {
		for i := range resp.Workspaces {
			resp.Workspaces[i].MemberStats = make([]CompanyWorkspaceMemberStat, 0)
		}
		for _, row := range stats.memberTasks.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			resp.Workspaces[wi].MemberStats = append(resp.Workspaces[wi].MemberStats, CompanyWorkspaceMemberStat{
				UserID: row.userID, UserName: row.userName, Email: row.userEmail, Name: row.userName,
				IssuesCreated: row.issuesCreated, IssuesDone: row.issuesDone, IssuesCompleted: row.issuesCompleted,
				PriorityScore: row.priorityScore, PriorityScoreCompleted: row.priorityScoreCompleted,
				Comments: row.comments, Runs: row.runs, RunsSucceeded: row.runsSucceeded, RunsFailed: row.runsFailed,
			})
		}
	}
	if stats.memberCode.err == nil && stats.memberIdentities.err == nil {
		// Match each git author to a workspace member through the shared
		// identity resolver: exact email/local/name keys, pinyin shorthand of
		// Chinese display names, and an admin's manual binding.
		resolvers := map[string]*codeAuthorResolver{}
		for _, row := range stats.memberIdentities.rows {
			resolver := resolvers[row.workspaceID]
			if resolver == nil {
				resolver = newCodeAuthorResolver()
				resolvers[row.workspaceID] = resolver
			}
			resolver.addMember(codeAuthorMember{
				UserID: row.userID, Name: row.name, Email: row.email,
				GitName: row.gitName, GitEmail: row.gitEmail, GitHubLogin: row.githubLogin,
			})
		}
		if stats.codeAuthorBindings.err == nil {
			for _, row := range stats.codeAuthorBindings.rows {
				if resolver := resolvers[row.workspaceID]; resolver != nil {
					resolver.addBinding(row.authorKey, row.userID)
				}
			}
		}
		type codeAccumulator struct {
			commits, additions, deletions int64
			repos                         map[string]struct{}
		}
		byWorkspace := map[string]map[string]*codeAccumulator{}
		for _, row := range stats.memberCode.rows {
			match, ok := resolvers[row.workspaceID].resolve(row.author, row.authorEmail)
			if !ok {
				continue
			}
			userID := match.UserID
			byUser := byWorkspace[row.workspaceID]
			if byUser == nil {
				byUser = map[string]*codeAccumulator{}
				byWorkspace[row.workspaceID] = byUser
			}
			acc := byUser[userID]
			if acc == nil {
				acc = &codeAccumulator{repos: map[string]struct{}{}}
				byUser[userID] = acc
			}
			acc.commits += row.commits
			acc.additions += row.additions
			acc.deletions += row.deletions
			acc.repos[row.repositoryID] = struct{}{}
		}
		for i := range resp.Workspaces {
			resp.Workspaces[i].MemberCode = make([]CompanyWorkspaceMemberCode, 0)
		}
		for wsID, byUser := range byWorkspace {
			wi, known := index[wsID]
			if !known {
				continue
			}
			for userID, acc := range byUser {
				resp.Workspaces[wi].MemberCode = append(resp.Workspaces[wi].MemberCode, CompanyWorkspaceMemberCode{
					UserID: userID, Commits: acc.commits, Additions: acc.additions, Deletions: acc.deletions,
					Repositories: int64(len(acc.repos)),
				})
			}
		}
	}
	if stats.projects.err == nil {
		for i := range resp.Workspaces {
			p := &resp.Workspaces[i].Projects
			p.Total, p.Active, p.Completed = new(int64), new(int64), new(int64)
			p.Issues, p.DoneIssues = new(int64), new(int64)
		}
		for _, row := range stats.projects.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			p := &resp.Workspaces[wi].Projects
			*p.Total += row.total
			*p.Active += row.active
			*p.Completed += row.completed
			*p.Issues += row.issues
			*p.DoneIssues += row.doneIssues
		}
	}
	if stats.projectDetails.err == nil {
		for i := range resp.Workspaces {
			resp.Workspaces[i].ProjectDetails = make([]CompanyWorkspaceProjectDetail, 0)
		}
		for _, row := range stats.projectDetails.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			resp.Workspaces[wi].ProjectDetails = append(resp.Workspaces[wi].ProjectDetails, CompanyWorkspaceProjectDetail{
				ID: row.id, Title: row.title, Status: row.status, LeadName: row.leadName,
				DueDate: row.dueDate, Issues: row.issues, DoneIssues: row.doneIssues,
				BlockedIssues: row.blockedIssues, OverdueIssues: row.overdueIssues,
			})
		}
	}
	if stats.usageDaily.err == nil {
		for i := range resp.Workspaces {
			resp.Workspaces[i].UsageDaily = make([]CompanyWorkspaceUsageDay, 0)
		}
		for _, row := range stats.usageDaily.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			resp.Workspaces[wi].UsageDaily = append(resp.Workspaces[wi].UsageDaily, CompanyWorkspaceUsageDay{
				Date: row.day, CompanyModelUsage: companyModelUsageResponse(row.usage),
			})
		}
	}
	if stats.usageAgents.err == nil {
		for i := range resp.Workspaces {
			resp.Workspaces[i].UsageAgents = make([]CompanyWorkspaceAgentUsage, 0)
		}
		for _, row := range stats.usageAgents.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			resp.Workspaces[wi].UsageAgents = append(resp.Workspaces[wi].UsageAgents, CompanyWorkspaceAgentUsage{
				AgentID: row.agentID, AgentName: row.agentName,
				CompanyModelUsage: companyModelUsageResponse(row.usage),
			})
		}
	}
	if stats.usageProjects.err == nil {
		for i := range resp.Workspaces {
			resp.Workspaces[i].UsageProjects = make([]CompanyWorkspaceProjectUsage, 0)
		}
		for _, row := range stats.usageProjects.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			resp.Workspaces[wi].UsageProjects = append(resp.Workspaces[wi].UsageProjects, CompanyWorkspaceProjectUsage{
				ProjectID: row.projectID, ProjectTitle: row.projectTitle,
				CompanyModelUsage: companyModelUsageResponse(row.usage),
			})
		}
	}
	if stats.repositories.err == nil {
		total := new(int64)
		resp.Code.Repositories = total
		for i := range resp.Workspaces {
			resp.Workspaces[i].Code.Repositories = new(int64)
		}
		for _, row := range stats.repositories.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			*total += row.total
			*resp.Workspaces[wi].Code.Repositories += row.total
		}
	}
	if stats.code.err == nil {
		resp.Code.Commits, resp.Code.Additions, resp.Code.Deletions = new(int64), new(int64), new(int64)
		for i := range resp.Workspaces {
			c := &resp.Workspaces[i].Code
			c.Commits, c.Additions, c.Deletions = new(int64), new(int64), new(int64)
		}
		for _, row := range stats.code.rows {
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			c := &resp.Workspaces[wi].Code
			*resp.Code.Commits += row.commits
			*resp.Code.Additions += row.additions
			*resp.Code.Deletions += row.deletions
			*c.Commits += row.commits
			*c.Additions += row.additions
			*c.Deletions += row.deletions
		}
	}
	if stats.codeRefreshed.err == nil {
		var latest time.Time
		for _, row := range stats.codeRefreshed.rows {
			if row.refreshedAt.After(latest) {
				latest = row.refreshedAt
			}
			wi, known := index[row.workspaceID]
			if !known {
				continue
			}
			v := row.refreshedAt.UTC().Format(time.RFC3339)
			resp.Workspaces[wi].Code.RefreshedAt = &v
		}
		if !latest.IsZero() {
			v := latest.UTC().Format(time.RFC3339)
			resp.Code.RefreshedAt = &v
		}
	}
}
