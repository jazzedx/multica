## 技术方案设计（MULT-261）· 统一跨工作台阶段命名 & 需求管理按链路阶段分组 `[设计方案]`

> 状态：方案设计完成，待人工确认。本阶段仅输出设计文档，**未修改任何代码、未创建分支、未提交 Commit**。
>
> 代码基线（只读核对）：`origin/xhb/fea_vertex_cop` @ `a75d703dc615bd0dfc91317b1f87eddf30aa76e6`（强制基线，禁止基于 `main`）。下文行号均按该基线。
>
> 建议开发分支：`xuhaibo/fea_261`（仓库 `docs/branch-naming.md` 兼容格式；若 `feat/MULT-261` 被 pre-receive 拒绝则按既有降级方案处理）。
>
> 历史参考：已取消的 MULT-253 方案/实现基于 `main @ aff91f025`，其审查还暴露「研发工作台同一单元格双命名」阻断项；本方案在 `xhb/fea_vertex_cop` 上重新核对基线后设计，并显式规避该问题（见 2.8、3）。

### 0. 根因与基线核对（实测）

同一条需求在五处各用一套推导，且词表与真实工作流已漂移：

| 位置 | 基线实现 | 实际展示 | 问题 |
| --- | --- | --- | --- |
| 调研工作台 | `cockpit/research/research-workbench.tsx:9138` 调 `workbenchSliceLabel("research", row)`（`cockpit/workbench-model.ts:243`） | 候选 / 分析中 | lifecycle 词表，与阶段无关 |
| 需求管理 | `management/model.ts:20-37,218-270` 的 `ManagementPhase`（`childPhaseOf` / `rootPhaseOf`）+ `management/requirement-management-page.tsx:375-393` 页签 | 调研中 0 / 文档设计 | 按内部枚举映射，有正文的 `backlog` 即判「文档设计」，「调研中」几乎恒为 0 |
| 文档工作台 | `cockpit/docs/model.ts:879-886` 的 `nextGateForStatus`：除 `gate_2..gate_5/station_3..5` 外**一律兜底 `gate_2`**；列表用 `workbenchSliceLabel("docs", row)`（`docs-workbench.tsx:2363,2697`） | G2 范围确认待确认 / 待分析 | `backlog/todo/flow_dev...` 全被误判为「G2 范围确认待确认」 |
| 研发工作台 | `cockpit/dev/dev-workbench.tsx:618` 只显示 `projection.nodeLabel`（节点名）；`dev/model.ts` 只投影 dev 切片 | 不出现 | 未进入 dev 切片的候选/文档设计需求不出现；进入后节点名与其它工作台不同源 |
| 流水线控制台 | `pipeline-console/copy.ts:189-205` 的 `statusLabels` + `workspace-model.ts:131-139,313-321`（`backlog` 映射为「待办」）；`workspace-view.tsx:527` | 待办 / 未进入运行 | `statusLabels` 缺 `flow_dev`；`backlog` 与 `todo` 同名「待办」；与真实工作流节点名不一致 |

真实工作流状态（`server/internal/custom/linearflow/config/default/pipeline.yaml`，基线已核对）：`backlog` 需求池、`todo` 待办、`flow_design` 方案设计、`flow_design_review` 方案确认、`flow_dev` 开发中、`flow_self_review` AI 代码自审、`stage_4` 业务验证、`flow_review` 人工验收、`flow_merge` 待合并/批量发版、`flow_blocked` 阻塞/需介入、`done` 已完成、`cancelled` 已取消。前端共享词表 `linear-flow/pipeline-nodes.ts:12-160` 缺 `flow_dev / flow_self_review / flow_blocked`，且 `flow_design_review` 叫「方案设计确认」、`stage_4` 叫「业务测试」、`flow_review` 叫「人工审核」、`flow_merge` 叫「代码合并」、`done` 叫「完成」；`cockpit/five-stage.ts:28-77` 与 `workflow-stages.ts:112-163` 也缺 `flow_self_review / flow_blocked` 映射。

**根因结论**：缺少一套面向用户、且能追溯到工作流节点的统一链路阶段模型；需求管理把「内部枚举」当阶段；文档工作台门禁位置默认兜底 G2；各工作台各自维护节点名。

---

## 1. 范围边界

### 本次要做（In Scope）

1. 新增共享链路阶段模型 `packages/custom-requirements/stage-chain/model.ts`（纯函数）：定义面向用户的 8 个固定阶段 `调研 → 范围确认 → PRD/UED → 契约 → 研发 → 发布 → 已交付 / 已取消`（另 `待识别` 仅异常状态出现），按工作流状态键 + 需求正文/门禁证据推导，并输出可追溯的 `trace`（底层节点或门禁）。
2. 新增共享展示组件 `packages/custom-requirements/stage-chain/stage-badge.tsx`：`RequirementStageBadge`（行内阶段徽标，可见文本仅阶段名）与 `RequirementStageTrail`（详情四行追溯：当前阶段 / 底层节点或门禁 / 工位·负责人 / 下一步），并在 `package.json` 导出 `./stage-chain`。
3. 修正共享词表使其与 `pipeline.yaml` 一致：`linear-flow/pipeline-nodes.ts`（新增 `flow_dev / flow_self_review / flow_blocked`，节点名对齐；`station_7` 作为旧版别名保留）、`workflow-stages.ts`、`cockpit/five-stage.ts`、demo 工作流夹具（`server/pipeline-console/fixture.ts` + `demo.ts`）。
4. `delivery-control` 投影新增派生字段 `chainStage`、`approvedGates`（不持久化），并放宽门禁证据读取条件，使工作区级（需求管理）与项目级（三工作台）都能用同一函数算出阶段。
5. 五处统一挂载同一组件、同一位置：
   - 调研工作台（候选列表状态列 + 候选详情）；
   - 需求管理（层级表阶段单元 + 详情面板；页签改为按链路阶段分组，计数与列表行同源）；
   - 文档工作台（两处列表徽标 + 聊天进度行 + 右侧上下文 + 分析区门禁步骤条，移除 G2 兜底）；
   - 研发工作台（节点列 + 详情；同一单元格只保留一个阶段名，消除双命名）；
   - 流水线控制台（工作空间列表状态单元；`inbox` 状态名改读共享词表；服务端工作空间归一化补 `is_requirement` / `has_description` 两个派生字段）。
6. 同步单测/组件测试与词表变更影响的断言；同步解决方案设计文档与实现说明（交付节点归档）。

### 本次不做（Out of Scope）

- 不修改 Go 后端、`seed.go` / `pipeline.yaml` 工作流定义、状态流转与权限/签认逻辑；不自动推进或自动签认任何状态。
- 不新增数据库表、后端接口或迁移；不新增网络请求（流水线控制台新增字段来自已有 `/api/issues` 响应中的 `labels` 与 `description`）。
- 不重命名/删除路由；旧 `phase` URL 值做兼容映射，不破坏收藏链接。
- 不改变各工作台切片归属（`requirementWorkbenchSlices`）：**未进入研发切片的需求仍不会出现在研发工作台**（这是 dev 工作台的定义）；一旦进入研发切片，其在研发工作台显示的阶段名与其他工作台同源一致。
- 不改变 `workbenchSliceLabel` 的切片语义（保留给切片标签/兼容导出，仅展示列改用阶段徽标）。
- 不修复与本次无关的既有问题（如 `packages/views` 外部依赖缺失导致的测试解析失败）。
- 本设计阶段不修改任何代码、不创建分支、不提交 Commit。

