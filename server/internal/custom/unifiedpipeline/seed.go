// Package unifiedpipeline seeds the one full-chain R&D pipeline every new
// workspace opens onto: a single IssueWorkflow that runs from requirement
// clarification to retrospective knowledge capture over eight stages.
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
	WorkflowDescription = "从需求澄清/拆分到复盘沉淀的八阶段研发流水线：智能体产出、人工审核把关、产物汇总上线"
	// ProjectTitle is the project the workflow is bound to. New issues filed
	// under it run the pipeline.
	ProjectTitle = "统一研发流水线"
	// ProjectDescription explains what the project is for.
	ProjectDescription = "统一研发流水线的落地项目：根需求 issue 按八阶段推进。"

	// InitialStatusKey is where an issue enters the pipeline: the first stage.
	InitialStatusKey = "stage_1"
	// ReleasedStatusKey is the 合并/上线 column.
	ReleasedStatusKey = "stage_7"
	// ArchiveSummaryKey is the 产物汇总 column.
	ArchiveSummaryKey = "stage_5"
	// ArchiveConfirmKey is the 人工审核 column.
	ArchiveConfirmKey = "stage_6"
	// ReviewGateKey is the approval gate folded behind the 人工审核 stage.
	ReviewGateKey = "stage_6_review"
	// ArchivedStatusKey is the terminal 复盘(知识沉淀) column.
	ArchivedStatusKey = "stage_8"

	stationColor  = "#2563eb"
	gateColor     = "#6b7280"
	releasedColor = "#16a34a"
	archiveColor  = "#7c3aed"

	statusCategoryStarted = "started"
	statusCategoryDone    = "done"

	// The handler types the workflow stores, named here so this package's own
	// tests can assert on them without reaching into the engine.
	handlerTypeAgent  = pipeline.ExecutorAgent
	handlerTypeMember = pipeline.ExecutorMember
)

// stageSeed is one of the eight stages of the unified pipeline. Seven stages
// are handed to an agent; the 人工审核 stage is handed to a person and is read
// as the workflow's one approval gate.
type stageSeed struct {
	Number int
	Name   string
	Agent  string
	Brief  string
	Work   string
	Human  bool
}

// stageSeeds is the full-chain pipeline's eight stages, in flow order.
var stageSeeds = []stageSeed{
	{Number: 1, Name: "需求澄清/拆分(UED按需)", Agent: "Clarifier", Brief: "澄清需求边界并按需协同 UED，拆分可独立交付的需求项", Work: "需求澄清与拆分：澄清范围边界、识别开放问题，按需协同 UED 产出交互稿，并拆分为可独立验收的需求项。"},
	{Number: 2, Name: "开发方案设计", Agent: "Architect", Brief: "输出开发方案、架构/契约与数据模型设计", Work: "开发方案设计：产出架构设计、版本化接口契约、数据模型与 ADR 草案，确认方案可落地。"},
	{Number: 3, Name: "开发/单元测试", Agent: "Developer", Brief: "按方案实现代码并补齐单元测试，记录自测结果", Work: "开发与单元测试：按已确认方案实现代码与单元测试，覆盖正常路径、边界条件与异常路径，记录实际执行的命令与结果。"},
	{Number: 4, Name: "业务测试", Agent: "Tester", Brief: "执行业务场景测试与回归，记录缺陷与验证结果", Work: "业务测试：按需求验收标准执行业务场景测试与回归，记录测试结果与缺陷回流。"},
	{Number: 5, Name: "产物汇总（测试截图/修改文件清单/遗留问题）", Agent: "Archivist", Brief: "汇总测试截图、修改文件清单与遗留问题", Work: "产物汇总：整理本需求的测试截图、修改文件清单与遗留问题，作为人工审核的输入。"},
	{Number: 6, Name: "人工审核", Human: true, Work: "人工审核：核验产物汇总中的测试截图、修改文件清单与遗留问题，通过后放行合并上线，或退回修改。"},
	{Number: 7, Name: "合并/上线", Agent: "Releaser", Brief: "合并代码并完成上线发布与验证", Work: "合并/上线：完成代码合并、上线发布与发布后验证，记录上线结果。"},
	{Number: 8, Name: "复盘(知识沉淀)", Agent: "Archivist", Brief: "完成复盘并沉淀可复用的知识文档", Work: "复盘与知识沉淀：总结目标达成、问题根因与可跟踪的改进项，归档沉淀文档供后续复用。"},
}

// workflowStep is one stored column of a workflow, as pipeline writes it.
type workflowStep = pipeline.StoredStep

func stageKey(number int) string { return fmt.Sprintf("stage_%d", number) }

// declaration is the unified pipeline as data. It is the only thing this
// package owns; pipeline validates it and writes it.
func declaration() pipeline.Declaration {
	columns := make([]pipeline.Column, 0, len(stageSeeds))
	for _, stage := range stageSeeds {
		category := statusCategoryStarted
		color := stationColor
		switch stage.Number {
		case 6:
			color = gateColor
		case 7:
			color = releasedColor
		case 8:
			category = statusCategoryDone
			color = archiveColor
		}
		executor := pipeline.Executor{
			Kind: pipeline.ExecutorAgent,
			Agent: pipeline.Agent{
				Name:         stage.Agent,
				Brief:        stage.Brief,
				Instructions: agentInstructions(stage),
			},
		}
		if stage.Human {
			executor = pipeline.Executor{Kind: pipeline.ExecutorMember}
		}
		columns = append(columns, pipeline.Column{
			Key:          stageKey(stage.Number),
			Name:         stage.Name,
			Category:     category,
			Color:        color,
			Description:  stage.Work,
			Instructions: stage.Work,
			Executor:     executor,
		})
	}
	return pipeline.Declaration{
		WorkflowName:        WorkflowName,
		WorkflowDescription: WorkflowDescription,
		ProjectTitle:        ProjectTitle,
		ProjectDescription:  ProjectDescription,
		InitialStatusKey:    InitialStatusKey,
		Columns:             columns,
	}
}

// agentInstructions is the compact system prompt for a stage's agent: what
// it produces, what it leaves to a person, and that it never advances a gate.
func agentInstructions(stage stageSeed) string {
	return strings.TrimSpace(fmt.Sprintf("你负责阶段「%s」。你产出草稿与校验结果，决策与签字由人完成。\n\n## 交付\n%s\n\n不要自行推进人工审核——由人确认。", stage.Name, stage.Work))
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
// every human gate is handed to: the workspace owner at creation time, or the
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
		if !stage.Human {
			id, ok := byName[strings.ToLower(strings.TrimSpace(stage.Agent))]
			if !ok {
				return nil, fmt.Errorf("agent %q was not seeded", stage.Agent)
			}
			handler = pipeline.StoredHandler{Type: handlerTypeAgent, ID: uuidText(id)}
		}
		steps = append(steps, workflowStep{
			StatusKey:    stageKey(stage.Number),
			Handler:      handler,
			Instructions: stage.Work,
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
