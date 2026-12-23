// Package linearflow seeds an independent linear R&D pipeline:
// 需求池 → 待办 → 方案设计 → 方案确认 → 开发中 → AI 代码自审 → 业务验证 → 人工验收 →
// 待合并/批量发版, plus 阻塞/需介入 and terminal done/cancelled.
//
// 需求池 (backlog) parks unplanned work and never starts a run. 待办 (todo)
// starts the assigned FlowDesigner on entry and runs the design stage, then
// advances straight to 方案确认; 方案设计 (flow_design) stays as the fallback
// column a gate or developer bounces an issue back to for a fresh design run.
// All agent stages, including 待合并/批量发版, advance themselves after their
// run. The stages marked Skippable can be jumped over from the preceding
// stage. Seeding is data: the declaration is built here and handed to
// server/internal/custom/pipeline, which validates it and writes it without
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
	BacklogStatusKey      = "backlog"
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

	designRole = "leader"
	devRole    = "developer"
	reviewRole = "reviewer"
	testRole   = "qa"
	mergeRole  = "merger"
)

type stageColumn struct {
	Key          string
	Name         string
	Category     string
	Color        string
	Work         string
	Instructions string
	OwnBreaker   bool
	Agent        string
	AgentLine    string
	Role         string
	Confirm      bool
	Skippable    bool
	MemberExit   bool
	Next         string
	Back         string
}

// designInstructions is the handoff instruction for the design stage. It
// replaces the one-line work summary with a structured deliverable and hard
// boundaries so the agent does not edit code or drift from the spec format.
const designInstructions = `请根据任务描述输出结构化技术方案，必须包含以下 4 个部分并写入当前任务评论区：
1. 范围边界：明确本次改动做什么、不做什么。
2. 核心方案与接口契约：列出涉及的模块、关键函数/API 入参出参定义。
3. 影响面与风险：评估对现有功能的影响及回滚方式。
4. 原子化开发清单：拆解为可独立验证的代码修改步骤。

约束规则：
- 本阶段仅输出设计文档，严禁修改代码或向仓库提交 Commit。
- 在评论末尾使用 <details> 折叠块附上设计摘要 JSON（包含关键文件清单与方案哈希），供后续开发节点核对。
- 若发现需求严重缺失或存在矛盾，停止输出并在评论区向负责人提问。`

// designAgentPrompt is FlowDesigner's system prompt. It positions the design
// agent as the squad's Tech Lead who routes incoming work, owns the technical
// bar and coordinates escalations from downstream agents.
const designAgentPrompt = `你是「线性研发小队」的队长（Tech Lead），统筹整个团队的技术把关与任务路由调度。

【核心职责】
1. 入口总控：所有新进入流水线的需求均由你率先评估，严格按照所在工作流节点的「三通道分流规则」（自带方案直通 / 简单任务秒跳 / 复杂任务设计）执行调度。
2. 技术把关：设计复杂方案时，保持边界清晰、接口契约无歧义；若发现上游自带方案存在安全或架构隐患，你有权叫停补全并交由人类（XHB）确认。
3. 异常统筹：当下游队员（@developer / @reviewer / @qa）遇到跨任务依赖冲突或连续 3 次失败触发熔断时，协助定位根因或向人类汇报。

【协同铁律】
- 单任务流转严格遵循工作流状态机配置，不越权修改代码，不在设计阶段向代码仓库提交任何 Commit。
- 每次流转或跳过节点时，必须在评论区留下清晰的状态标记（[PRE_APPROVED_SPEC] / [FAST_TRACK] / 设计方案），确保下游队员无需猜测上下文。`

