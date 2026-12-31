package handler

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/platformusage"
	"github.com/multica-ai/multica/server/internal/logger"
)

// Silicon board (VTX-562): the live 3D "硅基人看板" under Boards → Platform.
// It shows the real agents at work: which ones are busy, which are idle, how
// their tasks hand off across the R&D stages, and each agent's latest task
// with its execution trajectory. Every workspace member may open it; a
// platform administrator sees every workspace, while everyone else is confined
// to the workspace of the request (VTX-586). The route refuses machine
// credentials.

type SiliconBoardStage struct {
	Key          string `json:"key"`
	Name         string `json:"name"`
	AgentCount   int    `json:"agentCount"`
	WorkingCount int    `json:"workingCount"`
}

type SiliconBoardTrajectoryItem struct {
	Seq       int    `json:"seq"`
	Type      string `json:"type"`
	Tool      string `json:"tool"`
	Content   string `json:"content"`
	CreatedAt string `json:"createdAt"`
}

type SiliconBoardTask struct {
	ID              string                       `json:"id"`
	Status          string                       `json:"status"`
	IssueID         string                       `json:"issueId,omitempty"`
	IssueIdentifier string                       `json:"issueIdentifier,omitempty"`
	IssueTitle      string                       `json:"issueTitle,omitempty"`
	IssueStatus     string                       `json:"issueStatus,omitempty"`
	TriggerSummary  string                       `json:"triggerSummary,omitempty"`
	HandoffNote     string                       `json:"handoffNote,omitempty"`
	StartedAt       string                       `json:"startedAt,omitempty"`
	CreatedAt       string                       `json:"createdAt"`
	CompletedAt     string                       `json:"completedAt,omitempty"`
	DurationMinutes int64                        `json:"durationMinutes"`
	Attempt         int                          `json:"attempt"`
	Error           string                       `json:"error,omitempty"`
	Trajectory      []SiliconBoardTrajectoryItem `json:"trajectory"`
}

type SiliconBoardAgentCard struct {
	ID            string            `json:"id"`
	Name          string            `json:"name"`
	AvatarURL     *string           `json:"avatarUrl"`
	Status        string            `json:"status"`
	RawStatus     string            `json:"rawStatus"`
	Stage         string            `json:"stage"`
	Role          string            `json:"role"`
	SquadID       string            `json:"squadId,omitempty"`
	SquadName     string            `json:"squadName,omitempty"`
	WorkspaceName string            `json:"workspaceName"`
	WorkspaceSlug string            `json:"workspaceSlug"`
	Model         string            `json:"model,omitempty"`
	Task          *SiliconBoardTask `json:"task"`
	RunsToday     int64             `json:"runsToday"`
	RunsSucceeded int64             `json:"runsSucceededToday"`
	RunsFailed    int64             `json:"runsFailedToday"`
	LastActiveAt  string            `json:"lastActiveAt,omitempty"`
}

type SiliconBoardEdge struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Kind  string `json:"kind"`
	Label string `json:"label,omitempty"`
}

