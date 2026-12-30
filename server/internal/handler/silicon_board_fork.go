package handler

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/logger"
)

// Silicon board (VTX-562): the live 3D "硅基人看板" under Boards → Platform.
// Every number is read from the same tables as the platform management and
// AI delivery boards: squads × workflow stages for the scene, agents for the
// leads, issues for the queues and agent_task_queue / task_usage_hourly for
// the run, token and cost KPIs. Platform administrators only while the gate
// is on, and the route refuses machine credentials.

type SiliconBoardAgent struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	AvatarURL *string `json:"avatarUrl"`
	Status    string  `json:"status"`
	RunsToday int64   `json:"runsToday,omitempty"`
}

type SiliconBoardCluster struct {
	Key         string             `json:"key"`
	Name        string             `json:"name"`
	Count       int64              `json:"count"`
	State       string             `json:"state"`
	WaitMinutes int64              `json:"waitMinutes,omitempty"`
	Agent       *SiliconBoardAgent `json:"agent,omitempty"`
}

type SiliconBoardTeam struct {
	ID             string                `json:"id"`
	Name           string                `json:"name"`
	Workspace      string                `json:"workspace"`
	WorkspaceSlug  string                `json:"workspaceSlug"`
	AgentCount     int                   `json:"agentCount"`
	OpenCount      int64                 `json:"openCount"`
	ActiveCount    int64                 `json:"activeCount"`
	DeliveredToday int64                 `json:"deliveredToday"`
	Agents         []SiliconBoardAgent   `json:"agents"`
	Clusters       []SiliconBoardCluster `json:"clusters"`
}

type SiliconBoardQueue struct {
	Writing int64 `json:"writing"`
	Merging int64 `json:"merging"`
	Done    int64 `json:"done"`
}

type SiliconBoardReviewIssue struct {
	ID            string `json:"id"`
	Identifier    string `json:"identifier"`
	Number        int    `json:"number"`
	Title         string `json:"title"`
	Workspace     string `json:"workspace"`
	WorkspaceSlug string `json:"workspaceSlug"`
	Squad         string `json:"squad"`
	WaitMinutes   int64  `json:"waitMinutes"`
}

type SiliconBoardSnapshot struct {
	GeneratedAt    string                    `json:"generatedAt"`
	WorkspaceTotal int64                     `json:"workspaceTotal"`
	WorkingAgents  int64                     `json:"workingAgents"`
	TotalAgents    int64                     `json:"totalAgents"`
	IdleAgents     int64                     `json:"idleAgents"`
	ReviewIssues   int64                     `json:"reviewIssues"`
	InReviewIssues int64                     `json:"inReviewIssues"`
	DevIssues      int64                     `json:"devIssues"`
	DoneToday      int64                     `json:"doneToday"`
	RunningTasks   int64                     `json:"runningTasks"`
	QueuedTasks    int64                     `json:"queuedTasks"`
	CompletedToday int64                     `json:"completedToday"`
	FailedToday    int64                     `json:"failedToday"`
	TokensToday    int64                     `json:"tokensToday"`
	ModelsToday    []CompanyModelUsage       `json:"modelsToday"`
	ModelsTotal    []CompanyModelUsage       `json:"modelsTotal"`
	Teams          []SiliconBoardTeam        `json:"teams"`
	Heart          SiliconBoardCluster       `json:"heart"`
	Idle           SiliconBoardCluster       `json:"idle"`
	Queue          SiliconBoardQueue         `json:"queue"`
	Review         []SiliconBoardReviewIssue `json:"review"`
}

type siliconIssueCounts struct {
	Review   int64
	InReview int64
	Dev      int64
	DoneDay  int64
	Open     int64
}

type siliconTaskCounts struct {
	Running   int64
	Queued    int64
	Completed int64
	Failed    int64
}

type siliconSquadRow struct {
	SquadID       string
	SquadName     string
	WorkspaceID   string
	WorkspaceName string
	WorkspaceSlug string
	Status        string
	StatusName    string
	Count         int64
	WaitMinutes   int64
	Active        int64
	Total         int64
}

