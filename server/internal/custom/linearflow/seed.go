// Package linearflow seeds an independent linear R&D pipeline:
// 待办 → 方案设计 → 方案确认 → 开发中 → AI 代码自审 → 业务验证 → 人工验收 →
// 待合并/批量发版, plus 阻塞/需介入 and terminal done/cancelled.
//
// Every stage hands off to one fixed handler. The agent stages carry
// ConfirmBeforeAdvance so their run ends without moving the issue: a person
// confirms the next stage. The stages marked Skippable can be jumped over by
// that confirmation. Seeding is data: the declaration is built here and handed
// to server/internal/custom/pipeline, which validates it and writes it without
// overwriting what a workspace already has.
package linearflow

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Names of everything seeding creates. They stay distinct from the workspace
// Default workflow so the pipeline never shares a workflow, squad or agent
// name with it.
const (
	// WorkflowName is the pipeline's name as a person reads it in the UI.
	WorkflowName = "线性研发流水线"
	// WorkflowDescription is the one line the workflow list shows.
	WorkflowDescription = "待办→方案设计→方案确认→开发中→AI 代码自审→业务验证→人工验收→待合并/批量发版 的线性研发流水线：智能体执行、关键节点人工确认、异常转阻塞/需介入"
	// SquadName is the team the pipeline's agents are grouped into.
	SquadName = "线性研发小队"
	// SquadDescription is the team's one-line description.
	SquadDescription = "线性研发流水线的固定小队：方案设计、开发、AI 代码自审、业务验证与合并发版"
)

// Status keys of the stages. The first and last columns reuse built-in
// status keys so an issue enters at 待办 (todo) and finishes at done/cancelled.
// TestStatusKey keeps the legacy `stage_4` key so a workspace that already
// carries that status shares it instead of failing the unique name seed.
const (
	InitialStatusKey      = "todo"
	DesignStatusKey       = "flow_design"
	DesignReviewStatusKey = "flow_design_review"
	DevStatusKey          = "flow_dev"
	SelfReviewStatusKey   = "flow_self_review"
	TestStatusKey         = "stage_4"
	ReviewStatusKey       = "flow_review"
	MergeStatusKey        = "flow_merge"
	BlockedStatusKey      = "flow_blocked"
	DoneStatusKey         = "done"
	CancelledStatusKey    = "cancelled"
)

const (
	designColor = "#2563eb"
	devColor    = "#0ea5e9"
	testColor   = "#f59e0b"
	reviewColor = "#6b7280"
	mergeColor  = "#16a34a"
	todoColor   = "#6b7280"
	doneColor   = "#16a34a"
	closedColor = "#64748b"
)

const (
	categoryUnstarted = "unstarted"
	categoryStarted   = "started"
	categoryDone      = "done"
	categoryClosed    = "closed"
)

// Agent names. Prefixed with Flow so they stay distinct from any agent a
// workspace already seeds under a generic name.
const (
	designAgent = "FlowDesigner"
	devAgent    = "FlowDeveloper"
	reviewAgent = "FlowReviewer"
	testAgent   = "FlowTester"
	mergeAgent  = "FlowMerger"
)

type stageColumn struct {
	Key        string
	Name       string
	Category   string
	Color      string
	Work       string
	Agent      string
	AgentLine  string
	Confirm    bool
	Skippable  bool
	MemberExit bool
	Next       string
	Back       string
}