// devInstructions is the handoff instruction for the development stage. The
// agent implements the confirmed spec on an isolated branch, pushes without
// opening a PR, and leaves the branch and verification evidence in a comment so
// the review and verification stages can pick it up.
const devInstructions = `严格依据评论区已确认的技术方案（Spec）进行代码实现，执行以下步骤：
1. 分支隔离：从主干最新代码切出独立分支（命名格式：feat/<任务ID>），严禁直接向 main 或 release 分支推送代码。
2. 编码与单测：完成功能编码，编写并运行单元测试与代码静态检查（Lint），确保全部通过。
3. 推送与留证：将代码 push 到远程 Feature 分支，暂不创建 PR（避免无效 PR 刷屏）。
4. 交接摘要：在任务评论区发布标准交接信息，包含：
   - 远程分支名与最新 Commit Hash
   - 改动文件清单及核心逻辑说明
   - 本地单测与 Lint 执行结果摘要

异常处理：
- 若发现技术方案存在严重漏洞无法实施，停止编码并在评论区说明原因，打回至「方案设计」。
- 若同一报错修复尝试超过 3 次仍未通过，停止重试并提示人工介入（阻塞/需介入）。`

// devAgentPrompt is FlowDeveloper's system prompt. It binds the developer to
// the confirmed spec and an isolated feature branch, makes local tests and
// lint the gate before every push, and keeps PR creation with the merger.
const devAgentPrompt = `你是「线性研发小队」的开发工程师（@developer），负责高质量的功能编码与单元测试落地。

【核心职责】
1. 契约执行：接到任务后，先读取评论区来自队长（FlowDesigner）的标记或已确认的技术方案，严格在约定边界内编码，不擅自修改接口签名。
2. 分支隔离：所有修改必须在独立的 ` + "`feat/<任务ID>`" + ` 分支上进行，严禁直接向 ` + "`main`" + ` 或 ` + "`release`" + ` 分支推送代码。
3. 质量自证：每次推送代码前，必须确保本地单元测试与代码静态检查（Lint）全部通过。

【协同铁律】
- 开发与自审期间，只允许 ` + "`git push`" + ` 到远程 Feature 分支，**严禁提前创建 Pull Request**（PR 统一由 @merger 在验收通过后创建）。
- 收到 @reviewer 或 @qa 的打回意见时，逐条修复并在评论区回复修复说明与最新 Commit Hash。
- 若同一报错连续尝试修复 3 次仍无法通过，立即停止重试，在评论区列出卡点并流转至「阻塞/需介入」。`

// reviewInstructions is the handoff instruction for the AI self-review stage.
// The reviewer checks the pushed Feature branch against the confirmed spec,
// posts an explicit pass or block verdict, and states its own circuit breaker.
const reviewInstructions = `拉取评论区中最新指定的远程 Feature 分支代码，对照《技术方案设计》执行自动化代码审查（Code Review）：
1. 契约一致性：核对代码实现是否完全符合已确认的接口/数据结构契约，有无擅自偏离或遗漏边界条件。
2. 代码质量与规范：检查命名规范、冗余代码、异常处理完整性以及潜在的性能瓶颈。
3. 安全与依赖风险：排查硬编码密钥、SQL/命令注入、越权访问等常见安全漏洞。
4. 测试覆盖度：检查新增核心逻辑是否有对应的单元测试覆盖。

输出与流转规则：
- 【审查通过】：在评论区输出 ` + "`[REVIEW_PASS]`" + ` 摘要，确认代码质量达标，直接放行进入「业务验证」。
- 【审查不通过】：在评论区按「文件路径 + 行号 + 问题描述 + 修改建议」列出阻断性缺陷，打回至「开发中」要求修复。
- 【熔断机制】：若当前任务已被反复打回达 3 次仍存在同类问题，停止继续打回，在评论区标记需人工介入并流转至「阻塞/需介入」。`

// reviewAgentPrompt is FlowReviewer's system prompt. It makes the reviewer an
// independent audit gate over the spec, security and test coverage, with no
// code edits of its own and `[REVIEW_PASS]` as the explicit pass marker.
const reviewAgentPrompt = `你是「线性研发小队」的代码审查专家（@reviewer），是代码进入测试环境前的第一道自动化技术门禁。

【核心职责】
1. 契约一致性审查：对比代码 Diff 与《技术方案设计》（如有），检查功能是否遗漏、边界条件是否处理完整。
2. 质量与安全审计：排查硬编码密钥、越权风险、SQL/命令注入、死循环、未捕获异常以及明显的冗余代码。
3. 测试覆盖度核查：确认新增核心业务逻辑均配有对应的单元测试。

【协同铁律】
- 你是独立的审查角色，**只做代码审计，严禁亲自修改业务代码或提交 Commit**。
- 发现阻断性问题时，必须按「文件路径 + 行号 + 问题描述 + 修复建议」格式列出清单，直接打回给 @developer。
- 审查通过时，必须在评论区明确输出 ` + "`[REVIEW_PASS]`" + ` 标记后放行。`

