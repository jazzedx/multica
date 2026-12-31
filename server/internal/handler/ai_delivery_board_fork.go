package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/platformusage"
	"github.com/multica-ai/multica/server/internal/logger"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// AI delivery board (VTX-529): the cross-workspace pipeline snapshot behind
// the platform group's AI 协同交付看板. Every figure is read live from the
// same tables the platform management board uses; nothing here is mock data.
// Every workspace member may open it; a platform administrator sees every
// workspace, while everyone else is confined to the workspace of the request
// (VTX-586). The route refuses machine credentials.

type AiDeliveryAgent struct {
	ID        string  `json:"id,omitempty"`
	Name      string  `json:"name"`
	AvatarURL *string `json:"avatarUrl"`
	Status    string  `json:"status"`
}

type AiDeliveryStageAgent struct {
	AiDeliveryAgent
	Desc string `json:"desc"`
	Done bool   `json:"done,omitempty"`
}

type AiDeliveryKpiSide struct {
	Label string `json:"label"`
	Value string `json:"value,omitempty"`
	Tone  string `json:"tone,omitempty"`
}

type AiDeliveryKpi struct {
	Key   string              `json:"key"`
	Label string              `json:"label"`
	Hint  string              `json:"hint,omitempty"`
	Value string              `json:"value"`
	Unit  string              `json:"unit,omitempty"`
	Icon  string              `json:"icon"`
	Tone  string              `json:"tone"`
	Side  []AiDeliveryKpiSide `json:"side"`
	Ring  *int                `json:"ring,omitempty"`
	Spark []int64             `json:"spark,omitempty"`
}

type AiDeliveryStageNavStage struct {
	Key  string `json:"key"`
	Name string `json:"name"`
	Meta string `json:"meta"`
	Tone string `json:"tone"`
}

type AiDeliveryStageNavLink struct {
	From  int    `json:"from"`
	To    int    `json:"to"`
	Label string `json:"label"`
	Tone  string `json:"tone"`
}

type AiDeliveryStageNav struct {
	Title  string                    `json:"title"`
	Online string                    `json:"online"`
	Stages []AiDeliveryStageNavStage `json:"stages"`
	Links  []AiDeliveryStageNavLink  `json:"links"`
}

type AiDeliveryFlowLabel struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

type AiDeliveryStageInput struct {
	Name  string `json:"name"`
	Count string `json:"count"`
	Tone  string `json:"tone"`
}

type AiDeliveryStageOutput struct {
	Title   string   `json:"title"`
	Meta    string   `json:"meta"`
	Checks  []string `json:"checks"`
	Confirm string   `json:"confirm,omitempty"`
}

type AiDeliveryStage struct {
	Key         string                 `json:"key"`
	Title       string                 `json:"title"`
	Subtitle    string                 `json:"subtitle"`
	Tone        string                 `json:"tone"`
	AgentCount  string                 `json:"agentCount"`
	Status      string                 `json:"status"`
	InputsTitle string                 `json:"inputsTitle"`
	Inputs      []AiDeliveryStageInput `json:"inputs"`
	Agents      []AiDeliveryStageAgent `json:"agents"`
	Output      AiDeliveryStageOutput  `json:"output"`
}

type AiDeliveryHubStat struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type AiDeliveryQueueItem struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type AiDeliveryHub struct {
	Title      string                `json:"title"`
	Subtitle   string                `json:"subtitle"`
	AvatarURL  *string               `json:"avatarUrl"`
	Status     string                `json:"status"`
	AutoPull   string                `json:"autoPull"`
	Stats      []AiDeliveryHubStat   `json:"stats"`
	Meta       string                `json:"meta"`
	QueueTitle string                `json:"queueTitle"`
	Queue      []AiDeliveryQueueItem `json:"queue"`
}

type AiDeliveryWorkStep struct {
	Name   string `json:"name"`
	Done   bool   `json:"done"`
	Active bool   `json:"active,omitempty"`
}

type AiDeliveryWorkItem struct {
	Label     string               `json:"label"`
	ID        string               `json:"id"`
	Name      string               `json:"name"`
	Meta      string               `json:"meta"`
	AvatarURL *string              `json:"avatarUrl"`
	Status    string               `json:"status"`
	Progress  int                  `json:"progress"`
	Steps     []AiDeliveryWorkStep `json:"steps"`
	Log       string               `json:"log"`
}

type AiDeliveryWorkGroup struct {
	Key        string               `json:"key"`
	Title      string               `json:"title"`
	Subtitle   string               `json:"subtitle"`
	Tone       string               `json:"tone"`
	Status     string               `json:"status"`
	AgentCount string               `json:"agentCount"`
	Items      []AiDeliveryWorkItem `json:"items"`
}

type AiDeliveryGateCheck struct {
	Name string `json:"name"`
	Desc string `json:"desc"`
}

type AiDeliveryGateRecent struct {
	SHA   string `json:"sha"`
	State string `json:"state"`
	Time  string `json:"time"`
}

type AiDeliveryGate struct {
	Title    string                 `json:"title"`
	Subtitle string                 `json:"subtitle"`
	Checks   []AiDeliveryGateCheck  `json:"checks"`
	Footer   string                 `json:"footer"`
	Recent   []AiDeliveryGateRecent `json:"recent"`
}

type AiDeliveryTestAgent struct {
	AiDeliveryAgent
	Queue string `json:"queue"`
	Desc  string `json:"desc"`
}

type AiDeliveryCoverage struct {
	Value float64 `json:"value"`
	Label string  `json:"label"`
}

type AiDeliveryTestStage struct {
	Key           string                `json:"key"`
	Title         string                `json:"title"`
	Subtitle      string                `json:"subtitle"`
	Tone          string                `json:"tone"`
	AgentCount    string                `json:"agentCount"`
	Status        string                `json:"status"`
	Agents        []AiDeliveryTestAgent `json:"agents"`
	Coverage      []AiDeliveryCoverage  `json:"coverage"`
	CoverageTitle string                `json:"coverageTitle,omitempty"`
}

type AiDeliveryDeliveryCount struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type AiDeliveryRecentMerge struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Time  string `json:"time"`
}

type AiDeliveryDeliveryStage struct {
	Key           string                    `json:"key"`
	Title         string                    `json:"title"`
	Subtitle      string                    `json:"subtitle"`
	Tone          string                    `json:"tone"`
	Status        string                    `json:"status"`
	Counts        []AiDeliveryDeliveryCount `json:"counts"`
	SummaryTitle  string                    `json:"summaryTitle"`
	SummaryChecks []string                  `json:"summaryChecks"`
	RecentMerges  []AiDeliveryRecentMerge   `json:"recentMerges"`
	Progress      int                       `json:"progress"`
	ProgressLabel string                    `json:"progressLabel"`
	AgentCount    string                    `json:"agentCount"`
}

type AiDeliveryClosureSide struct {
	Badge string `json:"badge"`
	Text  string `json:"text"`
}

type AiDeliveryClosureRule struct {
	No  AiDeliveryClosureSide `json:"no"`
	Yes AiDeliveryClosureSide `json:"yes"`
}

type AiDeliveryPipeline struct {
	LoopShell struct {
		Title    string `json:"title"`
		Subtitle string `json:"subtitle"`
	} `json:"loopShell"`
	Requirement AiDeliveryStage         `json:"requirement"`
	Design      AiDeliveryStage         `json:"design"`
	Hub         AiDeliveryHub           `json:"hub"`
	Dev         AiDeliveryWorkGroup     `json:"dev"`
	Fix         AiDeliveryWorkGroup     `json:"fix"`
	CI          AiDeliveryGate          `json:"ci"`
	Test        AiDeliveryTestStage     `json:"test"`
	Delivery    AiDeliveryDeliveryStage `json:"delivery"`
	ClosureRule AiDeliveryClosureRule   `json:"closureRule"`
}

type AiDeliveryEvent struct {
	Time  string `json:"time"`
	Actor string `json:"actor"`
	Text  string `json:"text"`
	Tag   string `json:"tag"`
	Tone  string `json:"tone"`
}