---

## 2. 核心方案与接口契约

### 2.1 统一阶段模型：`packages/custom-requirements/stage-chain/model.ts`

纯函数、无 React / 无网络依赖。依赖：`../linear-flow/pipeline-nodes`、`../lifecycle`（`AnalysisGateId`、`ANALYSIS_GATE_SEQUENCE`、`ANALYSIS_GATE_TITLES`、`RequirementArtifact`、`RequirementLifecycleState`）、`../delivery-control/model`（仅 `import type`：`SpecStatus`、`RequirementSourceTrace`、`RequirementType` 等）。

```ts
export type ChainStageKey =
  | "research" | "scope" | "spec" | "contract"
  | "develop" | "release" | "done" | "cancelled" | "unknown";

export interface ChainStageDefinition {
  key: ChainStageKey;
  label: string;             // 调研 / 范围确认 / PRD/UED / 契约 / 研发 / 发布 / 已交付 / 已取消 / 待识别
  order: number;             // 1..8，unknown=99
  station: string;           // 负责工位
  defaultNextAction: string; // 默认下一步动作
  tab: boolean;              // 是否作为需求管理固定页签（unknown=false，按需追加）
}

export const CHAIN_STAGES: readonly ChainStageDefinition[];
export const CHAIN_STAGE_TABS: readonly (ChainStageKey | "all")[]; // all + research..cancelled
export function chainStageDef(key: ChainStageKey): ChainStageDefinition;

export type ChainStageTrace =
  | { kind: "pipeline-node"; key: string; label: string }                              // 如 flow_dev / 开发中
  | { kind: "analysis-gate"; key: AnalysisGateId; label: string; state: "pending" | "unread" }
  | { kind: "status"; key: string | null; label: string }                              // backlog→需求池 / todo→待办 / done→已完成
  | { kind: "none" };                                                                  // 尚未进入流水线

export interface ChainStageResult {
  key: ChainStageKey;
  label: string;
  order: number;
  station: string;
  nextAction: string;     // 线性节点优先取 linearNextActionLabel(statusKey)，否则取阶段默认
  blocked: boolean;       // 正交标记：flow_blocked 或入参 blocked
  trace: ChainStageTrace;
  traceHint: string;      // 「底层节点：flow_dev「开发中」」「底层门禁：G2「范围确认」（待确认/未读取门禁记录）」「底层状态：backlog「需求池」」
}

export interface ChainStageInput {
  statusKey?: string | null;
  status?: string | null;
  requirementType?: RequirementType;
  specStatus?: SpecStatus;
  approvedGates?: readonly string[];
  artifacts?: readonly RequirementArtifact[];
  sourceTrace?: RequirementSourceTrace;
  lifecycle?: RequirementLifecycleState;
  blocked?: boolean;
}

export function chainStageOfRequirement(input: ChainStageInput): ChainStageResult;
/** 行对象统一入口：优先用投影时算好的 chainStage，缺省时现场推导（兼容旧数据/未刷新缓存）。 */
export function chainStageOfRow(row: ChainStageInput & { chainStage?: ChainStageResult }): ChainStageResult;

export interface AnalysisGateStep { gateId: AnalysisGateId; state: "done" | "now" | "todo" | "unstarted"; }
export function analysisGateStepsOf(stage: ChainStageResult): AnalysisGateStep[];
export function nextAnalysisGateOf(stage: ChainStageResult): AnalysisGateId | null;
/** 仅阶段推导需要读取根 Issue 门禁标记的状态集合（不影响 lifecycle 既有语义）。 */
export function needsChainGateEvidence(statusKey: string | null | undefined): boolean;
```

**阶段定义表（固定）**

| key | label | order | station（工位） | defaultNextAction | tab |
| --- | --- | --- | --- | --- | --- |
| research | 调研 | 1 | 调研工作台 · 负责人 | 补充需求描述并启动文档分析 | 是 |
| scope | 范围确认 | 2 | 文档工作台 · G2 范围确认 | 在文档工作台确认范围与拆分清单（G2） | 是 |
| spec | PRD/UED | 3 | 文档工作台 · G3 PRD 确认 / G4 设计确认 | 完成并确认 PRD / UED（G3 / G4） | 是 |
| contract | 契约 | 4 | 文档工作台 · G5 契约确认 | 完成并确认架构与契约（G5），推送研发 | 是 |
| develop | 研发 | 5 | 研发流水线（方案设计 → 方案确认 → 开发中 → AI 代码自审 → 业务验证） | 按流水线推进开发、自审与业务验证 | 是 |
| release | 发布 | 6 | 人工验收（XHB）→ 待合并/批量发版（FlowMerger） | 完成人工验收并合并发版 | 是 |
| done | 已交付 | 7 | — | 无（已交付） | 是 |
| cancelled | 已取消 | 8 | — | 无（已取消） | 是 |
| unknown | 待识别 | 99 | — | 核对底层工作流状态 | 否（计数 > 0 时动态追加） |

**推导优先级（实现即契约，单测逐条覆盖）**

| 优先级 | 输入条件 | 结果 key | trace |
| --- | --- | --- | --- |
| P0 | `statusKey=cancelled` 或 `lifecycle=terminated` | `cancelled` | `status{cancelled,已取消}` |
| P1 | `statusKey=done` 或 `lifecycle∈{released,retro_done}` | `done` | `status{done,已完成}` |
| P2 | 线性流节点：`flow_design / flow_design_review / flow_dev / flow_self_review / stage_4 / flow_blocked` → `develop`（`flow_blocked` 置 `blocked=true`）；`flow_review / flow_merge` → `release`；旧别名 `station_7` 视为 `flow_dev` | 见左 | `pipeline-node{key, workflowStatusLabel(key)}` |
| P3 | `requirementType=轻量` | `develop` | `status{statusKey, 轻量}` |
| P4 | 标准需求的入口/分析态：`backlog / todo / "" / station_1 / gate_1 / station_2..gate_5 / design_spec / ready` | 见下 | `analysis-gate` 或 `status` / `none` |
| P5 | 旧版研发/发布键：`station_6..gate_9`、`in_progress`、`code_review`、`stage_3..stage_7`、`biz_audit`、`ready_to_release` → `develop`/`release`；`released`、`archived` → `done` | 见左 | `status{key,statusName}` |
| P6 | 非空且完全不识别的状态键 | `unknown` | `status{key, statusName || key}` |
| P7 | 空状态且无任何信息 | `research` | `none` |

