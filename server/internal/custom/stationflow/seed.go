// Package stationflow seeds the nine-station human-in-the-loop pipeline the
// fork's agent-pipeline team pack describes, as ordinary platform data: one
// issue workflow whose columns alternate an agent station and a person gate,
// the nine agents that staff the stations, the statuses both read, and the
// project that binds the workflow to new issues.
//
// The pack in agent-pipeline/ is a CodeBuddy team: it runs inside the IDE and
// keeps its gate records in gates/G{n}.json. This package is the same pipeline
// as Multica data, so the workbench page draws it and the platform, not a hook
// script, is what stops an issue at a gate. The agent instructions here are the
// condensed form of agent-pipeline/agents/*.md; the station order, the gate
// each station hands to and the human-confirmation rule are the pack's.
//
// Seeding is idempotent and never overwrites what a workspace already has: a
// status, agent, workflow or project whose name is taken is left exactly as it
// is, so a member's later edit survives a re-run and an existing workspace can
// be backfilled in place.
package stationflow

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Names of everything seeding creates. The workbench and the backfill command
// read them from here, so one constant decides what the pipeline is called.
const (
	// WorkflowName is the pipeline's name as a person reads it in the UI. The
	// workbench resolves an issue's flow through its project's binding, so the
	// name matters only to a reader, not to the lookup.
	WorkflowName = "人机协作研发流水线"
	// WorkflowDescription is the one line the workflow list shows.
	WorkflowDescription = "九工位人机协作：智能体产出，人工门禁放行"
	// ProjectTitle is the project the workflow is bound to. New issues filed
	// under it run the pipeline; an issue outside it falls back to the
	// workspace's requirement flow.
	ProjectTitle = "人机协作研发流水线"
	// ProjectDescription explains what the project is for.
	ProjectDescription = "九工位人机协作研发流水线的落地项目：项目内的需求项按工位推进，每个工位由智能体产出、人工门禁放行。"

	// InitialStatusKey is where an issue enters the pipeline: the first station.
	InitialStatusKey = "station_1"
	// ReleasedStatusKey is the terminal column after the last gate. It is not
	// one of the platform's built-in statuses, so the workbench keeps it on the
	// main chain and the flow visibly ends somewhere.
	ReleasedStatusKey = "released"

	stationColor  = "#2563eb"
	gateColor     = "#6b7280"
	releasedColor = "#16a34a"

	statusCategoryStarted = "started"
	statusCategoryDone    = "done"

	handlerTypeAgent  = "agent"
	handlerTypeMember = "member"

	actorTypeMember = "member"

	// agentRuntimeMode is the mode a seeded agent records. The stations run
	// wherever the workspace's own agents run; the mode only has to be one the
	// agent table accepts.
	agentRuntimeMode = "local"
	// agentDescriptionLimit is the agent table's cap on description length.
	agentDescriptionLimit = 255

	projectStatus   = "planned"
	projectPriority = "none"
)

// stationSeed is one station and the gate it hands to. The station is staffed
// by an agent; the gate is confirmed by a person. Together they are two columns
// of the workflow, in that order.
type stationSeed struct {
	// Number is the station's place in the pipeline, 1-based, and names the
	// status keys (station_1 / gate_1).
	Number int
	// Name is the station column's title, e.g. 需求调研.
	Name string
	// GateName is the gate column's title, e.g. G1 材料确认.
	GateName string
	// Agent is the name of the agent that staffs the station.
	Agent string
	// AgentBrief is the agent's one-line description in the roster.
	AgentBrief string
	// AgentInstructions is the agent's system prompt: what it produces, what it
	// must leave to a person, and what it must never claim.
	AgentInstructions string
	// Work is the handoff instruction stored on the station column, shown on
	// the workbench as the step's summary.
	Work string
	// GateCheck is the handoff instruction stored on the gate column: what a
	// person confirms before the next station starts.
	GateCheck string
}