type SiliconBoardWorkspaceOption struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type SiliconBoardSnapshot struct {
	GeneratedAt    string                        `json:"generatedAt"`
	Workspace      string                        `json:"workspace"`
	WorkspaceName  string                        `json:"workspaceName"`
	Days           int                           `json:"days"`
	Workspaces     []SiliconBoardWorkspaceOption `json:"workspaces"`
	WorkspaceTotal int64                         `json:"workspaceTotal"`
	WorkingAgents  int64                         `json:"workingAgents"`
	TotalAgents    int64                         `json:"totalAgents"`
	IdleAgents     int64                         `json:"idleAgents"`
	OfflineAgents  int64                         `json:"offlineAgents"`
	ReviewIssues   int64                         `json:"reviewIssues"`
	InReviewIssues int64                         `json:"inReviewIssues"`
	DevIssues      int64                         `json:"devIssues"`
	DoneToday      int64                         `json:"doneToday"`
	RunningTasks   int64                         `json:"runningTasks"`
	QueuedTasks    int64                         `json:"queuedTasks"`
	CompletedToday int64                         `json:"completedToday"`
	FailedToday    int64                         `json:"failedToday"`
	TokensToday    int64                         `json:"tokensToday"`
	ModelsToday    []CompanyModelUsage           `json:"modelsToday"`
	ModelsTotal    []CompanyModelUsage           `json:"modelsTotal"`
	KPIs           []AiDeliveryKpi               `json:"kpis"`
	TodayMerged    int64                         `json:"todayMerged"`
	Stages         []SiliconBoardStage           `json:"stages"`
	Agents         []SiliconBoardAgentCard       `json:"agents"`
	Edges          []SiliconBoardEdge            `json:"edges"`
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

type siliconAgentRow struct {
	ID            string
	Name          string
	AvatarURL     *string
	Status        string
	Description   string
	Model         string
	WorkspaceName string
	WorkspaceSlug string
	SquadID       string
	SquadName     string
}

type siliconTaskRow struct {
	ID              string
	AgentID         string
	Status          string
	IssueID         string
	IssueNumber     int
	IssueTitle      string
	IssueStatus     string
	IssuePrefix     string
	TriggerSummary  string
	HandoffNote     string
	CreatedAt       time.Time
	StartedAt       *time.Time
	CompletedAt     *time.Time
	Attempt         int
	Error           string
	ParentTaskID    string
	DelegatedFromID string
	WorkspaceName   string
	WorkspaceSlug   string
}

type siliconAgentRunStat struct {
	Total     int64
	Succeeded int64
	Failed    int64
	LastAt    *time.Time
}

var siliconStages = []struct {
	Key  string
	Name string
}{
	{"requirement", "需求设计"},
	{"design", "方案设计"},
	{"architecture", "架构设计"},
	{"dev", "代码开发"},
	{"frontend", "前端开发"},
	{"review", "代码审查"},
	{"test", "功能测试"},
	{"fix", "缺陷修复"},
	{"quality", "性能与安全"},
	{"docs", "文档知识"},
	{"ops", "发布运维"},
	{"delivery", "成果交付"},
}

func siliconStageName(key string) string {
	for _, stage := range siliconStages {
		if stage.Key == key {
			return stage.Name
		}
	}
	return key
}

func siliconContainsAny(text string, words []string) bool {
	for _, word := range words {
		if strings.Contains(text, word) {
			return true
		}
	}
	return false
}

func siliconStageFromText(text string) string {
	text = strings.ToLower(text)
	switch {
	case siliconContainsAny(text, []string{"审查", "审计", "评审", "规范", "双审", "review", "audit"}):
		return "review"
	case siliconContainsAny(text, []string{"修复", "缺陷", "排查", "bug", "故障", "fix", "blocker", "阻塞"}):
		return "fix"
	case siliconContainsAny(text, []string{"安全", "漏洞", "合规", "性能", "优化", "调优", "重构", "perf", "optimize", "security", "风险"}):
		return "quality"
	case siliconContainsAny(text, []string{"测试", "验证", "验收", "用例", "qa", "tester", "verify", "test"}):
		return "test"
	case siliconContainsAny(text, []string{"前端", "界面", "交互", "页面", "ui ", "ui开发", "web前端"}):
		return "frontend"
	case siliconContainsAny(text, []string{"架构", "技术选型", "技术方案", "系统设计"}):
		return "architecture"
	case siliconContainsAny(text, []string{"方案", "设计", "原型", "ux", "ui", "design"}):
		return "design"
	case siliconContainsAny(text, []string{"需求", "产品", "规划", "拆解", "分析", "ba", "requirement", "prd"}):
		return "requirement"
	case siliconContainsAny(text, []string{"文档", "知识库", "手册", "wiki", "docs", "文案"}):
		return "docs"
	case siliconContainsAny(text, []string{"发布", "运维", "部署", "合并", "服务器", "release", "deploy", "merge", "ops"}):
		return "ops"
	case siliconContainsAny(text, []string{"交付", "队长", "总调度", "调度", "管理", "delivery", "负责人"}):
		return "delivery"
	case siliconContainsAny(text, []string{"开发", "编码", "后端", "全栈", "实现", "代码", "研发", "工程", "接口", "服务", "数据库", "dev", "developer", "coding", "engineer"}):
		return "dev"
	default:
		return ""
	}
}

func siliconAgentStage(agent siliconAgentRow, task *siliconTaskRow) string {
	if stage := siliconStageFromText(agent.Name + " " + agent.Description); stage != "" {
		return stage
	}
	if task != nil {
		if stage := siliconStageFromText(task.TriggerSummary + " " + task.IssueTitle); stage != "" {
			return stage
		}
	}
	if stage := siliconStageFromText(agent.SquadName); stage != "" {
		return stage
	}
	return "dev"
}

func (h *Handler) readSiliconIssueCounts(ctx context.Context, since, until time.Time, workspaceIDs []pgtype.UUID) (siliconIssueCounts, error) {
	var c siliconIssueCounts
	err := platformusage.Reader(h.DB).QueryRow(ctx, `
SELECT count(*) FILTER (WHERE status IN ('in_review', 'started_5', 'verify'))::bigint,
       count(*) FILTER (WHERE status = 'in_review')::bigint,
       count(*) FILTER (WHERE status IN ('in_progress', 'started_4'))::bigint,
       count(*) FILTER (WHERE status = 'done' AND status_changed_at >= $1 AND status_changed_at < $2)::bigint,
       count(*) FILTER (WHERE status NOT IN ('done', 'cancelled'))::bigint
FROM issue
WHERE ($3::uuid[] IS NULL OR workspace_id = ANY($3))`, since, until, workspaceIDs).Scan(&c.Review, &c.InReview, &c.Dev, &c.DoneDay, &c.Open)
	return c, err
}

func (h *Handler) readSiliconTaskCounts(ctx context.Context, since, until time.Time, workspaceIDs []pgtype.UUID) (siliconTaskCounts, error) {
	var c siliconTaskCounts
	err := platformusage.Reader(h.DB).QueryRow(ctx, `
SELECT count(*) FILTER (WHERE t.status = 'running')::bigint,
       count(*) FILTER (WHERE t.status = 'queued')::bigint,
       count(*) FILTER (WHERE t.status = 'completed' AND t.completed_at >= $1 AND t.completed_at < $2)::bigint,
       count(*) FILTER (WHERE t.status = 'failed' AND t.completed_at >= $1 AND t.completed_at < $2)::bigint
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id
WHERE ($3::uuid[] IS NULL OR a.workspace_id = ANY($3))`, since, until, workspaceIDs).Scan(&c.Running, &c.Queued, &c.Completed, &c.Failed)
	return c, err
}

func (h *Handler) readSiliconAgentPool(ctx context.Context, workspaceIDs []pgtype.UUID) ([]siliconAgentRow, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT a.id::text, a.name, COALESCE(a.avatar_url, ''), a.status, a.description, COALESCE(a.model, ''),
       w.name, w.slug, COALESCE(s.id::text, ''), COALESCE(s.name, '')
FROM agent a
JOIN workspace w ON w.id = a.workspace_id
LEFT JOIN LATERAL (
  SELECT sq.id, sq.name
  FROM squad sq
  JOIN squad_member sm ON sm.squad_id = sq.id
  WHERE sm.member_type = 'agent' AND sm.member_id = a.id
  ORDER BY sq.name
  LIMIT 1
) s ON true
WHERE a.kind = 'user' AND a.archived_at IS NULL
  AND ($1::uuid[] IS NULL OR a.workspace_id = ANY($1))
ORDER BY (a.status = 'working') DESC, a.name`, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []siliconAgentRow{}
	for rows.Next() {
		var row siliconAgentRow
		var avatar string
		if err := rows.Scan(&row.ID, &row.Name, &avatar, &row.Status, &row.Description, &row.Model,
			&row.WorkspaceName, &row.WorkspaceSlug, &row.SquadID, &row.SquadName); err != nil {
			return nil, err
		}
		row.AvatarURL = nullableAvatar(avatar)
		out = append(out, row)
	}
	return out, rows.Err()
}

func scanSiliconTasks(rows interface {
	Next() bool
	Scan(...any) error
	Err() error
}) ([]siliconTaskRow, error) {
	out := []siliconTaskRow{}
	for rows.Next() {
		var row siliconTaskRow
		var started, completed pgtype.Timestamptz
		if err := rows.Scan(&row.ID, &row.AgentID, &row.Status, &row.IssueID, &row.IssueNumber, &row.IssueTitle,
			&row.IssueStatus, &row.IssuePrefix, &row.TriggerSummary, &row.HandoffNote,
			&row.CreatedAt, &started, &completed, &row.Attempt, &row.Error,
			&row.ParentTaskID, &row.DelegatedFromID, &row.WorkspaceName, &row.WorkspaceSlug); err != nil {
			return nil, err
		}
		if started.Valid {
			t := started.Time
			row.StartedAt = &t
		}
		if completed.Valid {
			t := completed.Time
			row.CompletedAt = &t
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

const siliconTaskColumns = `
t.id::text, t.agent_id::text, t.status, COALESCE(t.issue_id::text, ''),
COALESCE(i.number, 0), COALESCE(i.title, ''), COALESCE(i.status, ''), COALESCE(w.issue_prefix, ''),
COALESCE(t.trigger_summary, ''), COALESCE(t.handoff_note, ''),
t.created_at, t.started_at, t.completed_at, t.attempt, COALESCE(t.error, ''),
COALESCE(t.parent_task_id::text, ''), COALESCE(t.delegated_from_task_id::text, ''),
w.name, w.slug`

func (h *Handler) readSiliconActiveTasks(ctx context.Context, workspaceIDs []pgtype.UUID) ([]siliconTaskRow, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT `+siliconTaskColumns+`
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id
JOIN workspace w ON w.id = a.workspace_id
LEFT JOIN issue i ON i.id = t.issue_id
WHERE t.status IN ('running', 'queued')
  AND ($1::uuid[] IS NULL OR a.workspace_id = ANY($1))
ORDER BY t.created_at DESC
LIMIT 120`, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanSiliconTasks(rows)
}

func (h *Handler) readSiliconActiveTaskForAgent(ctx context.Context, agentID string) (*siliconTaskRow, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT `+siliconTaskColumns+`
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id
JOIN workspace w ON w.id = a.workspace_id
LEFT JOIN issue i ON i.id = t.issue_id
WHERE t.agent_id::text = $1 AND t.status IN ('running', 'queued')
ORDER BY t.created_at DESC
LIMIT 1`, agentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list, err := scanSiliconTasks(rows)
	if err != nil || len(list) == 0 {
		return nil, err
	}
	return &list[0], nil
}

func (h *Handler) readSiliconRecentTasks(ctx context.Context, since time.Time, workspaceIDs []pgtype.UUID) ([]siliconTaskRow, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT `+siliconTaskColumns+`
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id
JOIN workspace w ON w.id = a.workspace_id
LEFT JOIN issue i ON i.id = t.issue_id
WHERE t.created_at >= $1
  AND ($2::uuid[] IS NULL OR a.workspace_id = ANY($2))
ORDER BY t.created_at DESC
LIMIT 600`, since, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanSiliconTasks(rows)
}

func (h *Handler) readSiliconLatestTasks(ctx context.Context, agentIDs []string) ([]siliconTaskRow, error) {
	if len(agentIDs) == 0 {
		return []siliconTaskRow{}, nil
	}
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT DISTINCT ON (t.agent_id) `+siliconTaskColumns+`
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id
JOIN workspace w ON w.id = a.workspace_id
LEFT JOIN issue i ON i.id = t.issue_id
WHERE t.agent_id::text = ANY($1::text[])
ORDER BY t.agent_id, t.created_at DESC`, agentIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanSiliconTasks(rows)
}

func (h *Handler) readSiliconRunStats(ctx context.Context, since time.Time, workspaceIDs []pgtype.UUID) (map[string]siliconAgentRunStat, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT t.agent_id::text,
       count(*)::bigint,
       count(*) FILTER (WHERE t.status = 'completed')::bigint,
       count(*) FILTER (WHERE t.status = 'failed')::bigint,
       max(COALESCE(t.completed_at, t.started_at, t.created_at))
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id
WHERE t.created_at >= $1
  AND ($2::uuid[] IS NULL OR a.workspace_id = ANY($2))
GROUP BY 1`, since, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]siliconAgentRunStat{}
	for rows.Next() {
		var id string
		var stat siliconAgentRunStat
		var last pgtype.Timestamptz
		if err := rows.Scan(&id, &stat.Total, &stat.Succeeded, &stat.Failed, &last); err != nil {
			return nil, err
		}
		if last.Valid {
			t := last.Time
			stat.LastAt = &t
		}
		out[id] = stat
	}
	return out, rows.Err()
}