// stageColumns are the stages plus the two terminal built-in columns, in board
// order. The agent stages hold after their run and the design, validation and
// review stages may be skipped when confirming the previous stage.
var stageColumns = []stageColumn{
	{
		Key:      InitialStatusKey,
		Name:     "待办",
		Category: categoryUnstarted,
		Color:    todoColor,
		Work:     "需求池，等待排期或拆解；由负责人确认后进入方案设计。",
		Next:     DesignStatusKey,
	},
	{
		Key:       DesignStatusKey,
		Name:      "方案设计",
		Category:  categoryStarted,
		Color:     designColor,
		Work:      "拆解任务、生成技术方案与接口契约（Spec）。",
		Agent:     designAgent,
		AgentLine: "拆解任务并输出技术方案与接口契约",
		Confirm:   true,
		Skippable: true,
		Next:      DesignReviewStatusKey,
	},
	{
		Key:      DesignReviewStatusKey,
		Name:     "方案确认",
		Category: categoryStarted,
		Color:    reviewColor,
		Work:     "第一道人工门禁：确认技术边界与需求理解无误（跳过繁琐细节，只看核心方案）。",
		Next:     DevStatusKey,
		Back:     DesignStatusKey,
	},
	{
		Key:       DevStatusKey,
		Name:      "开发中",
		Category:  categoryStarted,
		Color:     devColor,
		Work:      "仅在独立 Feature 分支上编码、运行本地单测，暂不提 PR（避免无效 PR 刷屏）。",
		Agent:     devAgent,
		AgentLine: "在独立 Feature 分支实现代码与本地单测并记录自测结果",
		Confirm:   true,
		Next:      SelfReviewStatusKey,
		Back:      DesignStatusKey,
	},
	{
		Key:       SelfReviewStatusKey,
		Name:      "AI 代码自审",
		Category:  categoryStarted,
		Color:     reviewColor,
		Work:      "自动化技术门禁：检查代码规范、Diff 覆盖率、安全漏洞；不通过直接打回开发中。",
		Agent:     reviewAgent,
		AgentLine: "检查代码规范、Diff 覆盖率与安全漏洞并产出评审结论",
		Confirm:   true,
		Next:      TestStatusKey,
		Back:      DevStatusKey,
	},
	{
		Key:       TestStatusKey,
		Name:      "业务验证",
		Category:  categoryStarted,
		Color:     testColor,
		Work:      "启动预览环境或执行 E2E 测试，生成带截图/录屏的《验收证据包》。",
		Agent:     testAgent,
		AgentLine: "执行预览或 E2E 测试并产出带截图/录屏的验收证据包",
		Confirm:   true,
		Skippable: true,
		Next:      ReviewStatusKey,
		Back:      DevStatusKey,
	},
	{
		Key:       ReviewStatusKey,
		Name:      "人工验收",
		Category:  categoryStarted,
		Color:     reviewColor,
		Work:      "第二道人工门禁：基于《验收证据包》做业务效果拍板，不再逐行看底层代码。",
		Skippable: true,
		Next:      MergeStatusKey,
		Back:      TestStatusKey,
	},
	{
		Key:       MergeStatusKey,
		Name:      "待合并/批量发版",
		Category:  categoryStarted,
		Color:     mergeColor,
		Work:      "验收通过后自动创建 PR 并合入 release 集成分支，凑齐批次后统一合并至 main 并清理分支。",
		Agent:     mergeAgent,
		AgentLine: "创建 PR 合入 release 集成分支并准备批量发版",
		Confirm:   true,
		Next:      DoneStatusKey,
		Back:      ReviewStatusKey,
	},
	{
		Key:        BlockedStatusKey,
		Name:       "阻塞/需介入",
		Category:   categoryStarted,
		Color:      reviewColor,
		Work:       "异常处理出口：连续失败或需要人工介入时由人工把 issue 移到本列，排查后继续开发或退回方案设计。",
		MemberExit: true,
		Next:       DevStatusKey,
		Back:       DesignStatusKey,
	},
	{
		Key:      DoneStatusKey,
		Name:     "已完成",
		Category: categoryDone,
		Color:    doneColor,
		Work:     "终态归档。",
	},
	{
		Key:      CancelledStatusKey,
		Name:     "已取消",
		Category: categoryClosed,
		Color:    closedColor,
		Work:     "终态归档。",
	},
}