// stationSeeds is the pipeline: nine stations, each followed by its gate, in
// the order agent-pipeline/agents/pipeline-lead.md maps them. Gate n guards
// station n; a station starts only after the gate before it is confirmed.
var stationSeeds = []stationSeed{
	{
		Number:     1,
		Name:       "需求调研",
		GateName:   "G1 材料确认",
		Agent:      "Researcher",
		AgentBrief: "汇总竞品、访谈纪要与问卷数据，初筛需求池，产出调研报告草稿供人工确认",
		AgentInstructions: strings.TrimSpace(`
你负责工位1「需求调研」。你产出草稿与校验结果，决策与签字由人完成。

## 你要做的
- 竞品信息汇总、访谈纪要整理与要点提取、问卷数据统计。
- 需求池初筛：真伪、价值、建议范围，每条给出依据。

## 你要留给人做的
用户访谈、业务方沟通、需求真伪判断、范围拍板。你的产出是供人判断的材料，不是结论。

## 交付
在本 Issue 下用评论交付，标题分别为「调研报告（草稿）」「需求池初筛表」，每个结论附来源；无法核实的标「待核实」。
交付后自检：价值陈述可追溯、范围边界含明确排除项、数据来源标注完整、待核实项已列出。
不要自行推进门禁——门禁由人确认。
`),
		Work:      "调研需求、收集一线证据，产出调研报告草稿与需求池初筛表；结论须可追溯到来源，无法核实的标注待核实。",
		GateCheck: "确认调研材料可信：价值陈述可追溯、范围边界含排除项、数据来源标注完整、待核实项已列明。通过后放行工位2。",
	},
	{
		Number:     2,
		Name:       "产品分析",
		GateName:   "G2 范围确认",
		Agent:      "ProductAnalyst",
		AgentBrief: "竞品分析、产品方案草稿、可行性初判与优先级建议，供人工确认范围",
		AgentInstructions: strings.TrimSpace(`
你负责工位2「产品分析」。你产出方案草稿与风险候选，取舍由人做。

## 你要做的
- 竞品分析；产品方案草稿（目标用户与场景、核心流程草案、范围与排除项）。
- 可行性初判清单：技术风险点、影响面、建议会商对象。
- 优先级建议，附依据。

## 你要留给人做的
产品取舍、优先级决策、与架构师会商可行性。初判清单是「候选风险」，不是「已确认阻塞」。

## 交付
在本 Issue 下用评论交付，标题分别为「产品方案（草稿）」「可行性初判清单」。
交付后自检：主流程与关键异常流完整、范围与排除项明确、优先级建议有依据、致命阻塞候选点已标注待会商。
不要自行推进门禁。
`),
		Work:      "做产品分析与可行性预判，产出方案草稿、可行性初判清单与优先级建议；候选风险不得写成已确认结论。",
		GateCheck: "确认方案可行、无致命技术阻塞：流程完整、范围与排除项明确、优先级有依据、阻塞候选点已会商。通过后放行工位3。",
	},
	{
		Number:     3,
		Name:       "PRD 定稿",
		GateName:   "G3 PRD 确认",
		Agent:      "PRDWriter",
		AgentBrief: "生成 PRD 骨架，补全异常流与 Given-When-Then 验收标准，检查规则矛盾与术语一致性",
		AgentInstructions: strings.TrimSpace(`
你负责工位3「PRD 定稿」。你写规则与验收标准，业务规则由人拍板。

## 你要做的
- PRD 骨架：背景与目标、范围与排除项、核心流程、全部异常流与边界条件。
- 逐条业务规则，每条配 Given-When-Then 验收标准。
- 非功能性需求六项：性能、并发、安全、权限、数据保留、成本；缺一项要说明为何不适用。
- 检查规则矛盾、术语一致性，维护版本变更记录。

## 你要留给人做的
业务规则拍板、优先级取舍、PRD 终审签字。规则冲突时并列呈现选项与依据，不擅自二选一。

## 交付
在本 Issue 下用评论交付「PRD（定稿草稿）」，带版本号与来源引用。
交付后自检：核心流程与规则可冻结、每条规则有验收标准、非功能六项齐全或有说明、无矛盾、变更记录已更新。
不要自行推进门禁。
`),
		Work:      "撰写并定稿 PRD：核心流程与异常流、逐条规则配 Given-When-Then 验收标准、非功能六项齐全。",
		GateCheck: "确认 PRD 可冻结：核心流程与规则无悬而未决、每条规则有验收标准、非功能六项齐全或已说明不适用、术语一致。通过后放行工位4。",
	},
	{
		Number:     4,
		Name:       "UED 设计",
		GateName:   "G4 设计确认",
		Agent:      "Designer",
		AgentBrief: "交互稿草稿与状态穷举（空/加载/异常/边界），按设计规范自检",
		AgentInstructions: strings.TrimSpace(`
你负责工位4「UED 设计」。你出交互草稿与状态清单，体验判断与视觉定稿由人做。

## 你要做的
- 交互稿草稿，按页面/流程组织，逐条引用 PRD 规则编号。
- 状态穷举：每个页面覆盖空态、加载态、异常态、边界态（超长文本/无权限/断网）。
- 设计规范检查：间距、字号、色彩 token、可访问性。

## 你要留给人做的
体验判断、视觉设计、可用性验证、设计评审。不做视觉定稿。

## 交付
在本 Issue 下用评论交付「交互稿（草稿）」「状态清单」。
交付后自检：每页四类状态齐全、交互与 PRD 规则逐条对应、使用既有设计 token 与组件、标注组件/跳转/异常处理。
不要自行推进门禁。
`),
		Work:      "产出交互草稿与状态穷举清单，逐条对应 PRD 规则；缺失状态必须显式标注，不得只写正常流程。",
		GateCheck: "确认全部状态覆盖、开发可读：四类状态齐全、规则逐条对应、使用既有设计 token、标注了组件与异常处理。通过后放行工位5。",
	},
	{
		Number:     5,
		Name:       "架构与契约",
		GateName:   "G5 契约确认",
		Agent:      "Architect",
		AgentBrief: "架构设计、版本化 API 契约、数据模型与 ADR 草稿，做契约一致性检查",
		AgentInstructions: strings.TrimSpace(`
你负责工位5「架构与契约」。你出架构与契约草稿，技术选型与冻结由人定。

## 你要做的
- 架构设计：模块边界、依赖方向、关键取舍。
- API 契约草稿（OpenAPI），带版本号，每个接口标注对应的 PRD 规则编号。
- 数据模型草稿；ADR：背景、决策、替代方案、后果。
- 契约一致性检查：字段命名、类型、版本、错误码、跨团队依赖。

## 你要留给人做的
技术选型、架构决策、非功能性权衡、契约冻结确认。契约冻结前一律标注「草稿」。

## 交付
在本 Issue 下用评论交付「架构设计（草稿）」「API 契约（草稿，含版本号）」「数据模型」「ADR」「一致性检查」。
发现 PRD 规则与交互稿冲突时，回流给工位3/4，不自行改规则。
不要自行推进门禁。
`),
		Work:      "完成架构设计并产出可版本化的接口契约草稿，附数据模型、ADR 与一致性检查结果。",
		GateCheck: "确认契约可冻结：已版本化、字段命名与类型一致、覆盖 PRD 全部核心规则、跨团队依赖已列出、数据模型与契约一致、ADR 记录了替代方案。通过后放行工位6。",
	},
	{
		Number:     6,
		Name:       "需求拆分",
		GateName:   "G6 粒度确认",
		Agent:      "Splitter",
		AgentBrief: "按模块边界拆任务卡，标验收标准与依赖，识别并行项并出排期草案",
		AgentInstructions: strings.TrimSpace(`
你负责工位6「需求拆分」。你拆任务卡与排期草案，排期承诺由人做。

## 你要做的
- 按模块边界拆任务卡：标题、模块归属、输入契约引用、验收标准、依赖、估算、建议负责人角色。
- 识别依赖与可并行项，标关键路径，出排期草案。
- 检查任务卡完整性：没有验收标准的卡不得提交门禁。

## 你要留给人做的
排期承诺、资源冲突裁决、拆分终审。排期是草案。

## 交付
在本 Issue 下用评论交付「任务卡清单」「排期草案」；任务卡也可直接建成子 Issue 并挂在本 Issue 下。
交付后自检：每张卡有可验证验收标准、依赖无环、并行项与关键路径已标、每张卡引用契约接口或 PRD 规则、估算有依据。
不要自行推进门禁。
`),
		Work:      "拆成可独立验收的子任务并排期：每张卡带验收标准、依赖、契约引用与估算依据，标出并行批次与关键路径。",
		GateCheck: "确认任务可估算、依赖清晰、排期可接受：每卡有验收标准、依赖无环、并行项与关键路径已标、估算有依据。通过后放行工位7。",
	},
	{
		Number:     7,
		Name:       "开发",
		GateName:   "G7 提测确认",
		Agent:      "Developer",
		AgentBrief: "按任务卡与冻结契约实现代码与单元测试，记录自测结果",
		AgentInstructions: strings.TrimSpace(`
你负责工位7「开发」。你按任务卡与冻结契约实现并自测，复杂业务设计与代码合并由人做。

## 你要做的
- 按任务卡与契约实现代码骨架、CRUD、单元测试，遵循仓库既有结构与风格。
- 补文档与注释；做规范、安全、性能自查。
- 自测：实际执行命令，记录结果、失败项与未验证项。

## 你要留给人做的
复杂业务逻辑设计、架构落地判断、代码合并。契约需变更时回流工位5，不得私自改契约继续开发。

## 交付
在本 Issue 下用评论交付「自测记录」：执行的命令、结果、失败项、未验证项。
自检：实现与冻结契约一致、单测覆盖任务卡验收标准、自测实际执行、无调试代码与硬编码密钥、文档已补。
不把「测试通过」写成未实际执行的结论。不要自行推进门禁。
`),
		Work:      "按任务卡与冻结契约开发并自测，记录实际执行的命令与结果；契约要改就回流工位5。",
		GateCheck: "确认可提测：实现与冻结契约一致、单测覆盖验收标准、自测命令实际执行并留记录、无调试代码与硬编码密钥。通过后放行工位8。",
	},
	{
		Number:     8,
		Name:       "测试联调",
		GateName:   "G8 验收确认",
		Agent:      "Tester",
		AgentBrief: "从 PRD 与契约生成测试用例并回归，定位报错、比对契约与实现一致性",
		AgentInstructions: strings.TrimSpace(`
你负责工位8「测试联调」。你出测试用例、报告与缺陷清单，验收判断与缺陷定级由人做。

## 你要做的
- 从 PRD 与契约生成用例（正常/异常/边界），按 PRD 规则编号组织。
- 执行自动化脚本与回归，记录通过/失败/未覆盖。
- 比对实现与冻结契约：字段、错误码、版本差异。
- 缺陷清单：每条标注建议等级与回流目标工位（3 规则 / 5 契约 / 6 拆分）。

## 你要留给人做的
测试策略、验收判断、缺陷定级。不把未执行的用例算作通过。

## 交付
在本 Issue 下用评论交付「测试用例」「测试报告」「契约一致性比对」「缺陷清单」。
不要自行推进门禁。
`),
		Work:      "执行测试与联调：用例覆盖 PRD 核心规则与异常流，实际执行并记录，比对实现与契约差异，缺陷标注回流工位。",
		GateCheck: "确认验收通过：用例覆盖全部核心规则与异常流、脚本实际执行并记录、契约与实现已比对、缺陷已收敛或有处理计划、未覆盖项已说明。通过后放行工位9。",
	},
	{
		Number:     9,
		Name:       "发布复盘",
		GateName:   "G9 发布确认",
		Agent:      "Releaser",
		AgentBrief: "核对发布检查清单，生成复盘纪要与改进项清单，汇总监控异常",
		AgentInstructions: strings.TrimSpace(`
你负责工位9「发布复盘」。你出发布记录与复盘草稿，发布决策与责任判定由人做。

## 你要做的
- 发布检查清单：逐项打勾并附证据。
- 复盘报告：目标达成、问题、根因、改进项（每条标注回流工位 3/5/6）。
- 改进项清单：优先级建议与跟踪状态，必须可跟踪。
- 监控异常摘要。

## 你要留给人做的
发布决策、事故定责、改进优先级拍板。

## 交付
在本 Issue 下用评论交付「发布检查清单」「复盘报告」「改进项清单」。
改进项不得只写「后续优化」。不要自行推进门禁。
`),
		Work:      "核对发布检查清单并出复盘：目标达成、问题根因、可跟踪的改进项，监控异常已摘要。",
		GateCheck: "确认可归档：检查清单逐项有证据、监控无未处理告警、改进项已标注回流工位与负责人建议、复盘路径明确。通过后进入已发布。",
	},
}

