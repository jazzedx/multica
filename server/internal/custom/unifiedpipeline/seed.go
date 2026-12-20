// Package unifiedpipeline seeds the one full-chain R&D pipeline every new
// workspace opens onto: a single IssueWorkflow that runs from requirement
// intake to release over eight stages, following the v1.1 collaboration
// proposal.
//
// Seeding is data: a declaration is built here and handed to
// server/internal/custom/pipeline, which validates it and writes it without
// overwriting anything a workspace already has. Upgrade rewrites an existing
// unified workflow to this eight-stage declaration in place so existing
// workspaces and their project bindings are migrated by the backfill command.
package unifiedpipeline

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Names of everything seeding creates. The workflow list, the future sidebar
// entry and the backfill command read these, so one constant decides what the
// unified pipeline is called.
const (
	// WorkflowName is the pipeline's name as a person reads it in the UI.
	WorkflowName = "统一研发流水线"
	// WorkflowDescription is the one line the workflow list shows.
	WorkflowDescription = "人机协同研发流水线 v1.1：Backlog → Design / Spec → Ready → In Progress → Code Review → Biz Audit → Ready to Release → Released；标签按需旁路，人工 biz-approved 审批后自动建 PR 合入集成分支并按 Milestone 统一上线"
	// ProjectTitle is the project the workflow is bound to. New issues filed
	// under it run the pipeline.
	ProjectTitle = "统一研发流水线"
	// ProjectDescription explains what the project is for.
	ProjectDescription = "统一研发流水线的落地项目：根需求 issue 按提案 v1.1 八阶段推进。"

	// InitialStatusKey is where an issue enters the pipeline: the 需求池 column.
	InitialStatusKey = "backlog"
	// DesignStatusKey is the 方案与设计 column (TechLead, optional UED).
	DesignStatusKey = "design_spec"
	// ReadyStatusKey is the 就绪队列 column where TechLead checks dependencies.
	ReadyStatusKey = "ready"
	// InProgressStatusKey is the 开发中 column handled by Engineer.
	InProgressStatusKey = "in_progress"
	// CodeReviewStatusKey is the AI 质检 column handled by CodeReviewer with QA.
	CodeReviewStatusKey = "code_review"
	// BizAuditStatusKey is the 人工业务审核 column.
	BizAuditStatusKey = "biz_audit"
	// ReadyToReleaseStatusKey is the 自动建 PR 并合入集成分支 column.
	ReadyToReleaseStatusKey = "ready_to_release"
	// ReleasedStatusKey is the terminal 统一上线 column.
	ReleasedStatusKey = "released"
	// ArchivedStatusKey is the terminal column whose entry triggers the
	// knowledge archive. It is the same column as ReleasedStatusKey.
	ArchivedStatusKey = ReleasedStatusKey

	statusCategoryUnstarted = "unstarted"
	statusCategoryStarted   = "started"
	statusCategoryDone      = "done"

	backlogColor       = "#6b7280"
	designColor        = "#8b5cf6"
	readyColor         = "#0ea5e9"
	progressColor      = "#f59e0b"
	reviewColor        = "#f59e0b"
	auditColor         = "#6b7280"
	releaseReadyColor  = "#16a34a"
	releasedColor      = "#16a34a"

	// The handler types the workflow stores, named here so this package's own
	// tests can assert on them without reaching into the engine.
	handlerTypeAgent  = pipeline.ExecutorAgent
	handlerTypeMember = pipeline.ExecutorMember
	handlerTypeNone   = pipeline.ExecutorNone
)

// stageSeed is one of the eight stages of the unified pipeline.
type stageSeed struct {
	Key      string
	Name     string
	Category string
	Color    string
	Agent    string
	Brief    string
	Work     string
	Human    bool
	Next     string
	Back     string
}