// declaration is the linear pipeline as data. It is the only thing this
// package owns; pipeline validates it and writes it.
func declaration() pipeline.Declaration {
	columns := make([]pipeline.Column, 0, len(stageColumns))
	members := make([]pipeline.Agent, 0, len(stageColumns))
	for _, stage := range stageColumns {
		executor := pipeline.Executor{Kind: pipeline.ExecutorNone}
		if stage.Agent != "" {
			agent := stageAgent(stage)
			members = append(members, agent)
			executor = pipeline.Executor{
				Kind:  pipeline.ExecutorAgent,
				Agent: agent,
			}
		} else if stage.Key == ReviewStatusKey || stage.Key == DesignReviewStatusKey || stage.Key == BlockedStatusKey {
			executor = pipeline.Executor{Kind: pipeline.ExecutorMember}
		}
		columns = append(columns, pipeline.Column{
			Key:                  stage.Key,
			Name:                 stage.Name,
			Category:             stage.Category,
			Color:                stage.Color,
			Description:          stage.Work,
			Instructions:         stage.Work,
			Executor:             executor,
			ConfirmBeforeAdvance: stage.Confirm,
			Skippable:            stage.Skippable,
			MemberExit:           stage.MemberExit,
			NextStatusKey:        stage.Next,
			BackStatusKey:        stage.Back,
		})
	}
	return pipeline.Declaration{
		WorkflowName:            WorkflowName,
		WorkflowDescription:     WorkflowDescription,
		InitialStatusKey:        InitialStatusKey,
		ReuseNamedStatuses:      true,
		RestoreArchivedStatuses: true,
		Columns:                 columns,
		Squads: []pipeline.Squad{{
			Name:        SquadName,
			Description: SquadDescription,
			Leader:      designAgent,
			Members:     members,
		}},
	}
}

// stageAgent is the roster entry a stage's agent column hands to and the
// squad lists as its member.
func stageAgent(stage stageColumn) pipeline.Agent {
	return pipeline.Agent{
		Name:         stage.Agent,
		Brief:        stage.AgentLine,
		Instructions: agentInstructions(stage),
	}
}

// agentInstructions is the system prompt for a stage's agent: what it
// delivers and the hard constraint that it never advances the issue itself.
func agentInstructions(stage stageColumn) string {
	return strings.TrimSpace(fmt.Sprintf(
		"你负责线性研发流水线的「%s」环节。\n\n## 交付\n%s\n\n## 边界\n本环节完成后保持 issue 当前状态，不要自行推进到下一环节；把交付物与结论写入评论，等待人工确认后再进入下一阶段。",
		stage.Name, stage.Work,
	))
}

// Ensure seeds the linear pipeline into one workspace. ownerID is the member
// the 审核 stage is handed to. It runs inside the caller's transaction and
// leaves what a workspace already has untouched.
func Ensure(ctx context.Context, q pipeline.Store, workspaceID, ownerID pgtype.UUID) error {
	return pipeline.Ensure(ctx, q, workspaceID, ownerID, declaration())
}

// Upgrade seeds the linear pipeline and rewrites an existing linear workflow
// that is still on an earlier stage set onto the current columns in place,
// keeping the workflow id intact. A workflow that already
// carries every current stage key is left as a member last edited it.
func Upgrade(ctx context.Context, q pipeline.UpgradeStore, workspaceID, ownerID pgtype.UUID) error {
	decl := declaration()
	return pipeline.Upgrade(ctx, q, workspaceID, ownerID, decl, func(workflow db.IssueWorkflow, expectedKeys []string) bool {
		var steps []pipeline.StoredStep
		if err := json.Unmarshal(workflow.Steps, &steps); err != nil {
			return false
		}
		present := make(map[string]bool, len(steps))
		for _, step := range steps {
			present[step.StatusKey] = true
		}
		for _, key := range expectedKeys {
			if !present[key] {
				return true
			}
		}
		return false
	})
}

// store is the slice of the generated query set seeding needs.
var _ pipeline.Store = (*db.Queries)(nil)

var _ pipeline.UpgradeStore = (*db.Queries)(nil)