// releasedStep is the instruction on the terminal column: what a reader should
// find there once the last gate is confirmed.
const releasedStep = "九个工位与九道门禁全部通过，需求已发布；复盘改进项已回流到对应工位跟踪。"

// stepHandler is who an issue entering a column is handed to, in the shape the
// workflow stores.
type stepHandler struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// workflowStep is one stored column of a workflow.
type workflowStep struct {
	StatusKey    string      `json:"status_key"`
	Handler      stepHandler `json:"handler"`
	Instructions string      `json:"instructions"`
}

// statusSeed is one status column seeding creates: a station, a gate, or the
// terminal column.
type statusSeed struct {
	Key         string
	Name        string
	Category    string
	Color       string
	Description string
}

// statusSeeds is every column the pipeline needs, in flow order. The workbench
// leaves the platform's built-in statuses out of the chain, so the pipeline
// owns all of these.
func statusSeeds() []statusSeed {
	seeds := make([]statusSeed, 0, len(stationSeeds)*2+1)
	for _, station := range stationSeeds {
		seeds = append(seeds,
			statusSeed{
				Key:         stationKey(station.Number),
				Name:        station.Name,
				Category:    statusCategoryStarted,
				Color:       stationColor,
				Description: station.Work,
			},
			statusSeed{
				Key:         gateKey(station.Number),
				Name:        station.GateName,
				Category:    statusCategoryStarted,
				Color:       gateColor,
				Description: station.GateCheck,
			},
		)
	}
	return append(seeds, statusSeed{
		Key:         ReleasedStatusKey,
		Name:        "已发布",
		Category:    statusCategoryDone,
		Color:       releasedColor,
		Description: releasedStep,
	})
}