func siliconStatusLabel(status, statusName string) string {
	switch status {
	case "backlog", "todo":
		return "待办"
	case "in_progress", "started_4":
		return "开发中"
	case "in_review":
		return "等复核"
	case "blocked":
		return "阻塞"
	case "started_2":
		if statusName != "" {
			return statusName
		}
		return "需求分析"
	case "started_3":
		if statusName != "" {
			return statusName
		}
		return "方案设计"
	case "started_5":
		if statusName != "" {
			return statusName
		}
		return "测试验收"
	case "started_6":
		if statusName != "" {
			return statusName
		}
		return "代码审计"
	case "started_7":
		if statusName != "" {
			return statusName
		}
		return "代码合并"
	case "started_8":
		if statusName != "" {
			return statusName
		}
		return "测试验收"
	case "started_9":
		if statusName != "" {
			return statusName
		}
		return "交付"
	case "verify":
		if statusName != "" {
			return statusName
		}
		return "验证"
	case "dai_ren_que_ren":
		if statusName != "" {
			return statusName
		}
		return "待人确认"
	default:
		if statusName != "" {
			return statusName
		}
		return status
	}
}

func siliconClusterState(status string) string {
	switch status {
	case "in_review", "started_5", "verify", "dai_ren_que_ren":
		return "review"
	case "blocked":
		return "blocked"
	case "backlog", "todo":
		return "idle"
	default:
		return "work"
	}
}

func (h *Handler) readSiliconIssueCounts(ctx context.Context, today, until time.Time) (siliconIssueCounts, error) {
	var c siliconIssueCounts
	err := h.DB.QueryRow(ctx, `
SELECT count(*) FILTER (WHERE status IN ('in_review', 'started_5', 'verify'))::bigint,
       count(*) FILTER (WHERE status = 'in_review')::bigint,
       count(*) FILTER (WHERE status IN ('in_progress', 'started_4'))::bigint,
       count(*) FILTER (WHERE status = 'done' AND status_changed_at >= $1 AND status_changed_at < $2)::bigint,
       count(*) FILTER (WHERE status NOT IN ('done', 'cancelled'))::bigint
FROM issue`, today, until).Scan(&c.Review, &c.InReview, &c.Dev, &c.DoneDay, &c.Open)
	return c, err
}

func (h *Handler) readSiliconTaskCounts(ctx context.Context, today, until time.Time) (siliconTaskCounts, error) {
	var c siliconTaskCounts
	err := h.DB.QueryRow(ctx, `
SELECT count(*) FILTER (WHERE status = 'running')::bigint,
       count(*) FILTER (WHERE status = 'queued')::bigint,
       count(*) FILTER (WHERE status = 'completed' AND completed_at >= $1 AND completed_at < $2)::bigint,
       count(*) FILTER (WHERE status = 'failed' AND completed_at >= $1 AND completed_at < $2)::bigint
FROM agent_task_queue`, today, until).Scan(&c.Running, &c.Queued, &c.Completed, &c.Failed)
	return c, err
}