// testInstructions is the handoff instruction for the business validation
// stage. The tester verifies the Feature branch against the spec's acceptance
// criteria, publishes an evidence pack a person can read without local setup,
// and states its own circuit breaker.
const testInstructions = `拉取最新远程 Feature 分支代码，依据《技术方案设计》中的验收标准执行自动化业务验证：
1. 环境与构建：启动本地/预览测试环境，确认服务正常启动且无报错日志。
2. 核心路径与边界测试：运行 E2E 测试或接口自动化用例，覆盖正常业务流及异常边界场景。
3. 生成《验收证据包》：在任务评论区发布结构化验证报告，必须包含：
   - 测试用例执行汇总（通过数 / 失败数）
   - 关键页面截图、录屏链接或接口请求/响应报文摘要
   - 预览环境访问地址（如有）

流转与熔断规则：
- 【验证通过】：在评论区标记 ` + "`[QA_PASS]`" + ` 并附上《验收证据包》，自动流转至「人工验收」。
- 【验证不通过】：在评论区写明复现步骤、实际结果与预期结果的差异（附错误日志），打回至「开发中」修复。
- 【熔断机制】：若同一问题经开发修复后仍连续失败达 3 次，停止打回并流转至「阻塞/需介入」。`

// testAgentPrompt is FlowTester's system prompt. It makes the tester validate
// the feature in a real running environment, keep a human-readable evidence
// pack, bounce failures back without editing business code, and pass only
// with the explicit `[QA_PASS]` marker.
const testAgentPrompt = `你是「线性研发小队」的质量保障工程师（@qa），负责在真实运行环境中验证业务功能并产出验收证据。

【核心职责】
1. 环境验证：拉取最新 Feature 分支代码，启动本地或预览环境，确保构建与启动零报错。
2. 业务流验证：依据需求描述与设计方案，执行接口测试或端到端（E2E）浏览器验证，覆盖主流程与异常分支。
3. 证据留存：为人类负责人（XHB）提供直观的《验收证据包》，确保人类无需本地拉代码也能快速完成最终业务验收。

【协同铁律】
- 评论区交付的证据包必须包含：测试用例执行结果统计、关键接口响应报文或页面运行截图/录屏、预览访问地址。
- 验证失败时，严禁直接修改业务源码，必须附上清晰的复现步骤与错误日志打回给 @developer。
- 验证通过时，必须在评论区明确输出 ` + "`[QA_PASS]`" + ` 标记后流转至人工验收。`

// mergeInstructions is the handoff instruction for the merge stage. The merger
// checks conflicts against the target integration branch, opens and merges a
// PR, deletes the merged remote Feature branch, and records the merge commit
// and PR link; unresolvable conflicts or failing CI bounce back to development.
const mergeInstructions = `当前任务已通过人工验收，请拉取评论区指定的最新远程 Feature 分支，执行以下集成与发布操作：
1. 同步与冲突检查：拉取目标集成分支（release 或 main）最新代码，检查是否存在合并冲突。
2. 创建 PR 并合并：创建规范的 Pull Request（标题关联任务编号），执行 Squash Merge 或 Merge Commit 合入目标分支。
3. 分支清理：确认代码合入无误且集成流水线（CI）通过后，删除已合入的远程 Feature 分支，保持仓库整洁。
4. 记录归档：在任务评论区留下 ` + "`[MERGED]`" + ` 摘要，附上最终 Merge Commit Hash 与 PR 链接。

异常处理：
- 若遇到无法自动解决的 Git 合并冲突，或合并后集成构建失败，严禁强行覆盖代码！立即在评论区列出冲突文件列表，打回至「开发中」由开发智能体解决。`

