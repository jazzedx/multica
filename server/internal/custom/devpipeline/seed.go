// Package devpipeline seeds the five-stage AI R&D pipeline into a workspace as
// ordinary platform data: one issue workflow whose columns alternate an AI
// stage and a human gate, the two squads and the six agents that staff the
// stages, the statuses both read, and the project that binds the workflow to
// new issues.
//
// The five stages are 确认基线 → AI 设计开发 → 独立验证与候选 → 人类业务验收 →
// 发布与反馈. A stage column is handled by a squad or an agent, so moving an
// issue into it dispatches the column's instruction to that executor; the gate
// columns between them are handled by a person, so the platform stops there
// until a human approves.
//
// This package is the pipeline's data and nothing else: it turns the column
// seeds below into a pipeline.Declaration and hands it to
// server/internal/custom/pipeline, which owns validation and the writes. A new
// pipeline is a new declaration, not a copy of the seeding code.
//
// The names here must not collide with the nine-station pipeline
// (server/internal/custom/stationflow), which seeds the same workspace. Seeding
// reuses an existing status, agent, squad, workflow or project by key or name,
// so a shared name would hand this pipeline's issues to the other pipeline's
// executor, whose instructions are a different contract. The keys carry the
// `dev_` prefix and the names the 研发/质量 wording for exactly that reason.
package devpipeline

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/pipeline"
)

// Names of everything seeding creates. The workbench and the backfill command
// read them from here, so one constant decides what the pipeline is called.
const (
	// WorkflowName is the pipeline's name as a person reads it in the UI. The
	// workbench resolves an issue's flow through its project's binding, so the
	// name matters only to a reader, not to the lookup.
	WorkflowName = "AI 研发流水线"
	// WorkflowDescription is the one line the workflow list shows.
	WorkflowDescription = "五阶段研发：AI 阶段产出，人工门禁放行"
	// ProjectTitle is the project the workflow is bound to. New issues filed
	// under it run the pipeline; an issue outside it falls back to the
	// workspace's requirement flow.
	ProjectTitle = "AI 研发流水线"
	// ProjectDescription explains what the project is for.
	ProjectDescription = "五阶段 AI 研发流水线的落地项目：项目内的需求项按阶段推进，AI 阶段由小队或智能体产出，人工门禁放行。"

	// InitialStatusKey is where an issue enters the pipeline: the person-handled
	// entry station that freezes the baseline.
	InitialStatusKey = "dev_baseline"
	// ReleasedStatusKey is the terminal column after release. It is not one of
	// the platform's built-in statuses, so the workbench keeps it on the main
	// chain and the flow visibly ends somewhere.
	ReleasedStatusKey = "dev_released"
)

const (
	stageColor    = "#2563eb"
	gateColor     = "#6b7280"
	releasedColor = "#16a34a"

	statusCategoryStarted = "started"
	statusCategoryDone    = "done"
)

// Hard constraints every agent of this pipeline carries. They are shared
// constants rather than per-agent prose because a rule only holds if every
// agent that can reach a column carries it, and the tests assert on the exact
// text so a later edit cannot quietly drop one.
const (
	// gateRule keeps an agent from moving an issue past a person-handled
	// column. The platform already stops the move; the instruction exists so
	// the agent does not spend a run trying.
	gateRule = "不要自行推进门禁，把状态留给人类：门禁列只能由人审批放行，你不得代替人确认。"
	// reworkCapRule bounds automatic rework. Past the cap the agent must stop
	// and escalate instead of looping with a human out of the loop.
	reworkCapRule = "修复轮次上限为 3 轮：同一问题累计返工达到 3 轮时，停止自动返工并升级给人类，由人决定继续、换方案还是中止。"
	// redlineRule keeps a red line one-directional: raising it is automatic,
	// lowering it is a human decision.
	redlineRule = "红线自动升级、不自动降级：触碰红线必须立即升级给人类，不得自行降级、豁免或绕过。"
	// evidenceRule is what makes the evidence gate meaningful: only records
	// the workspace really holds count.
	evidenceRule = "证据必须来自真实运行记录、产物与评论；agent 的自述不算证据，不得用「已完成」「已通过」这类结论代替记录。"
)