func (h *Handler) readSiliconTrajectories(ctx context.Context, taskIDs []string) (map[string][]SiliconBoardTrajectoryItem, error) {
	out := map[string][]SiliconBoardTrajectoryItem{}
	if len(taskIDs) == 0 {
		return out, nil
	}
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT task_id::text, seq, type, COALESCE(tool, ''),
       left(COALESCE(NULLIF(content, ''), NULLIF(output, ''), input::text, ''), 240),
       created_at
FROM (
  SELECT tm.*, row_number() OVER (PARTITION BY tm.task_id ORDER BY tm.seq DESC) AS rn
  FROM task_message tm
  WHERE tm.task_id::text = ANY($1::text[])
) s
WHERE rn <= 10
ORDER BY task_id, seq`, taskIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var taskID string
		var item SiliconBoardTrajectoryItem
		var created time.Time
		if err := rows.Scan(&taskID, &item.Seq, &item.Type, &item.Tool, &item.Content, &created); err != nil {
			return nil, err
		}
		item.CreatedAt = created.UTC().Format(time.RFC3339)
		out[taskID] = append(out[taskID], item)
	}
	return out, rows.Err()
}

func (h *Handler) readSiliconHandoffEdges(ctx context.Context, since time.Time, workspaceIDs []pgtype.UUID) ([]SiliconBoardEdge, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT child.agent_id::text, parent.agent_id::text, COALESCE(child.handoff_note, '')
FROM agent_task_queue child
JOIN agent ca ON ca.id = child.agent_id
JOIN agent_task_queue parent ON parent.id = COALESCE(child.delegated_from_task_id, child.parent_task_id)
WHERE child.created_at >= $1 AND child.agent_id <> parent.agent_id
  AND ($2::uuid[] IS NULL OR ca.workspace_id = ANY($2))
ORDER BY child.created_at DESC
LIMIT 120`, since, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SiliconBoardEdge{}
	for rows.Next() {
		var from, to, note string
		if err := rows.Scan(&from, &to, &note); err != nil {
			return nil, err
		}
		out = append(out, SiliconBoardEdge{From: from, To: to, Kind: "handoff", Label: "任务交接"})
	}
	return out, rows.Err()
}

