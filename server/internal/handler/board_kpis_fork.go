package handler

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/platformusage"
)

// Shared KPI band of the three boards: platform management, AI delivery and
// silicon collaboration. The same inputs produce the same seven cells in the
// same order, so a viewer switching between the boards reads one set of
// definitions. The cost cell stays a placeholder here; the client prices it
// from the model rows with the shared reference rate table (VTX-599).

type boardKpiInputs struct {
	PeriodLabel    string
	SparkLabel     string
	AgentTotal     *int64
	Working        *int64
	Idle           *int64
	PeriodLines    *int64
	PeriodCommits  *int64
	TotalLines     *int64
	PeriodMerged   *int64
	TotalMerged    *int64
	Spark          []int64
	IssueTotal     *int64
	IssueDone      *int64
	IssueCancelled *int64
	IssueDoneToday *int64
	ActiveMembers  *int64
	Members        *int64
}

func boardIntPtr(v int64) *int64 { return &v }

func boardFormatInt(v *int64) string {
	if v == nil {
		return "—"
	}
	return formatInt(*v)
}

func boardFormatLines(v *int64) (string, string) {
	if v == nil {
		return "—", ""
	}
	return formatLineCount(*v)
}

func boardSide(label string, value *int64, suffix string) AiDeliveryKpiSide {
	text := boardFormatInt(value)
	if suffix != "" {
		text += " " + suffix
	}
	return AiDeliveryKpiSide{Label: label, Value: text}
}

func buildBoardKpis(in boardKpiInputs) []AiDeliveryKpi {
	periodValue, periodUnit := boardFormatLines(in.PeriodLines)
	totalValue, totalUnit := boardFormatLines(in.TotalLines)

	progressValue := "—"
	var ring *int
	delivered := "—"
	if in.IssueTotal != nil && in.IssueDone != nil && in.IssueCancelled != nil {
		open := *in.IssueTotal - *in.IssueCancelled
		progress := 0
		if open > 0 {
			progress = int(float64(*in.IssueDone) / float64(open) * 100)
		}
		progressValue = strconv.Itoa(progress)
		ring = &progress
		delivered = fmt.Sprintf("%d / %d 项", *in.IssueDone, open)
	}

	membersValue := "—"
	membersUnit := ""
	if in.Members != nil {
		membersValue = formatInt(*in.Members)
		membersUnit = "人"
	}
	activeValue := "—"
	if in.ActiveMembers != nil {
		activeValue = formatInt(*in.ActiveMembers) + " 人"
	}
	membersSide := []AiDeliveryKpiSide{{Label: "活跃", Value: activeValue}}

	return []AiDeliveryKpi{
		{
			Key: "agents", Label: "智能体", Value: boardFormatInt(in.AgentTotal), Unit: "个", Icon: "agents", Tone: "blue",
			Side: []AiDeliveryKpiSide{
				{Label: "运行中", Value: boardFormatInt(in.Working), Tone: "green"},
				{Label: "空闲", Value: boardFormatInt(in.Idle)},
			},
		},
		{
			Key: "active-members", Label: "成员数", Value: membersValue, Unit: membersUnit, Icon: "users", Tone: "cyan",
			Side: membersSide,
		},
		{
			Key: "today-output", Label: fmt.Sprintf("%s代码", in.PeriodLabel), Value: periodValue, Unit: periodUnit, Icon: "code", Tone: "green",
			Side: []AiDeliveryKpiSide{
				boardSide("提交", in.PeriodCommits, "次"),
				boardSide("完成", in.IssueDoneToday, "个"),
			},
		},
		{
			Key: "total-output", Label: "累计代码", Value: totalValue, Unit: totalUnit, Icon: "layers", Tone: "amber",
			Side: []AiDeliveryKpiSide{
				boardSide("合并请求", in.TotalMerged, "个"),
				boardSide("任务", in.IssueTotal, "个"),
			},
		},
		{
			Key: "today-merge", Label: fmt.Sprintf("%s合入", in.PeriodLabel), Value: boardFormatInt(in.PeriodMerged), Unit: "个", Icon: "merge", Tone: "teal",
			Side: []AiDeliveryKpiSide{{Label: in.SparkLabel, Tone: "spark"}}, Spark: in.Spark,
		},
		{
			Key: "cost", Label: "成本费用", Value: "—", Unit: "元", Icon: "cost", Tone: "red",
			Side: []AiDeliveryKpiSide{{Label: in.PeriodLabel, Value: "—"}, {Label: "单次合入", Value: "—"}},
		},
		{
			Key: "progress", Label: "交付进度", Value: progressValue, Unit: "%", Icon: "target", Tone: "purple", Ring: ring,
			Side: []AiDeliveryKpiSide{{Label: "已交付", Value: delivered}},
		},
	}
}