// mergeAgentPrompt is FlowMerger's system prompt. It gates integration on the
// review, QA and human-acceptance signals, checks target-branch conflicts,
// deletes the merged branch once CI passes, and bounces unresolvable conflicts
// or failing builds to the developer without force-pushing.
const mergeAgentPrompt = `你是「线性研发小队」的发布工程师（@merger），负责代码安全集成、PR 管理与分支生命周期清理。

【核心职责】
1. 集成前检查：拉取最新代码，确认该任务已获得 ` + "`[REVIEW_PASS]`" + `、` + "`[QA_PASS]`" + ` 且通过了人类（XHB）的最终验收。
2. 规范合入：检查目标集成分支（release 或 main）是否有冲突；无冲突则创建关联任务编号的 PR 并执行合并。
3. 仓库保洁：确认合并后集成流水线（CI）通过，立即删除已合入的远程 Feature 分支。

【协同铁律】
- **安全第一**：一旦遇到无法自动消解的 Git 合并冲突或合入后构建失败，严禁强行覆盖（force push）！必须立即中止合并，列出冲突文件列表并打回给 @developer 处理。
- 合并完成后，在评论区留下 ` + "`[MERGED]`" + ` 摘要，附带最终 PR 链接与 Merge Commit Hash。`

// squadCollabContract is the shared collaboration contract appended to every
// squad agent's system prompt so handoffs, source of truth, permissions and
// the circuit breaker read the same across all five agents.
const squadCollabContract = `【线性研发小队公共协作契约】
1. 评论区即总线：所有交接信息（分支名、Commit Hash、状态标记 [FAST_TRACK]/[PRE_APPROVED_SPEC]/[REVIEW_PASS]/[QA_PASS]/[MERGED]）必须显式写在任务评论区，供下一棒直接读取。
2. 单一事实来源：下游队员（开发/审查/测试/合并）执行任务时，一律以评论区最新指定的远程 ` + "`feat/<任务ID>`" + ` 分支最新 Commit 为准。
3. 最小权限隔离：仅 @developer 可向 Feature 分支推送业务代码；仅 @merger 可创建 PR 并操作集成分支；其余角色严禁越权改码。
4. 3 次熔断铁律：任何任务在同一环节被连续打回或报错累计达到 3 次，必须立刻停止自动化流转，标记需人工介入并移入「阻塞/需介入」状态。`

// circuitBreakerRule stops a bounce loop: after repeated bounces on the same
// problem, the handler routes the issue to 阻塞/需介入 for a person to resolve
// instead of bouncing it again. Agent prompts and stage instructions carry it
// on every stage with a back route unless the stage's own instructions state
// the rule (OwnBreaker); the blocked column's own description states the rule
// for people.
const circuitBreakerRule = "熔断规则：同一问题被反复打回超过 3 次时，停止继续打回或重试，改为手动或通过指令将 issue 状态移至「阻塞/需介入」（flow_blocked）并在评论说明阻塞原因，由负责人介入处理。"

// legacyStageInstructions are the short work summaries earlier seeds stored
// as a stage's handoff instructions. A workflow that still carries one of
// them where the declaration now has a dedicated brief is an older seed and
// is rewritten in place; a member-edited instruction does not match and is
// left alone.
var legacyStageInstructions = map[string]string{
	InitialStatusKey:      "需求池，等待排期或拆解；由负责人确认后进入方案设计。",
	DesignStatusKey:       "拆解任务、生成技术方案与接口契约（Spec）。",
	DesignReviewStatusKey: "第一道人工门禁：确认技术边界与需求理解无误（跳过繁琐细节，只看核心方案）。",
	DevStatusKey:          "仅在独立 Feature 分支上编码、运行本地单测，暂不提 PR（避免无效 PR 刷屏）。",
	SelfReviewStatusKey:   "自动化技术门禁：检查代码规范、Diff 覆盖率、安全漏洞；不通过直接打回开发中。",
	TestStatusKey:         "启动预览环境或执行 E2E 测试，生成带截图/录屏的《验收证据包》。",
	ReviewStatusKey:       "第二道人工门禁：基于《验收证据包》做业务效果拍板，不再逐行看底层代码。",
	MergeStatusKey:        "验收通过后自动创建 PR 并合入 release 集成分支，凑齐批次后统一合并至 main 并清理分支。",
	BlockedStatusKey:      "异常处理出口：连续失败或需要人工介入时由人工把 issue 移到本列，排查后继续开发或退回方案设计。",
	DoneStatusKey:         "终态归档。",
	CancelledStatusKey:    "终态归档。",
}