P4 细化：
1. `approved = new Set(approvedGates ?? [])`；`hasEvidence = specStatus ∈ {draft, clarifying, finalized} || approved.size > 0 || sourceTrace.stageDocs.length > 0 || artifacts.length > 0`。
2. `!hasEvidence` → `research`；trace：`backlog → status{backlog, 需求池}`、`todo → status{todo, 待办}`、其它空/入口键 → `none`。
3. 确定 `atGate`：若状态键显式指向旧版门禁（`station_2/gate_2→gate_2`、`station_3/gate_3→gate_3`、`station_4/gate_4→gate_4`、`station_5/gate_5→gate_5`）且未在 `approved`，取该门禁；否则取 `ANALYSIS_GATE_SEQUENCE` 中第一个未通过的门禁；若四个门禁均已通过 → `develop`（`status{statusKey, 全部门禁已通过}`）。
4. `atGate` 映射：`gate_2 → scope`、`gate_3 / gate_4 → spec`、`gate_5 → contract`；trace `analysis-gate{key: atGate, label: ANALYSIS_GATE_TITLES[atGate], state: "pending"}`。
5. `approvedGates === undefined`（证据未加载 / 拉取失败）且 `hasEvidence`：保守归 `scope`，trace `analysis-gate{gate_2, 范围确认, state: "unread"}`，`traceHint` 标注「未读取门禁记录」，不做更远推断。
6. **MULT-248 实测形态**（`backlog` + 有需求正文、G2 未通过）→ 全局统一为 `scope`「范围确认」（证据已读取时 trace 为 `analysis-gate gate_2 pending`；未读取时为 `gate_2 unread`）。

`analysisGateStepsOf(stage)`：`research → 4 项 unstarted`；`scope → gate_2 now、其余 todo`；`spec → 依据 `stage.trace.key`：`gate_3` 时 g2 done/g3 now，`gate_4` 时 g2,g3 done/g4 now，其余 todo`；`contract → g2..g4 done、g5 now`；`develop/release/done → 4 项 done`；`cancelled/unknown → 4 项 todo`。`nextAnalysisGateOf(stage)`：`research → null`，`scope → gate_2`，`spec → trace.key 为 gate_3 或 gate_4`，`contract → gate_5`，其余 `null`。

`needsChainGateEvidence(statusKey)`：返回 `true` 当且仅当 `statusKey ∈ {backlog, todo, "", station_1, gate_1, station_2..station_5, gate_2..gate_5, design_spec, ready}`；不修改 `lifecycle.ts:178` 的 `statusNeedsGateEvidence`（保持 lifecycle 既有语义）。

### 2.2 共享展示组件：`packages/custom-requirements/stage-chain/stage-badge.tsx`（`"use client"`）

```tsx
export function RequirementStageBadge(props: {
  stage: ChainStageResult;
  size?: "sm" | "md";          // 默认 "sm"
  showBlocked?: boolean;       // 默认 true
  className?: string;
}): JSX.Element;
// 可见文本：stage.label（blocked && showBlocked 时追加「 · 阻塞」，且仅追加一次）
// title 与 aria-label：`当前阶段：${label}${blocked ? "（阻塞）" : ""} · ${stage.traceHint} · 工位：${stage.station} · 下一步：${stage.nextAction}`
// DOM 属性：data-chain-stage={key} data-stage-trace-kind={trace.kind} data-stage-trace-key={trace.key ?? ""} data-stage-blocked={blocked}

export function RequirementStageTrail(props: {
  stage: ChainStageResult;
  ownerLabel?: string; // 可选：已有负责人名称时传入（如研发工作台 projection.ownerLabel、流水线控制台 assignee_name）
  className?: string;
}): JSX.Element;
// 详情四行（<dl data-stage-trail>）：当前阶段 / 底层节点或门禁（stage.traceHint）/ 工位·负责人（station + ` · ${ownerLabel}`）/ 下一步动作（nextAction）
```

**「同一位置 / 同一组件」口径**：五处列表行统一在「需求编号 + 标题」之后的首个状态单元渲染同一个 `RequirementStageBadge`，行内**只出现这一个阶段名**；底层节点/门禁、工位、下一步全部进入 `title`/`aria-label` 与详情页 `RequirementStageTrail`。不再把旧节点名与阶段名并排放在同一单元格（规避 MULT-253 的审查阻断项）。

### 2.3 共享词表对齐

**`linear-flow/pipeline-nodes.ts`**
- `LINEAR_PIPELINE_STATUS_KEYS` 调整为：`todo, flow_design, flow_design_review, flow_dev, flow_self_review, stage_4, flow_review, flow_merge, flow_blocked, done, cancelled`（`backlog` 不进线性键，避免改变 `isLinearPipelineStatus` / lifecycle 既有行为）。
- `LINEAR_PIPELINE_NODES` 节点名与 `pipeline.yaml` 对齐：

| key | label | stage | lifecycle | manualGate | blocked | nextActionLabel |
| --- | --- | --- | --- | --- | --- | --- |
| todo | 待办 | analysis | candidate | false | false | 负责人确认后进入方案设计 |
| flow_design | 方案设计 | design | in_dev | false | false | 等待方案设计完成 |
| flow_design_review | 方案确认 | design | in_dev | true | false | 去签认 |
| flow_dev（新增） | 开发中 | develop | in_dev | false | false | 等待开发与自测 |
| flow_self_review（新增） | AI 代码自审 | test | in_dev | false | false | 等待 AI 代码自审 |
| stage_4 | 业务验证 | test | in_dev | false | false | 等待业务验证 |
| flow_review | 人工验收 | review | in_dev | true | false | 去签认 |
| flow_merge | 待合并/批量发版 | release | in_dev | false | false | 等待合并与批量发版 |
| flow_blocked（新增） | 阻塞/需介入 | design | in_dev | false | true | 需人工介入排查 |
| done | 已完成 | release | released | false | false | 已交付 |
| cancelled | 已取消 | null | terminated | false | false | 已取消 |

- 新增导出：
  - `LINEAR_PIPELINE_LEGACY_ALIASES: Readonly<Record<string, LinearPipelineStatusKey>> = { station_7: "flow_dev" }`；`linearPipelineNode()` 先按别名归一化再取节点（`isLinearPipelineStatus` 对 `station_7` 仍为 `true`，保持旧工作区不落入「待识别」）。
  - `WORKFLOW_STATUS_LABELS: Readonly<Record<string, string>>`（含 `backlog: "需求池"` + 全部线性节点 label）与 `workflowStatusLabel(key): string | null`，作为 trace/控制台/工作空间的唯一状态词表。
  - `LinearPipelineNodeSpec` 增加 `blocked?: boolean` 字段；`linearStatusKeys()` 如需可导出（可选）。
- 消费方自动跟随：`cockpit/dev/model.ts` 节点名、`docs/split-tree-model.ts` 已读 `linearNodeLabel`、`workbench-model.ts` 的 lifecycle 投影（`flow_dev/flow_self_review/flow_blocked` 自动归 `in_dev`）。

**`workflow-stages.ts`**：`WORKBENCH_STAGE_BY_STATUS_KEY` 补 `flow_self_review: "test"`、`flow_blocked: "develop"`（已有 `flow_dev: "develop"`）。

**`cockpit/five-stage.ts`**：`FIVE_STAGE_BY_STATUS` 补 `flow_dev: "development"`、`flow_self_review: "development"`、`flow_blocked: "development"`（保留 `data-stage` 既有取值，避免既有 E2E/测试断裂）。

**demo 夹具**：`server/pipeline-console/fixture.ts:451` 的 `DEMO_WORKFLOW_YAML` 状态键/工位名对齐 `pipeline.yaml`（`flow_design_review→flow_dev`、新增 `flow_self_review` / `flow_blocked`，`station_7` 移除，工位名改为 方案确认/开发中/AI 代码自审/业务验证/人工验收/待合并/批量发版/阻塞/需介入/已完成/已取消）；`server/pipeline-console/demo.ts:14-28` 的 `DEMO_INSTRUCTIONS` 键同步改 `flow_dev / flow_self_review / flow_blocked / flow_review / flow_merge`。