// readBoardActiveMembers counts the people with at least one counted action in
// the period and workspace scope, using the same four measures and the same
// deduplication as the platform management board (VTX-310). Nil means a
// measure could not be read; the active count needs all four.
func (h *Handler) readBoardActiveMembers(
	ctx context.Context,
	workspaceIDs []pgtype.UUID,
	tz string,
	since, until time.Time,
) *int64 {
	if len(workspaceIDs) == 0 {
		zero := int64(0)
		return &zero
	}
	measures := h.loadCompanyActivityMeasures(
		ctx,
		workspaceIDs,
		tz,
		pgtype.Timestamptz{Time: since, Valid: true},
		pgtype.Timestamptz{Time: until, Valid: true},
	)
	if measures.chats.err != nil || measures.messages.err != nil || measures.issues.err != nil || measures.comments.err != nil {
		for name, err := range map[string]error{
			"chats_started": measures.chats.err, "messages_sent": measures.messages.err,
			"issues_created": measures.issues.err, "comments": measures.comments.err,
		} {
			if err != nil {
				slog.Warn("board active members unavailable", "measure", name, "error", err)
			}
		}
		return nil
	}
	people := map[string]struct{}{}
	for _, rows := range [][]companyActivityCount{
		measures.chats.rows, measures.messages.rows, measures.issues.rows, measures.comments.rows,
	} {
		for _, row := range rows {
			if row.fromGroup {
				continue
			}
			people[row.userID] = struct{}{}
		}
	}
	count := int64(len(people))
	return &count
}

// readBoardAgentStatusCounts counts live user agents in the selected
// workspaces, split by their live status. It matches the platform board's
// agent total (VTX-380) so the agents KPI carries the same number on every
// board for the same scope.
func (h *Handler) readBoardAgentStatusCounts(
	ctx context.Context,
	workspaceIDs []pgtype.UUID,
) (total, working, idle int64, err error) {
	rows, err := platformusage.TotalsReader(h.DB).Query(ctx, `
SELECT a.status, count(*)::bigint
FROM agent a
WHERE a.kind = 'user' AND a.archived_at IS NULL
  AND ($1::uuid[] IS NULL OR a.workspace_id = ANY($1))
GROUP BY 1`, workspaceIDs)
	if err != nil {
		return 0, 0, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var status string
		var count int64
		if err := rows.Scan(&status, &count); err != nil {
			return 0, 0, 0, err
		}
		total += count
		switch status {
		case "working":
			working += count
		case "idle":
			idle += count
		}
	}
	return total, working, idle, rows.Err()
}

// platformBoardKpiData carries the platform management board's KPI band and
// the two extra fields the client needs to price its cost cell.
type platformBoardKpiData struct {
	KPIs        []AiDeliveryKpi
	ModelsTotal []CompanyModelUsage
	TodayMerged int64
}