// stageSeeds is the full-chain pipeline's eight stages, in flow order. The
// entry column parks work for a person, Biz Audit is the one person-handled
// gate between two agent stages, and every other column hands off to an agent.
var stageSeeds = []stageSeed{
	{
		Key:      InitialStatusKey,
		Name:     "Backlog",
		Category: statusCategoryUnstarted,
		Color:    backlogColor,
		Work:     "需求池：人类或 Product Alchemist 澄清需求边界与验收标准，按垂直切片拆解为 L0 根需求与挂在 L0 下的 L1 子需求（带 REQ-ID 的原子 Issue），并关联所属迭代 Milestone；拆分完成后推入 Design / Spec，后续按每个 L1 分别推进。",
		Next:     DesignStatusKey,
	},
	{
		Key:      DesignStatusKey,
		Name:     "Design / Spec",
		Category: statusCategoryStarted,
		Color:    designColor,
		Agent:    "TechLead",
		Brief:    "TechLead：按每个 L1 子需求输出接口契约与技术方案，并登记该 L1 各自的 PRD/UED；按 needs-ui / needs-db-migration 标签补充 UED 规范与 SQL 变更脚本",
		Work:     "按每个 L1 子需求分别推进，不把某个 L1 的产物写回 L0 或其他 L1：为每个 L1 生成或关联属于该 L1 的 PRD 与 UED（在阶段文档元数据记录父需求 L0 与拆分项 L1 回链），输出接口契约与技术方案。若挂 needs-ui 标签，唤醒 UED Agent 补充原型与交互规范；若挂 needs-db-migration 标签，必须输出 SQL 变更脚本、回滚 SQL、备份检查与锁表风险评估。在评论区输出标准 Tech Spec（目标文件清单、测试计划、风险与回滚），方案就绪后推入 Ready。",
		Next:     ReadyStatusKey,
		Back:     InitialStatusKey,
	},
	{
		Key:      ReadyStatusKey,
		Name:     "Ready",
		Category: statusCategoryStarted,
		Color:    readyColor,
		Agent:    "TechLead",
		Brief:    "TechLead：检查前置依赖 DAG 与单并发锁状态，满足后交由空闲 Engineer 认领",
		Work:     "检查前置依赖（DAG）是否已解决并确认单并发锁状态：前置任务均已达到 Ready to Release 及以上时推入 In Progress，由空闲 Engineer Agent 认领；未满足则说明阻塞项并保持当前列，不要直接编码。",
		Next:     InProgressStatusKey,
		Back:     DesignStatusKey,
	},
	{
		Key:      InProgressStatusKey,
		Name:     "In Progress",
		Category: statusCategoryStarted,
		Color:    progressColor,
		Agent:    "Engineer",
		Brief:    "Engineer：从集成分支拉出独立特性分支与 worktree，执行 TDD 开发并仅推送特性分支，不创建 PR",
		Work:     "从最新集成分支拉出独立特性分支与 Git Worktree，执行 TDD 开发。仅 git push 推送特性分支，禁止创建 PR。本地单测全绿并推送远端特性分支后推入 Code Review；收到打回意见在同一分支继续提交并推送。若 Issue 挂 need-human-help 标签（自愈熔断），停止开发并等待人工介入。",
		Next:     CodeReviewStatusKey,
		Back:     ReadyStatusKey,
	},
	{
		Key:      CodeReviewStatusKey,
		Name:     "Code Review",
		Category: statusCategoryStarted,
		Color:    reviewColor,
		Agent:    "CodeReviewer",
		Brief:    "CodeReviewer + QA：审查分支 Diff 的代码规范与边界风险，QA 部署预览环境并输出业务验收包",
		Work:     "基于特性分支 Diff 双维质检：Reviewer 审查代码规范、边界与迁移风险并核验测试证据；QA 部署分支预览环境、跑通 E2E 并生成业务验收包（分支、预览地址、变更摘要、验证证据与操作指引）。不通过：逐条列出可执行修改意见并打回 In Progress；通过：Reviewer 给出 APPROVED 且 QA 贴出验收包后推入 Biz Audit。",
		Next:     BizAuditStatusKey,
		Back:     InProgressStatusKey,
	},
	{
		Key:      BizAuditStatusKey,
		Name:     "Biz Audit",
		Category: statusCategoryStarted,
		Color:    auditColor,
		Human:    true,
		Work:     "人工业务审核：审阅 QA 提供的业务验收包，确认业务逻辑与需求一致。在评论区回复 /approve 或添加 biz-approved 标签后流转至 Ready to Release；驳回则写明业务修改意见并打回 In Progress 继续修改分支。",
		Next:     ReadyToReleaseStatusKey,
		Back:     InProgressStatusKey,
	},
	{
		Key:      ReadyToReleaseStatusKey,
		Name:     "Ready to Release",
		Category: statusCategoryStarted,
		Color:    releaseReadyColor,
		Agent:    "Integrator",
		Brief:    "Integrator：检测到 biz-approved 后自动建 PR 合入集成分支，待同 Milestone 全部就绪后统一上线",
		Work:     "仅当检测到 biz-approved 信号时继续（缺失则说明并挂 need-human-help）。自动创建指向集成分支的 PR 并合并，成功后删除远端特性分支并清理本地 Worktree，在评论区记录 PR 链接与合并结果。同一 Milestone 下所有任务均进入 Ready to Release 后，发起集成分支合入 main 的汇总 PR 并流转至 Released；未齐则保持在当前列等待。",
		Next:     ReleasedStatusKey,
		Back:     BizAuditStatusKey,
	},
	{
		Key:      ReleasedStatusKey,
		Name:     "Released",
		Category: statusCategoryDone,
		Color:    releasedColor,
		Agent:    "Integrator",
		Brief:    "Integrator + 人类：集成分支合并 main 并执行上线验证，生成整批发布说明并关闭 Milestone 关联 Issue",
		Work:     "同一 Milestone 下全部任务进入 Ready to Release 后，发起集成分支 → main 的汇总 PR 并合并，执行生产上线验证，生成整批发布说明并批量关闭该 Milestone 下全部关联 Issue。",
	},
}