### 2.4 投影层：`delivery-control/model.ts` + `use-delivery-requirements.ts`

`Requirement`（`model.ts:46-102`）新增可选派生字段（不持久化）：
```ts
chainStage?: ChainStageResult;
approvedGates?: readonly string[];
```
`useDeliveryRequirements`（`use-delivery-requirements.ts`）：
- 证据拉取条件（当前 `:105-114` 要求 `scopeProjectId` + `statusNeedsGateEvidence` + 标准需求）改为：
  ```ts
  const evidenceIssues = useMemo(() => {
    if (!issues.data || !properties.data) return [];
    return issues.data.issues.filter(
      (issue) =>
        (!scopeProjectId || issue.project_id === scopeProjectId) &&
        needsChainGateEvidence(issue.status) &&
        requirementMetaFromIssue(issue, properties.data).requirementType === "标准",
    );
  }, [issues.data, scopeProjectId, properties.data]);
  ```
  即工作区级（`useDeliveryRequirements()` 无 projectId）与项目级都能拿到根 Issue 的 `pipeline:gate` 标记；查询键沿用 `deliveryRequirementKeys.evidence(wsId, issueId)` 共享缓存，`staleTime: 30_000`。
- 映射每行时，在 `requirementLifecycle(...)` 之后：
  ```ts
  const approvedGates = markers?.approvedGates;
  const chainStage = chainStageOfRequirement({
    statusKey: issue.status,
    status: base.status,
    requirementType: meta.requirementType,
    specStatus: base.specStatus,
    approvedGates,
    artifacts: markers?.artifacts,
    sourceTrace,
    lifecycle: lifecycle.state,
    blocked: lifecycle.blocked,
  });
  ```
  返回行增加 `chainStage`、`approvedGates`（`markers` 未加载时为 `undefined`）。`useDeliveryRequirements` 依赖数组补 `needsChainGateEvidence` 相关无变更（纯函数）。
- 证据拉取失败/未返回：`approvedGates` 为 `undefined` → 模型走 2.1 P4-5 保守兜底（有正文 → scope + 「未读取门禁记录」），不白屏。

### 2.5 需求管理：`management/`

**`model.ts`**
- 阶段枚举职责替换（保留旧导出为 `@deprecated` 别名，避免外部 import 断裂；仓库内已确认仅 `management/*` 使用）：
  ```ts
  export type ManagementStageFilter = "all" | ChainStageKey;
  export const MANAGEMENT_STAGE_FILTERS: readonly ManagementStageFilter[] = ["all", "research", "scope", "spec", "contract", "develop", "release", "done", "cancelled"];
  export const MANAGEMENT_PHASES = MANAGEMENT_STAGE_FILTERS;             // @deprecated 兼容
  export type ManagementPhaseFilter = ManagementStageFilter;              // @deprecated
  export type ManagementPhase = ChainStageKey;                            // @deprecated
  ```
- `ManagedRequirementNode`（`:75-88`）：`phase: ManagementPhase` → `chainStage: ChainStageResult`。`buildRequirementHierarchy` 构建叶子时用 `chainStageOfRequirement({...row 输入, approvedGates: row.approvedGates})`；Epic 聚合：
  ```ts
  export function epicChainStageOf(
    epic: Requirement,
    children: readonly ManagedRequirementNode[],
  ): ChainStageResult;
  ```
  规则：Epic 自身为 `cancelled / done / research / scope / spec / contract` → 取自身；否则若有子项 → 取子项中 `order` 最小且非 `done/cancelled` 的阶段（全部 `done` → `done`；全部 `cancelled` → 取自身）；无子项 → 自身。
- 查询：`ManagementQuery.phase: ManagementStageFilter`；`parseManagementQuery` 旧值兼容：`docs → all`、`dev → develop`、`terminated → cancelled`（`research/done` 同名保留）；`serializeManagementQuery` 输出新键。
- `matchesManagementQuery`：`query.phase !== "all"` 时比较 `node.chainStage.key`。
- `managementStageCounts(nodes, query): Record<ManagementStageFilter, number>`：与 `filterManagementNodes` 共用 `matchesNonPhase`，按 `node.chainStage.key` 计数，保证「页签计数 == 该页签可见行数」且各阶段之和 == `all`。保留 `managementPhaseCounts` 为别名 `@deprecated` 指向新函数。

**`copy.ts`**：`tabs` / `phases` / `phaseHints` 改为由 `CHAIN_STAGES` 派生（`tabs: all→全部 + 各阶段 label`；`phaseHints[key] = defaultNextAction`）；`tabsLabel` 改「按链路阶段筛选需求」；保留 `devStates` / `docStatus` 等 Feature 级文案。

**`requirement-management-page.tsx`**：页签遍历 `MANAGEMENT_STAGE_FILTERS`，`unknown` 仅当 `counts.unknown > 0` 时追加；`data-phase` 保持输出筛选 key（新值）；页面标题/提示不变。

**`hierarchy-table.tsx`**：Epic 行第二列（当前进展）与 Feature 行第二列统一渲染 `<RequirementStageBadge stage={node.chainStage} />`（Epic 下方补充 `工位：{station} · 下一步：{nextAction}` 文案；Feature 下方保留 `COPY.devStates[feature.devState]` 作为研发 Issue 进度说明，不出现第二个阶段名）。标题单元格保持「展开按钮 + 编号 + 层级徽标 + 标题」不再新增徽标。

**`requirement-detail-panel.tsx:249-253`**：Epic 头部 `COPY.phases[root.phase]` 徽标 → `<RequirementStageBadge stage={node.chainStage} />`；链路/来源区新增 `<RequirementStageTrail stage={node.chainStage} />`。

**`use-management-requirements.ts` / `index.ts`**：类型与导入改为 `ManagementStageFilter` / `managementStageCounts`，`counts: Record<ManagementStageFilter, number>`；`index.ts` 导出新符号并保留旧符号 `@deprecated`。

### 2.6 调研工作台与共享需求表：`cockpit/`

- `cockpit/cockpit-page.tsx:713-720,732-756`：共享表第 3 列 `COCKPIT_COPY.colSlice` → `colStage`（文案「当前阶段」），单元格 `<Badge>{workbenchSliceLabel(...)}</Badge>` → `<RequirementStageBadge stage={chainStageOfRow(row)} />`；`data-stage={fiveStageOfRequirement(row)}` 保留，新增 `data-chain-stage={stage.key}`。
- `cockpit/copy.ts:63-64`：新增 `colStage: "当前阶段"`（保留 `colSlice` 导出兼容）。
- `cockpit/research/research-workbench.tsx:9098,9138`：表头 `RESEARCH_COPY.colStatus` 文案改「当前阶段」；`<Badge variant="outline">{workbenchSliceLabel("research", row)}</Badge>` → `<RequirementStageBadge stage={chainStageOfRow(row)} />`；其余「需求状态 / 确认人」徽标保留。
- `cockpit/research/requirement-detail.tsx:113-127`：头部编号/徽标区下方（或标签行后）增加 `<RequirementStageTrail stage={chainStageOfRow(requirement)} />`。
- `cockpit/requirement-detail.tsx:148-152`：原 `{requirement.status}` 文本行 → `RequirementStageBadge` + `RequirementStageTrail`（保留 `specBadge`）。