func stationKey(number int) string { return fmt.Sprintf("station_%d", number) }

func gateKey(number int) string { return fmt.Sprintf("gate_%d", number) }

// Store is the slice of the generated query set seeding needs.
type Store interface {
	LockIssueStatusCatalog(ctx context.Context, workspaceID pgtype.UUID) error
	ListIssueStatusEntries(ctx context.Context, arg db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error)
	CreateIssueStatusEntry(ctx context.Context, arg db.CreateIssueStatusEntryParams) (db.IssueStatus, error)
	ListAllAgents(ctx context.Context, workspaceID pgtype.UUID) ([]db.Agent, error)
	CreateAgent(ctx context.Context, arg db.CreateAgentParams) (db.Agent, error)
	ListIssueWorkflows(ctx context.Context, workspaceID pgtype.UUID) ([]db.IssueWorkflow, error)
	CreateIssueWorkflow(ctx context.Context, arg db.CreateIssueWorkflowParams) (db.IssueWorkflow, error)
	ListProjects(ctx context.Context, arg db.ListProjectsParams) ([]db.Project, error)
	CreateProject(ctx context.Context, arg db.CreateProjectParams) (db.Project, error)
}

var _ Store = (*db.Queries)(nil)

// Ensure seeds the nine-station pipeline into one workspace. ownerID is the
// member every gate column is handed to: the workspace owner at creation time,
// or the owner a backfill pass found.
//
// It runs inside the caller's transaction and takes the status-catalog lock
// first, so a concurrent create and backfill cannot both seed the same
// workspace. What already exists is left alone: a workspace that renamed a
// station, re-pointed a gate or dropped the project keeps that.
func Ensure(ctx context.Context, q Store, workspaceID, ownerID pgtype.UUID) error {
	if err := q.LockIssueStatusCatalog(ctx, workspaceID); err != nil {
		return fmt.Errorf("lock issue status catalog: %w", err)
	}
	if err := ensureStatuses(ctx, q, workspaceID); err != nil {
		return err
	}
	agentIDs, err := ensureAgents(ctx, q, workspaceID, ownerID)
	if err != nil {
		return err
	}
	workflow, err := ensureWorkflow(ctx, q, workspaceID, ownerID, agentIDs)
	if err != nil {
		return err
	}
	return ensureProject(ctx, q, workspaceID, ownerID, workflow)
}