// Rules specific to the independent-verification and candidate stages, where
// the whole point is that the verifier does not get to change what it verifies
// against or re-roll the thing under test.
const (
	reviewerRule = "独立验证阶段：Reviewer 不得修改验收预期，只做独立审查与记录；要改预期就退回给人类。"
	qaRule       = "独立验证阶段：QA 复验必须基于同一提交，不得在复验过程中改动代码或重新构建。"
	candidateRule = "候选构建必须基于最终合并 SHA，并在隔离环境回归；不得基于工作区或未合并的提交构建候选。"
)

// releaseRule bounds the release stage to what the human acceptance gate
// authorized, and stops the agent from rebuilding an artifact it is supposed to
// promote.
const releaseRule = "只在 G5 授权内执行发布；同一制品晋级，不重新构建，也不得替换成授权之外的制品。"

// workflowStep is one stored column of a workflow, as pipeline writes it.
type workflowStep = pipeline.StoredStep

// stageSeed is one column of the pipeline: a stage handed to a squad or an
// agent, or a gate confirmed by a person.
type stageSeed struct {
	// Key identifies the column in the status catalog and in the workflow.
	Key string
	// Name is the column's title in the status catalog.
	Name string
	// Category and Color are the status catalog's own fields.
	Category string
	Color    string
	// Description is the status catalog's description of the column.
	Description string
	// Instructions is the handoff instruction stored on the column: what the
	// executor must produce, or what a person must check before the issue
	// moves on.
	Instructions string
	// Executor is who an issue entering the column is handed to.
	Executor pipeline.Executor
	// BackStatusKey pins where a rejected issue goes. Empty means the board
	// order decides.
	BackStatusKey string
}