### 2.7 文档工作台：`cockpit/docs/`

- `cockpit/docs/model.ts:879-886`：`nextGateForStatus` 保留导出并标 `@deprecated`，实现改为 `nextAnalysisGateOf(chainStageOfRequirement({ statusKey }))`（不再对未知/入口状态默认 `gate_2`）；仓库内调用方全部迁移到 `nextAnalysisGateOf(chainStageOfRow(row))`。
- `cockpit/docs/epic-workspace.tsx`：
  - `EpicGateState` 增加 `"unstarted"`（文案「未开始」）；
  - `epicGateSteps(stage: ChainStageResult)` 委托 `analysisGateStepsOf(stage)`（保留旧 `epicGateSteps(nextGate)` 重载/工具函数或改为内部函数，测试同步）；
  - `EpicGateStrip({ stage })` / `EpicNextStrip({ stage })`：`nextGate = nextAnalysisGateOf(stage)`；`research` 文案「尚未开始文档分析，补全需求描述后从 G2 范围确认开始」；`develop/release/done` 显示「分析阶段门禁已全部通过」；`unstarted` 步骤渲染弱化态。
- `cockpit/docs/requirement-analysis.tsx:739,2816-2817`：由 `requirement` + `approvedGates` 计算 `chainStage = chainStageOfRequirement({ statusKey: requirement.statusKey, status: requirement.status, requirementType: requirement.requirementType, specStatus: requirement.specStatus, approvedGates, artifacts: markers.artifacts, sourceTrace: requirement.sourceTrace })`；`nextGate = nextAnalysisGateOf(chainStage)`；渲染 `<EpicGateStrip stage={chainStage} />`、`<EpicNextStrip stage={chainStage} />`；在分析区头部渲染 `RequirementStageBadge` + `RequirementStageTrail`（`ownerLabel` 可取自 requirement.pipelineOwner 解析，缺省仅工位）。
- `cockpit/docs/docs-workbench.tsx`：
  - `:639-646` `autoAdvanceBaseApprovedGates` 改为由 `selectedRow/autoAdvanceRequirement` 的 `chainStage`：`nextAnalysisGateOf(chainStage)` 为 null 时取全序列，否则取该门禁之前的序列；
  - `:2363`、`:2697` 两处列表徽标 `{workbenchSliceLabel("docs", row)}` → `<RequirementStageBadge stage={chainStageOfRow(row)} />`；
  - `:2885` `chatProgressRows.slice` 值改为 `chainStageOfRow(row).label`（字段名不变）；
  - `:3923,3968` `ContextPanel`：`nextGate` 由 `selectedRow ? nextAnalysisGateOf(chainStageOfRow(selectedRow)) : null` 推导；`{selectedRow.status}` 替换为 `<RequirementStageTrail stage={chainStageOfRow(selectedRow)} />`。
- `cockpit/docs/split-tree-model.ts:101-112,140,191`：`stageLabelOf` 优先 `linearNodeLabel(statusKey)`（或优先 `chainStageOfRow(requirement).label` 统一阶段名），再回退 `DOCS_COPY.splitTreeStageLabels`；`nextAction` 优先 `linearNextActionLabel(statusKey) ?? chainStage.nextAction`；`makeNode` 的 `nextGate` 改由 `nextAnalysisGateOf(chainStageOfRow(requirement))` 推导。
- `cockpit/docs/queue-model.ts:21-38`：`gateQueue` 改为 `const stage = chainStageOfRow(row); const gate = nextAnalysisGateOf(stage); if (!gate) return [];`（`research` 阶段不再进入门禁队列）。
- `cockpit/docs/copy.ts`：`splitTreeStageLabels` 删除与线性节点重复的 `flow_design / flow_design_review / flow_review / flow_merge` 条目（改由 `linearNodeLabel` 提供）；`splitTreeNextActions` 删除线性条目（改由 `linearNextActionLabel`）；`epicWorkspace.gateStates` 增 `unstarted: "未开始"`；新增 `studioStageTrailTitle`、`epicNextUnstarted`、`epicNextAllPassed` 等文案；`contextNextGate` 保留。

### 2.8 研发工作台：`cockpit/dev/`

- `cockpit/dev/model.ts`：`DevNodeProjection` 增加 `chainStage: ChainStageResult`。`devNodeProjection` 每次返回都附 `chainStage: chainStageOfRow(requirement)`；`nodeLabel` 随共享词表修正自动变为 方案确认 / 开发中 / AI 代码自审 / 业务验证 / 人工验收 / 待合并/批量发版（`flow_blocked` 节点名 阻塞/需介入）；`pendingDevGateFor` 已在 `flow_design_review / flow_review` 返回线性键，保持不变；`deliveryBucketOf` 经 `requirementLifecycleState` 自动把新键归 `in_dev`。
- `cockpit/dev/dev-workbench.tsx:618`：节点列由 `{projection.nodeLabel}` 改为 `<RequirementStageBadge stage={projection.chainStage} />`（**不再同格并排 `projection.nodeLabel`**）；
- `:840` 详情头部 `{requirement.status}` 原始徽标 → `<RequirementStageBadge stage={projection.chainStage} />`；
- `:848` `{DEV_COPY.colNode}：{projection.nodeLabel}` 行 → `<RequirementStageTrail stage={projection.chainStage} ownerLabel={projection.ownerLabel} />`（底层节点 key+名在 `traceHint` 内可追溯；`colOwner / colNextStep` 的下一步与签认按钮保留，删去重复列节点文案以免双命名）。

### 2.9 流水线控制台：`pipeline-console/` + `server/pipeline-console/workspace.ts`

- `pipeline-console/copy.ts:189-205`：`statusLabels` 删除线性节点重复条目（`todo/flow_design/flow_design_review/station_7/flow_self_review/stage_4/flow_review/flow_merge/flow_blocked/done`），保留运行态 `in_progress / waiting_confirmation / escalated / delivered / cancelled`；新增：
  ```ts
  export function consoleStatusLabel(statusKey: string | null | undefined): string;
  // workflowStatusLabel(key) ?? CONSOLE_COPY.statusLabels[key] ?? key
  ```
- `pipeline-console/inbox-view.tsx:99-104,486`：改用 `consoleStatusLabel(rawStatus)`（`displayStatusName` 仍优先用 `snapshot.workflow.stations` 名称）。
- `pipeline-console/workspace-model.ts`：
  - `WorkspaceWorkItem`（`:46-65`）新增可选字段 `is_requirement?: boolean; has_description?: boolean;`（旧 fixture/响应缺省 `false`）；
  - `parseWorkItem`（`:207-228`）读取两字段（布尔归一化）；
  - `WORKSPACE_BUILTIN_STATUS_LABEL.backlog`（`:132`）由「待办」改「需求池」；
  - `workspaceStatusLabel` 优先 `workflowStatusLabel(item.status)`，再回退内置/status_name/category；
  - 新增：
    ```ts
    export function workspaceChainStageOf(item: WorkspaceWorkItem): ChainStageResult | null;
    // 非需求 → null；需求 → chainStageOfRequirement({ statusKey: item.status, status: item.status_name,
    //   requirementType: "标准", specStatus: item.has_description ? "draft" : "missing" })
    ```