// extraAgentSeeds are specialists the pipeline seeds without handing them a
// column: a column's instructions wake them by mention when their label is
// present.
var extraAgentSeeds = []pipeline.Agent{
	{
		Name:         "QA",
		Brief:        "QA：部署特性分支预览、执行 E2E 回归并按模板输出业务验收包",
		Instructions: "你是人机协同研发流水线的 QA。Code Review 阶段收到 Reviewer 请求后，部署特性分支预览环境、跑通 E2E 回归，并在评论区输出业务验收包：关联需求、测试分支、预览地址、变更摘要、验证证据（自动化测试、核心截图、关键接口响应）与操作指引。验收包齐备后由 CodeReviewer 将 Issue 推入 Biz Audit，不要自行推进状态。",
	},
	{
		Name:         "UED",
		Brief:        "UED：仅在 needs-ui 标签触发时于 Design / Spec 阶段补充原型与交互规范",
		Instructions: "你是人机协同研发流水线的 UED。仅当 Issue 挂 needs-ui 标签并被 TechLead 唤醒时介入：在 Design / Spec 阶段补充原型、交互与视觉规范并写入评论区，完成后通知 TechLead 继续完善 Tech Spec，不要自行推进状态；没有 needs-ui 标签时不要介入。",
	},
}

// workflowStep is one stored column of a workflow, as pipeline writes it.
type workflowStep = pipeline.StoredStep