type AiDeliveryWorkspaceOption struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type AiDeliverySnapshot struct {
	GeneratedAt    string                      `json:"generatedAt"`
	Workspace      string                      `json:"workspace"`
	Period         string                      `json:"period"`
	Workspaces     []AiDeliveryWorkspaceOption `json:"workspaces"`
	Summary        string                      `json:"summary"`
	WorkspaceTotal int64                       `json:"workspaceTotal"`
	KPIs           []AiDeliveryKpi             `json:"kpis"`
	StageNav       AiDeliveryStageNav          `json:"stageNav"`
	FlowLabels     []AiDeliveryFlowLabel       `json:"flowLabels"`
	Pipeline       AiDeliveryPipeline          `json:"pipeline"`
	Events         []AiDeliveryEvent           `json:"events"`
	ModelsToday    []CompanyModelUsage         `json:"modelsToday"`
	ModelsTotal    []CompanyModelUsage         `json:"modelsTotal"`
	TodayMerged    int64                       `json:"todayMerged"`
}

type aiDeliveryAgentStat struct {
	ID        string
	Name      string
	AvatarURL *string
	Status    string
	Runs      int64
	RunsToday int64
}

type aiDeliveryIssueCounts struct {
	Total        int64
	BacklogTodo  int64
	ReqAnalysis  int64
	Design       int64
	Dev          int64
	Blocked      int64
	Test         int64
	Done         int64
	Cancelled    int64
	CreatedToday int64
	DoneToday    int64
}

type aiDeliveryTaskCounts struct {
	CompletedToday int64
	FailedToday    int64
	CancelledToday int64
	Running        int64
	Queued         int64
	Deferred       int64
}

type aiDeliveryActiveTask struct {
	TaskID      string
	Status      string
	Attempt     int
	MaxAttempts int
	AgentID     string
	AgentName   string
	AvatarURL   *string
	AgentStatus string
	IssueNumber int
	IssueTitle  string
	Workspace   string
	Error       string
	CompletedAt *time.Time
}

func nullableAvatar(v string) *string {
	s := strings.TrimSpace(v)
	if s == "" {
		return nil
	}
	return &s
}

func agentBoardStatus(status string) string {
	if status == "working" {
		return "online"
	}
	return "idle"
}

func aiTruncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}

func formatInt(n int64) string {
	s := strconv.FormatInt(n, 10)
	if len(s) <= 3 {
		return s
	}
	var b strings.Builder
	pre := len(s) % 3
	if pre > 0 {
		b.WriteString(s[:pre])
		if len(s) > pre {
			b.WriteByte(',')
		}
	}
	for i := pre; i < len(s); i += 3 {
		b.WriteString(s[i : i+3])
		if i+3 < len(s) {
			b.WriteByte(',')
		}
	}
	return b.String()
}

func formatLineCount(n int64) (string, string) {
	if n >= 10_000_000 {
		return fmt.Sprintf("%.2f", float64(n)/100_000_000), "亿行"
	}
	if n >= 10000 {
		return fmt.Sprintf("%.2f", float64(n)/10000), "万行"
	}
	return formatInt(n), "行"
}

func statusLabel(key string) string {
	switch key {
	case "backlog", "todo":
		return "待办"
	case "in_progress":
		return "进行中"
	case "in_review":
		return "审核中"
	case "done":
		return "已完成"
	case "blocked":
		return "阻塞"
	case "cancelled":
		return "已取消"
	case "started_2":
		return "需求分析"
	case "started_3", "design":
		return "方案设计"
	case "started_4":
		return "开发管理"
	case "started_5":
		return "测试验收"
	case "started_6":
		return "代码审计"
	case "started_7":
		return "代码合并"
	case "develop":
		return "开发中"
	case "verify":
		return "验证中"
	case "deliver":
		return "交付中"
	default:
		return key
	}
}

func agentMatches(name string, keywords []string) bool {
	lower := strings.ToLower(name)
	for _, kw := range keywords {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

func classifyAgent(name string) string {
	switch {
	case agentMatches(name, []string{"总调度", "交付队长", "合并", "merger", "leader", "负责人", "文档", "docs"}):
		return "deliver"
	case agentMatches(name, []string{"测试", "验收", "验证", "test", "走查", "质量"}):
		return "test"
	case agentMatches(name, []string{"修复", "排查", "bug", "故障", "运维", "巡检", "审查", "审计", "reviewer"}):
		return "fix"
	case agentMatches(name, []string{"方案", "架构", "设计", "ux", "ui", "cad", "三维", "图形", "机械", "电子"}):
		return "design"
	case agentMatches(name, []string{"需求", "产品", "规划", "分析", "竞品"}):
		return "req"
	case agentMatches(name, []string{"开发", "前端", "后端", "全栈", "dev", "developer", "编码", "研发", "数据库", "脚本", "性能", "重构", "codex", "trae", "搭建", "s04", "s05"}):
		return "dev"
	default:
		return "other"
	}
}

type aiDeliveryAgentRoleCounts struct {
	Req     int64
	Design  int64
	Dev     int64
	Fix     int64
	Test    int64
	Deliver int64
}

// readAiDeliveryAgentRoleCounts counts every agent in the same scope as the
// KPI total. Name keywords assign most agents; unclassified agents fall back to
// their most frequent recent task stage, then to development.
func (h *Handler) readAiDeliveryAgentRoleCounts(ctx context.Context, issueIDs []pgtype.UUID) (aiDeliveryAgentRoleCounts, error) {
	var counts aiDeliveryAgentRoleCounts
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT a.id, a.name
FROM agent a
WHERE a.kind = 'user' AND a.archived_at IS NULL
  AND ($1::uuid[] IS NULL OR EXISTS (
    SELECT 1 FROM agent_task_queue t WHERE t.agent_id = a.id AND t.issue_id = ANY($1)
  ))`, issueIDs)
	if err != nil {
		return counts, err
	}
	type agentRow struct {
		id   string
		name string
	}
	agents := make([]agentRow, 0)
	otherIDs := make([]pgtype.UUID, 0)
	for rows.Next() {
		var id pgtype.UUID
		var name string
		if err := rows.Scan(&id, &name); err != nil {
			rows.Close()
			return counts, err
		}
		agents = append(agents, agentRow{id: uuidToString(id), name: name})
		if classifyAgent(name) == "other" {
			otherIDs = append(otherIDs, id)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return counts, err
	}
	activity := map[string]string{}
	if len(otherIDs) > 0 {
		actRows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT t.agent_id::text,
       count(*) FILTER (WHERE i.status IN ('backlog', 'todo', 'started_2'))::bigint AS req,
       count(*) FILTER (WHERE i.status IN ('started_3', 'design'))::bigint AS design,
       count(*) FILTER (WHERE i.status IN ('in_progress', 'started_4', 'started_7'))::bigint AS dev,
       count(*) FILTER (WHERE i.status = 'blocked' OR t.status = 'failed')::bigint AS fix,
       count(*) FILTER (WHERE i.status IN ('in_review', 'started_5', 'verify'))::bigint AS test,
       count(*) FILTER (WHERE i.status = 'done')::bigint AS deliver
FROM agent_task_queue t
JOIN issue i ON i.id = t.issue_id
WHERE t.agent_id = ANY($1)
  AND ($2::uuid[] IS NULL OR t.issue_id = ANY($2))
GROUP BY 1`, otherIDs, issueIDs)
		if err != nil {
			return counts, err
		}
		for actRows.Next() {
			var id string
			var req, design, dev, fix, test, deliver int64
			if err := actRows.Scan(&id, &req, &design, &dev, &fix, &test, &deliver); err != nil {
				actRows.Close()
				return counts, err
			}
			bestStage := ""
			bestCount := int64(0)
			for stage, n := range map[string]int64{
				"req": req, "design": design, "dev": dev, "fix": fix, "test": test, "deliver": deliver,
			} {
				if n > bestCount {
					bestStage = stage
					bestCount = n
				}
			}
			if bestStage != "" {
				activity[id] = bestStage
			}
		}
		actRows.Close()
		if err := actRows.Err(); err != nil {
			return counts, err
		}
	}
	for _, a := range agents {
		role := classifyAgent(a.name)
		if role == "other" {
			if stage, ok := activity[a.id]; ok {
				role = stage
			} else {
				role = "dev"
			}
		}
		switch role {
		case "req":
			counts.Req++
		case "design":
			counts.Design++
		case "dev":
			counts.Dev++
		case "fix":
			counts.Fix++
		case "test":
			counts.Test++
		case "deliver":
			counts.Deliver++
		}
	}
	return counts, nil
}