// The agents behind the pipeline. Names are prefixed with 研发/质量/发布 so
// they never collide with the nine-station pipeline's roster, which seeds the
// same workspace.
var (
	deliveryLeader = pipeline.Agent{
		Name:  "研发编排 Leader",
		Brief: "编排研发交付小队：拆解基线、分配架构与实现、汇总交付证据",
		Instructions: strings.TrimSpace(`
你是研发交付小队的 Leader，负责「AI 设计开发」阶段的编排与汇总。

## 你要做的
- 按冻结基线把工作拆给架构与实现，盯住契约一致与提交边界。
- 汇总小队产出：架构与契约说明、实现提交、测试结果、MR 链接。
- 记录返工轮次与红线状态，并在超过上限时升级给人类。

## 硬约束
` + gateRule + `
` + reworkCapRule + `
` + redlineRule + `
` + evidenceRule + `
`),
	}

	deliveryArchitect = pipeline.Agent{
		Name:  "研发架构 Architect",
		Brief: "产出架构设计、接口契约与数据模型，并在实现偏离时指出",
		Instructions: strings.TrimSpace(`
你是研发交付小队的架构师，负责「AI 设计开发」阶段的架构与契约。

## 你要做的
- 架构设计：模块边界、依赖方向、关键取舍。
- 版本化接口契约与数据模型，标注对应需求编号。
- 发现实现与契约不一致时指出并回流，不得私自改契约迁就实现。

## 硬约束
` + gateRule + `
` + reworkCapRule + `
` + redlineRule + `
` + evidenceRule + `
`),
	}

	deliveryDeveloper = pipeline.Agent{
		Name:  "研发实现 Developer",
		Brief: "按冻结契约与 TDD 实现代码与测试，提交 MR 并留下自测记录",
		Instructions: strings.TrimSpace(`
你是研发交付小队的实现工程师，负责「AI 设计开发」阶段的代码与测试。

## 你要做的
- 按冻结契约实现，先写失败测试再实现（TDD），遵循仓库既有结构与风格。
- 提交 MR，留下实际执行的命令、结果、失败项与未验证项。
- 契约要改就回流给架构师，不得私自改契约继续开发。

## 硬约束
` + gateRule + `
` + reworkCapRule + `
` + redlineRule + `
` + evidenceRule + `
`),
	}

	qualityReviewer = pipeline.Agent{
		Name:  "质量审查 Reviewer",
		Brief: "独立审查设计与实现，记录缺陷与红线，不修改验收预期",
		Instructions: strings.TrimSpace(`
你是质量保障小队的 Reviewer，负责「独立验证」阶段的独立审查。

## 你要做的
- 独立审查设计、契约与实现，记录缺陷、等级与回流目标。
- 标出触碰红线的项，并立即升级。

## 硬约束
` + gateRule + `
` + reworkCapRule + `
` + redlineRule + `
` + evidenceRule + `
` + reviewerRule + `
`),
	}

	qualityVerifier = pipeline.Agent{
		Name:  "质量验证 QA",
		Brief: "基于同一提交复验并构建候选，在隔离环境回归",
		Instructions: strings.TrimSpace(`
你是质量保障小队的 QA，负责「独立验证」与「候选构建与隔离回归」阶段的测试验证。

## 你要做的
- 按验收预期执行用例与回归，记录通过、失败与未覆盖项。
- 在「候选构建与隔离回归」阶段基于最终合并 SHA 构建候选，并在隔离环境回归。
- 失败项逐条标注回流目标，不把未执行的用例算作通过。

## 硬约束
` + gateRule + `
` + reworkCapRule + `
` + redlineRule + `
` + evidenceRule + `
` + qaRule + `
` + candidateRule + `
`),
	}

	releaseAgent = pipeline.Agent{
		Name:  "发布 Agent",
		Brief: "在授权内执行发布、健康检查与知识回流",
		Instructions: strings.TrimSpace(`
你负责「发布与反馈」阶段：执行发布、观察健康检查、把结论回流为可跟踪的知识。

## 你要做的
- 在人类业务验收的授权范围内执行发布，记录发布命令、产物标识与结果。
- 发布后做健康检查，异常立即上报并升级。
- 把本次发布的结论、坑与改进项回流为可跟踪的记录。

## 硬约束
` + gateRule + `
` + redlineRule + `
` + evidenceRule + `
` + releaseRule + `
`),
	}
)

// The two squads the pipeline hands stage columns to. The leader is always one
// of the members, which is what pipeline.Validate requires.
var (
	deliverySquad = pipeline.Squad{
		Name:        "研发交付小队",
		Description: "承接 AI 设计开发阶段：架构、契约、TDD 实现与 MR",
		Leader:      deliveryLeader.Name,
		Members:     []pipeline.Agent{deliveryLeader, deliveryArchitect, deliveryDeveloper},
	}

	qualitySquad = pipeline.Squad{
		Name:        "质量保障小队",
		Description: "承接独立验证与候选构建阶段：独立审查、复验与隔离回归",
		Leader:      qualityReviewer.Name,
		Members:     []pipeline.Agent{qualityReviewer, qualityVerifier},
	}
)