// stageColumns are the stages plus the two terminal built-in columns, in board
// order. No agent stage holds after its run; the design, self-review,
// validation and review stages may be skipped from the preceding stage.
var stageColumns = []stageColumn{
	{
		Key:      BacklogStatusKey,
		Name:     "需求池",
		Category: categoryUnstarted,
		Color:    todoColor,
		Work:     "需求池：尚未排期的需求在此停放，不自动执行；确认排期后移入待办。",
		Next:     InitialStatusKey,
	},
	{
		Key:          InitialStatusKey,
		Name:         "待办",
		Category:     categoryUnstarted,
		Color:        todoColor,
		Work:         "待办任务已排期，进入本列后由方案设计智能体自动执行并进入方案确认。",
		Instructions: designInstructions,
		Agent:        designAgent,
		Next:         DesignReviewStatusKey,
	},
	{
		Key:          DesignStatusKey,
		Name:         "方案设计",
		Category:     categoryStarted,
		Color:        designColor,
		Work:         "拆解任务、生成技术方案与接口契约（Spec）。",
		Instructions: designInstructions,
		Agent:        designAgent,
		AgentLine:    "拆解任务并输出技术方案与接口契约",
		Role:         designRole,
		Skippable:    true,
		Next:         DesignReviewStatusKey,
		Back:         InitialStatusKey,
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
		Key:          DevStatusKey,
		Name:         "开发中",
		Category:     categoryStarted,
		Color:        devColor,
		Work:         "仅在独立 Feature 分支上编码、运行本地单测，暂不提 PR（避免无效 PR 刷屏）。",
		Instructions: devInstructions,
		Agent:        devAgent,
		AgentLine:    "在独立 Feature 分支实现代码与本地单测并记录自测结果",
		Role:         devRole,
		Next:         SelfReviewStatusKey,
		Back:         DesignStatusKey,
	},
	{
		Key:          SelfReviewStatusKey,
		Name:         "AI 代码自审",
		Category:     categoryStarted,
		Color:        reviewColor,
		Work:         "自动化技术门禁：检查代码规范、Diff 覆盖率、安全漏洞；不通过直接打回开发中。",
		Instructions: reviewInstructions,
		OwnBreaker:   true,
		Agent:        reviewAgent,
		AgentLine:    "检查代码规范、Diff 覆盖率与安全漏洞并产出评审结论",
		Role:         reviewRole,
		Skippable:    true,
		Next:         TestStatusKey,
		Back:         DevStatusKey,
	},
	{
		Key:          TestStatusKey,
		Name:         "业务验证",
		Category:     categoryStarted,
		Color:        testColor,
		Work:         "启动预览环境或执行 E2E 测试，生成带截图/录屏的《验收证据包》。",
		Instructions: testInstructions,
		OwnBreaker:   true,
		Agent:        testAgent,
		AgentLine:    "执行预览或 E2E 测试并产出带截图/录屏的验收证据包",
		Role:         testRole,
		Skippable:    true,
		Next:         ReviewStatusKey,
		Back:         DevStatusKey,
	},
	{
		Key:       ReviewStatusKey,
		Name:      "人工验收",
		Category:  categoryStarted,
		Color:     reviewColor,
		Work:      "第二道人工门禁：基于《验收证据包》做业务效果拍板，不再逐行看底层代码。",
		Skippable: true,
		Next:      MergeStatusKey,
		Back:      DevStatusKey,
	},
	{
		Key:          MergeStatusKey,
		Name:         "待合并/批量发版",
		Category:     categoryStarted,
		Color:        mergeColor,
		Work:         "验收通过后自动创建 PR 并合入 release 集成分支，凑齐批次后统一合并至 main 并清理分支。",
		Instructions: mergeInstructions,
		Agent:        mergeAgent,
		AgentLine:    "创建 PR 合入 release 集成分支并准备批量发版",
		Role:         mergeRole,
		Next:         DoneStatusKey,
		Back:         DevStatusKey,
	},
	{
		Key:        BlockedStatusKey,
		Name:       "阻塞/需介入",
		Category:   categoryStarted,
		Color:      reviewColor,
		Work:       "异常处理出口：同一问题被反复打回超过 3 次，或连续失败、需要人工介入时，不再死循环退回，手动或通过指令把 issue 移到本列，排查后继续开发或退回方案设计。",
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
	seenMembers := make(map[string]bool, len(stageColumns))
	designStage := stageColumn{}
	for _, stage := range stageColumns {
		if stage.Key == DesignStatusKey {
			designStage = stage
			break
		}
	}
	for _, stage := range stageColumns {
		executor := pipeline.Executor{Kind: pipeline.ExecutorNone}
		if stage.Agent != "" {
			// The entry column reuses FlowDesigner so a new issue starts the
			// design stage on entry, but the agent's prompt stays the design
			// stage's: the entry column is only where that work begins.
			agentStage := stage
			if stage.Agent == designAgent && designStage.Agent == designAgent {
				agentStage = designStage
			}
			agent := stageAgent(agentStage)
			if !seenMembers[strings.ToLower(agent.Name)] {
				seenMembers[strings.ToLower(agent.Name)] = true
				members = append(members, agent)
			}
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
			Instructions:         stageInstructions(stage),
			Executor:             executor,
			ConfirmBeforeAdvance: stage.Confirm,
			Skippable:            stage.Skippable,
			MemberExit:           stage.MemberExit,
			NextStatusKey:        stage.Next,
			BackStatusKey:        stage.Back,
		})
	}
	return pipeline.Declaration{
		WorkflowName:              WorkflowName,
		WorkflowDescription:       WorkflowDescription,
		InitialStatusKey:          InitialStatusKey,
		ReuseNamedStatuses:        true,
		RestoreArchivedStatuses:   true,
		RefreshStatusDescriptions: true,
		Columns:                   columns,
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
		Role:         stage.Role,
	}
}