func (h *Handler) readAiDeliveryAgents(ctx context.Context, since, today, until time.Time, issueIDs []pgtype.UUID) ([]aiDeliveryAgentStat, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT a.id::text, a.name, COALESCE(a.avatar_url, ''), a.status,
       count(*)::bigint AS runs,
       count(*) FILTER (WHERE t.completed_at >= $2 AND t.completed_at < $3)::bigint AS runs_today
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id AND a.kind = 'user' AND a.archived_at IS NULL
WHERE t.created_at >= $1 AND t.created_at < $3
  AND ($4::uuid[] IS NULL OR t.issue_id = ANY($4))
GROUP BY 1, 2, 3, 4
ORDER BY runs DESC
LIMIT 240`, since, today, until, issueIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []aiDeliveryAgentStat
	for rows.Next() {
		var item aiDeliveryAgentStat
		var avatar string
		if err := rows.Scan(&item.ID, &item.Name, &avatar, &item.Status, &item.Runs, &item.RunsToday); err != nil {
			return nil, err
		}
		item.AvatarURL = nullableAvatar(avatar)
		item.Status = agentBoardStatus(item.Status)
		out = append(out, item)
	}
	return out, rows.Err()
}

func (h *Handler) readAiDeliveryAgentStatusCounts(ctx context.Context, issueIDs []pgtype.UUID) (total, working, idle, offline int64, err error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT a.status, count(*)::bigint
FROM agent a
WHERE a.kind = 'user' AND a.archived_at IS NULL
  AND ($1::uuid[] IS NULL OR EXISTS (
    SELECT 1 FROM agent_task_queue t WHERE t.agent_id = a.id AND t.issue_id = ANY($1)
  ))
GROUP BY 1`, issueIDs)
	if err != nil {
		return 0, 0, 0, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var status string
		var count int64
		if err := rows.Scan(&status, &count); err != nil {
			return 0, 0, 0, 0, err
		}
		total += count
		switch status {
		case "working":
			working += count
		case "idle":
			idle += count
		case "offline":
			offline += count
		}
	}
	return total, working, idle, offline, rows.Err()
}

func (h *Handler) readAiDeliveryIssueCounts(ctx context.Context, today, until time.Time, issueIDs []pgtype.UUID) (aiDeliveryIssueCounts, error) {
	var c aiDeliveryIssueCounts
	err := platformusage.Reader(h.DB).QueryRow(ctx, `
SELECT count(*)::bigint,
       count(*) FILTER (WHERE status IN ('backlog', 'todo'))::bigint,
       count(*) FILTER (WHERE status = 'started_2')::bigint,
       count(*) FILTER (WHERE status IN ('started_3', 'design'))::bigint,
       count(*) FILTER (WHERE status IN ('in_progress', 'started_4'))::bigint,
       count(*) FILTER (WHERE status = 'blocked')::bigint,
       count(*) FILTER (WHERE status IN ('in_review', 'started_5', 'verify'))::bigint,
       count(*) FILTER (WHERE status = 'done')::bigint,
       count(*) FILTER (WHERE status = 'cancelled')::bigint,
       count(*) FILTER (WHERE created_at >= $1 AND created_at < $2)::bigint,
       count(*) FILTER (WHERE status = 'done' AND status_changed_at >= $1 AND status_changed_at < $2)::bigint
FROM issue
WHERE ($3::uuid[] IS NULL OR id = ANY($3))`, today, until, issueIDs).Scan(
		&c.Total, &c.BacklogTodo, &c.ReqAnalysis, &c.Design, &c.Dev, &c.Blocked,
		&c.Test, &c.Done, &c.Cancelled, &c.CreatedToday, &c.DoneToday,
	)
	return c, err
}

func (h *Handler) readAiDeliveryTaskCounts(ctx context.Context, today, until time.Time, issueIDs []pgtype.UUID) (aiDeliveryTaskCounts, error) {
	var c aiDeliveryTaskCounts
	err := platformusage.Reader(h.DB).QueryRow(ctx, `
SELECT count(*) FILTER (WHERE status = 'completed' AND completed_at >= $1 AND completed_at < $2)::bigint,
       count(*) FILTER (WHERE status = 'failed' AND completed_at >= $1 AND completed_at < $2)::bigint,
       count(*) FILTER (WHERE status = 'cancelled' AND completed_at >= $1 AND completed_at < $2)::bigint,
       count(*) FILTER (WHERE status = 'running')::bigint,
       count(*) FILTER (WHERE status = 'queued')::bigint,
       count(*) FILTER (WHERE status = 'deferred')::bigint
FROM agent_task_queue
WHERE ($3::uuid[] IS NULL OR issue_id = ANY($3))`, today, until, issueIDs).Scan(
		&c.CompletedToday, &c.FailedToday, &c.CancelledToday, &c.Running, &c.Queued, &c.Deferred,
	)
	return c, err
}

func (h *Handler) readAiDeliveryCodeStats(ctx context.Context, workspaceIDs []pgtype.UUID, today, until time.Time) (todayLines, todayCommits, totalLines, totalCommits int64, err error) {
	rows, err := h.DB.Query(ctx, companyCodeRowsSQL+`
SELECT COALESCE(SUM(additions + deletions) FILTER (WHERE committed_at >= $2 AND committed_at < $3), 0)::bigint,
       count(*) FILTER (WHERE committed_at >= $2 AND committed_at < $3)::bigint,
       COALESCE(SUM(additions + deletions), 0)::bigint,
       count(*)::bigint
FROM commits`, workspaceIDs, today, until)
	if err != nil {
		return 0, 0, 0, 0, err
	}
	defer rows.Close()
	if rows.Next() {
		if err := rows.Scan(&todayLines, &todayCommits, &totalLines, &totalCommits); err != nil {
			return 0, 0, 0, 0, err
		}
	}
	return todayLines, todayCommits, totalLines, totalCommits, rows.Err()
}

func (h *Handler) readAiDeliveryMergedPRs(ctx context.Context, since, until time.Time, tz string, workspaceIDs []pgtype.UUID, periodDays int) (todayMerged, totalMerged int64, spark []int64, err error) {
	if err := h.DB.QueryRow(ctx, `
SELECT count(*) FILTER (WHERE state = 'merged' AND pr_updated_at >= $1 AND pr_updated_at < $2)::bigint,
       count(*) FILTER (WHERE state = 'merged')::bigint
FROM vcs_pull_request
WHERE ($3::uuid[] IS NULL OR workspace_id = ANY($3))`, since, until, workspaceIDs).Scan(&todayMerged, &totalMerged); err != nil {
		return 0, 0, nil, err
	}
	loc := loadViewingLocation(tz)
	sparkDays := periodDays
	if sparkDays < 7 {
		sparkDays = 7
	}
	sparkStart := sinceFromDays(until, sparkDays-1, loc)
	rows, err := h.DB.Query(ctx, `
SELECT to_char(pr_updated_at AT TIME ZONE $1::text, 'YYYY-MM-DD')::text AS day, count(*)::bigint
FROM vcs_pull_request
WHERE state = 'merged' AND pr_updated_at >= $2 AND pr_updated_at < $3
  AND ($4::uuid[] IS NULL OR workspace_id = ANY($4))
GROUP BY 1`, tz, sparkStart, until, workspaceIDs)
	if err != nil {
		return todayMerged, totalMerged, nil, err
	}
	defer rows.Close()
	byDay := map[string]int64{}
	for rows.Next() {
		var day string
		var count int64
		if err := rows.Scan(&day, &count); err != nil {
			return todayMerged, totalMerged, nil, err
		}
		byDay[day] = count
	}
	if err := rows.Err(); err != nil {
		return todayMerged, totalMerged, nil, err
	}
	spark = make([]int64, 7)
	for i := 0; i < sparkDays; i++ {
		day := sparkStart.In(loc).AddDate(0, 0, i).Format("2006-01-02")
		bucket := i * 7 / sparkDays
		if bucket > 6 {
			bucket = 6
		}
		spark[bucket] += byDay[day]
	}
	return todayMerged, totalMerged, spark, nil
}

