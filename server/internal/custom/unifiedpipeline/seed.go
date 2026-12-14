// Package unifiedpipeline seeds the one full-chain R&D pipeline every new
// workspace opens onto: a single IssueWorkflow that runs from customer research
// through knowledge capture. It reuses the nine-station base — agent station
// alternating with person gate, G1-G9 human gates — and appends an archive
// block, so the whole chain is one status spine for a root requirement issue.
//
// The four stage blocks the UI folds into are groups of this workflow's column
// keys, not separate workflows; this package owns the columns that make those
// groups possible. Seeding is data: a declaration is built here and handed to
// server/internal/custom/pipeline, which validates it and writes it without
// overwriting anything a workspace already has.
package unifiedpipeline

import (
	"context"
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
	WorkflowDescription = "从客户调研到知识沉淀的全链路研发流水线：智能体产出、人工门禁放行、发布后归档沉淀"
	// ProjectTitle is the project the workflow is bound to. New issues filed
	// under it run the pipeline.
	ProjectTitle = "统一研发流水线"
	// ProjectDescription explains what the project is for.
	ProjectDescription = "统一研发流水线的落地项目：根需求 issue 作为状态脊柱，按客户调研与需求、研发、上线、知识沉淀四块推进。"

	// InitialStatusKey is where an issue enters the pipeline: the first station.
	// It matches the nine-station key so backfill maps old workspaces by key.
	InitialStatusKey = "station_1"
	// ReleasedStatusKey is the released terminal of the release block.
	ReleasedStatusKey = "released"
	// ArchiveSummaryKey is the agent column that gathers the run's artifacts.
	ArchiveSummaryKey = "archive_summary"
	// ArchiveConfirmKey is the human confirmation gate for the archive.
	ArchiveConfirmKey = "archive_confirm"
	// ArchivedStatusKey is the agent terminal after the archive gate. The
	// trailing agent column is required: a person column that ends the pipeline
	// fails pipeline.Validate and would not read as a gate in the workbench.
	ArchivedStatusKey = "archived"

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

// stationSeed is one of the nine base stations and the gate that confirms it:
// two columns, an agent station followed by a person gate. The names and keys
// match the nine-station pipeline so agents and statuses are shared with it and
// a backfill maps old rows by key.
type stationSeed struct {
	Number    int
	Name      string
	GateName  string
	Agent     string
	Brief     string
	Work      string
	GateCheck string
}

// stationSeeds is the full-chain pipeline's nine-station base, in flow order.
var stationSeeds = []stationSeed{
	{Number: 1, Name: "需求调研", GateName: "G1 材料确认", Agent: "Researcher", Brief: "汇总竞品、访谈与问卷证据，产出调研报告草稿供人工确认", Work: "调研需求、收集一线证据，产出调研报告草稿与需求池初筛表，结论须可追溯来源。", GateCheck: "确认调研材料可信、来源完整、排除项明确。通过后放行需求拆分前的下一站。"},
	{Number: 2, Name: "产品分析", GateName: "G2 范围确认", Agent: "ProductAnalyst", Brief: "竞品分析、方案草稿、可行性初判与优先级建议", Work: "做产品分析与可行性预判，产出方案草稿、初判清单与优先级建议，候选风险不得写成结论。", GateCheck: "确认方案可行、范围与排除项明确、优先级有依据、阻塞候选点已会商。"},
	{Number: 3, Name: "PRD 定稿", GateName: "G3 PRD 确认", Agent: "PRDWriter", Brief: "撰写 PRD 骨架、异常流与 Given-When-Then 验收标准", Work: "撰写并定稿 PRD：核心与异常流程、逐条规则配验收标准、非功能六项齐全。", GateCheck: "确认 PRD 可冻结：规则无悬而未决、每条规则有验收标准、术语一致。"},
	{Number: 4, Name: "UED 设计", GateName: "G4 设计确认", Agent: "Designer", Brief: "交互稿草稿与空/加载/异常/边界状态穷举", Work: "产出交互草稿与状态穷举清单，逐条对应 PRD 规则，缺失状态显式标注。", GateCheck: "确认四类状态齐全、交互与规则逐条对应、使用既有设计 token。"},
	{Number: 5, Name: "架构与契约", GateName: "G5 契约确认", Agent: "Architect", Brief: "架构设计、版本化 API 契约、数据模型与 ADR 草稿", Work: "完成架构设计并产出可版本化接口契约草稿，附数据模型、ADR 与一致性检查。", GateCheck: "确认契约可冻结：已版本化、覆盖核心规则、字段类型一致、数据模型与契约一致。"},
	{Number: 6, Name: "需求拆分", GateName: "G6 粒度确认", Agent: "Splitter", Brief: "按模块边界拆任务卡，标验收标准与依赖，出排期草案", Work: "拆成可独立验收的子任务并排期，每张卡带验收标准、依赖、契约引用与估算依据。", GateCheck: "确认任务可估算、依赖无环、并行项与关键路径已标、估算有依据。"},
	{Number: 7, Name: "开发", GateName: "G7 提测确认", Agent: "Developer", Brief: "按任务卡与冻结契约实现代码与单元测试，记录自测结果", Work: "按任务卡与冻结契约开发并自测，记录实际执行的命令与结果；契约要改就回流。", GateCheck: "确认可提测：实现与契约一致、单测覆盖验收标准、自测命令实际执行并留记录。"},
	{Number: 8, Name: "测试联调", GateName: "G8 验收确认", Agent: "Tester", Brief: "从 PRD 与契约生成测试用例并回归，比对契约一致性", Work: "执行测试与联调：用例覆盖核心规则与异常流，实际执行并记录，缺陷标注回流工位。", GateCheck: "确认验收通过：用例覆盖核心规则、脚本实际执行、契约与实现已比对、缺陷已收敛或有计划。"},
	{Number: 9, Name: "发布复盘", GateName: "G9 发布确认", Agent: "Releaser", Brief: "核对发布检查清单，生成复盘纪要与可跟踪的改进项", Work: "核对发布检查清单并出复盘：目标达成、问题根因、可跟踪的改进项。", GateCheck: "确认可归档：清单逐项有证据、监控无未处理告警、改进项已标注回流工位与负责人建议。"},
}

// workflowStep is one stored column of a workflow, as pipeline writes it.
type workflowStep = pipeline.StoredStep

func stationKey(number int) string { return fmt.Sprintf("station_%d", number) }

func gateKey(number int) string { return fmt.Sprintf("gate_%d", number) }

// declaration is the unified pipeline as data. It is the only thing this
// package owns; pipeline validates it and writes it. The archive block ends on
// an agent column so the archive confirmation reads as a gate and the whole
// declaration passes pipeline.Validate.
func declaration() pipeline.Declaration {
	columns := make([]pipeline.Column, 0, len(stationSeeds)*2+4)
	for _, station := range stationSeeds {
		columns = append(columns,
			pipeline.Column{
				Key:          stationKey(station.Number),
				Name:         station.Name,
				Category:     statusCategoryStarted,
				Color:        stationColor,
				Description:  station.Work,
				Instructions: station.Work,
				Executor: pipeline.Executor{
					Kind: pipeline.ExecutorAgent,
					Agent: pipeline.Agent{
						Name:         station.Agent,
						Brief:        station.Brief,
						Instructions: agentInstructions(station),
					},
				},
			},
			pipeline.Column{
				Key:          gateKey(station.Number),
				Name:         station.GateName,
				Category:     statusCategoryStarted,
				Color:        gateColor,
				Description:  station.GateCheck,
				Instructions: station.GateCheck,
				Executor:     pipeline.Executor{Kind: pipeline.ExecutorMember},
			},
		)
	}
	columns = append(columns,
		pipeline.Column{
			Key:          ReleasedStatusKey,
			Name:         "已发布",
			Category:     statusCategoryDone,
			Color:        releasedColor,
			Description:  "九道门禁全部通过，需求已发布；复盘改进项已回流到对应工位跟踪。",
			Instructions: "九道门禁全部通过，需求已发布；复盘改进项已回流到对应工位跟踪。",
			Executor: pipeline.Executor{
				Kind:  pipeline.ExecutorAgent,
				Agent: pipeline.Agent{Name: "Releaser", Brief: "发布负责人，确认发布完成后进入沉淀", Instructions: "发布已确认。汇总发布结果，交给知识沉淀。"},
			},
		},
		pipeline.Column{
			Key:          ArchiveSummaryKey,
			Name:         "产物汇总",
			Category:     statusCategoryStarted,
			Color:        archiveColor,
			Description:  "汇总各阶段产物与门禁记录，生成沉淀文档草稿。",
			Instructions: "汇总各阶段产物与九道门禁记录，生成沉淀文档草稿；内容留待人工确认。",
			Executor: pipeline.Executor{
				Kind:  pipeline.ExecutorAgent,
				Agent: pipeline.Agent{Name: "Archivist", Brief: "汇总需求各阶段产物与门禁记录，生成沉淀文档草稿", Instructions: "你是知识沉淀归档员。汇总根需求各阶段产物与门禁记录，生成沉淀文档草稿；文档内容与归档决定留待人工确认。不要自行推进归档门禁。"},
			},
		},
		pipeline.Column{
			Key:          ArchiveConfirmKey,
			Name:         "归档确认",
			Category:     statusCategoryStarted,
			Color:        gateColor,
			Description:  "工作区管理员或项目负责人确认沉淀文档，放行归档。",
			Instructions: "确认沉淀文档汇总完整、产物与门禁记录齐全；通过后放行归档。",
			Executor:     pipeline.Executor{Kind: pipeline.ExecutorMember},
		},
		pipeline.Column{
			Key:          ArchivedStatusKey,
			Name:         "沉淀完成",
			Category:     statusCategoryDone,
			Color:        releasedColor,
			Description:  "沉淀文档已归档，需求全链路完成。",
			Instructions: "沉淀文档已归档，需求从客户调研到知识沉淀的全链路完成。",
			Executor: pipeline.Executor{
				Kind:  pipeline.ExecutorAgent,
				Agent: pipeline.Agent{Name: "Archivist", Brief: "汇总需求各阶段产物与门禁记录，生成沉淀文档草稿", Instructions: "你是知识沉淀归档员。文档已确认，完成归档并结束流水线。"},
			},
		},
	)
	return pipeline.Declaration{
		WorkflowName:        WorkflowName,
		WorkflowDescription: WorkflowDescription,
		ProjectTitle:        ProjectTitle,
		ProjectDescription:  ProjectDescription,
		InitialStatusKey:    InitialStatusKey,
		Columns:             columns,
	}
}

// agentInstructions is the compact system prompt for a station's agent: what
// it produces, what it leaves to a person, and that it never advances a gate.
func agentInstructions(station stationSeed) string {
	return strings.TrimSpace(fmt.Sprintf("你负责工位「%s」。你产出草稿与校验结果，决策与签字由人完成。\n\n## 交付\n%s\n\n不要自行推进门禁——门禁由人确认。", station.Name, station.Work))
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
	ListSquadMembers(ctx context.Context, workspaceID pgtype.UUID) ([]db.SquadMember, error)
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

// uuidText renders an id the way a workflow step stores it.
func uuidText(id pgtype.UUID) string { return pipeline.UUIDText(id) }