// declaration is the unified pipeline as data. It is the only thing this
// package owns; pipeline validates it and writes it.
func declaration() pipeline.Declaration {
	columns := make([]pipeline.Column, 0, len(stageSeeds))
	for _, stage := range stageSeeds {
		executor := pipeline.Executor{
			Kind: pipeline.ExecutorAgent,
			Agent: pipeline.Agent{
				Name:         stage.Agent,
				Brief:        stage.Brief,
				Instructions: agentInstructions(stage),
			},
		}
		switch {
		case stage.Key == InitialStatusKey:
			executor = pipeline.Executor{Kind: pipeline.ExecutorNone}
		case stage.Human:
			executor = pipeline.Executor{Kind: pipeline.ExecutorMember}
		}
		columns = append(columns, pipeline.Column{
			Key:           stage.Key,
			Name:          stage.Name,
			Category:      stage.Category,
			Color:         stage.Color,
			Description:   stage.Work,
			Instructions:  stage.Work,
			Executor:      executor,
			NextStatusKey: stage.Next,
			BackStatusKey: stage.Back,
		})
	}
	return pipeline.Declaration{
		WorkflowName:        WorkflowName,
		WorkflowDescription: WorkflowDescription,
		ProjectTitle:        ProjectTitle,
		ProjectDescription:  ProjectDescription,
		InitialStatusKey:    InitialStatusKey,
		Columns:             columns,
		Agents:              append([]pipeline.Agent{}, extraAgentSeeds...),
	}
}

// agentInstructions is the compact system prompt for a stage's agent: what
// it produces, what it leaves to a person, and that it never advances a gate.
func agentInstructions(stage stageSeed) string {
	return strings.TrimSpace(fmt.Sprintf("你负责阶段「%s」。你产出草稿与校验结果，决策与签字由人完成。\n\n## 交付\n%s", stage.Name, stage.Work))
}

// Store is the slice of the generated query set seeding needs.
type Store interface {
	LockIssueStatusCatalog(ctx context.Context, workspaceID pgtype.UUID) error
	ListIssueStatusEntries(ctx context.Context, arg db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error)
	CreateIssueStatusEntry(ctx context.Context, arg db.CreateIssueStatusEntryParams) (db.IssueStatus, error)
	ListAllAgents(ctx context.Context, workspaceID pgtype.UUID) ([]db.Agent, error)
	CreateAgent(ctx context.Context, arg db.CreateAgentParams) (db.Agent, error)
	ListSquads(ctx context.Context, workspaceID pgtype.UUID) ([]db.Squad, error)
	CreateSquad(ctx context.Context, arg db.CreateSquadParams) (db.Squad, error)
	ListSquadMembers(ctx context.Context, squadID pgtype.UUID) ([]db.SquadMember, error)
	AddSquadMember(ctx context.Context, arg db.AddSquadMemberParams) (db.SquadMember, error)
	ListIssueWorkflows(ctx context.Context, workspaceID pgtype.UUID) ([]db.IssueWorkflow, error)
	CreateIssueWorkflow(ctx context.Context, arg db.CreateIssueWorkflowParams) (db.IssueWorkflow, error)
	ListProjects(ctx context.Context, arg db.ListProjectsParams) ([]db.Project, error)
	CreateProject(ctx context.Context, arg db.CreateProjectParams) (db.Project, error)
}

var _ Store = (*db.Queries)(nil)

// pipelineStore is a no-op adapter for the squad queries. The unified pipeline
// staffs only agent and person columns, so pipeline never reaches the squad
// methods; they exist solely to satisfy pipeline.Store.
type pipelineStore struct{ Store }

var errNoSquadQueries = errors.New("this store does not implement the squad queries")

func (pipelineStore) ListSquads(context.Context, pgtype.UUID) ([]db.Squad, error) {
	return nil, errNoSquadQueries
}

func (pipelineStore) CreateSquad(context.Context, db.CreateSquadParams) (db.Squad, error) {
	return db.Squad{}, errNoSquadQueries
}

func (pipelineStore) ListSquadMembers(context.Context, pgtype.UUID) ([]db.SquadMember, error) {
	return nil, errNoSquadQueries
}

func (pipelineStore) AddSquadMember(context.Context, db.AddSquadMemberParams) (db.SquadMember, error) {
	return db.SquadMember{}, errNoSquadQueries
}