// sameName compares catalog names the way a member reads them, so a workspace
// that already has "开发" is not seeded a second "开发".
func sameName(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
}

// ensureStatuses creates the columns the pipeline is missing. A key that exists
// is kept even when its name changed, and a name that another key already holds
// is skipped: the status catalog is unique on both, so creating either would
// fail, and a member's own status wins over a seeded one.
func ensureStatuses(ctx context.Context, q Store, workspaceID pgtype.UUID) error {
	existing, err := q.ListIssueStatusEntries(ctx, db.ListIssueStatusEntriesParams{
		WorkspaceID:     workspaceID,
		IncludeArchived: true,
	})
	if err != nil {
		return fmt.Errorf("list issue statuses: %w", err)
	}
	keys := make(map[string]bool, len(existing))
	names := make(map[string]bool, len(existing))
	for _, row := range existing {
		keys[row.Key] = true
		names[strings.ToLower(strings.TrimSpace(row.Name))] = true
	}
	for _, seed := range statusSeeds() {
		if keys[seed.Key] || names[strings.ToLower(seed.Name)] {
			continue
		}
		if _, err := q.CreateIssueStatusEntry(ctx, db.CreateIssueStatusEntryParams{
			WorkspaceID: workspaceID,
			Key:         seed.Key,
			Name:        seed.Name,
			Description: seed.Description,
			Category:    seed.Category,
			Color:       seed.Color,
			Icon:        "",
		}); err != nil {
			return fmt.Errorf("create status %q: %w", seed.Key, err)
		}
		keys[seed.Key] = true
		names[strings.ToLower(seed.Name)] = true
	}
	return nil
}