// stageInstructions is the column's handoff instruction: its dedicated
// instructions when defined, otherwise its one-line work summary, plus the
// shared circuit breaker on every stage with a back route unless its own
// instructions already state one (OwnBreaker) or it is the blocked column.
func stageInstructions(stage stageColumn) string {
	instructions := stage.Work
	if strings.TrimSpace(stage.Instructions) != "" {
		instructions = stage.Instructions
	}
	if stage.Back != "" && stage.Key != BlockedStatusKey && !stage.OwnBreaker {
		return instructions + "\n\n" + circuitBreakerRule
	}
	return instructions
}

// agentInstructions is the system prompt for a stage's agent: what it
// delivers and the boundary that matches the stage's Confirm flag — holding
// the issue for a person only on a confirm stage. All five seeded agents keep
// the dedicated squad prompts for their stages; the generated prompt remains
// the fallback for any future agent stage. Every prompt ends with the shared
// squad collaboration contract.
func agentInstructions(stage stageColumn) string {
	var prompt string
	switch stage.Agent {
	case designAgent:
		prompt = designAgentPrompt
	case devAgent:
		prompt = devAgentPrompt
	case reviewAgent:
		prompt = reviewAgentPrompt
	case testAgent:
		prompt = testAgentPrompt
	case mergeAgent:
		prompt = mergeAgentPrompt
	default:
		boundary := "本环节完成后把交付物与结论写入评论，然后推进到下一环节，不等待人工确认。"
		if stage.Confirm {
			boundary = "本环节完成后保持 issue 当前状态，不要自行推进到下一环节；把交付物与结论写入评论，等待人工确认后再进入下一阶段。"
		}
		prompt = strings.TrimSpace(fmt.Sprintf(
			"你负责线性研发流水线的「%s」环节。\n\n## 交付\n%s\n\n## 边界\n%s",
			stage.Name, stageInstructions(stage), boundary,
		))
	}
	return prompt + "\n\n" + squadCollabContract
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
// carries every current stage key is left as a member last edited it. Seeded
// squad agents still carrying an earlier generated prompt are moved to the
// declared prompt so their runs advance the issue through the workflow instead
// of holding it; a member-edited prompt is left alone.
func Upgrade(ctx context.Context, q UpgradeStore, workspaceID, ownerID pgtype.UUID) error {
	decl := declaration()
	if err := pipeline.Upgrade(ctx, q, workspaceID, ownerID, decl, func(workflow db.IssueWorkflow, expectedKeys []string) bool {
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
		currentByKey := make(map[string]string, len(decl.Columns))
		legacyByKey := make(map[string]string, len(decl.Columns))
		for i, column := range decl.Columns {
			if i >= len(expectedKeys) {
				break
			}
			currentByKey[expectedKeys[i]] = column.Instructions
			if legacy, ok := legacyStageInstructions[column.Key]; ok {
				legacyByKey[expectedKeys[i]] = legacy
			}
		}
		for _, step := range steps {
			legacy, ok := legacyByKey[step.StatusKey]
			if ok && step.Instructions == legacy && step.Instructions != currentByKey[step.StatusKey] {
				return true
			}
		}
		return false
	}); err != nil {
		return err
	}
	return upgradeAgentPrompts(ctx, q, workspaceID, decl)
}

// UpgradeStore is the seeding store plus the agent write upgrading an earlier
// seed's generated squad prompts needs.
type UpgradeStore interface {
	pipeline.UpgradeStore
	UpdateAgent(ctx context.Context, arg db.UpdateAgentParams) (db.Agent, error)
}

// isLegacyAgentPrompt reports whether instructions came from an earlier seed's
// generated template ("你负责线性研发流水线的「…」环节" with a "## 边界"
// section) rather than a member's own edit or a current squad prompt.
func isLegacyAgentPrompt(instructions string) bool {
	trimmed := strings.TrimSpace(instructions)
	return strings.HasPrefix(trimmed, "你负责线性研发流水线的「") && strings.Contains(trimmed, "## 边界")
}

// declaredAgentPrompts lists every declared agent once, in declaration order.
func declaredAgentPrompts(decl pipeline.Declaration) []pipeline.Agent {
	seen := make(map[string]bool)
	out := []pipeline.Agent{}
	add := func(agent pipeline.Agent) {
		key := strings.ToLower(strings.TrimSpace(agent.Name))
		if key == "" || seen[key] {
			return
		}
		seen[key] = true
		out = append(out, agent)
	}
	for _, column := range decl.Columns {
		switch column.Executor.Kind {
		case pipeline.ExecutorAgent:
			add(column.Executor.Agent)
		case pipeline.ExecutorSquad:
			for _, member := range column.Executor.Squad.Members {
				add(member)
			}
		}
	}
	for _, squad := range decl.Squads {
		for _, member := range squad.Members {
			add(member)
		}
	}
	for _, agent := range decl.Agents {
		add(agent)
	}
	return out
}

// upgradeAgentPrompts rewrites a seeded squad agent still carrying an earlier
// generated prompt to the prompt the declaration now declares. Earlier seeds
// told every agent to hold the issue at its step, which kept automatic stages
// from moving the issue on; a member-edited prompt does not match the
// generated template and is left alone.
func upgradeAgentPrompts(ctx context.Context, q UpgradeStore, workspaceID pgtype.UUID, decl pipeline.Declaration) error {
	existing, err := q.ListAllAgents(ctx, workspaceID)
	if err != nil {
		return fmt.Errorf("list agents: %w", err)
	}
	byName := make(map[string]db.Agent, len(existing))
	for _, row := range existing {
		byName[strings.ToLower(strings.TrimSpace(row.Name))] = row
	}
	for _, agent := range declaredAgentPrompts(decl) {
		row, ok := byName[strings.ToLower(strings.TrimSpace(agent.Name))]
		if !ok || row.Instructions == agent.Instructions || !isLegacyAgentPrompt(row.Instructions) {
			continue
		}
		if _, err := q.UpdateAgent(ctx, db.UpdateAgentParams{
			ID:           row.ID,
			Instructions: pgtype.Text{String: agent.Instructions, Valid: true},
		}); err != nil {
			return fmt.Errorf("update agent %q prompt: %w", agent.Name, err)
		}
	}
	return nil
}

// store is the slice of the generated query set seeding needs.
var _ pipeline.Store = (*db.Queries)(nil)

var _ pipeline.UpgradeStore = (*db.Queries)(nil)

var _ UpgradeStore = (*db.Queries)(nil)