- `pipeline-console/workspace-view.tsx:526-528`：状态单元对需求行渲染 `<RequirementStageBadge stage={stage} />`（`stage = workspaceChainStageOf(item)`）；非需求行保持现有 `TonePill + workspaceStatusLabel`。列头 `WS_COPY.columns.status` 改为「当前阶段 / 状态」，`Pipeline`（「未进入运行」）列逻辑不变。
- `server/pipeline-console/workspace.ts:190-227`：`normalizeIssue` 仅新增两个派生字段（不新增请求；`/api/issues` 默认响应已含 `labels` 与 `description`）：
  - `is_requirement`：`labels` 中任一项的 `name` trim 后**精确等于**「需求」（与前端 `REQUIREMENT_LABEL_NAME` 一致，兼容字符串标签与 `{name}` 对象）；
  - `has_description`：`description` 为字符串且 `trim()` 非空。
- 控制台无法读取根 Issue 门禁标记：`workspaceChainStageOf` 不传 `approvedGates` → 有正文的标准需求按 2.1 P4-5 统一显示「范围确认」并标注「未读取门禁记录」，不凭空推断 G3–G5（精确门禁位置列为后续迭代）。

### 2.10 验收标准（AC 契约）

- **AC-01 跨工作台阶段名一致**：Given 标准需求 `MULT-248`（`statusKey=backlog`、有需求正文、G2 未通过）；When 在调研工作台、需求管理、文档工作台、流水线控制台查看该行（进入研发切片后在研发工作台查看）；Then 四处/五处行内徽标均显示「范围确认」，`data-chain-stage="scope"`，可见文本一致；进入 `flow_dev` 后各处一致显示「研发」。
- **AC-02 需求管理页签按链路阶段分组且计数一致**：Given 需求管理加载混合阶段需求；When 查看页签与切换页签；Then 页签为 全部 / 调研 / 范围确认 / PRD/UED / 契约 / 研发 / 发布 / 已交付 / 已取消（`待识别` 仅计数 > 0 时出现）；每个页签计数 == 该页签列表可见行数，各阶段计数之和 == 全部；`MULT-248` 形态归「范围确认」不归「调研」；无正文且无门禁/产物证据的标准需求归「调研」。
- **AC-03 阶段可追溯（底层节点/门禁 + 工位 + 下一步）**：Given 任一行；When 悬停/聚焦徽标或打开详情；Then `title`/`aria-label` 与 `RequirementStageTrail` 均包含当前阶段、`traceHint`（含底层节点/门禁 key 与名，如 `flow_dev「开发中」`、`G2「范围确认」`）、工位/负责人、下一步动作；节点文案与 `pipeline*.yaml` 一致（方案确认、开发中、AI 代码自审、业务验证、人工验收、待合并/批量发版、阻塞/需介入、已完成）。
- **AC-04 异常边界与兜底**：Given 门禁证据拉取失败/未返回，或状态为未知/终态/轻量、或流水线控制台为非需求 issue；When 渲染各行；Then 有正文的标准需求保守显示「范围确认」并标注「未读取门禁记录」不白屏；取消/完成终态各处一致显示「已取消 / 已交付」；轻量需求归「研发」；未知状态显示「待识别」；非需求 issue 在控制台不显示阶段徽章、保留原状态展示；`flow_blocked` 显示「研发 · 阻塞」且底层节点为 `flow_blocked「阻塞/需介入」`，文案不重复。
- **AC-05 无双命名与 URL 兼容**：Given 研发工作台行/详情与文档拆分树，或旧书签 `?phase=docs|dev|terminated`；When 渲染；Then 同一单元格内只出现一个阶段名（底层节点名仅在 tooltip/aria/trail 中出现，不并排展示）；旧 `phase` 值映射为 `all / develop / cancelled` 且不丢其他筛选参数。
- **AC-06 回归与门禁**：Given 本次改动完成；When 执行 `pnpm --filter @multica/custom-requirements typecheck`、`lint`、`test`；Then 本次新增/修改相关测试全部通过，typecheck 与 lint 本包 0 错误（外部依赖导致的既有环境失败需在实现说明中列明）。

**AC → 验证手段**

| AC | 验证 |
| --- | --- |
| AC-01 | `stage-chain/model.test.ts` 断言 `MULT-248` 形态输入得 `scope`；五处组件测试断言行内 `data-chain-stage="scope"` 且文本为「范围确认」 |
| AC-02 | `management/model.test.ts` 断言各阶段计数之和 == all、每阶段计数 == `filterManagementNodes` 行数、`epicChainStageOf` 聚合；`requirement-management-page.test.tsx` 断言 MULT-248 落「范围确认」页签 |
| AC-03 | `stage-badge.test.tsx` 断言 title/aria/trail 包含阶段名、traceHint、station、nextAction；`linear-flow/pipeline-nodes.test.ts` 断言节点名与 `pipeline.yaml` 一致 |
| AC-04 | `stage-chain/model.test.ts` 覆盖兜底分支（未读取门禁、未知、取消、轻量、flow_blocked）；`workspace-view.test.tsx` 断言非需求行无徽章；`workspace.test.ts` 断言 `is_requirement/has_description` |
| AC-05 | `dev-workbench.test.tsx` 断言行内仅一个阶段名（`queryByText(旧节点名)` 为 null 或仅存在于 title）；`management/model.test.ts` 断言旧 phase 解析 |
| AC-06 | 包内 typecheck / lint / vitest run 结果写入实现说明 |

---

## 3. 影响面与风险

### 影响面

- **新增**：`packages/custom-requirements/stage-chain/{model.ts,stage-badge.tsx,index.ts,model.test.ts,stage-badge.test.tsx}`；`package.json` 导出 `./stage-chain`。
- **修改（逻辑）**：`linear-flow/pipeline-nodes.ts`、`workflow-stages.ts`、`cockpit/five-stage.ts`、`delivery-control/{model.ts,use-delivery-requirements.ts}`、`management/{model.ts,copy.ts,requirement-management-page.tsx,hierarchy-table.tsx,requirement-detail-panel.tsx,use-management-requirements.ts,index.ts}`、`cockpit/{cockpit-page.tsx,copy.ts,requirement-detail.tsx}`、`cockpit/research/{research-workbench.tsx,requirement-detail.tsx,copy.ts}`、`cockpit/docs/{model.ts,epic-workspace.tsx,requirement-analysis.tsx,docs-workbench.tsx,copy.ts,split-tree-model.ts,queue-model.ts}`、`cockpit/dev/{model.ts,dev-workbench.tsx}`、`pipeline-console/{copy.ts,workspace-model.ts,workspace-view.tsx,inbox-view.tsx}`、`server/pipeline-console/{workspace.ts,fixture.ts,demo.ts}`。
- **测试同步**：`linear-flow/pipeline-nodes.test.ts`、`workflow-stages.test.ts`、`cockpit/five-stage.test.ts`、`delivery-control/{model.test.ts,use-delivery-requirements.test.tsx}`、`management/{model.test.ts,requirement-management-page.test.tsx}`、`cockpit/{cockpit-page.test.tsx,workbench-model.test.ts}`、`cockpit/research/research-workbench.test.tsx`、`cockpit/docs/{model.test.ts,epic-workspace.test.tsx,docs-workbench.test.tsx,split-tree-model.test.ts,queue-model.test.ts}`、`cockpit/dev/{model.test.ts,dev-workbench.test.tsx}`、`pipeline-console/{workspace-model.test.ts,workspace-view.test.tsx,console-page.test.tsx}`、`server/pipeline-console/workspace.test.ts`。其中旧文案断言需随词表更新（如 `dev-workbench.test.tsx:285`、`dev/model.test.ts:262-302`、`docs-workbench.test.tsx:6572`、`epic-selector.test.tsx:81`、`split-tree-model.test.ts:228`、`cockpit/dev/model.test.ts` 中 `station_7` 用例改按别名语义断言）。
- **不改**：Go 后端、工作流种子、数据库、路由结构、权限与签认流程、`requirementWorkbenchSlices` 切片归属。