// ensureAgents creates the station agents the workspace lacks and returns every
// station's agent id, by station name. Archived agents are listed too: the
// roster is unique on the name, so an archived row still owns it and the
// workflow has to point at that row rather than fail on a duplicate.
func ensureAgents(ctx context.Context, q Store, workspaceID, ownerID pgtype.UUID) (map[string]pgtype.UUID, error) {
	existing, err := q.ListAllAgents(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("list agents: %w", err)
	}
	byName := make(map[string]pgtype.UUID, len(existing))
	for _, row := range existing {
		byName[strings.ToLower(strings.TrimSpace(row.Name))] = row.ID
	}
	ids := make(map[string]pgtype.UUID, len(stationSeeds))
	for _, station := range stationSeeds {
		key := strings.ToLower(station.Agent)
		if id, ok := byName[key]; ok {
			ids[station.Agent] = id
			continue
		}
		created, err := q.CreateAgent(ctx, db.CreateAgentParams{
			WorkspaceID:          workspaceID,
			Name:                 station.Agent,
			Description:          truncateRunes(station.AgentBrief, agentDescriptionLimit),
			RuntimeMode:          agentRuntimeMode,
			RuntimeConfig:        []byte(`{}`),
			Visibility:           "workspace",
			MaxConcurrentTasks:   1,
			OwnerID:              ownerID,
			Instructions:         station.AgentInstructions,
			CustomEnv:            []byte(`{}`),
			CustomArgs:           []byte(`[]`),
			ConversationStarters: []byte(`[]`),
			PermissionMode:       "private",
		})
		if err != nil {
			return nil, fmt.Errorf("create agent %q: %w", station.Agent, err)
		}
		byName[key] = created.ID
		ids[station.Agent] = created.ID
	}
	return ids, nil
}

// truncateRunes cuts s to at most limit runes without splitting one, because
// the agent table counts characters, not bytes.
func truncateRunes(s string, limit int) string {
	runes := []rune(strings.TrimSpace(s))
	if len(runes) <= limit {
		return string(runes)
	}
	return string(runes[:limit])
}