func (h *Handler) readSiliconSameIssueEdges(ctx context.Context, since time.Time, workspaceIDs []pgtype.UUID) ([]SiliconBoardEdge, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT DISTINCT a1.agent_id::text, a2.agent_id::text
FROM agent_task_queue a1
JOIN agent ag1 ON ag1.id = a1.agent_id
JOIN agent_task_queue a2 ON a2.issue_id = a1.issue_id AND a2.agent_id <> a1.agent_id
WHERE a1.issue_id IS NOT NULL AND a1.created_at >= $1 AND a2.created_at >= $1
  AND ($2::uuid[] IS NULL OR ag1.workspace_id = ANY($2))
LIMIT 160`, since, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SiliconBoardEdge{}
	for rows.Next() {
		var from, to string
		if err := rows.Scan(&from, &to); err != nil {
			return nil, err
		}
		out = append(out, SiliconBoardEdge{From: from, To: to, Kind: "issue", Label: "同任务协作"})
	}
	return out, rows.Err()
}

func siliconTaskCard(row siliconTaskRow, now time.Time, trajectory []SiliconBoardTrajectoryItem) *SiliconBoardTask {
	identifier := ""
	if row.IssueID != "" {
		if row.IssuePrefix != "" {
			identifier = fmt.Sprintf("%s-%d", row.IssuePrefix, row.IssueNumber)
		} else {
			identifier = row.IssueID
		}
	}
	start := row.CreatedAt
	if row.StartedAt != nil {
		start = *row.StartedAt
	}
	end := now
	if row.CompletedAt != nil {
		end = *row.CompletedAt
	}
	duration := int64(end.Sub(start).Minutes())
	if duration < 0 {
		duration = 0
	}
	card := &SiliconBoardTask{
		ID:              row.ID,
		Status:          row.Status,
		IssueID:         row.IssueID,
		IssueIdentifier: identifier,
		IssueTitle:      row.IssueTitle,
		IssueStatus:     row.IssueStatus,
		TriggerSummary:  row.TriggerSummary,
		HandoffNote:     row.HandoffNote,
		CreatedAt:       row.CreatedAt.UTC().Format(time.RFC3339),
		DurationMinutes: duration,
		Attempt:         row.Attempt,
		Error:           row.Error,
		Trajectory:      trajectory,
	}
	if row.StartedAt != nil {
		card.StartedAt = row.StartedAt.UTC().Format(time.RFC3339)
	}
	if row.CompletedAt != nil {
		card.CompletedAt = row.CompletedAt.UTC().Format(time.RFC3339)
	}
	return card
}

func siliconNormalizedStatus(raw string, hasActive bool) string {
	switch raw {
	case "working":
		return "working"
	case "idle":
		if hasActive {
			return "working"
		}
		return "idle"
	default:
		if hasActive {
			return "working"
		}
		return "offline"
	}
}

func siliconEdgeKey(edge SiliconBoardEdge) string {
	return edge.From + ">" + edge.To + ":" + edge.Kind
}

func parseSiliconDays(raw string) (int, bool) {
	switch strings.TrimSpace(raw) {
	case "", "1":
		return 1, true
	case "7":
		return 7, true
	case "30":
		return 30, true
	case "90":
		return 90, true
	default:
		return 0, false
	}
}

func (h *Handler) GetSiliconBoard(w http.ResponseWriter, r *http.Request) {
	access, err := h.boardAccess(r)
	if err != nil {
		slog.Warn("silicon board denied", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	if !access.allowed() {
		writeError(w, http.StatusForbidden, "workspace member required")
		return
	}
	ctx, cancel := context.WithTimeout(access.view.Context(r.Context()), 20*time.Second)
	defer cancel()

	tz := h.resolveViewingTZ(r)
	loc := loadViewingLocation(tz)
	now := dayWindowNow()
	days, ok := parseSiliconDays(r.URL.Query().Get("days"))
	if !ok {
		writeError(w, http.StatusBadRequest, "days must be 1, 7, 30 or 90")
		return
	}
	since := sinceFromDays(now, days-1, loc)
	allTime := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

	workspaces, err := h.Queries.ListCompanyWorkspaces(ctx)
	if err != nil {
		slog.Warn("silicon board workspaces unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	workspaceParam := strings.TrimSpace(r.URL.Query().Get("workspace"))
	if !access.canViewAllWorkspaces() {
		if workspaceParam != "" && !strings.EqualFold(workspaceParam, "all") && workspaceParam != access.WorkspaceID {
			writeError(w, http.StatusForbidden, "workspace is outside your scope")
			return
		}
		workspaces = filterWorkspacesForAccess(workspaces, access)
		if len(workspaces) == 0 {
			writeError(w, http.StatusForbidden, "workspace is not available")
			return
		}
		workspaceParam = access.WorkspaceID
	}
	workspaceOptions := make([]SiliconBoardWorkspaceOption, 0, len(workspaces))
	for _, ws := range workspaces {
		workspaceOptions = append(workspaceOptions, SiliconBoardWorkspaceOption{ID: uuidToString(ws.ID), Name: ws.Name})
	}
	sort.SliceStable(workspaceOptions, func(i, j int) bool { return workspaceOptions[i].Name < workspaceOptions[j].Name })
	filter, filterErr := h.buildAiDeliveryFilter(ctx, workspaceParam, workspaces)
	if filterErr != nil {
		if strings.HasPrefix(filterErr.Error(), "unknown workspace") {
			writeError(w, http.StatusBadRequest, "unknown workspace")
		} else {
			slog.Warn("silicon board workspace filter unavailable", append(logger.RequestAttrs(r), "error", filterErr)...)
			writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		}
		return
	}
	workspaceFilter := filter.Workspace
	workspaceName := filter.WorkspaceName
	workspaceIDs := filter.WorkspaceIDs
	issueIDs := filter.IssueIDs
	allWorkspaceIDs := make([]pgtype.UUID, len(workspaces))
	for i, ws := range workspaces {
		allWorkspaceIDs[i] = ws.ID
	}
	codeWorkspaceIDs := allWorkspaceIDs
	if workspaceIDs != nil {
		codeWorkspaceIDs = workspaceIDs
	}
	issues, err := h.readSiliconIssueCounts(ctx, since, now, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board issues unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	tasks, err := h.readSiliconTaskCounts(ctx, since, now, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board tasks unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	pool, err := h.readSiliconAgentPool(ctx, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board agent pool unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	totalAgents, workingAgents, idleAgents, offlineAgents, err := h.readAiDeliveryAgentStatusCounts(ctx, issueIDs)
	if err != nil {
		slog.Warn("silicon board agent counts unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	activeTasks, err := h.readSiliconActiveTasks(ctx, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board active tasks unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	recentTasks, err := h.readSiliconRecentTasks(ctx, since, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board recent tasks unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	runStats, err := h.readSiliconRunStats(ctx, since, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board run stats unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	handoffEdges, err := h.readSiliconHandoffEdges(ctx, since, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board handoff edges unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	sameIssueEdges, err := h.readSiliconSameIssueEdges(ctx, since, workspaceIDs)
	if err != nil {
		slog.Warn("silicon board issue edges unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	modelsToday, err := h.readAiDeliveryModels(ctx, since, now, workspaceIDs)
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
	var tokensToday int64
	for _, model := range modelsToday {
		tokensToday += model.InputTokens + model.OutputTokens + model.CacheReadTokens + model.CacheWriteTokens
	}
	aiIssues, err := h.readAiDeliveryIssueCounts(ctx, since, now, issueIDs)
	if err != nil {
		slog.Warn("silicon board kpi issues unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	aiTasks, err := h.readAiDeliveryTaskCounts(ctx, since, now, issueIDs)
	if err != nil {
		slog.Warn("silicon board kpi tasks unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	todayLines, todayCommits, totalLines, _, err := h.readAiDeliveryCodeStats(ctx, codeWorkspaceIDs, since, now)
	if err != nil {
		slog.Warn("silicon board kpi code unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	todayMerged, totalMerged, spark, err := h.readAiDeliveryMergedPRs(ctx, since, now, tz, workspaceIDs, days)
	if err != nil {
		slog.Warn("silicon board kpi merges unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board")
		return
	}
	periodLabel := "今日"
	sparkLabel := "近 7 日趋势"
	switch days {
	case 7:
		periodLabel, sparkLabel = "7天", "近 7 日趋势"
	case 30:
		periodLabel, sparkLabel = "30天", "近 30 日趋势"
	case 90:
		periodLabel, sparkLabel = "90天", "近 90 日趋势"
	}
	progress := 0
	if denom := aiIssues.Total - aiIssues.Cancelled; denom > 0 {
		progress = int(float64(aiIssues.Done) / float64(denom) * 100)
	}
	todayValue, todayUnit := formatLineCount(todayLines)
	totalValue, totalUnit := formatLineCount(totalLines)
	ring := progress
	kpis := []AiDeliveryKpi{
		{
			Key: "agents", Label: "智能体", Value: formatInt(totalAgents), Unit: "个", Icon: "agents", Tone: "blue",
			Side: []AiDeliveryKpiSide{{Label: "运行中", Value: strconv.FormatInt(workingAgents, 10), Tone: "green"}, {Label: "空闲", Value: strconv.FormatInt(idleAgents, 10)}},
		},
		{
			Key: "today-output", Label: fmt.Sprintf("%s代码", periodLabel), Value: todayValue, Unit: todayUnit, Icon: "code", Tone: "green",
			Side: []AiDeliveryKpiSide{{Label: "提交", Value: fmt.Sprintf("%d 次", todayCommits)}, {Label: "完成", Value: fmt.Sprintf("%d 个", aiIssues.DoneToday)}},
		},
		{
			Key: "total-output", Label: "累计代码", Value: totalValue, Unit: totalUnit, Icon: "layers", Tone: "amber",
			Side: []AiDeliveryKpiSide{{Label: "合并请求", Value: fmt.Sprintf("%d 个", totalMerged)}, {Label: "任务", Value: fmt.Sprintf("%d 个", aiIssues.Total)}},
		},
		{
			Key: "today-merge", Label: fmt.Sprintf("%s合入", periodLabel), Value: formatInt(todayMerged), Unit: "个", Icon: "merge", Tone: "teal",
			Side: []AiDeliveryKpiSide{{Label: sparkLabel, Tone: "spark"}}, Spark: spark,
		},
		{
			Key: "cost", Label: "成本费用", Value: "—", Unit: "元", Icon: "cost", Tone: "red",
			Side: []AiDeliveryKpiSide{{Label: periodLabel, Value: "—"}, {Label: "单次合入", Value: "—"}},
		},
		{
			Key: "progress", Label: "交付进度", Value: strconv.Itoa(progress), Unit: "%", Icon: "target", Tone: "purple", Ring: &ring,
			Side: []AiDeliveryKpiSide{{Label: "已交付", Value: fmt.Sprintf("%d / %d 项", aiIssues.Done, aiIssues.Total-aiIssues.Cancelled)}},
		},
	}
	_ = aiTasks

	agentByID := make(map[string]siliconAgentRow, len(pool))
	for _, agent := range pool {
		agentByID[agent.ID] = agent
	}
	activeByAgent := map[string]*siliconTaskRow{}
	for i := range activeTasks {
		row := activeTasks[i]
		if _, ok := activeByAgent[row.AgentID]; !ok {
			activeByAgent[row.AgentID] = &row
		}
	}
	recentByAgent := map[string]*siliconTaskRow{}
	for i := range recentTasks {
		row := recentTasks[i]
		if _, ok := recentByAgent[row.AgentID]; !ok {
			recentByAgent[row.AgentID] = &row
		}
	}

	squadPeers := map[string][]string{}
	for _, agent := range pool {
		if agent.SquadID != "" {
			squadPeers[agent.SquadID] = append(squadPeers[agent.SquadID], agent.ID)
		}
	}
	workingIDs := []string{}
	for _, agent := range pool {
		if agent.Status == "working" || activeByAgent[agent.ID] != nil {
			workingIDs = append(workingIDs, agent.ID)
		}
	}

	stageCounts := map[string]int{}
	stageWorking := map[string]int{}
	agents := make([]SiliconBoardAgentCard, 0, len(pool))
	for _, agent := range pool {
		taskRow := activeByAgent[agent.ID]
		if taskRow == nil {
			taskRow = recentByAgent[agent.ID]
		}
		stage := siliconAgentStage(agent, taskRow)
		hasActive := activeByAgent[agent.ID] != nil
		status := siliconNormalizedStatus(agent.Status, hasActive)
		var taskCard *SiliconBoardTask
		if taskRow != nil {
			brief := *taskRow
			brief.TriggerSummary = aiTruncateRunes(brief.TriggerSummary, 160)
			brief.HandoffNote = aiTruncateRunes(brief.HandoffNote, 100)
			taskCard = siliconTaskCard(brief, now, nil)
		}
		stat := runStats[agent.ID]
		role := strings.TrimSpace(agent.Description)
		if len([]rune(role)) > 64 {
			role = string([]rune(role)[:64]) + "…"
		}
		if role == "" {
			role = agent.SquadName
		}
		card := SiliconBoardAgentCard{
			ID:            agent.ID,
			Name:          agent.Name,
			AvatarURL:     agent.AvatarURL,
			Status:        status,
			RawStatus:     agent.Status,
			Stage:         stage,
			Role:          role,
			SquadID:       agent.SquadID,
			SquadName:     agent.SquadName,
			WorkspaceName: agent.WorkspaceName,
			WorkspaceSlug: agent.WorkspaceSlug,
			Model:         agent.Model,
			Task:          taskCard,
			RunsToday:     stat.Total,
			RunsSucceeded: stat.Succeeded,
			RunsFailed:    stat.Failed,
		}
		if stat.LastAt != nil {
			card.LastActiveAt = stat.LastAt.UTC().Format(time.RFC3339)
		}
		agents = append(agents, card)
		stageCounts[stage]++
		if status == "working" {
			stageWorking[stage]++
		}
	}
	stageIndex := map[string]int{}
	for i, stage := range siliconStages {
		stageIndex[stage.Key] = i
	}
	sort.SliceStable(agents, func(i, j int) bool {
		if agents[i].Status != agents[j].Status {
			return agents[i].Status == "working"
		}
		if agents[i].Stage != agents[j].Stage {
			return stageIndex[agents[i].Stage] < stageIndex[agents[j].Stage]
		}
		if agents[i].RunsToday != agents[j].RunsToday {
			return agents[i].RunsToday > agents[j].RunsToday
		}
		return agents[i].Name < agents[j].Name
	})

	stageList := make([]SiliconBoardStage, 0, len(siliconStages))
	for _, stage := range siliconStages {
		stageList = append(stageList, SiliconBoardStage{
			Key: stage.Key, Name: stage.Name, AgentCount: stageCounts[stage.Key], WorkingCount: stageWorking[stage.Key],
		})
	}

	edges := []SiliconBoardEdge{}
	seenEdges := map[string]bool{}
	addEdge := func(edge SiliconBoardEdge) {
		if len(edges) >= 240 || edge.From == edge.To {
			return
		}
		if _, ok := agentByID[edge.From]; !ok {
			return
		}
		if _, ok := agentByID[edge.To]; !ok {
			return
		}
		key := siliconEdgeKey(edge)
		if seenEdges[key] {
			return
		}
		seenEdges[key] = true
		edges = append(edges, edge)
	}
	for _, edge := range handoffEdges {
		addEdge(edge)
	}
	for _, edge := range sameIssueEdges {
		addEdge(edge)
	}
	for _, id := range workingIDs {
		agent := agentByID[id]
		if agent.SquadID == "" {
			continue
		}
		added := 0
		for _, peerID := range squadPeers[agent.SquadID] {
			if peerID == id {
				continue
			}
			addEdge(SiliconBoardEdge{From: id, To: peerID, Kind: "squad", Label: agent.SquadName})
			added++
			if added >= 2 {
				break
			}
		}
	}

	snapshot := SiliconBoardSnapshot{
		GeneratedAt:    now.In(loc).Format(time.RFC3339),
		Workspace:      workspaceFilter,
		WorkspaceName:  workspaceName,
		Days:           days,
		Workspaces:     workspaceOptions,
		WorkspaceTotal: int64(len(workspaces)),
		WorkingAgents:  workingAgents,
		TotalAgents:    totalAgents,
		IdleAgents:     idleAgents,
		OfflineAgents:  offlineAgents,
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
		KPIs:           kpis,
		TodayMerged:    todayMerged,
		Stages:         stageList,
		Agents:         agents,
		Edges:          edges,
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, snapshot)
}

func (h *Handler) readSiliconAgentByID(ctx context.Context, id, workspaceID string) (*siliconAgentRow, error) {
	var row siliconAgentRow
	var avatar string
	err := platformusage.Reader(h.DB).QueryRow(ctx, `
SELECT a.id::text, a.name, COALESCE(a.avatar_url, ''), a.status, a.description, COALESCE(a.model, ''),
       w.name, w.slug, COALESCE(s.id::text, ''), COALESCE(s.name, '')
FROM agent a
JOIN workspace w ON w.id = a.workspace_id
LEFT JOIN LATERAL (
  SELECT sq.id, sq.name
  FROM squad sq
  JOIN squad_member sm ON sm.squad_id = sq.id
  WHERE sm.member_type = 'agent' AND sm.member_id = a.id
  ORDER BY sq.name
  LIMIT 1
) s ON true
WHERE a.id::text = $1 AND a.kind = 'user' AND a.archived_at IS NULL
  AND ($2 = '' OR a.workspace_id::text = $2)`, id, workspaceID).Scan(
		&row.ID, &row.Name, &avatar, &row.Status, &row.Description, &row.Model,
		&row.WorkspaceName, &row.WorkspaceSlug, &row.SquadID, &row.SquadName,
	)
	if err != nil {
		return nil, err
	}
	row.AvatarURL = nullableAvatar(avatar)
	return &row, nil
}

func (h *Handler) GetSiliconBoardAgent(w http.ResponseWriter, r *http.Request) {
	access, err := h.boardAccess(r)
	if err != nil {
		slog.Warn("silicon board agent denied", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board agent")
		return
	}
	if !access.allowed() {
		writeError(w, http.StatusForbidden, "workspace member required")
		return
	}
	agentWorkspace := ""
	if !access.canViewAllWorkspaces() {
		agentWorkspace = access.WorkspaceID
		if agentWorkspace == "" {
			writeError(w, http.StatusForbidden, "workspace member required")
			return
		}
	}
	agentID := chi.URLParam(r, "agentId")
	if agentID == "" {
		writeError(w, http.StatusBadRequest, "agent id is required")
		return
	}
	ctx, cancel := context.WithTimeout(access.view.Context(r.Context()), 20*time.Second)
	defer cancel()
	loc := loadViewingLocation(h.resolveViewingTZ(r))
	now := dayWindowNow()
	days, ok := parseSiliconDays(r.URL.Query().Get("days"))
	if !ok {
		writeError(w, http.StatusBadRequest, "days must be 1, 7, 30 or 90")
		return
	}
	since := sinceFromDays(now, days-1, loc)

	agent, err := h.readSiliconAgentByID(ctx, agentID, agentWorkspace)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "agent not found")
			return
		}
		slog.Warn("silicon board agent unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board agent")
		return
	}
	latestRows, err := h.readSiliconLatestTasks(ctx, []string{agentID})
	if err != nil {
		slog.Warn("silicon board agent task unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board agent")
		return
	}
	taskRow, err := h.readSiliconActiveTaskForAgent(ctx, agentID)
	if err != nil {
		slog.Warn("silicon board agent active task unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board agent")
		return
	}
	if taskRow == nil && len(latestRows) > 0 {
		taskRow = &latestRows[0]
	}
	trajectories := map[string][]SiliconBoardTrajectoryItem{}
	if taskRow != nil {
		trajectories, err = h.readSiliconTrajectories(ctx, []string{taskRow.ID})
		if err != nil {
			slog.Warn("silicon board agent trajectory unavailable", append(logger.RequestAttrs(r), "error", err)...)
			writeError(w, http.StatusInternalServerError, "failed to load silicon board agent")
			return
		}
	}
	var scopeWorkspaceIDs []pgtype.UUID
	if !access.canViewAllWorkspaces() {
		if wsID, err := parseUUIDLoose(access.WorkspaceID); err == nil {
			scopeWorkspaceIDs = []pgtype.UUID{wsID}
		}
	}
	runStats, err := h.readSiliconRunStats(ctx, since, scopeWorkspaceIDs)
	if err != nil {
		slog.Warn("silicon board agent run stats unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load silicon board agent")
		return
	}
	stage := siliconAgentStage(*agent, taskRow)
	hasActive := taskRow != nil && (taskRow.Status == "running" || taskRow.Status == "queued")
	status := siliconNormalizedStatus(agent.Status, hasActive)
	var taskCard *SiliconBoardTask
	if taskRow != nil {
		taskCard = siliconTaskCard(*taskRow, now, trajectories[taskRow.ID])
	}
	stat := runStats[agent.ID]
	role := strings.TrimSpace(agent.Description)
	if role == "" {
		role = agent.SquadName
	}
	card := SiliconBoardAgentCard{
		ID:            agent.ID,
		Name:          agent.Name,
		AvatarURL:     agent.AvatarURL,
		Status:        status,
		RawStatus:     agent.Status,
		Stage:         stage,
		Role:          role,
		SquadID:       agent.SquadID,
		SquadName:     agent.SquadName,
		WorkspaceName: agent.WorkspaceName,
		WorkspaceSlug: agent.WorkspaceSlug,
		Model:         agent.Model,
		Task:          taskCard,
		RunsToday:     stat.Total,
		RunsSucceeded: stat.Succeeded,
		RunsFailed:    stat.Failed,
	}
	if stat.LastAt != nil {
		card.LastActiveAt = stat.LastAt.UTC().Format(time.RFC3339)
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, card)
}