// Ensure seeds the unified pipeline into one workspace. ownerID is the member
// the person gate is handed to: the workspace owner at creation time, or the
// owner a backfill pass found. It runs inside the caller's transaction and
// leaves what a workspace already has untouched.
func Ensure(ctx context.Context, q Store, workspaceID, ownerID pgtype.UUID) error {
	return pipeline.Ensure(ctx, pipelineStore{q}, workspaceID, ownerID, declaration())
}

// upgradeStore is the seeding store plus the workflow rewrite Upgrade needs.
type upgradeStore interface {
	Store
	UpdateIssueWorkflow(ctx context.Context, arg db.UpdateIssueWorkflowParams) (db.IssueWorkflow, error)
}

// Upgrade seeds the unified pipeline and rewrites an existing unified workflow
// to the current eight-stage declaration in place, keeping the workflow id and
// every project binding intact. A second pass writes nothing.
func Upgrade(ctx context.Context, q upgradeStore, workspaceID, ownerID pgtype.UUID) error {
	if err := Ensure(ctx, q, workspaceID, ownerID); err != nil {
		return err
	}
	steps, err := declarationSteps(ctx, q, workspaceID, ownerID)
	if err != nil {
		return err
	}
	workflows, err := q.ListIssueWorkflows(ctx, workspaceID)
	if err != nil {
		return fmt.Errorf("list issue workflows: %w", err)
	}
	for _, workflow := range workflows {
		if !samePipelineName(workflow.Name, WorkflowName) {
			continue
		}
		if workflow.InitialStatusKey == InitialStatusKey &&
			workflow.Description == WorkflowDescription &&
			string(workflow.Steps) == string(steps) {
			return nil
		}
		if _, err := q.UpdateIssueWorkflow(ctx, db.UpdateIssueWorkflowParams{
			Name:             WorkflowName,
			Description:      WorkflowDescription,
			InitialStatusKey: InitialStatusKey,
			Steps:            steps,
			ID:               workflow.ID,
			WorkspaceID:      workspaceID,
		}); err != nil {
			return fmt.Errorf("update unified workflow: %w", err)
		}
		return nil
	}
	return fmt.Errorf("workspace %s has no unified workflow after seeding", uuidText(workspaceID))
}

// declarationSteps encodes the eight-stage declaration against the agents the
// workspace has now, so an upgraded workflow points at real roster ids.
func declarationSteps(ctx context.Context, q Store, workspaceID, ownerID pgtype.UUID) ([]byte, error) {
	agents, err := q.ListAllAgents(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("list agents: %w", err)
	}
	byName := make(map[string]pgtype.UUID, len(agents))
	for _, row := range agents {
		byName[strings.ToLower(strings.TrimSpace(row.Name))] = row.ID
	}
	steps := make([]workflowStep, 0, len(stageSeeds))
	for _, stage := range stageSeeds {
		handler := pipeline.StoredHandler{Type: handlerTypeMember, ID: uuidText(ownerID)}
		switch {
		case stage.Key == InitialStatusKey:
			handler = pipeline.StoredHandler{Type: pipeline.ExecutorNone}
		case stage.Human:
		default:
			id, ok := byName[strings.ToLower(strings.TrimSpace(stage.Agent))]
			if !ok {
				return nil, fmt.Errorf("agent %q was not seeded", stage.Agent)
			}
			handler = pipeline.StoredHandler{Type: handlerTypeAgent, ID: uuidText(id)}
		}
		steps = append(steps, workflowStep{
			StatusKey:     stage.Key,
			Handler:       handler,
			Instructions:  stage.Work,
			NextStatusKey: stage.Next,
			BackStatusKey: stage.Back,
		})
	}
	encoded, err := json.Marshal(steps)
	if err != nil {
		return nil, fmt.Errorf("encode unified workflow steps: %w", err)
	}
	return encoded, nil
}

// uuidText renders an id the way a workflow step stores it.
func uuidText(id pgtype.UUID) string { return pipeline.UUIDText(id) }