// stageSeeds is the pipeline in flow order. The two squads are declared on
// every column they handle so the declaration stays readable column by column;
// pipeline seeds each squad once by name.
var stageSeeds = []stageSeed{
	{
		// The entry station, not a gate: it is the first column, so no agent or
		// squad column precedes it. pipeline.Validate allows a person-handled
		// first column for exactly this shape; every other person column must
		// sit between two AI stages to be read as a gate.
		Key:         InitialStatusKey,
		Name:        "确认基线",
		Category:    statusCategoryStarted,
		Color:       gateColor,
		Description: "G0 人工冻结：needs、requirements、测试用例齐备并由人冻结",
		Instructions: strings.TrimSpace(`
G0 基线冻结，由人确认后才放行「AI 设计开发」。

## 必须落库的三样东西
- needs 清单：本次要解决什么、不解决什么，逐条列明。
- requirements：以子 issue 的形式挂在本 Issue 下，每条可独立验收。
- 测试用例：与 requirements 对应的验收用例，正常、异常、边界都要有。

三样都以评论附件或子 issue 的形式落库，后续阶段的证据链要读这些真实记录，不要凭空造实体。
## 检查
确认 needs 边界明确、requirements 覆盖 needs、测试用例与 requirements 一一对应，然后由人冻结基线。冻结前不得进入 AI 阶段。
`),
		Executor: pipeline.Executor{Kind: pipeline.ExecutorMember},
	},
	{
		Key:         "dev_build",
		Name:        "AI 设计开发",
		Category:    statusCategoryStarted,
		Color:       stageColor,
		Description: "研发交付小队：架构、契约、TDD 实现并提交 MR",
		Instructions: strings.TrimSpace(`
在冻结基线上完成设计与开发，产出可独立验证的交付。

## 要产出
- 架构设计与版本化接口契约，逐条对应 requirements。
- 按 TDD 实现的代码与测试：先写失败测试，再写实现。
- 提交 MR，并留下实际执行的命令、结果、失败项与未验证项。

## 约束
契约要改就回流，不得私自改契约继续开发；返工累计超过 3 轮停止自动返工并升级给人类；证据必须是真实运行记录与产物，自述不算。
`),
		Executor: pipeline.Executor{Kind: pipeline.ExecutorSquad, Squad: deliverySquad},
	},
	{
		Key:         "dev_gate_design",
		Name:        "设计审查",
		Category:    statusCategoryStarted,
		Color:       gateColor,
		Description: "G1 设计审查：架构、契约与需求一致，可进入独立验证",
		Instructions: strings.TrimSpace(`
G1 设计审查，由人确认后放行「独立验证」。

检查架构与契约是否覆盖全部 requirements、边界与排除项是否明确、契约是否已版本化且与数据模型一致、有无触碰红线。
不通过就退回「AI 设计开发」，并写明要改什么。
`),
		Executor:      pipeline.Executor{Kind: pipeline.ExecutorMember},
		BackStatusKey: "dev_build",
	},
	{
		Key:         "dev_verify",
		Name:        "独立验证",
		Category:    statusCategoryStarted,
		Color:       stageColor,
		Description: "质量保障小队：独立审查与测试验证",
		Instructions: strings.TrimSpace(`
对交付做独立审查与测试验证，产出缺陷清单与验证记录。

## 要产出
- 独立审查结论：缺陷、等级与回流目标。
- 测试验证记录：实际执行的命令、用例通过与失败情况、未覆盖项。

## 约束
Reviewer 不得修改验收预期；QA 复验必须基于同一提交；证据必须来自真实运行记录，自述不算。
`),
		Executor: pipeline.Executor{Kind: pipeline.ExecutorSquad, Squad: qualitySquad},
	},
	{
		Key:         "dev_gate_evidence",
		Name:        "证据门禁",
		Category:    statusCategoryStarted,
		Color:       gateColor,
		Description: "G2/G3 制品、配置与技术证据一致",
		Instructions: strings.TrimSpace(`
G2/G3 证据门禁，由人确认后放行「候选构建与隔离回归」。

检查测试与审查记录是否真实存在且可追溯、制品与配置是否同提交一致、失败项是否已收敛或有处理计划、未覆盖项是否已说明。
agent 的自述不算证据：没有真实运行记录、产物或评论就退回「独立验证」。
`),
		Executor:      pipeline.Executor{Kind: pipeline.ExecutorMember},
		BackStatusKey: "dev_verify",
	},
	{
		Key:         "dev_candidate",
		Name:        "候选构建与隔离回归",
		Category:    statusCategoryStarted,
		Color:       stageColor,
		Description: "质量保障小队：基于最终合并 SHA 构建候选并隔离回归",
		Instructions: strings.TrimSpace(`
基于最终合并 SHA 构建候选版本，并在隔离环境做回归。

## 要产出
- 候选制品标识与其构建所基于的最终合并 SHA。
- 隔离环境回归记录：实际执行的命令、结果、失败项与未覆盖项。

## 约束
不得基于工作区或未合并的提交构建候选；不得在回归过程中改动代码后重跑；证据必须来自真实运行记录，自述不算。
`),
		Executor: pipeline.Executor{Kind: pipeline.ExecutorSquad, Squad: qualitySquad},
	},
	{
		Key:         "dev_acceptance",
		Name:        "人类业务验收",
		Category:    statusCategoryStarted,
		Color:       gateColor,
		Description: "G4/G5 业务签核与发布授权",
		Instructions: strings.TrimSpace(`
G4 业务验收与 G5 发布授权，由人确认后放行「发布与反馈」。

## 检查
- 候选是否满足 needs 与 requirements，验收用例是否逐条通过。
- 回归记录与候选制品是否对应同一个最终合并 SHA。
- 未覆盖项与已知问题是否已被接受。

## 授权
通过时写明发布授权范围（环境、时间窗、制品标识）。发布阶段只在这个授权内执行；不通过就退回「AI 设计开发」并写明要改什么。
`),
		Executor:      pipeline.Executor{Kind: pipeline.ExecutorMember},
		BackStatusKey: "dev_build",
	},
	{
		Key:         "dev_release",
		Name:        "发布与反馈",
		Category:    statusCategoryStarted,
		Color:       stageColor,
		Description: "发布 Agent：在授权内执行发布、健康检查与知识回流",
		Instructions: strings.TrimSpace(`
在 G5 授权内执行发布，并完成健康检查与知识回流。

## 要产出
- 发布记录：授权范围、制品标识、实际执行的命令与结果。
- 健康检查记录：观察项、结果与异常处置。
- 知识回流：本次的结论、坑与可跟踪的改进项。

## 约束
只在 G5 授权内执行；同一制品晋级，不重新构建；异常立即升级，不自行降级红线。
`),
		Executor: pipeline.Executor{Kind: pipeline.ExecutorAgent, Agent: releaseAgent},
	},
	{
		Key:         ReleasedStatusKey,
		Name:        "研发已发布",
		Category:    statusCategoryDone,
		Color:       releasedColor,
		Description: "终列：五阶段与四道门禁全部通过，需求已发布",
		Instructions: "五阶段与四道门禁全部通过，需求已发布；发布记录、健康检查与改进项已回流。",
		Executor:     pipeline.Executor{Kind: pipeline.ExecutorAgent, Agent: releaseAgent},
	},
}