### 风险与缓解

1. **词表修正是可见文案变更**（方案设计确认→方案确认、业务测试→业务验证、人工审核→人工验收、代码合并→待合并/批量发版、完成→已完成）：这是消除「同义异名」的核心。缓解：与 `pipeline.yaml` 逐项对齐并单测；发版说明列出新旧对照；如需回退可单独 revert 词表提交。
2. **`station_7` 旧键兼容**：基线测试与旧工作区大量使用 `station_7`。方案保留 `LINEAR_PIPELINE_LEGACY_ALIASES`（`station_7 → flow_dev`），`isLinearPipelineStatus("station_7")` 仍为 true，避免旧数据落入「待识别」或改变 `statusNeedsGateEvidence` 语义；词表测试补 `station_7` 用例。
3. **门禁证据拉取范围扩大（性能）**：工作区级 `useDeliveryRequirements()` 会对「标准 + `needsChainGateEvidence` 状态」的最多 100 条需求各发一次评论列表请求。缓解：仅限该状态集合、复用 `deliveryRequirementKeys.evidence` 缓存与 `staleTime`、失败不阻塞渲染并走保守兜底；实现后观察请求量，必要时后续按项目分页懒加载（本次不做）。
4. **研发工作台双命名回归（MULT-253 审查阻断项）**：明确「同一单元格仅一个阶段名」；`dev-workbench.tsx:618` 只保留徽标，节点名进入 `title`/trail；组件测试断言行内不再出现第二套命名。
5. **需求管理 URL `phase` 值变化**：旧值 `docs→all`、`dev→develop`、`terminated→cancelled` 映射，不丢其他筛选；收藏旧页签的用户落到兼容位置。
6. **Epic 聚合规则变化**：Epic 阶段由「文档设计」细分为「范围确认 / PRD/UED / 契约」，多子项取最靠前的未完成阶段；属期望行为，需回归 `management/model.test.ts` 既有层级用例，并补 Epic 聚合单测（评审建议项）。
7. **控制台精确度限制**：控制台无根 Issue 门禁标记，`backlog/todo` + 有正文统一显示「范围确认（未读取门禁记录）」；G3–G5 精确位置列为后续迭代，不在本次伪造。
8. **终态/未知状态与旧版键**：取消、完成、轻量、旧版 `station_* / stage_* / in_progress` 等全部有 P0/P1/P3/P5 映射与单测；未知非空状态显示「待识别」且仅计数 > 0 时出现页签。
9. **过渡期兼容**：`Requirement.chainStage` 为可选；所有组件统一走 `chainStageOfRow(row)`，旧数据/未刷新缓存也能现场推导。
10. **demo 夹具变更**：`DEMO_WORKFLOW_YAML` / `DEMO_INSTRUCTIONS` 与真实工作流对齐可能影响 demo 快照相关测试的站名断言；作为原子步骤 1 内同步更新并跑 `console-page/workspace-view/stage2/stage3/mytasks` 测试验证。

### 回滚方式

- 全部改动为前端派生逻辑 + 一个 Next.js 服务端路由归一化的两个派生字段；**无数据库迁移、无状态机变更、无持久化数据**。按第 4 节原子步骤逐条提交，任一步骤可独立 `git revert`。
- 若线上阶段误判：优先回滚「各工作台接入 stage-chain」对应提交（恢复原徽标推导，各工作台互不影响）；`stage-chain` 新模块未接入时无副作用。
- 若仅节点文案争议：单独回滚 `pipeline-nodes.ts` 词表提交即可恢复旧文案，不影响阶段分组与展示组件。
- 若需求管理分组需紧急恢复：回滚 `management/*` 提交；`parseManagementQuery` 旧值兼容保留，不丢筛选参数。

---

## 4. 原子化开发清单

每一步均可独立编译、单测与验证。包内命令：`pnpm --filter @multica/custom-requirements typecheck` / `lint` / `test`（或 `pnpm --filter @multica/custom-requirements exec vitest run <file>`）。

1. **[词表对齐] `linear-flow/pipeline-nodes.ts`、`workflow-stages.ts`、`cockpit/five-stage.ts`、demo 夹具（`server/pipeline-console/{fixture.ts,demo.ts}`）**
   - 新增 `flow_dev / flow_self_review / flow_blocked` 与 `station_7` 旧别名；节点名对齐 `pipeline.yaml`；新增 `WORKFLOW_STATUS_LABELS / workflowStatusLabel`；补 `workflow-stages` 与 `five-stage` 映射；demo 状态键/工位名/指令键同步。
   - 同步测试：`pipeline-nodes.test.ts`、`workflow-stages.test.ts`、`five-stage.test.ts`、`dev/model.test.ts`（节点名/别名断言）、`docs/split-tree-model.test.ts`、`docs/epic-selector.test.tsx`、`docs/docs-workbench.test.tsx` 等旧文案断言。
   - 验证：上述测试通过；`station_7` 仍归研发且不改变 `statusNeedsGateEvidence`。→ **AC-03, AC-05**
2. **[阶段模型] 新增 `stage-chain/model.ts` + `stage-chain/model.test.ts`**
   - 实现 `CHAIN_STAGES`、`CHAIN_STAGE_TABS`、`chainStageOfRequirement`（P0–P7 全分支）、`analysisGateStepsOf`、`nextAnalysisGateOf`、`chainStageOfRow`、`needsChainGateEvidence`。
   - 验证：覆盖 11 个线性键 + 旧别名、入口/分析态、G2–G5 各门禁位置、`approvedGates` 缺省/未读取、轻量、终态、未知、空状态；`MULT-248` 形态输入得 `scope`。→ **AC-01, AC-03, AC-04**
3. **[共享组件 + 导出] 新增 `stage-chain/stage-badge.tsx`、`stage-chain/index.ts`、`stage-badge.test.tsx`，`package.json` 增 `./stage-chain`**
   - 实现 `RequirementStageBadge`（可见仅阶段名、title/aria 含 traceHint+工位+下一步、data-* 属性、blocked 不重复）与 `RequirementStageTrail`。
   - 验证：组件测试断言文案、无障碍名、底层节点/门禁、工位、下一步。→ **AC-03, AC-05**
4. **[投影层] `delivery-control/model.ts` + `use-delivery-requirements.ts` + 测试**
   - `Requirement` 增 `chainStage / approvedGates`；证据拉取条件放宽为 `needsChainGateEvidence`（工作区级与项目级）；映射行挂 `chainStage`。
   - 验证：既有投影测试通过；新增用例：无 projectId 的标准 `backlog` 有正文需求得到 `scope`；证据接口失败时为 `scope` + `unread`；证据返回 `pipeline:gate` 标记时按门禁位置落到 `scope/spec/contract`。→ **AC-01, AC-04**