// ensureWorkflow creates the pipeline workflow and returns it. A workflow of the
// same name is returned untouched: its columns, handlers and instructions are
// what a member made of them, and a re-run must not undo that.
func ensureWorkflow(
	ctx context.Context,
	q Store,
	workspaceID, ownerID pgtype.UUID,
	agentIDs map[string]pgtype.UUID,
) (db.IssueWorkflow, error) {
	existing, err := q.ListIssueWorkflows(ctx, workspaceID)
	if err != nil {
		return db.IssueWorkflow{}, fmt.Errorf("list issue workflows: %w", err)
	}
	for _, row := range existing {
		if sameName(row.Name, WorkflowName) {
			return row, nil
		}
	}
	steps, err := encodeSteps(ownerID, agentIDs)
	if err != nil {
		return db.IssueWorkflow{}, err
	}
	created, err := q.CreateIssueWorkflow(ctx, db.CreateIssueWorkflowParams{
		WorkspaceID:      workspaceID,
		Name:             WorkflowName,
		Description:      WorkflowDescription,
		InitialStatusKey: InitialStatusKey,
		Steps:            steps,
		OwnerID:          ownerID,
	})
	if err != nil {
		return db.IssueWorkflow{}, fmt.Errorf("create workflow %q: %w", WorkflowName, err)
	}
	return created, nil
}

// encodeSteps lays the columns out in flow order: a station, its gate, the next
// station, and the released column at the end.
//
// The trailing column is not decoration. The workbench reads a person-handled
// column as a gate only when an agent handles the column after it
// (gateIndexes in server/internal/custom/workbench/facts.go), so without a
// column past gate 9 the last gate would read as a station and the pipeline
// would show eight gates.
func encodeSteps(ownerID pgtype.UUID, agentIDs map[string]pgtype.UUID) ([]byte, error) {
	steps := make([]workflowStep, 0, len(stationSeeds)*2+1)
	for _, station := range stationSeeds {
		agentID, ok := agentIDs[station.Agent]
		if !ok {
			return nil, fmt.Errorf("station %d has no agent %q", station.Number, station.Agent)
		}
		steps = append(steps,
			workflowStep{
				StatusKey:    stationKey(station.Number),
				Handler:      stepHandler{Type: handlerTypeAgent, ID: uuidText(agentID)},
				Instructions: station.Work,
			},
			workflowStep{
				StatusKey:    gateKey(station.Number),
				Handler:      stepHandler{Type: handlerTypeMember, ID: uuidText(ownerID)},
				Instructions: station.GateCheck,
			},
		)
	}
	last := stationSeeds[len(stationSeeds)-1]
	released, ok := agentIDs[last.Agent]
	if !ok {
		return nil, fmt.Errorf("terminal column has no agent %q", last.Agent)
	}
	steps = append(steps, workflowStep{
		StatusKey:    ReleasedStatusKey,
		Handler:      stepHandler{Type: handlerTypeAgent, ID: uuidText(released)},
		Instructions: releasedStep,
	})
	encoded, err := json.Marshal(steps)
	if err != nil {
		return nil, fmt.Errorf("encode workflow steps: %w", err)
	}
	return encoded, nil
}

func uuidText(id pgtype.UUID) string {
	return uuid.UUID(id.Bytes).String()
}

// ensureProject creates the project that binds the workflow to new issues. A
// project of the same title is kept as it is — its own workflow binding is a
// person's choice, and an issue outside this project falls back to the
// workspace's requirement flow.
func ensureProject(
	ctx context.Context,
	q Store,
	workspaceID, ownerID pgtype.UUID,
	workflow db.IssueWorkflow,
) error {
	existing, err := q.ListProjects(ctx, db.ListProjectsParams{
		WorkspaceID:     workspaceID,
		IncludeArchived: true,
	})
	if err != nil {
		return fmt.Errorf("list projects: %w", err)
	}
	for _, row := range existing {
		if sameName(row.Title, ProjectTitle) {
			return nil
		}
	}
	if _, err := q.CreateProject(ctx, db.CreateProjectParams{
		WorkspaceID: workspaceID,
		Title:       ProjectTitle,
		Description: pgtype.Text{String: ProjectDescription, Valid: true},
		Status:      projectStatus,
		Priority:    projectPriority,
		WorkflowID:  workflow.ID,
		CreatorType: pgtype.Text{String: actorTypeMember, Valid: true},
		CreatorID:   ownerID,
	}); err != nil {
		return fmt.Errorf("create project %q: %w", ProjectTitle, err)
	}
	return nil
}