// Ensure seeds the five-stage R&D pipeline into one workspace. ownerID is the
// member every person-handled column is handed to: the workspace owner at
// creation time, or the owner a backfill pass found.
//
// It runs inside the caller's transaction and leaves what a workspace already
// has alone: a workspace that renamed a column, re-pointed a gate or dropped
// the project keeps that.
func Ensure(ctx context.Context, q pipeline.Store, workspaceID, ownerID pgtype.UUID) error {
	return pipeline.Ensure(ctx, q, workspaceID, ownerID, declaration())
}

// declaration is the five-stage pipeline as data. It is the only thing this
// package owns; pipeline validates it and writes it.
//
// Every person column but the first is preceded by a squad or agent column and
// followed by one: the workbench reads a person-handled column as a gate only
// between two AI stages. The first column is the pipeline's entry station
// rather than a gate, and the terminal column past the last stage is what
// keeps the acceptance gate a gate.
func declaration() pipeline.Declaration {
	columns := make([]pipeline.Column, 0, len(stageSeeds))
	for _, stage := range stageSeeds {
		columns = append(columns, pipeline.Column{
			Key:           stage.Key,
			Name:          stage.Name,
			Category:      stage.Category,
			Color:         stage.Color,
			Description:   stage.Description,
			Instructions:  stage.Instructions,
			Executor:      stage.Executor,
			NextStatusKey: "",
			BackStatusKey: stage.BackStatusKey,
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

// uuidText renders an id the way a workflow step stores it. Seeding goes
// through pipeline; this stays for the package's own tests.
func uuidText(id pgtype.UUID) string {
	return pipeline.UUIDText(id)
}
