// Package linearflow seeds an independent six-stage linear R&D pipeline:
// 待办 → 方案设计 → 开发 → 业务测试 → 审核 → 代码合并.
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
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Names of everything seeding creates. They stay distinct from unifiedpipeline
// (CUST-11) so a workspace can hold both pipelines without sharing a workflow,
// project or agent name.
const (
	// WorkflowName is the pipeline's name as a person reads it in the UI.
	WorkflowName = "线性研发流水线"
	// WorkflowDescription is the one line the workflow list shows.
	WorkflowDescription = "待办→方案设计→开发→业务测试→审核→代码合并的六阶段线性研发流水线：智能体执行、每步人工确认、可跳过指定环节"
	// ProjectTitle is the project the workflow is bound to. New issues filed
	// under it run the pipeline.
	ProjectTitle = "线性研发流水线"
	// ProjectDescription explains what the project is for.
	ProjectDescription = "线性研发流水线的落地项目：根需求 issue 按六阶段线性推进。"
)

// Status keys of the six stages. The first and last columns reuse built-in
// status keys so an issue enters at 待办 (todo) and finishes at done/cancelled.
// TestStatusKey reuses unifiedpipeline's 业务测试 status key: workspace status
// names are unique, so a second workflow either shares that status or fails to
// seed the name in a workspace that already runs the unified pipeline.
const (
	InitialStatusKey   = "todo"
	DesignStatusKey    = "flow_design"
	DevStatusKey       = "flow_dev"
	TestStatusKey      = "stage_4"
	ReviewStatusKey    = "flow_review"
	MergeStatusKey     = "flow_merge"
	DoneStatusKey      = "done"
	CancelledStatusKey = "cancelled"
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

// Agent names. Prefixed with Flow so a workspace carrying unifiedpipeline and
// this pipeline does not reuse a station agent under the same name.
const (
	designAgent = "FlowDesigner"
	devAgent    = "FlowDeveloper"
	testAgent   = "FlowTester"
	mergeAgent  = "FlowMerger"
)

type stageColumn struct {
	Key       string
	Name      string
	Category  string
	Color     string
	Work      string
	Agent     string
	AgentLine string
	Confirm   bool
	Skippable bool
	Next      string
	Back      string
}

// stageColumns are the six stages plus the two terminal built-in columns, in
// board order. The agent stages hold after their run and the design, test and
// review stages may be skipped when confirming the previous stage.
var stageColumns = []stageColumn{
	{
		Key:      InitialStatusKey,
		Name:     "待办",
		Category: categoryUnstarted,
		Color:    todoColor,
		Work:     "新需求进入待办，由负责人确认后进入方案设计。",
		Next:     DesignStatusKey,
	},
	{
		Key:       DesignStatusKey,
		Name:      "方案设计",
		Category:  categoryStarted,
		Color:     designColor,
		Work:      "输出方案设计：范围边界、技术方案、影响面与实施步骤。",
		Agent:     designAgent,
		AgentLine: "输出方案设计文档、影响范围与实施步骤",
		Confirm:   true,
		Skippable: true,
		Next:      DevStatusKey,
	},
	{
		Key:       DevStatusKey,
		Name:      "开发",
		Category:  categoryStarted,
		Color:     devColor,
		Work:      "按已确认的方案实现代码与单元测试，记录变更文件与自测结果。",
		Agent:     devAgent,
		AgentLine: "按方案实现代码与单元测试并记录自测结果",
		Confirm:   true,
		Next:      TestStatusKey,
		Back:      DesignStatusKey,
	},
	{
		Key:       TestStatusKey,
		Name:      "业务测试",
		Category:  categoryStarted,
		Color:     testColor,
		Work:      "按验收标准执行业务场景测试与回归，记录用例、结果与缺陷。",
		Agent:     testAgent,
		AgentLine: "执行业务场景测试与回归并记录验证结果",
		Confirm:   true,
		Skippable: true,
		Next:      ReviewStatusKey,
		Back:      DevStatusKey,
	},
	{
		Key:       ReviewStatusKey,
		Name:      "审核",
		Category:  categoryStarted,
		Color:     reviewColor,
		Work:      "人工审核交付物与测试结论，通过后进入代码合并。",
		Skippable: true,
		Next:      MergeStatusKey,
		Back:      TestStatusKey,
	},
	{
		Key:       MergeStatusKey,
		Name:      "代码合并",
		Category:  categoryStarted,
		Color:     mergeColor,
		Work:      "完成代码合并并记录合并结果与影响。",
		Agent:     mergeAgent,
		AgentLine: "完成代码合并并记录合并结果",
		Confirm:   true,
		Next:      DoneStatusKey,
		Back:      ReviewStatusKey,
	},
	{
		Key:      DoneStatusKey,
		Name:     "Done",
		Category: categoryDone,
		Color:    doneColor,
		Work:     "流程完成。",
	},
	{
		Key:      CancelledStatusKey,
		Name:     "Cancelled",
		Category: categoryClosed,
		Color:    closedColor,
		Work:     "流程取消。",
	},
}

// declaration is the linear pipeline as data. It is the only thing this
// package owns; pipeline validates it and writes it.
func declaration() pipeline.Declaration {
	columns := make([]pipeline.Column, 0, len(stageColumns))
	for _, stage := range stageColumns {
		executor := pipeline.Executor{Kind: pipeline.ExecutorNone}
		if stage.Agent != "" {
			executor = pipeline.Executor{
				Kind: pipeline.ExecutorAgent,
				Agent: pipeline.Agent{
					Name:         stage.Agent,
					Brief:        stage.AgentLine,
					Instructions: agentInstructions(stage),
				},
			}
		} else if stage.Key == ReviewStatusKey {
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
			NextStatusKey:        stage.Next,
			BackStatusKey:        stage.Back,
		})
	}
	return pipeline.Declaration{
		WorkflowName:        WorkflowName,
		WorkflowDescription: WorkflowDescription,
		ProjectTitle:        ProjectTitle,
		ProjectDescription:  ProjectDescription,
		InitialStatusKey:    InitialStatusKey,
		ReuseNamedStatuses:  true,
		Columns:             columns,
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

// store is the slice of the generated query set seeding needs.
var _ pipeline.Store = (*db.Queries)(nil)