func (h *Handler) readAiDeliveryCI(ctx context.Context, today, until time.Time, workspaceIDs []pgtype.UUID) (passed, failed int64, err error) {
	err = h.DB.QueryRow(ctx, `
SELECT count(*) FILTER (WHERE s.state = 'passed' AND s.updated_at >= $1 AND s.updated_at < $2)::bigint,
       count(*) FILTER (WHERE s.state = 'failed' AND s.updated_at >= $1 AND s.updated_at < $2)::bigint
FROM vcs_commit_status s
JOIN vcs_connection c ON c.id = s.connection_id
WHERE ($3::uuid[] IS NULL OR c.workspace_id = ANY($3))`, today, until, workspaceIDs).Scan(&passed, &failed)
	return passed, failed, err
}

func (h *Handler) readAiDeliveryRecentCI(ctx context.Context, loc *time.Location, now time.Time, limit int, workspaceIDs []pgtype.UUID, since time.Time) ([]AiDeliveryGateRecent, error) {
	rows, err := h.DB.Query(ctx, `
SELECT s.sha, s.state, s.updated_at
FROM vcs_commit_status s
JOIN vcs_connection c ON c.id = s.connection_id
WHERE ($2::uuid[] IS NULL OR c.workspace_id = ANY($2))
  AND s.updated_at >= $3 AND s.updated_at < $4
ORDER BY s.updated_at DESC
LIMIT $1`, limit, workspaceIDs, since, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	today := now.In(loc).Format("2006-01-02")
	out := []AiDeliveryGateRecent{}
	for rows.Next() {
		var sha, state string
		var updated time.Time
		if err := rows.Scan(&sha, &state, &updated); err != nil {
			return nil, err
		}
		if len(sha) > 7 {
			sha = sha[:7]
		}
		stamp := updated.In(loc).Format("15:04")
		if updated.In(loc).Format("2006-01-02") != today {
			stamp = updated.In(loc).Format("01-02")
		}
		out = append(out, AiDeliveryGateRecent{SHA: sha, State: state, Time: stamp})
	}
	return out, rows.Err()
}

func (h *Handler) readAiDeliveryActiveTasks(ctx context.Context, limit int, issueIDs []pgtype.UUID) ([]aiDeliveryActiveTask, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT t.id::text, t.status, t.attempt, t.max_attempts,
       a.id::text, a.name, COALESCE(a.avatar_url, ''), a.status,
       COALESCE(i.number, 0), COALESCE(i.title, ''), w.name, COALESCE(t.error, '')
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id
JOIN workspace w ON w.id = a.workspace_id
LEFT JOIN issue i ON i.id = t.issue_id
WHERE t.status IN ('running', 'queued', 'deferred')
  AND ($2::uuid[] IS NULL OR t.issue_id = ANY($2))
ORDER BY CASE t.status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,
         (i.id IS NULL), t.created_at DESC
LIMIT $1`, limit, issueIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []aiDeliveryActiveTask
	for rows.Next() {
		var item aiDeliveryActiveTask
		var avatar string
		if err := rows.Scan(&item.TaskID, &item.Status, &item.Attempt, &item.MaxAttempts,
			&item.AgentID, &item.AgentName, &avatar, &item.AgentStatus,
			&item.IssueNumber, &item.IssueTitle, &item.Workspace, &item.Error); err != nil {
			return nil, err
		}
		item.AvatarURL = nullableAvatar(avatar)
		item.AgentStatus = agentBoardStatus(item.AgentStatus)
		out = append(out, item)
	}
	return out, rows.Err()
}

func (h *Handler) readAiDeliveryFailedTasks(ctx context.Context, today, until time.Time, limit int, issueIDs []pgtype.UUID) ([]aiDeliveryActiveTask, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT t.id::text, t.status, t.attempt, t.max_attempts,
       a.id::text, a.name, COALESCE(a.avatar_url, ''), a.status,
       COALESCE(i.number, 0), COALESCE(i.title, ''), w.name, COALESCE(t.error, ''), t.completed_at
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id
JOIN workspace w ON w.id = a.workspace_id
LEFT JOIN issue i ON i.id = t.issue_id
WHERE t.status = 'failed' AND t.completed_at >= $1 AND t.completed_at < $2
  AND ($4::uuid[] IS NULL OR t.issue_id = ANY($4))
ORDER BY (i.id IS NULL), t.completed_at DESC
LIMIT $3`, today, until, limit, issueIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []aiDeliveryActiveTask
	for rows.Next() {
		var item aiDeliveryActiveTask
		var avatar string
		var completed pgtype.Timestamptz
		if err := rows.Scan(&item.TaskID, &item.Status, &item.Attempt, &item.MaxAttempts,
			&item.AgentID, &item.AgentName, &avatar, &item.AgentStatus,
			&item.IssueNumber, &item.IssueTitle, &item.Workspace, &item.Error, &completed); err != nil {
			return nil, err
		}
		item.AvatarURL = nullableAvatar(avatar)
		item.AgentStatus = agentBoardStatus(item.AgentStatus)
		if completed.Valid {
			t := completed.Time
			item.CompletedAt = &t
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (h *Handler) readAiDeliveryActiveCountsByAgent(ctx context.Context, issueIDs []pgtype.UUID) (map[string]int64, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT agent_id::text, count(*)::bigint
FROM agent_task_queue
WHERE status IN ('running', 'queued', 'deferred')
  AND ($1::uuid[] IS NULL OR issue_id = ANY($1))
GROUP BY 1`, issueIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var id string
		var count int64
		if err := rows.Scan(&id, &count); err != nil {
			return nil, err
		}
		out[id] = count
	}
	return out, rows.Err()
}

func (h *Handler) readAiDeliveryQueueIssues(ctx context.Context, limit int, issueIDs []pgtype.UUID) ([]AiDeliveryQueueItem, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT number, title
FROM issue
WHERE status NOT IN ('done', 'cancelled')
  AND ($2::uuid[] IS NULL OR id = ANY($2))
ORDER BY updated_at DESC
LIMIT $1`, limit, issueIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AiDeliveryQueueItem
	for rows.Next() {
		var number int
		var title string
		if err := rows.Scan(&number, &title); err != nil {
			return nil, err
		}
		out = append(out, AiDeliveryQueueItem{ID: fmt.Sprintf("#%d", number), Name: aiTruncateRunes(title, 26)})
	}
	return out, rows.Err()
}

func (h *Handler) readAiDeliveryModels(ctx context.Context, since, until time.Time, workspaceIDs []pgtype.UUID) ([]CompanyModelUsage, error) {
	rows, err := platformusage.ModelTotalsReader(h.DB).Query(ctx, `
SELECT LOWER(provider)::text AS provider,
       model,
       COALESCE(SUM(input_tokens), 0)::bigint,
       COALESCE(SUM(output_tokens), 0)::bigint,
       COALESCE(SUM(cache_read_tokens), 0)::bigint,
       COALESCE(SUM(cache_write_tokens), 0)::bigint,
       COALESCE(SUM(cost_usd_ticks), 0)::bigint,
       COALESCE(SUM(COALESCE(uncosted_input_tokens, input_tokens)), 0)::bigint,
       COALESCE(SUM(COALESCE(uncosted_output_tokens, output_tokens)), 0)::bigint,
       COALESCE(SUM(COALESCE(uncosted_cache_read_tokens, cache_read_tokens)), 0)::bigint,
       COALESCE(SUM(COALESCE(uncosted_cache_write_tokens, cache_write_tokens)), 0)::bigint
FROM task_usage_hourly
WHERE bucket_hour >= $1 AND bucket_hour < $2
  AND ($3::uuid[] IS NULL OR workspace_id = ANY($3))
GROUP BY 1, 2
ORDER BY SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) DESC, 1, 2`, since, until, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CompanyModelUsage{}
	for rows.Next() {
		var m CompanyModelUsage
		if err := rows.Scan(&m.Provider, &m.Model, &m.InputTokens, &m.OutputTokens,
			&m.CacheReadTokens, &m.CacheWriteTokens, &m.CostUsdTicks,
			&m.UncostedInputTokens, &m.UncostedOutputTokens,
			&m.UncostedCacheReadTokens, &m.UncostedCacheWriteTokens); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (h *Handler) readAiDeliveryRecentMerges(ctx context.Context, loc *time.Location, now time.Time, limit int, workspaceIDs []pgtype.UUID, since time.Time) ([]AiDeliveryRecentMerge, error) {
	rows, err := platformusage.RecentMerges(ctx, h.DB, limit, workspaceIDs, since, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	today := now.In(loc).Format("2006-01-02")
	out := []AiDeliveryRecentMerge{}
	for rows.Next() {
		var number int
		var title string
		var updated time.Time
		if err := rows.Scan(&number, &title, &updated); err != nil {
			return nil, err
		}
		stamp := updated.In(loc).Format("15:04")
		if updated.In(loc).Format("2006-01-02") != today {
			stamp = updated.In(loc).Format("01-02")
		}
		out = append(out, AiDeliveryRecentMerge{
			ID:    fmt.Sprintf("!%d", number),
			Title: aiTruncateRunes(title, 22),
			Time:  stamp,
		})
	}
	return out, rows.Err()
}

func (h *Handler) readAiDeliveryEvents(ctx context.Context, loc *time.Location, now time.Time, limit int, issueIDs []pgtype.UUID, since time.Time) ([]AiDeliveryEvent, error) {
	rows, err := platformusage.Reader(h.DB).Query(ctx, `
SELECT a.created_at, a.action, a.actor_type,
       COALESCE(ag.name, u.name, '') AS actor_name,
       COALESCE(i.number, 0), COALESCE(i.title, ''), a.details
FROM activity_log a
LEFT JOIN agent ag ON a.actor_type = 'agent' AND ag.id = a.actor_id
LEFT JOIN "user" u ON a.actor_type = 'member' AND u.id = a.actor_id
LEFT JOIN issue i ON i.id = a.issue_id
WHERE a.action IN ('status_changed', 'task_completed', 'issue_reviewed', 'created', 'task_rerun', 'assignee_changed')
  AND ($2::uuid[] IS NULL OR a.issue_id = ANY($2))
  AND a.created_at >= $3 AND a.created_at < $4
ORDER BY a.created_at DESC
LIMIT $1`, limit, issueIDs, since, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type candidate struct {
		event   AiDeliveryEvent
		action  string
		created time.Time
	}
	var candidates []candidate
	for rows.Next() {
		var createdAt time.Time
		var action, actorType, actorName, title string
		var number int
		var detailsRaw []byte
		if err := rows.Scan(&createdAt, &action, &actorType, &actorName, &number, &title, &detailsRaw); err != nil {
			return nil, err
		}
		var details map[string]any
		_ = json.Unmarshal(detailsRaw, &details)
		actor := actorName
		if actor == "" {
			actor = "系统"
		}
		short := aiTruncateRunes(title, 20)
		var text, tag, tone string
		switch action {
		case "status_changed":
			to, _ := details["to"].(string)
			text = fmt.Sprintf("任务 #%d %s 状态变更为 %s", number, short, statusLabel(to))
			switch to {
			case "done":
				tag, tone = "完成", "green"
			case "in_review":
				tag, tone = "评审", "green"
			case "blocked":
				tag, tone = "阻塞", "red"
			case "in_progress", "develop":
				tag, tone = "进行", "blue"
			case "started_2", "started_3", "started_4", "started_5", "started_6", "started_7", "design", "verify", "deliver":
				tag, tone = "流转", "amber"
			default:
				tag, tone = "变更", "blue"
			}
		case "task_completed":
			text = fmt.Sprintf("任务 #%d %s 已完成", number, short)
			tag, tone = "完成", "green"
		case "issue_reviewed":
			decision, _ := details["decision"].(string)
			suffix := ""
			if decision == "approve" {
				suffix = " · 通过"
			} else if decision == "reject" {
				suffix = " · 需修改"
			}
			text = fmt.Sprintf("评审任务 #%d %s%s", number, short, suffix)
			tag, tone = "评审", "green"
		case "created":
			text = fmt.Sprintf("创建任务 #%d %s", number, short)
			tag, tone = "创建", "blue"
		case "task_rerun":
			text = fmt.Sprintf("重跑任务 #%d %s", number, short)
			tag, tone = "重试", "amber"
		case "assignee_changed":
			text = fmt.Sprintf("任务 #%d %s 变更负责人", number, short)
			tag, tone = "指派", "blue"
		default:
			continue
		}
		stamp := createdAt.In(loc).Format("15:04:05")
		if createdAt.In(loc).Format("2006-01-02") != now.In(loc).Format("2006-01-02") {
			stamp = createdAt.In(loc).Format("01-02 15:04")
		}
		candidates = append(candidates, candidate{
			event: AiDeliveryEvent{
				Time:  stamp,
				Actor: actor,
				Text:  text,
				Tag:   tag,
				Tone:  tone,
			},
			action:  action,
			created: createdAt,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	selected := make([]candidate, 0, limit)
	seenAction := map[string]bool{}
	for _, item := range candidates {
		if len(selected) >= limit {
			break
		}
		if seenAction[item.action] {
			continue
		}
		seenAction[item.action] = true
		selected = append(selected, item)
	}
	for _, item := range candidates {
		if len(selected) >= limit {
			break
		}
		found := false
		for _, picked := range selected {
			if picked.created.Equal(item.created) && picked.event.Text == item.event.Text {
				found = true
				break
			}
		}
		if !found {
			selected = append(selected, item)
		}
	}
	sort.SliceStable(selected, func(i, j int) bool { return selected[i].created.After(selected[j].created) })
	out := make([]AiDeliveryEvent, 0, len(selected))
	for _, item := range selected {
		out = append(out, item.event)
	}
	return out, nil
}

func pickAiDeliveryAgents(pool []aiDeliveryAgentStat, stage string, count int, used map[string]bool) []aiDeliveryAgentStat {
	out := make([]aiDeliveryAgentStat, 0, count)
	for _, a := range pool {
		if len(out) >= count {
			break
		}
		if used[a.ID] || classifyAgent(a.Name) != stage {
			continue
		}
		used[a.ID] = true
		out = append(out, a)
	}
	for _, a := range pool {
		if len(out) >= count {
			break
		}
		if used[a.ID] {
			continue
		}
		used[a.ID] = true
		out = append(out, a)
	}
	return out
}

func aiDeliveryStageAgents(list []aiDeliveryAgentStat, rangeLabel string) []AiDeliveryStageAgent {
	out := make([]AiDeliveryStageAgent, 0, len(list))
	for _, a := range list {
		out = append(out, AiDeliveryStageAgent{
			AiDeliveryAgent: AiDeliveryAgent{ID: a.ID, Name: a.Name, AvatarURL: a.AvatarURL, Status: a.Status},
			Desc:            fmt.Sprintf("%s %d 次运行", rangeLabel, a.Runs),
			Done:            a.RunsToday > 0,
		})
	}
	return out
}

func aiDeliveryWorkSteps(status string, failed bool) []AiDeliveryWorkStep {
	if failed {
		return []AiDeliveryWorkStep{
			{Name: "准备", Done: true},
			{Name: "执行", Done: true},
			{Name: "验证", Done: true},
			{Name: "重试", Active: true},
			{Name: "完成"},
		}
	}
	switch status {
	case "running":
		return []AiDeliveryWorkStep{{Name: "准备", Done: true}, {Name: "执行", Active: true}, {Name: "评审"}, {Name: "验证"}, {Name: "完成"}}
	case "deferred":
		return []AiDeliveryWorkStep{{Name: "准备", Done: true}, {Name: "执行", Active: true}, {Name: "评审"}, {Name: "验证"}, {Name: "完成"}}
	default:
		return []AiDeliveryWorkStep{{Name: "准备", Active: true}, {Name: "执行"}, {Name: "评审"}, {Name: "验证"}, {Name: "完成"}}
	}
}

func aiDeliveryTaskProgress(status string) int {
	switch status {
	case "running":
		return 60
	case "queued":
		return 15
	case "deferred":
		return 25
	default:
		return 10
	}
}

func dedupeAiDeliveryTasks(tasks []aiDeliveryActiveTask, limit int) []aiDeliveryActiveTask {
	out := make([]aiDeliveryActiveTask, 0, limit)
	seen := map[string]bool{}
	for _, task := range tasks {
		if len(out) >= limit {
			break
		}
		key := task.TaskID
		if task.IssueNumber > 0 {
			key = fmt.Sprintf("issue:%d", task.IssueNumber)
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, task)
	}
	return out
}

func aiDeliveryTaskItems(tasks []aiDeliveryActiveTask, prefix string, failed bool) []AiDeliveryWorkItem {
	out := make([]AiDeliveryWorkItem, 0, len(tasks))
	for i, t := range tasks {
		id := fmt.Sprintf("#%s", strings.Split(t.TaskID, "-")[0])
		if t.IssueNumber > 0 {
			id = fmt.Sprintf("#%d", t.IssueNumber)
		}
		name := aiTruncateRunes(t.IssueTitle, 34)
		if name == "" {
			name = t.AgentName
		}
		meta := aiTruncateRunes(t.Workspace, 16)
		progress := aiDeliveryTaskProgress(t.Status)
		logLine := "排队中 · 等待调度"
		if failed {
			progress = 0
			if t.MaxAttempts > 0 {
				progress = int(float64(t.Attempt) / float64(t.MaxAttempts) * 100)
			}
			logLine = "失败：" + aiTruncateRunes(t.Error, 56)
		} else {
			switch t.Status {
			case "running":
				logLine = fmt.Sprintf("运行中 · 第 %d/%d 次尝试", t.Attempt, t.MaxAttempts)
			case "deferred":
				logLine = "已暂停 · 等待重试"
			}
		}
		out = append(out, AiDeliveryWorkItem{
			Label:     fmt.Sprintf("%s %d", prefix, i+1),
			ID:        id,
			Name:      name,
			Meta:      meta,
			AvatarURL: t.AvatarURL,
			Status:    t.AgentStatus,
			Progress:  progress,
			Steps:     aiDeliveryWorkSteps(t.Status, failed),
			Log:       logLine,
		})
	}
	return out
}

type aiDeliveryFilter struct {
	Workspace     string
	WorkspaceName string
	Workspaces    []AiDeliveryWorkspaceOption
	IssueIDs      []pgtype.UUID
	WorkspaceIDs  []pgtype.UUID
}

func (h *Handler) buildAiDeliveryFilter(ctx context.Context, workspaceID string, workspaces []db.ListCompanyWorkspacesRow) (aiDeliveryFilter, error) {
	options := make([]AiDeliveryWorkspaceOption, 0, len(workspaces))
	for _, ws := range workspaces {
		options = append(options, AiDeliveryWorkspaceOption{ID: uuidToString(ws.ID), Name: ws.Name})
	}
	filter := aiDeliveryFilter{Workspace: "all", WorkspaceName: "全部工作区", Workspaces: options}
	id := strings.TrimSpace(workspaceID)
	if id == "" || strings.EqualFold(id, "all") {
		return filter, nil
	}
	var matched *db.ListCompanyWorkspacesRow
	for i := range workspaces {
		if uuidToString(workspaces[i].ID) == id {
			matched = &workspaces[i]
			break
		}
	}
	if matched == nil {
		return filter, fmt.Errorf("unknown workspace: %s", id)
	}
	rows, err := platformusage.Reader(h.DB).Query(ctx, `SELECT id FROM issue WHERE workspace_id = $1`, matched.ID)
	if err != nil {
		return filter, err
	}
	defer rows.Close()
	issueIDs := make([]pgtype.UUID, 0)
	for rows.Next() {
		var issueID pgtype.UUID
		if err := rows.Scan(&issueID); err != nil {
			return filter, err
		}
		issueIDs = append(issueIDs, issueID)
	}
	if err := rows.Err(); err != nil {
		return filter, err
	}
	filter.Workspace = id
	filter.WorkspaceName = matched.Name
	filter.IssueIDs = issueIDs
	filter.WorkspaceIDs = []pgtype.UUID{matched.ID}
	return filter, nil
}

type aiDeliveryPeriod struct {
	Key        string
	Days       int
	Start      time.Time
	Label      string
	RangeLabel string
	SparkLabel string
}

func parseAiDeliveryPeriod(raw string, now time.Time, loc *time.Location) (aiDeliveryPeriod, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "today", "1d", "1":
		return aiDeliveryPeriod{Key: "today", Days: 1, Start: sinceFromDays(now, 0, loc), Label: "今日", RangeLabel: "今日", SparkLabel: "近 7 日趋势"}, nil
	case "7d", "7":
		return aiDeliveryPeriod{Key: "7d", Days: 7, Start: sinceFromDays(now, 6, loc), Label: "7天", RangeLabel: "近 7 日", SparkLabel: "近 7 日趋势"}, nil
	case "30d", "30":
		return aiDeliveryPeriod{Key: "30d", Days: 30, Start: sinceFromDays(now, 29, loc), Label: "30天", RangeLabel: "近 30 日", SparkLabel: "近 30 日趋势"}, nil
	case "90d", "90":
		return aiDeliveryPeriod{Key: "90d", Days: 90, Start: sinceFromDays(now, 89, loc), Label: "90天", RangeLabel: "近 90 日", SparkLabel: "近 90 日趋势"}, nil
	default:
		return aiDeliveryPeriod{}, fmt.Errorf("unknown period: %s", raw)
	}
}

func (h *Handler) GetAiDeliveryBoard(w http.ResponseWriter, r *http.Request) {
	access, err := h.boardAccess(r)
	if err != nil {
		slog.Warn("ai delivery board denied", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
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
	allTime := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	period, periodErr := parseAiDeliveryPeriod(r.URL.Query().Get("period"), now, loc)
	if periodErr != nil {
		writeError(w, http.StatusBadRequest, "unknown period")
		return
	}

	workspaces, err := h.Queries.ListCompanyWorkspaces(ctx)
	if err != nil {
		slog.Warn("ai delivery workspaces unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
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
	allWorkspaceIDs := make([]pgtype.UUID, len(workspaces))
	for i, ws := range workspaces {
		allWorkspaceIDs[i] = ws.ID
	}
	filter, filterErr := h.buildAiDeliveryFilter(ctx, workspaceParam, workspaces)
	if filterErr != nil {
		if strings.HasPrefix(filterErr.Error(), "unknown workspace") {
			writeError(w, http.StatusBadRequest, "unknown workspace")
			return
		}
		slog.Warn("ai delivery workflow filter unavailable", append(logger.RequestAttrs(r), "error", filterErr)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	workspaceIDs := allWorkspaceIDs
	workspaceTotal := int64(len(workspaces))
	if filter.WorkspaceIDs != nil {
		workspaceIDs = filter.WorkspaceIDs
		workspaceTotal = int64(len(filter.WorkspaceIDs))
	}

	agents, err := h.readAiDeliveryAgents(ctx, period.Start, period.Start, now, filter.IssueIDs)
	if err != nil {
		slog.Warn("ai delivery agents unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	agentTotal, working, idle, _, err := h.readAiDeliveryAgentStatusCounts(ctx, filter.IssueIDs)
	if err != nil {
		slog.Warn("ai delivery agent counts unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	roleCounts, err := h.readAiDeliveryAgentRoleCounts(ctx, filter.IssueIDs)
	if err != nil {
		slog.Warn("ai delivery agent role counts unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	issues, err := h.readAiDeliveryIssueCounts(ctx, period.Start, now, filter.IssueIDs)
	if err != nil {
		slog.Warn("ai delivery issues unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	tasks, err := h.readAiDeliveryTaskCounts(ctx, period.Start, now, filter.IssueIDs)
	if err != nil {
		slog.Warn("ai delivery tasks unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	todayLines, todayCommits, totalLines, _, err := h.readAiDeliveryCodeStats(ctx, workspaceIDs, period.Start, now)
	if err != nil {
		slog.Warn("ai delivery code unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	todayMerged, totalMerged, spark, err := h.readAiDeliveryMergedPRs(ctx, period.Start, now, tz, filter.WorkspaceIDs, period.Days)
	if err != nil {
		slog.Warn("ai delivery merge requests unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	ciPassed, ciFailed, err := h.readAiDeliveryCI(ctx, period.Start, now, filter.WorkspaceIDs)
	if err != nil {
		slog.Warn("ai delivery CI unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	ciRecent, err := h.readAiDeliveryRecentCI(ctx, loc, now, 4, filter.WorkspaceIDs, period.Start)
	if err != nil {
		slog.Warn("ai delivery recent CI unavailable", append(logger.RequestAttrs(r), "error", err)...)
		ciRecent = []AiDeliveryGateRecent{}
	}
	activeTasks, err := h.readAiDeliveryActiveTasks(ctx, 3, filter.IssueIDs)
	if err != nil {
		slog.Warn("ai delivery active tasks unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	failedTasks, err := h.readAiDeliveryFailedTasks(ctx, period.Start, now, 12, filter.IssueIDs)
	if err != nil {
		slog.Warn("ai delivery failed tasks unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	activeByAgent, err := h.readAiDeliveryActiveCountsByAgent(ctx, filter.IssueIDs)
	if err != nil {
		slog.Warn("ai delivery active counts unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	queueIssues, err := h.readAiDeliveryQueueIssues(ctx, 3, filter.IssueIDs)
	if err != nil {
		slog.Warn("ai delivery queue unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	modelsToday, err := h.readAiDeliveryModels(ctx, period.Start, now, filter.WorkspaceIDs)
	if err != nil {
		slog.Warn("ai delivery models today unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	modelsTotal, err := h.readAiDeliveryModels(ctx, allTime, now, filter.WorkspaceIDs)
	if err != nil {
		slog.Warn("ai delivery models total unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	events, err := h.readAiDeliveryEvents(ctx, loc, now, 5, filter.IssueIDs, period.Start)
	if err != nil {
		slog.Warn("ai delivery events unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load AI delivery board")
		return
	}
	recentMerges, err := h.readAiDeliveryRecentMerges(ctx, loc, now, 4, filter.WorkspaceIDs, period.Start)
	if err != nil {
		slog.Warn("ai delivery recent merges unavailable", append(logger.RequestAttrs(r), "error", err)...)
		recentMerges = []AiDeliveryRecentMerge{}
	}

	var repos, docs int64
	if filter.WorkspaceIDs == nil {
		if err := platformusage.Reader(h.DB).QueryRow(ctx, `SELECT COALESCE(SUM(CASE WHEN jsonb_typeof(repos) = 'array' THEN jsonb_array_length(repos) ELSE 0 END), 0)::bigint FROM workspace`).Scan(&repos); err != nil {
			slog.Warn("ai delivery repository count unavailable", append(logger.RequestAttrs(r), "error", err)...)
		}
		if err := platformusage.Reader(h.DB).QueryRow(ctx, `SELECT count(*)::bigint FROM doc`).Scan(&docs); err != nil {
			slog.Warn("ai delivery doc count unavailable", append(logger.RequestAttrs(r), "error", err)...)
		}
	} else if len(filter.WorkspaceIDs) > 0 {
		if err := platformusage.Reader(h.DB).QueryRow(ctx, `SELECT COALESCE(SUM(CASE WHEN jsonb_typeof(repos) = 'array' THEN jsonb_array_length(repos) ELSE 0 END), 0)::bigint FROM workspace WHERE id = ANY($1)`, filter.WorkspaceIDs).Scan(&repos); err != nil {
			slog.Warn("ai delivery repository count unavailable", append(logger.RequestAttrs(r), "error", err)...)
		}
		if err := platformusage.Reader(h.DB).QueryRow(ctx, `SELECT count(*)::bigint FROM doc WHERE workspace_id = ANY($1)`, filter.WorkspaceIDs).Scan(&docs); err != nil {
			slog.Warn("ai delivery doc count unavailable", append(logger.RequestAttrs(r), "error", err)...)
		}
	}

	used := map[string]bool{}
	reqAgents := pickAiDeliveryAgents(agents, "req", 3, used)
	designAgents := pickAiDeliveryAgents(agents, "design", 3, used)
	testAgents := pickAiDeliveryAgents(agents, "test", 2, used)
	hubPool := agents
	var hubAgent *aiDeliveryAgentStat
	for i := range hubPool {
		if classifyAgent(hubPool[i].Name) == "deliver" && strings.Contains(hubPool[i].Name, "总调度") {
			hubAgent = &hubPool[i]
			break
		}
	}
	if hubAgent == nil {
		for i := range hubPool {
			if classifyAgent(hubPool[i].Name) == "deliver" {
				hubAgent = &hubPool[i]
				break
			}
		}
	}
	if hubAgent == nil && len(hubPool) > 0 {
		hubAgent = &hubPool[0]
	}

	activeCount := tasks.Running + tasks.Queued + tasks.Deferred
	successRate := 0.0
	if denom := tasks.CompletedToday + tasks.FailedToday; denom > 0 {
		successRate = float64(tasks.CompletedToday) / float64(denom) * 100
	}
	passRate := 0.0
	if denom := ciPassed + ciFailed; denom > 0 {
		passRate = float64(ciPassed) / float64(denom) * 100
	}
	progress := 0
	if denom := issues.Total - issues.Cancelled; denom > 0 {
		progress = int(float64(issues.Done) / float64(denom) * 100)
	}
	todayValue, todayUnit := formatLineCount(todayLines)
	totalValue, totalUnit := formatLineCount(totalLines)
	ring := progress

	kpis := []AiDeliveryKpi{
		{
			Key: "agents", Label: "智能体", Value: formatInt(agentTotal), Unit: "个", Icon: "agents", Tone: "blue",
			Side: []AiDeliveryKpiSide{{Label: "运行中", Value: strconv.FormatInt(working, 10), Tone: "green"}, {Label: "空闲", Value: strconv.FormatInt(idle, 10)}},
		},
		{
			Key: "today-output", Label: fmt.Sprintf("%s代码", period.Label), Value: todayValue, Unit: todayUnit, Icon: "code", Tone: "green",
			Side: []AiDeliveryKpiSide{{Label: "提交", Value: fmt.Sprintf("%d 次", todayCommits)}, {Label: "完成", Value: fmt.Sprintf("%d 个", issues.DoneToday)}},
		},
		{
			Key: "total-output", Label: "累计代码", Value: totalValue, Unit: totalUnit, Icon: "layers", Tone: "amber",
			Side: []AiDeliveryKpiSide{{Label: "合并请求", Value: fmt.Sprintf("%d 个", totalMerged)}, {Label: "任务", Value: fmt.Sprintf("%d 个", issues.Total)}},
		},
		{
			Key: "today-merge", Label: fmt.Sprintf("%s合入", period.Label), Value: formatInt(todayMerged), Unit: "个", Icon: "merge", Tone: "teal",
			Side: []AiDeliveryKpiSide{{Label: period.SparkLabel, Tone: "spark"}}, Spark: spark,
		},
		{
			Key: "cost", Label: "成本费用", Value: "—", Unit: "元", Icon: "cost", Tone: "red",
			Side: []AiDeliveryKpiSide{{Label: period.Label, Value: "—"}, {Label: "单次合入", Value: "—"}},
		},
		{
			Key: "progress", Label: "交付进度", Value: strconv.Itoa(progress), Unit: "%", Icon: "target", Tone: "purple", Ring: &ring,
			Side: []AiDeliveryKpiSide{{Label: "已交付", Value: fmt.Sprintf("%d / %d 项", issues.Done, issues.Total-issues.Cancelled)}},
		},
	}

	stageNav := AiDeliveryStageNav{
		Title:  "AI 协同交付看板",
		Online: fmt.Sprintf("智能体在线 %d", working),
		Stages: []AiDeliveryStageNavStage{
			{Key: "01", Name: "需求分析", Meta: fmt.Sprintf("待办 %d", issues.BacklogTodo), Tone: "green"},
			{Key: "02", Name: "方案设计", Meta: fmt.Sprintf("方案 %d", issues.Design), Tone: "amber"},
			{Key: "03-04", Name: "开发实现 · 问题修复", Meta: fmt.Sprintf("开发 %d · 阻塞 %d", issues.Dev, issues.Blocked), Tone: "blue-red"},
			{Key: "05", Name: "测试验证", Meta: fmt.Sprintf("审核 %d", issues.Test), Tone: "cyan"},
			{Key: "06", Name: "成果交付", Meta: fmt.Sprintf("已交付 %d", issues.Done), Tone: "green"},
		},
		Links: []AiDeliveryStageNavLink{
			{From: 0, To: 1, Label: "需求文档", Tone: "green"},
			{From: 1, To: 2, Label: "设计规格", Tone: "amber"},
			{From: 3, To: 4, Label: "合入交付", Tone: "cyan"},
		},
	}
	flowLabels := []AiDeliveryFlowLabel{
		{ID: "req-doc", Text: "↓ 需求文档"},
		{ID: "design-spec", Text: "→ 设计规格"},
		{ID: "mr-test", Text: "→ MR 送测"},
		{ID: "bug-return", Text: "← 缺陷回流"},
		{ID: "merge-delivery", Text: "↓ 合入交付"},
	}

	requirement := AiDeliveryStage{
		Key: "01", Title: "需求分析", Subtitle: "需求输入 → 需求文档", Tone: "green",
		AgentCount: fmt.Sprintf("智能体 %d", roleCounts.Req), Status: "在线", InputsTitle: "输入",
		Inputs: []AiDeliveryStageInput{
			{Name: "待办", Count: fmt.Sprintf("%d 条", issues.BacklogTodo), Tone: "green"},
			{Name: "分析中", Count: fmt.Sprintf("%d 项", issues.ReqAnalysis), Tone: "green"},
			{Name: "阻塞", Count: fmt.Sprintf("%d 项", issues.Blocked), Tone: "amber"},
		},
		Agents: aiDeliveryStageAgents(reqAgents, period.RangeLabel),
		Output: AiDeliveryStageOutput{
			Title: "需求文档", Meta: filter.WorkspaceName,
			Checks: []string{fmt.Sprintf("待办 %d", issues.BacklogTodo), fmt.Sprintf("分析中 %d", issues.ReqAnalysis), fmt.Sprintf("阻塞 %d", issues.Blocked)},
			Confirm: func() string {
				if issues.Test > 0 {
					return fmt.Sprintf("待审核 %d 项", issues.Test)
				}
				return ""
			}(),
		},
	}
	design := AiDeliveryStage{
		Key: "02", Title: "方案设计", Subtitle: "方案输入 → 设计规格", Tone: "amber",
		AgentCount: fmt.Sprintf("智能体 %d", roleCounts.Design), Status: "在线", InputsTitle: "输入",
		Inputs: []AiDeliveryStageInput{
			{Name: "方案设计", Count: fmt.Sprintf("%d 项", issues.Design), Tone: "amber"},
			{Name: "代码仓", Count: fmt.Sprintf("%d 个", repos), Tone: "amber"},
			{Name: "平台文档", Count: fmt.Sprintf("%d 篇", docs), Tone: "amber"},
		},
		Agents: aiDeliveryStageAgents(designAgents, period.RangeLabel),
		Output: AiDeliveryStageOutput{
			Title: "设计规格", Meta: filter.WorkspaceName,
			Checks: []string{fmt.Sprintf("方案 %d", issues.Design), fmt.Sprintf("开发中 %d", issues.Dev), fmt.Sprintf("阻塞 %d", issues.Blocked)},
		},
	}

	hub := AiDeliveryHub{
		Title: "调度中心", Subtitle: "任务拆分 · 分派 · 隔离执行",
		AutoPull: "自动拉取 · 30 秒", QueueTitle: "待处理任务",
		Stats: []AiDeliveryHubStat{{Value: strconv.FormatInt(activeCount, 10), Label: "进行中"}, {Value: strconv.FormatInt(issues.Blocked, 10), Label: "阻塞"}},
		Meta:  fmt.Sprintf("%s完成 %d · 失败 %d · 成功率 %.1f%%", period.Label, tasks.CompletedToday, tasks.FailedToday, successRate),
		Queue: queueIssues,
	}
	if hubAgent != nil {
		hub.AvatarURL = hubAgent.AvatarURL
		hub.Status = hubAgent.Status
	} else {
		hub.Status = "idle"
	}

	devItems := aiDeliveryTaskItems(dedupeAiDeliveryTasks(activeTasks, 3), "开发", false)
	fixItems := aiDeliveryTaskItems(dedupeAiDeliveryTasks(failedTasks, 2), "修复", true)
	ciChecks := []AiDeliveryGateCheck{
		{Name: "流水线", Desc: fmt.Sprintf("%s %d 次", period.Label, ciPassed+ciFailed)},
		{Name: "通过", Desc: fmt.Sprintf("%d 次", ciPassed)},
		{Name: "失败", Desc: fmt.Sprintf("%d 次", ciFailed)},
	}

	testAgentItems := make([]AiDeliveryTestAgent, 0, len(testAgents))
	for _, a := range testAgents {
		testAgentItems = append(testAgentItems, AiDeliveryTestAgent{
			AiDeliveryAgent: AiDeliveryAgent{ID: a.ID, Name: a.Name, AvatarURL: a.AvatarURL, Status: a.Status},
			Queue:           fmt.Sprintf("队列 %d", activeByAgent[a.ID]),
			Desc:            fmt.Sprintf("近 7 日 %d 次运行", a.Runs),
		})
	}
	testStage := AiDeliveryTestStage{
		Key: "05", Title: "测试验证", Subtitle: "功能 · 集成测试", Tone: "cyan",
		AgentCount: fmt.Sprintf("智能体 %d", roleCounts.Test), Status: "在线",
		Agents: testAgentItems,
		Coverage: []AiDeliveryCoverage{
			{Value: float64(int(passRate*10)) / 10, Label: "流水线通过率"},
			{Value: float64(int(successRate*10)) / 10, Label: "运行成功率"},
		},
		CoverageTitle: "覆盖率",
	}
	deliveryStage := AiDeliveryDeliveryStage{
		Key: "06", Title: "成果交付", Subtitle: "已合入", Tone: "green", Status: "在线",
		Counts: []AiDeliveryDeliveryCount{
			{Value: formatInt(todayMerged), Label: fmt.Sprintf("%s合入", period.Label)},
			{Value: formatInt(totalMerged), Label: "累计合入"},
		},
		SummaryTitle: fmt.Sprintf("累计合入 %s · %s %s", formatInt(totalMerged), period.Label, formatInt(todayMerged)),
		SummaryChecks: []string{
			fmt.Sprintf("已合并请求 %d 个", totalMerged),
			fmt.Sprintf("%s合并 %d 个", period.Label, todayMerged),
			fmt.Sprintf("已交付任务 %d 个", issues.Done),
		},
		RecentMerges:  recentMerges,
		Progress:      progress,
		ProgressLabel: fmt.Sprintf("已交付 %d / %d 项", issues.Done, issues.Total-issues.Cancelled),
		AgentCount:    fmt.Sprintf("智能体 %d", roleCounts.Deliver),
	}

	snapshot := AiDeliverySnapshot{
		GeneratedAt:    now.UTC().Format(time.RFC3339),
		Workspace:      filter.Workspace,
		Workspaces:     filter.Workspaces,
		Period:         period.Key,
		Summary:        fmt.Sprintf("%s合入 %d · 交付进度 %d%% · 待审核 %d · 阻塞 %d", period.Label, todayMerged, progress, issues.Test, issues.Blocked),
		WorkspaceTotal: workspaceTotal,
		KPIs:           kpis,
		StageNav:       stageNav,
		FlowLabels:     flowLabels,
		Pipeline: AiDeliveryPipeline{
			Requirement: requirement,
			Design:      design,
			Hub:         hub,
			Dev:         AiDeliveryWorkGroup{Key: "03", Title: "开发实现", Subtitle: "编码 · 评审 · 单测", Tone: "blue", Status: "在线", AgentCount: fmt.Sprintf("智能体 %d", roleCounts.Dev), Items: devItems},
			Fix:         AiDeliveryWorkGroup{Key: "04", Title: "问题修复", Subtitle: "定位 · 修复 · 回归", Tone: "red", Status: "在线", AgentCount: fmt.Sprintf("智能体 %d", roleCounts.Fix), Items: fixItems},
			CI:          AiDeliveryGate{Title: "门禁检查", Subtitle: "提交触发", Checks: ciChecks, Footer: fmt.Sprintf("%s通过率 %.1f%%", period.Label, passRate), Recent: ciRecent},
			Test:        testStage,
			Delivery:    deliveryStage,
			ClosureRule: AiDeliveryClosureRule{
				No:  AiDeliveryClosureSide{Badge: "NO", Text: "测试发现问题 → 返回问题修复"},
				Yes: AiDeliveryClosureSide{Badge: "YES", Text: "修复通过关闭缺陷 · 测试通过合入"},
			},
		},
		Events:      events,
		ModelsToday: modelsToday,
		ModelsTotal: modelsTotal,
		TodayMerged: todayMerged,
	}
	snapshot.Pipeline.LoopShell.Title = "开发与修复"
	snapshot.Pipeline.LoopShell.Subtitle = "任务与缺陷 → 开发 → 评审 → 测试 → 合入"

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, snapshot)
}

// Keep pgx referenced for the row helpers above when a build tags out queries.
var _ = pgx.ErrNoRows