func (h *Handler) readSiliconTeams(ctx context.Context, today, until time.Time) ([]SiliconBoardTeam, error) {
	rows, err := h.DB.Query(ctx, `
WITH squad_issue AS (
  SELECT s.id AS squad_id, s.name AS squad_name, s.workspace_id, i.id AS issue_id, i.status, i.status_changed_at
  FROM squad s
  JOIN squad_member sm ON sm.squad_id = s.id
  JOIN issue i ON (sm.member_type = 'agent' AND i.assignee_type = 'agent' AND i.assignee_id = sm.member_id)
              OR (sm.member_type = 'member' AND i.assignee_type = 'member' AND i.assignee_id = sm.member_id)
  WHERE i.status NOT IN ('done', 'cancelled')
  UNION
  SELECT s.id, s.name, s.workspace_id, i.id, i.status, i.status_changed_at
  FROM squad s JOIN issue i ON i.assignee_type = 'squad' AND i.assignee_id = s.id
  WHERE i.status NOT IN ('done', 'cancelled')
),
ranked AS (
  SELECT squad_id,
         count(*)::bigint AS total,
         count(*) FILTER (WHERE status NOT IN ('backlog', 'todo'))::bigint AS active
  FROM squad_issue GROUP BY squad_id
  ORDER BY active DESC, total DESC
  LIMIT 2
)
SELECT si.squad_id::text, si.squad_name, si.workspace_id::text, w.name, w.slug,
       si.status, COALESCE(st.name, '') AS status_name,
       count(*)::bigint AS issue_count,
       COALESCE(EXTRACT(EPOCH FROM (now() - MIN(si.status_changed_at))) / 60, 0)::bigint AS wait_minutes,
       r.active, r.total
FROM squad_issue si
JOIN ranked r ON r.squad_id = si.squad_id
JOIN workspace w ON w.id = si.workspace_id
LEFT JOIN issue_status st ON st.workspace_id = si.workspace_id AND st.key = si.status
GROUP BY 1, 2, 3, 4, 5, 6, 7, 10, 11
ORDER BY r.active DESC, issue_count DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var squadRows []siliconSquadRow
	for rows.Next() {
		var row siliconSquadRow
		if err := rows.Scan(&row.SquadID, &row.SquadName, &row.WorkspaceID, &row.WorkspaceName, &row.WorkspaceSlug,
			&row.Status, &row.StatusName, &row.Count, &row.WaitMinutes, &row.Active, &row.Total); err != nil {
			return nil, err
		}
		squadRows = append(squadRows, row)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(squadRows) == 0 {
		return []SiliconBoardTeam{}, nil
	}

	order := make([]string, 0, 2)
	bySquad := map[string]*SiliconBoardTeam{}
	clusterByLabel := map[string]map[string]*SiliconBoardCluster{}
	for _, row := range squadRows {
		team, ok := bySquad[row.SquadID]
		if !ok {
			team = &SiliconBoardTeam{
				ID:            row.SquadID,
				Name:          row.SquadName,
				Workspace:     row.WorkspaceName,
				WorkspaceSlug: row.WorkspaceSlug,
				OpenCount:     row.Total,
				ActiveCount:   row.Active,
				Agents:        []SiliconBoardAgent{},
				Clusters:      []SiliconBoardCluster{},
			}
			bySquad[row.SquadID] = team
			clusterByLabel[row.SquadID] = map[string]*SiliconBoardCluster{}
			order = append(order, row.SquadID)
		}
		label := siliconStatusLabel(row.Status, row.StatusName)
		clusters := clusterByLabel[row.SquadID]
		if existing, ok := clusters[label]; ok {
			existing.Count += row.Count
			if row.WaitMinutes > existing.WaitMinutes {
				existing.WaitMinutes = row.WaitMinutes
			}
			continue
		}
		cluster := &SiliconBoardCluster{
			Key:         row.Status,
			Name:        label,
			Count:       row.Count,
			State:       siliconClusterState(row.Status),
			WaitMinutes: row.WaitMinutes,
		}
		clusters[label] = cluster
		team.Clusters = append(team.Clusters, *cluster)
	}
	// Re-read merged clusters into the teams (the map holds the canonical copy).
	for id, team := range bySquad {
		team.Clusters = team.Clusters[:0]
		for _, c := range clusterByLabel[id] {
			team.Clusters = append(team.Clusters, *c)
		}
		sort.SliceStable(team.Clusters, func(i, j int) bool {
			if team.Clusters[i].Count != team.Clusters[j].Count {
				return team.Clusters[i].Count > team.Clusters[j].Count
			}
			return team.Clusters[i].Name < team.Clusters[j].Name
		})
	}

	squadIDs := make([]string, 0, len(order))
	for _, id := range order {
		squadIDs = append(squadIDs, id)
	}

	agentRows, err := h.DB.Query(ctx, `
SELECT sm.squad_id::text, a.id::text, a.name, COALESCE(a.avatar_url, ''), a.status
FROM squad_member sm
JOIN agent a ON a.id = sm.member_id AND sm.member_type = 'agent'
WHERE sm.squad_id::text = ANY($1::text[]) AND a.kind = 'user' AND a.archived_at IS NULL
ORDER BY a.name`, squadIDs)
	if err != nil {
		return nil, err
	}
	defer agentRows.Close()
	for agentRows.Next() {
		var squadID, id, name, avatar, status string
		if err := agentRows.Scan(&squadID, &id, &name, &avatar, &status); err != nil {
			return nil, err
		}
		team, ok := bySquad[squadID]
		if !ok {
			continue
		}
		team.Agents = append(team.Agents, SiliconBoardAgent{
			ID: id, Name: name, AvatarURL: nullableAvatar(avatar), Status: agentBoardStatus(status),
		})
	}
	if err := agentRows.Err(); err != nil {
		return nil, err
	}

	doneRows, err := h.DB.Query(ctx, `
WITH squad_done AS (
  SELECT s.id AS squad_id, i.id AS issue_id
  FROM squad s
  JOIN squad_member sm ON sm.squad_id = s.id
  JOIN issue i ON (sm.member_type = 'agent' AND i.assignee_type = 'agent' AND i.assignee_id = sm.member_id)
              OR (sm.member_type = 'member' AND i.assignee_type = 'member' AND i.assignee_id = sm.member_id)
  WHERE i.status = 'done' AND i.status_changed_at >= $1 AND i.status_changed_at < $2
  UNION
  SELECT s.id, i.id FROM squad s JOIN issue i ON i.assignee_type = 'squad' AND i.assignee_id = s.id
  WHERE i.status = 'done' AND i.status_changed_at >= $1 AND i.status_changed_at < $2
)
SELECT squad_id::text, count(DISTINCT issue_id)::bigint
FROM squad_done WHERE squad_id::text = ANY($3::text[])
GROUP BY 1`, today, until, squadIDs)
	if err != nil {
		return nil, err
	}
	defer doneRows.Close()
	for doneRows.Next() {
		var squadID string
		var count int64
		if err := doneRows.Scan(&squadID, &count); err != nil {
			return nil, err
		}
		if team, ok := bySquad[squadID]; ok {
			team.DeliveredToday = count
		}
	}
	if err := doneRows.Err(); err != nil {
		return nil, err
	}

	teams := make([]SiliconBoardTeam, 0, len(order))
	for _, id := range order {
		team := bySquad[id]
		team.AgentCount = len(team.Agents)
		for i := range team.Clusters {
			if len(team.Agents) > 0 {
				agent := team.Agents[i%len(team.Agents)]
				team.Clusters[i].Agent = &agent
			}
		}
		teams = append(teams, *team)
	}
	return teams, nil
}

func (h *Handler) readSiliconReviewIssues(ctx context.Context, limit int) ([]SiliconBoardReviewIssue, error) {
	rows, err := h.DB.Query(ctx, `
SELECT i.id::text, i.number, i.title, w.name, w.slug, w.issue_prefix,
       COALESCE(sq.name, ''),
       GREATEST(0, EXTRACT(EPOCH FROM (now() - i.status_changed_at)) / 60)::bigint
FROM issue i
JOIN workspace w ON w.id = i.workspace_id
LEFT JOIN LATERAL (
  SELECT s.name FROM squad s
  WHERE s.id = i.assignee_id AND i.assignee_type = 'squad'
  UNION ALL
  SELECT s.name FROM squad s JOIN squad_member sm ON sm.squad_id = s.id
  WHERE (sm.member_type = 'agent' AND i.assignee_type = 'agent' AND sm.member_id = i.assignee_id)
     OR (sm.member_type = 'member' AND i.assignee_type = 'member' AND sm.member_id = i.assignee_id)
  LIMIT 1
) sq ON true
WHERE i.status IN ('in_review', 'started_5', 'verify')
ORDER BY i.status_changed_at ASC
LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SiliconBoardReviewIssue{}
	for rows.Next() {
		var item SiliconBoardReviewIssue
		var prefix string
		if err := rows.Scan(&item.ID, &item.Number, &item.Title, &item.Workspace, &item.WorkspaceSlug,
			&prefix, &item.Squad, &item.WaitMinutes); err != nil {
			return nil, err
		}
		if prefix != "" {
			item.Identifier = fmt.Sprintf("%s-%d", prefix, item.Number)
		} else {
			item.Identifier = item.ID
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (h *Handler) GetSiliconBoard(w http.ResponseWriter, r *http.Request) {
	_, _, available, err := h.platformAdminViewer(r)
	if err != nil {
		slog.Warn("silicon board denied", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	if !available {
		writeError(w, http.StatusForbidden, "platform admins only")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	tz := h.resolveViewingTZ(r)
	loc := loadViewingLocation(tz)
	now := dayWindowNow()
	today := sinceFromDays(now, 0, loc)
	since7 := sinceFromDays(now, 6, loc)
	allTime := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

	workspaces, err := h.Queries.ListCompanyWorkspaces(ctx)
	if err != nil {
		slog.Warn("silicon board workspaces unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	workspaceIDs := make([]pgtype.UUID, len(workspaces))
	for i, ws := range workspaces {
		workspaceIDs[i] = ws.ID
	}
	totalAgents, workingAgents, idleAgents, _, err := h.readAiDeliveryAgentStatusCounts(ctx, nil)
	if err != nil {
		slog.Warn("silicon board agents unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	issues, err := h.readSiliconIssueCounts(ctx, today, now)
	if err != nil {
		slog.Warn("silicon board issues unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	tasks, err := h.readSiliconTaskCounts(ctx, today, now)
	if err != nil {
		slog.Warn("silicon board tasks unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	teams, err := h.readSiliconTeams(ctx, today, now)
	if err != nil {
		slog.Warn("silicon board squads unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	review, err := h.readSiliconReviewIssues(ctx, 12)
	if err != nil {
		slog.Warn("silicon board review queue unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	modelsToday, err := h.readAiDeliveryModels(ctx, today, now, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board models today unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	modelsTotal, err := h.readAiDeliveryModels(ctx, allTime, now, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board models total unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	agentStats, err := h.readAiDeliveryAgents(ctx, since7, today, now, nil)
	if err != nil {
		slog.Warn("silicon board agent stats unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	var lead *SiliconBoardAgent
	for i := range agentStats {
		item := agentStats[i]
		candidate := SiliconBoardAgent{
			ID: item.ID, Name: item.Name, AvatarURL: item.AvatarURL, Status: item.Status, RunsToday: item.RunsToday,
		}
		if lead == nil || candidate.RunsToday > lead.RunsToday || (candidate.RunsToday == lead.RunsToday && candidate.Name < lead.Name) {
			lead = &candidate
		}
	}
	var tokensToday int64
	for _, model := range modelsToday {
		tokensToday += model.InputTokens + model.OutputTokens + model.CacheReadTokens + model.CacheWriteTokens
	}

	snapshot := SiliconBoardSnapshot{
		GeneratedAt:    now.In(loc).Format(time.RFC3339),
		WorkspaceTotal: int64(len(workspaces)),
		WorkingAgents:  workingAgents,
		TotalAgents:    totalAgents,
		IdleAgents:     idleAgents,
		ReviewIssues:   issues.Review,
		InReviewIssues: issues.InReview,
		DevIssues:      issues.Dev,
		DoneToday:      issues.DoneDay,
		RunningTasks:   tasks.Running,
		QueuedTasks:    tasks.Queued,
		CompletedToday: tasks.Completed,
		FailedToday:    tasks.Failed,
		TokensToday:    tokensToday,
		ModelsToday:    modelsToday,
		ModelsTotal:    modelsTotal,
		Teams:          teams,
		Heart: SiliconBoardCluster{
			Key:   "write-code",
			Name:  "写代码",
			Count: issues.Dev,
			State: "work",
			Agent: lead,
		},
		Idle: SiliconBoardCluster{
			Key:   "idle",
			Name:  "空闲智能体",
			Count: idleAgents,
			State: "idle",
		},
		Queue: SiliconBoardQueue{
			Writing: tasks.Running,
			Merging: issues.InReview,
			Done:    issues.DoneDay,
		},
		Review: review,
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, snapshot)
}