5. **[需求管理] `management/{model.ts,copy.ts,requirement-management-page.tsx,hierarchy-table.tsx,requirement-detail-panel.tsx,use-management-requirements.ts,index.ts}` + 测试**
   - `chainStage` 替换 `phase`；`epicChainStageOf`；`managementStageCounts` 与过滤共用条件；旧 phase URL 兼容；页签按链路阶段；行/详情接入 Badge/Trail。
   - 验证：`model.test.ts`（计数守恒、Epic 聚合、旧值解析）、`requirement-management-page.test.tsx`（MULT-248 落「范围确认」页签、页签计数与行数一致）。→ **AC-02, AC-05**
6. **[调研工作台与共享表] `cockpit/{cockpit-page.tsx,copy.ts,requirement-detail.tsx}`、`cockpit/research/{research-workbench.tsx,requirement-detail.tsx,copy.ts}` + 测试**
   - 阶段列/徽标位接 Badge；详情接 Trail；`colStage` 文案；`data-chain-stage` 新增并保留 `data-stage`。
   - 验证：`cockpit-page.test.tsx`、`research-workbench.test.tsx` 断言行内徽标文本与 data 属性。→ **AC-01, AC-03**
7. **[文档工作台] `cockpit/docs/{model.ts,epic-workspace.tsx,requirement-analysis.tsx,docs-workbench.tsx,copy.ts,split-tree-model.ts,queue-model.ts}` + 测试**
   - 移除 `nextGateForStatus` G2 兜底；门禁条/下一步条改按 `stage` 渲染（含 `unstarted`）；列表/进度行/上下文接 Badge/Trail；拆分树阶段与下一步优先共享词表；`gateQueue` 按阶段过滤。
   - 验证：`model.test.ts`、`epic-workspace.test.tsx`、`docs-workbench.test.tsx`、`queue-model.test.ts`、`split-tree-model.test.ts`。→ **AC-01, AC-03, AC-05**
8. **[研发工作台] `cockpit/dev/model.ts`、`dev-workbench.tsx` + 测试**
   - `DevNodeProjection.chainStage`；节点列只留 `RequirementStageBadge`；详情接 `RequirementStageTrail`（含 ownerLabel），删除同格 `projection.nodeLabel`。
   - 验证：`dev/model.test.ts`、`dev-workbench.test.tsx` 断言新节点名、单格只有一个阶段名、signoff 链接不变。→ **AC-01, AC-03, AC-05**
9. **[流水线控制台 + 服务端归一化] `pipeline-console/{copy.ts,workspace-model.ts,workspace-view.tsx,inbox-view.tsx}`、`server/pipeline-console/workspace.ts` + 测试**
   - `consoleStatusLabel`；`statusLabels` 去线性重复；`WorkspaceWorkItem` 增 `is_requirement/has_description`；`workspaceChainStageOf`；工作空间列表需求行显示 Badge，非需求行保持原状态；`backlog→需求池`；服务端 `normalizeIssue` 派生两字段。
   - 验证：`workspace-model.test.ts`、`workspace-view.test.tsx`、`inbox` 相关测试、`server/pipeline-console/workspace.test.ts`（含 `labels`/`description` 派生断言）。→ **AC-01, AC-04**
10. **[收尾回归]**
    - 跑 `pnpm --filter @multica/custom-requirements typecheck`、`lint`、`test`（记录通过/失败清单，外部依赖失败单列）；核对设计摘要 JSON 的 `key_files` 与实际改动文件一致；在评论区交接分支与 Commit Hash。
    - → **AC-06**

<details>
<summary>设计摘要 JSON（供开发 / 自审 / QA 节点核对）</summary>

```json
{
  "issue": "MULT-261",
  "baseline": {
    "branch": "origin/xhb/fea_vertex_cop",
    "commit": "a75d703dc615bd0dfc91317b1f87eddf30aa76e6"
  },
  "suggested_dev_branch": "xuhaibo/fea_261",
  "design_hash": "sha256:6f4c500861e4fde1ec88a900cb7a6601735a94d5771e3edef8440a63f0cb2f06",
  "stage_tabs": ["全部", "调研", "范围确认", "PRD/UED", "契约", "研发", "发布", "已交付", "已取消"],
  "ac_ids": ["AC-01", "AC-02", "AC-03", "AC-04", "AC-05", "AC-06"],
  "key_files": [
    "packages/custom-requirements/package.json",
    "packages/custom-requirements/stage-chain/model.ts",
    "packages/custom-requirements/stage-chain/stage-badge.tsx",
    "packages/custom-requirements/stage-chain/index.ts",
    "packages/custom-requirements/linear-flow/pipeline-nodes.ts",
    "packages/custom-requirements/workflow-stages.ts",
    "packages/custom-requirements/cockpit/five-stage.ts",
    "packages/custom-requirements/delivery-control/model.ts",
    "packages/custom-requirements/delivery-control/use-delivery-requirements.ts",
    "packages/custom-requirements/management/model.ts",
    "packages/custom-requirements/management/copy.ts",
    "packages/custom-requirements/management/requirement-management-page.tsx",
    "packages/custom-requirements/management/hierarchy-table.tsx",
    "packages/custom-requirements/management/requirement-detail-panel.tsx",
    "packages/custom-requirements/management/use-management-requirements.ts",
    "packages/custom-requirements/cockpit/cockpit-page.tsx",
    "packages/custom-requirements/cockpit/copy.ts",
    "packages/custom-requirements/cockpit/requirement-detail.tsx",
    "packages/custom-requirements/cockpit/research/research-workbench.tsx",
    "packages/custom-requirements/cockpit/research/requirement-detail.tsx",
    "packages/custom-requirements/cockpit/docs/model.ts",
    "packages/custom-requirements/cockpit/docs/epic-workspace.tsx",
    "packages/custom-requirements/cockpit/docs/requirement-analysis.tsx",
    "packages/custom-requirements/cockpit/docs/docs-workbench.tsx",
    "packages/custom-requirements/cockpit/docs/copy.ts",
    "packages/custom-requirements/cockpit/docs/split-tree-model.ts",
    "packages/custom-requirements/cockpit/docs/queue-model.ts",
    "packages/custom-requirements/cockpit/dev/model.ts",
    "packages/custom-requirements/cockpit/dev/dev-workbench.tsx",
    "packages/custom-requirements/pipeline-console/copy.ts",
    "packages/custom-requirements/pipeline-console/workspace-model.ts",
    "packages/custom-requirements/pipeline-console/workspace-view.tsx",
    "packages/custom-requirements/pipeline-console/inbox-view.tsx",
    "packages/custom-requirements/server/pipeline-console/workspace.ts",
    "packages/custom-requirements/server/pipeline-console/fixture.ts",
    "packages/custom-requirements/server/pipeline-console/demo.ts"
  ],
  "out_of_scope": [
    "Go 后端 / 工作流 seed / 状态流转 / 权限签认",
    "数据库迁移 / 新接口 / 新网络请求",
    "改变工作台切片归属（未进入研发切片的需求仍不出现在研发工作台）",
    "路由重命名"
  ],
  "read_only_this_stage": true
}
```

</details>