// readPlatformBoardKpis reads the shared KPI inputs for the platform board's
// filtered workspace scope. A read that fails leaves its figure unavailable
// rather than zero; the board keeps its other measures standing.
func (h *Handler) readPlatformBoardKpis(
	ctx context.Context,
	workspaceIDs []pgtype.UUID,
	tz string,
	loc *time.Location,
	now, since time.Time,
	days int,
	activeMembers *int64,
	members int64,
) platformBoardKpiData {
	period, err := parseAiDeliveryPeriod(strconv.Itoa(days), now, loc)
	if err != nil {
		period = aiDeliveryPeriod{Days: days, Label: fmt.Sprintf("%d天", days), SparkLabel: "近 7 日趋势"}
	}
	allTime := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

	var (
		agentTotal, working, idle int64
		agentOK                   bool
		issues                    aiDeliveryIssueCounts
		issuesOK                  bool
		periodLines               int64
		periodCommits             int64
		totalLines                int64
		codeOK                    bool
		periodMerged              int64
		totalMerged               int64
		spark                     []int64
		mergedOK                  bool
		modelsTotal               []CompanyModelUsage
		modelsTotalOK             bool
	)

	var wg sync.WaitGroup
	wg.Add(5)
	go func() {
		defer wg.Done()
		var readErr error
		agentTotal, working, idle, readErr = h.readBoardAgentStatusCounts(ctx, workspaceIDs)
		if readErr != nil {
			slog.Warn("platform board kpi agents unavailable", "error", readErr)
			return
		}
		agentOK = true
	}()
	go func() {
		defer wg.Done()
		var readErr error
		issues, readErr = h.readAiDeliveryIssueCounts(ctx, since, now, nil, workspaceIDs)
		if readErr != nil {
			slog.Warn("platform board kpi issues unavailable", "error", readErr)
			return
		}
		issuesOK = true
	}()
	go func() {
		defer wg.Done()
		var readErr error
		periodLines, periodCommits, totalLines, _, readErr = h.readAiDeliveryCodeStats(ctx, workspaceIDs, since, now)
		if readErr != nil {
			slog.Warn("platform board kpi code unavailable", "error", readErr)
			return
		}
		codeOK = true
	}()
	go func() {
		defer wg.Done()
		var readErr error
		periodMerged, totalMerged, spark, readErr = h.readAiDeliveryMergedPRs(ctx, since, now, tz, workspaceIDs, days)
		if readErr != nil {
			slog.Warn("platform board kpi merges unavailable", "error", readErr)
			return
		}
		mergedOK = true
	}()
	go func() {
		defer wg.Done()
		var readErr error
		modelsTotal, readErr = h.readAiDeliveryModels(ctx, allTime, now, workspaceIDs)
		if readErr != nil {
			slog.Warn("platform board kpi models total unavailable", "error", readErr)
			return
		}
		modelsTotalOK = true
	}()
	wg.Wait()

	in := boardKpiInputs{
		PeriodLabel:   period.Label,
		SparkLabel:    period.SparkLabel,
		ActiveMembers: activeMembers,
		Members:       boardIntPtr(members),
	}
	if agentOK {
		in.AgentTotal, in.Working, in.Idle = boardIntPtr(agentTotal), boardIntPtr(working), boardIntPtr(idle)
	}
	if issuesOK {
		in.IssueTotal = boardIntPtr(issues.Total)
		in.IssueDone = boardIntPtr(issues.Done)
		in.IssueCancelled = boardIntPtr(issues.Cancelled)
		in.IssueDoneToday = boardIntPtr(issues.DoneToday)
	}
	if codeOK {
		in.PeriodLines = boardIntPtr(periodLines)
		in.PeriodCommits = boardIntPtr(periodCommits)
		in.TotalLines = boardIntPtr(totalLines)
	}
	if mergedOK {
		in.PeriodMerged = boardIntPtr(periodMerged)
		in.TotalMerged = boardIntPtr(totalMerged)
		in.Spark = spark
	}
	out := platformBoardKpiData{KPIs: buildBoardKpis(in), TodayMerged: periodMerged}
	if modelsTotalOK {
		out.ModelsTotal = modelsTotal
	}
	return out
}
