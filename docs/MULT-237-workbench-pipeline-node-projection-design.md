# [MULT-237] 工作台状态投影补齐流水线节点 — 方案设计

- Issue：MULT-237（`01a29df2-e443-7637-9ebb-18a40b299cbe`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-22
- 代码基线：`origin/main` `c5d57f2e84`；任务分支：`xuhaibo/fea_237`
- 主要代码：`packages/custom-requirements/` 下 `lifecycle.ts`、`cockpit/workbench-model.ts`、`cockpit/dev/*`、`cockpit/docs/{split-tree-model.ts,copy.ts}`、`pipeline-console/{model.ts,console-page.tsx,inbox-view.tsx,copy.ts}`、`workflow-stages.ts`、`cockpit/five-stage.ts`；新增 `linear-flow/pipeline-nodes.ts`
- 事实来源：`pipeline/state` 分支 `pipeline/workflow.yaml`（线性研发流水线 9 个状态）、`runs/run-mult-237/state.json`
- 先例：`docs/MULT-236-docs-workbench-usability-design.md`、`docs/MULT-233-doc-workbench-home-layout-design.md`、`docs/MULT-231-split-tree-status-design.md`

## 一、范围边界

### 1.1 目标

把线性研发流水线的全部节点状态显式纳入工作台状态投影：**切片归属正确、研发工作台展示当前节点/负责人/下一步、人工门禁突出「待确认」并可一键跳到签认面板、文档工作台/研发工作台/流水线控制台共用同一套中文节点名，未知状态显式标注而不再静默归入 `analyzing`。**

### 1.2 范围内（In scope）

1. **新增共享节点词表** `packages/custom-requirements/linear-flow/pipeline-nodes.ts`：线性流水线 9 个状态（`todo` / `flow_design` / `flow_design_review` / `station_7` / `stage_4` / `flow_review` / `flow_merge` / `done` / `cancelled`）的中文节点名、所属固定阶段、生命周期/切片、负责人类型、`manual_gate`、下一节点与下一步文案；供三端共用。
2. **生命周期与切片投影**：
   - `packages/custom-requirements/lifecycle.ts`：显式识别线性节点（优先于 G5 证据门槛，不要求 `gate_5` 时间线标记），`flow_design` … `flow_merge` 归入 `in_dev` 并进入研发切片；`statusNeedsGateEvidence` 对线性节点返回 `false`；新增 `unknown` 生命周期态。
   - `packages/custom-requirements/cockpit/workbench-model.ts`：`DEV_STATUS_KEYS` 显式补齐 `flow_design` / `flow_design_review` / `flow_review` / `flow_merge`（`station_7` / `stage_4` 已有）；新增 `workbenchStatusProjection()` 返回判别联合（`linear-node` / `lifecycle` / `unknown`），未知状态明确标记，不再落回 `analyzing`。
3. **研发工作台纯模型与展示** `cockpit/dev/{model.ts,copy.ts,dev-workbench.tsx}`：
   - 线性节点统一进入 `in_dev` 交付桶并计入概览统计；
   - 新增节点投影（当前节点、所属阶段、负责人类型/名称、下一步动作、是否待确认、签认深链）；
   - `pendingDevGateFor` / `devOverview` 识别 `flow_design_review` 与 `flow_review` 两处人工门禁，列出待确认项；
   - 交付表新增「负责人」「下一步」信息，人工门禁行显示「待确认」徽标与「去签认」入口；概览门禁卡与选中需求详情同样提供直达签认入口。
4. **签认深链** `pipeline-console/{model.ts,console-page.tsx,inbox-view.tsx}`：控制台 hash 支持 `#view=inbox&issue=<编号>&status=<状态key>`（可选 `&signoff=<id>`），「待我确认」按 issue/status 预选对应签认条目并定位；找不到时给出显式提示，不伪造、不误签。
5. **节点命名统一**：
   - `cockpit/docs/{split-tree-model.ts,copy.ts}`：线性节点名与下一步动作改读共享词表，删除硬编码「XHB 签认方案设计」及错位的下一步文案，修正 `flow_review` 的「审核」→「人工审核」；
   - `pipeline-console/copy.ts`：线性节点名与共享词表对齐，「人工门禁」仅作属性徽标、不拼进节点名；
   - `workflow-stages.ts` / `cockpit/five-stage.ts`：补齐 `flow_design_review` 等线性 key 的阶段映射。
6. **测试**：新增 `linear-flow/pipeline-nodes.test.ts`；更新/新增 `lifecycle.test.ts`、`cockpit/workbench-model.test.ts`、`cockpit/dev/{model,dev-workbench}.test.ts(x)`、`cockpit/cockpit-page.test.tsx`、`cockpit/docs/split-tree-model.test.ts`、`pipeline-console/{console-page,inbox-model,stage2-views}.test.ts(x)`、`workflow-stages.test.ts`、`five-stage.test.ts`。
7. 本工位交付物：仅新增本设计文档；implementation 证据只追加到 `pipeline/state` 分支证据链。

### 1.3 范围外（Out of scope）

- 不改服务端 Go API、数据库、权限、流水线状态机、`pipeline/workflow.yaml`、控制循环 driver/engine/gate、`pipeline/state` 证据格式。
- 不新增后端字段：负责人取自绑定工作流的工位 `handler_type`/`handler_id` 与既有工作区成员/智能体目录查询；签认目标取自既有控制台快照 `inbox.waiting_signoffs`（已含 `issue_identifier`、`status_key`、`id`）。
- 不改既有状态流转规则、签认权限、审批/退回动作，不自动签认、不自动推进状态。
- 不重做 MULT-236 的文档工作台输入/会话/焦点、MULT-233 首屏布局、MULT-231 拆分树状态准确性；仅统一线性节点命名并保持这些能力不回归。
- 不做 i18n/locale；不改 `pnpm-lock.yaml`；沿用现有 UI 组件与 token，遵守 `scripts/check-ui-*.mjs`；不硬编码成员姓名。
- 不自行推进 issue 状态；完成后保持 `flow_design`，等待 XHB 在 `flow_design_review` 签认。

### 1.4 对 Issue 范围条款的必要说明

Issue 写明「仅前端工作台切片模型与展示层（`packages/custom-requirements/cockpit/*`）」。代码走查发现实际运行链路中，`cockpit-page.tsx` 的数据来自 `useDeliveryRequirements()`（`delivery-control/use-delivery-requirements.ts:150-172`），它先用 `lifecycle.ts` 的 `requirementLifecycle()` / `requirementSlicesOf()` 算出 `lifecycle` 与 `workbenchSlices` 并挂到每一行；`cockpit/workbench-model.ts:118,151` 又优先采用这两个字段。**只改 `cockpit/*` 会被上游注入的 `analyzing` + `["docs"]` 覆盖，线上问题不会消失。**

因此方案把改动面扩展到同包纯前端模型 `packages/custom-requirements/lifecycle.ts`（及其类型复用点），并新增同包 `linear-flow/pipeline-nodes.ts`；不改后端、状态机与权限。若评审坚持只允许改 `cockpit/*`，降级方案是在 `workbench-model.ts` 中对线性状态忽略上游注入的 `lifecycle`/`workbenchSlices` 并重算，但会形成两份投影真源、文档工作台仍会收到错误的切片注入，不推荐。

### 1.5 验收口径（对应 Issue 验收标准）

1. `workbench-model.ts` 对线性流水线状态逐项显式映射并有参数化单测；未知状态返回显式 `unknown`（标签「待识别」），不再静默归入 `analyzing`。
2. `statusKey` 为 `flow_design` / `flow_design_review` 的标准需求进入研发切片与 `in_dev` 交付桶，概览计数 +1，交付表可见；选中该需求时不再出现「（其他切片）」提示。
3. `flow_design_review` / `flow_review` 行、概览门禁卡、选中详情均展示「待确认」徽标与「去签认」入口，点击后打开控制台「待我确认」并定位到该需求的签认条目；未匹配时显示说明文案而非空白/假数据。
4. 文档工作台（拆分树）、研发工作台、流水线控制台对 9 个线性节点使用同一中文名（以 `pipeline/workflow.yaml` 的 `statuses.*.station` 为准），跨端契约测试断言三处一致；「人工门禁」仅作属性徽标。
5. 三端现有测试通过，受影响前端测试与 `typecheck` 全绿；无后端/接口改动。

## 二、根因（代码走查结论，基于 `origin/main` `c5d57f2e84`）

| 编号 | 位置 | 现状与缺口 |
| --- | --- | --- |
| R1 | `cockpit/workbench-model.ts:59-103,115-135` | `DEV_STATUS_KEYS` / `ANALYSIS_STATUS_KEYS` / `CANDIDATE_STATUS_KEYS` 均不含 `flow_design`、`flow_design_review`、`flow_review`、`flow_merge`；`requirementLifecycleState` 末尾 `return "analyzing"`（`:134`）把它们静默归入分析中，切片只进 `docs`，不进 `dev`。 |
| R2 | `delivery-control/use-delivery-requirements.ts:150-172`、`lifecycle.ts:146-169,304-397,403-422` | 行数据由 `requirementLifecycle()` 注入 `lifecycle`/`lifecycleLabel`/`workbenchSlices`：线性 key 不在 `DEV_STATUS_KEYS`/`ANALYSIS_STATUS_KEYS`，也不满足 `gate_5` 证据门槛，最终落入 `else { state = "analyzing" }`（`:357`）；`workbench-model.ts:118,151` 优先采用注入值 → 即使补了 `DEV_STATUS_KEYS` 仍被覆盖。 |
| R3 | `cockpit/dev/model.ts:79-116`、`cockpit/dev/dev-workbench.tsx:500-560` | `pendingDevGateFor` 只识别 `biz_audit` / `stage_*` / `gate_6…9` / `station_6…9`，`flow_design_review`、`flow_review` 返回 `null`，两处人工门禁不出现在「待处理门禁」；交付表「当前状态」直接显示原始 `row.status`，没有负责人、没有下一步入口。 |
| R4 | `cockpit/docs/copy.ts:1622-1680`、`cockpit/docs/split-tree-model.ts:60-135`、`pipeline-console/copy.ts:255-269` | 节点名三处各自维护：文档工作台 `flow_review` 叫「审核」，控制台叫「人工审核」；`splitTreeNextActions` 把 `flow_design` 写成「方案设计确认」、`flow_design_review` 硬编码「XHB 签认方案设计」、`station_7` 写成「业务测试」；控制台节点名带独立「人工门禁」徽标，视觉上被读成「方案设计确认/人工门禁」。 |
| R5 | `pipeline-console/model.ts:1485-1565`、`pipeline-console/inbox-view.tsx:2472-2495`、`console-page.tsx:190-280` | 控制台 hash 只支持 `view/run/node/tab`（workspace 另带 q/status/project/page）；`InboxView` 的 `filter`/`selectedId` 是组件本地 state，默认选第一条，无法从工作台直达某一需求的待签认条目。 |
| R6 | `workflow-stages.ts:157-161`、`cockpit/five-stage.ts:27-64` | `WORKBENCH_STAGE_BY_STATUS_KEY` 有 `flow_design`/`flow_review`/`flow_merge` 但缺 `flow_design_review`（`stageOfStatusKey` 返回 `null` → `unknownStatusKeys`）；`FIVE_STAGE_BY_STATUS` 完全没有线性 key，只能靠中文正则猜，「人工审核」「代码合并」匹配不到而落到分组默认值。 |
| R7 | `cockpit/workbench-model.ts:134`、`lifecycle.ts:356-358` | 两条投影链的兜底都把任意未知状态键归为 `analyzing`，新增自定义状态会静默出现在文档切片且无任何提示。 |

## 三、技术方案

### 3.1 总体原则

**一份节点词表、两条投影先显式、三端同名、门禁一键直达。** 把线性流水线事实收敛到纯数据模块 `linear-flow/pipeline-nodes.ts`，生命周期/切片、研发工作台投影、文档拆分树与控制台命名都从它读取；不在组件里硬编码节点名或成员姓名，不新增接口。

### 3.2 共享节点词表（新增 `packages/custom-requirements/linear-flow/pipeline-nodes.ts`）

以 `pipeline/workflow.yaml` 为唯一口径：

| status_key | 节点名 | 固定七阶段 | 生命周期/切片 | 负责人 | manual_gate | next |
| --- | --- | --- | --- | --- | --- | --- |
| `todo` | 待办 | analysis | candidate（research+docs，轻量仅 dev） | none | 否 | `flow_design` |
| `flow_design` | 方案设计 | design | in_dev（dev） | agent | 否 | `flow_design_review` |
| `flow_design_review` | 方案设计确认 | design | in_dev（dev） | member | 是 | `station_7`（back `flow_design`） |
| `station_7` | 开发 | develop | in_dev（dev） | agent | 否 | `stage_4`（back `flow_design`） |
| `stage_4` | 业务测试 | test | in_dev（dev） | agent | 否 | `flow_review`（back `station_7`） |
| `flow_review` | 人工审核 | review | in_dev（dev） | member | 是 | `flow_merge`（back `stage_4`） |
| `flow_merge` | 代码合并 | release | in_dev（dev） | agent | 否 | `done`（back `flow_review`） |
| `done` | 完成 | release | released（dev） | none | 否 | — |
| `cancelled` | 取消 | — | terminated（无切片） | none | 否 | — |

导出（纯数据/纯函数，无 React、无网络）：

- `LINEAR_PIPELINE_STATUS_KEYS`、`isLinearPipelineStatus(key)`；
- `LINEAR_PIPELINE_NODES: Readonly<Record<LinearPipelineStatusKey, LinearPipelineNodeSpec>>`，`LinearPipelineNodeSpec` 含 `key/label/stage/handlerKind/manualGate/nextKey/backKey/nextActionLabel`；
- `linearPipelineNode(key): LinearPipelineNodeSpec | null`、`linearNodeLabel(key)`；
- `linearNextActions` 由 spec 派生（供文档拆分树与控制台复用）；
- `pipelineSignoffHref(slug, target)`：生成 `/<slug>/cockpit/pipeline#view=inbox&issue=<identifier>&status=<statusKey>`（有 `signoffId` 时追加 `&signoff=<id>`），目标字段缺失时退回 `#view=inbox`；
- `linearNodeOwnerLabel(owner, directory)`：把 `{kind, id}` 解析为可读名称，解析不到返回 `Agent` / `成员` 而不是假名字。

**「人工门禁」不是节点名**：`manualGate` 作为布尔属性单独渲染徽标；控制台/工作台节点标题一律只显示 spec 的 `label`。live 快照已有 `workflow.stations[].name` 时以快照为准，但其值与 `pipeline/workflow.yaml` 一致，契约测试锁定。

### 3.3 生命周期与切片：显式覆盖 + 未知状态显式化

1. `lifecycle.ts`：
   - 新增 `LINEAR_STATUS_KEYS = new Set(["flow_design","flow_design_review","station_7","stage_4","flow_review","flow_merge"])`，在 `requirementLifecycle` 的 `lightweight` 分支之后、`hasGateEvidence` 之前判断：命中即 `state = "in_dev"`（不受 `gate_5` 时间线证据约束，因为该证据属于 station/v1.1 通道）；
   - `statusNeedsGateEvidence(key)` 对 `isLinearPipelineStatus(key)` 直接返回 `false`，避免 `use-delivery-requirements` 为线性节点额外拉评论时间线；
   - `RequirementLifecycleState` 增加 `"unknown"`（标签「待识别」、`stageOfState` 回到 `"development"`），`requirementSlicesOf` 将 `unknown` 行放入研发切片，保证不消失；既有其他未知 key 全部保留原显式集合，只有真正未识别的 key 进入 `unknown`；
   - `REQUIREMENT_LIFECYCLE_STATES` / `LIFECYCLE_LABELS` 同步补齐，导出不变。
2. `cockpit/workbench-model.ts`：
   - `DEV_STATUS_KEYS` 显式加入 `flow_design`、`flow_design_review`、`flow_review`、`flow_merge`（`station_7`/`stage_4` 已在）；`RequirementLifecycleState` 同步加入 `"unknown"` 与标签「待识别」；
   - 新增 `workbenchStatusProjection(requirement)`，先判 `isLinearPipelineStatus(statusKey)` → `{ kind: "linear-node", node, lifecycle: "in_dev" }`，再走既有生命周期映射，最后返回 `{ kind: "unknown", statusKey, label: statusName || "待识别" }`；`requirementLifecycleState` 不再保留裸 `return "analyzing"` 兜底，未知返回 `"unknown"`；
   - `requirementWorkbenchSlices` 对 `unknown` 给 `["dev"]`；`workbenchSliceLabel("dev", unknown)` 返回「待识别节点」，`requirementLifecycleLabel` 返回「待识别」；
   - 注意：传入行若已有 `lifecycle`/`workbenchSlices`，对线性 key 与 `unknown` 以显式投影为准（防止上游旧值覆盖）。`use-delivery-requirements.ts` 的 `lifecycle` 字段仍由 `lifecycle.ts` 产出，两者共享同一词表后天然一致，无需改其接口。
3. 负责人数据（不改后端）：`useDeliveryRequirements` 已查询 `issueWorkflowListOptions` 并拿到 `workflow`。在 `use-delivery-requirements.ts` 将命中 workflow 中当前 status 的 handler 以可选字段 `pipelineOwner?: { kind: "agent"|"member"|"squad"; id: string }` 挂到 `Requirement`（`delivery-control/model.ts` 增加可选字段，前端类型扩展）；解析纯函数 `linearNodeOwnerOf(workflow, projectId, statusKey)` 放 `linear-flow/pipeline-nodes.ts`。未绑定/未配置时字段缺省，UI 显示「未指派」不编造。名称由研发工作台用既有 `agentListOptions(wsId)` / `memberListOptions(wsId)` 查询解析。

### 3.4 研发工作台投影与展示

1. `cockpit/dev/model.ts`：
   - `deliveryBucketOf` 复用生命周期：线性节点已是 `in_dev`，`ready/in_dev/released/retro_done` 四桶计数自动恢复；`devOverview.counts` 不再少算 `flow_design` / `flow_design_review`；
   - `pendingDevGateFor` 最前面加线性分支：`flow_design_review → "flow_design_review"`、`flow_review → "flow_review"`；`devGateTitle` 对这两个 id 返回共享节点名（`方案设计确认` / `人工审核`）；其余线性节点仍返回 `null`，不把它们误报为旧 G 门禁；
   - 新增 `devNodeProjection(requirement, options)`（纯函数）：输入需求、`slug`、成员/智能体目录，输出 `{ nodeKey, nodeLabel, stageId, ownerKind, ownerLabel, manualGate, pendingConfirmation, nextActionLabel, signoffHref? }`：
     - `manualGate` 为真 → `pendingConfirmation: true`、`nextActionLabel: "去签认"`、`signoffHref = pipelineSignoffHref(slug, { identifier: requirement.id, statusKey })`；
     - 非门禁 → 下一步文案来自 spec（如 `flow_design`「等待方案设计完成」、`station_7`「等待开发与自测」、`stage_4`「等待业务测试」、`flow_merge`「等待代码合并」、`done`「已交付」），无跳转链接时只展示文案；
     - 未知状态 → `nodeLabel` 取服务端中文状态名或「待识别节点」，展示但标记待识别，不提供签认链接；
   - `DevPendingGateItem` 增加 `manualGate: boolean`、`identifier`、`signoffHref`，`devOverview.pendingGates` 收录两类线性门禁。
2. `cockpit/dev/copy.ts` 新增集中文案：`colNode: "当前节点"`、`colOwner: "负责人"`、`colNextStep: "下一步"`、`pendingConfirmBadge: "待确认"`、`goSignoff: "去签认"`、`ownerAgentFallback: "Agent"`、`ownerMemberFallback: "成员"`、`ownerUnassigned: "未指派"`、`unknownNode: "待识别节点"`、`signoffMissingNotice` 等；不删除既有键。
3. `cockpit/dev/dev-workbench.tsx`：
   - 交付表列改为：需求号 / 标题 / 来源 / 类型 / **当前节点**（spec 节点名 + 阶段小标签，不再直接显示原始 `row.status`）/ **负责人**（`Agent 名称` 或 `成员 名称`）/ **下一步**（人工门禁显示「待确认」徽标 + `去签认` 按钮 `data-go-signoff`；其余显示下一步文案）/ 交付证据；行加 `data-node-key`、`data-pending-confirmation`；
   - 概览「待处理门禁」卡：线性门禁项显示 `待确认` 徽标与 `去签认` 链接，点击 `navigation.push(signoffHref)`；
   - 选中需求详情头部增加节点/负责人/下一步与同一签到入口，保持 `data-selected` 等既有钩子；
   - 用 `useQuery(agentListOptions(wsId))` / `useQuery(memberListOptions(wsId))` 解析 `pipelineOwner` 名称，查询失败或缺失时用 `ownerAgentFallback`/`ownerMemberFallback`/`ownerUnassigned`，不显示 UUID 全串、不编造姓名；
   - 保留 `device` 既有分区、直达输入、许愿台、协同工作台行为不动。
4. `cockpit/cockpit-page.tsx`：切片修复后 `sliceRows` 天然包含线性需求，`selectedOutsideSlice` 不再为 MULT-237 类需求触发；仅在 `selected` 确实不在当前切片时保留「（其他切片）」提示。`DevWorkbench` 增加可选 `navigation` 已有能力，无需新 prop。

### 3.5 人工门禁一键直达签认

1. **链接格式**：`/<slug>/cockpit/pipeline#view=inbox&issue=<需求编号>&status=<flow_design_review|flow_review>`，可选 `&signoff=<签认条目 id>`。由 `pipelineSignoffHref` 生成，工作台只传当前需求 `id`（即 `MULT-237` 形式）与 `statusKey`。
2. `pipeline-console/model.ts`：
   - `ConsoleLocation` 增加 `inboxIssue?: string | null`、`inboxStatus?: string | null`、`signoff?: string | null`；
   - `parseConsoleHash` 在 `view === "inbox"` 时读取这三个参数（空值忽略，status 仅接受非空字符串）；`buildConsoleHash` 在 `view === "inbox"` 时回写，保证刷新/回退保持定位。
3. `pipeline-console/console-page.tsx`：`location.view === "inbox"` 时把 `focus={{ signoffId: location.signoff, issue: location.inboxIssue, status: location.inboxStatus }}` 传给 `InboxView`；`go()` 合并 patch 时离开 inbox 清空定位参数。
4. `pipeline-console/inbox-view.tsx`：
   - `InboxViewProps` 增加可选 `focus`；初始化 `filter = "signoff"`（存在 focus 时），从 `snapshot.inbox.waiting_signoffs` 匹配：优先 `id === signoff`，其次 `issue_identifier` 或 `issue_id` 忽略大小写等于 `issue` 且 `status_key === status`（未给 status 时只按 issue）；匹配到则 `selectedId = "signoff:" + id` 并渲染高亮 `data-inbox-focus="true"`、`scrollIntoView({ block: "nearest" })`；
   - 未匹配时保留完整「待我确认」列表，在列表上方显示说明文案（「未找到该需求的待签认条目，可能已处理或状态分支尚未同步」），提供「查看全部待确认」清除 focus；不自动提交签认；
   - 签认完成 `handleDone` 后清除 focus 并刷新快照，沿用既有签认流程与权限判断。
5. 控制台页面路由 `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/pipeline/page.tsx` 无需修改（hash 在前端解析）；`snapshot` 已包含定位所需字段（`InboxSignoff.id/issue_identifier/issue_id/status_key`），无后端改动。

### 3.6 三端节点命名统一

1. **共享真源**：`LINEAR_PIPELINE_NODES` 的 `label` 与 `pipeline/workflow.yaml` 的 `statuses.*.station` 完全一致；`pipeline-console/copy.ts` 的 `statusLabels` 线性项改为展开共享词表（非线性的旧 key 保持原值），`cockpit/docs` 线性节点名不再单独维护。
2. `cockpit/docs/split-tree-model.ts`：
   - `stageLabelOf`：`isLinearPipelineStatus(statusKey)` 时优先 `linearPipelineNode(statusKey).label`，其余沿用 `DOCS_COPY.splitTreeStageLabels`；
   - `presentationOf`：线性节点 `nextActionLabel` 取共享 `nextActionLabel`；`flow_design_review` / `flow_review` 返回「去签认」类文案并附 `signoffHref` 供拆分树按钮使用；不再从 `DOCS_COPY.splitTreeNextActions` 读硬编码（该表可保留给旧 key，但删除「XHB 签认方案设计」等线性项）。
3. `cockpit/docs/copy.ts`：`splitTreeStageLabels` 中线性项的 `flow_review: "审核"` 修正为「人工审核」，其余与共享词表对齐；`splitTreeNextActions` 删除线性硬编码条目（改为共享派生）；新增 `splitTreeConfirmBadge: "待确认"`、`splitTreeGoSignoff: "去签认"`。
4. `pipeline-console` 渲染：`inbox-view.tsx`、`run-detail-view.tsx`、`my-tasks-view.tsx` 等处 `CONSOLE_COPY.statusLabels[statusKey] ?? station.name ?? statusKey` 保持读取顺序；确认节点标题不拼 `人工门禁` 字符串（它是 `manual_gate`/徽标），节点名与共享词表逐项相等。
5. `workflow-stages.ts`：`WORKBENCH_STAGE_BY_STATUS_KEY` 补 `flow_design_review: "design"`（与 `flow_design` 同属 design）；保留既有 key；`workflow-stages.test.ts` 增加线性 key 映射断言。
6. `cockpit/five-stage.ts`：`FIVE_STAGE_BY_STATUS` 补 `flow_design`/`flow_design_review: "analysis"`、`station_7`/`stage_4: "development"`、`flow_review`/`flow_merge: "release"`、`done: "release"`、`cancelled: "retro"`，避免中文状态名正则兜底不稳定。

### 3.7 数据真实性与兼容

- 所有节点名/负责人类型来自 `pipeline/workflow.yaml` 与绑定工作流的真实 `handler_type`/`handler_id`；签认入口来自真实快照 `waiting_signoffs`；无数据时展示中性回退（「未指派」「待识别节点」），不显示假姓名、假数量。
- 既有非线性的 v1.1、八阶段、station/gate 投影规则与测试全部保留；仅新增线性分支和显式 `unknown` 态。
- 三端共享词表通过单测锁定：`LINEAR_PIPELINE_NODES[key].label === CONSOLE_COPY.statusLabels[key] === DOCS split-tree 线性节点名`，并与 `pipeline/workflow.yaml`/`DEMO_WORKFLOW_YAML` 的 `station` 比较，防止再次漂移。

## 四、影响面与风险

| 维度 | 说明 |
| --- | --- |
| 变更文件 | 新增 `packages/custom-requirements/linear-flow/pipeline-nodes.ts`；修改 `lifecycle.ts`、`delivery-control/model.ts`、`delivery-control/use-delivery-requirements.ts`、`cockpit/workbench-model.ts`、`cockpit/dev/{model.ts,copy.ts,dev-workbench.tsx}`、`cockpit/docs/{split-tree-model.ts,copy.ts}`、`cockpit/five-stage.ts`、`workflow-stages.ts`、`pipeline-console/{model.ts,console-page.tsx,inbox-view.tsx,copy.ts}` 及对应测试 |
| 接口影响 | 无；不新增/修改后端接口、状态机、`pipeline/workflow.yaml`、证据 schema |
| 切片变化 | `flow_design` / `flow_design_review` / `flow_review` / `flow_merge` 从文档切片（`analyzing`）移入研发切片（`in_dev`）；`done` 归 `released`；真正未知的状态从静默 `analyzing` 变为显式 `unknown` 并进入研发切片标注「待识别节点」 |
| 现有测试 | `cockpit-page.test.tsx:647,662` 的「（其他切片）」断言需按新切片更新；`workbench-model.test.ts` / `lifecycle.test.ts` 新增状态断言；`split-tree-model.test.ts` 的 `flow_design` 命名与下一步断言改为共享词表；控制台 `parseConsoleHash` / `buildConsoleHash` 测试补 inbox 参数；其余保持 |
| 风险 1：旧工作流未知状态行为变化 | 保留全部既有显式 key 集合，只有真正未识别的 key 进 `unknown`；在发布说明/测试中明确「待识别节点」含义，必要时可退回调整为仅展示不切片 |
| 风险 2：线性节点被 `gate_5` 证据门槛拦截 | `lifecycle.ts` 线性分支放在 `hasGateEvidence` 判断之前，并单测覆盖「无 gate_5 标记也判 in_dev」 |
| 风险 3：负责人解析增加请求 | `agentListOptions`/`memberListOptions` 仅在看板挂载时查询且走既有缓存；失败/缺 id 时中性回退，不阻塞表格渲染 |
| 风险 4：签认真实状态与快照不同步 | 深链未匹配时只显示明确提示与完整待确认列表，绝不自动签认；不改变既有签认提交流程与权限 |
| 风险 5：硬编码人名/命名漂移 | 删除 `XHB 签认方案设计`；共享词表契约测试 + `workflow.yaml` 对照锁定三端一致 |
| 约束检查 | `pnpm --filter @multica/custom-requirements typecheck`；相关 vitest；`node scripts/check-ui-{focus-outlines,radius-tokens,transition-properties,wildcard-exports}.mjs`；`node scripts/check-branch-name.mjs xuhaibo/fea_237` |

## 五、实施步骤（station_7 待执行）

1. 同步基线：`git fetch origin`、`git rebase origin/main`，确认工作分支基于最新主干；核对 `packages/custom-requirements` 下本方案引用行号无漂移。
2. 新增 `linear-flow/pipeline-nodes.ts` 与 `pipeline-nodes.test.ts`：落 3.2 的 9 节点表、`linearPipelineNode`、`linearNodeOwnerOf`、`pipelineSignoffHref`；先跑新单测。
3. 投影层：按 3.3 改 `lifecycle.ts`（线性分支、`statusNeedsGateEvidence`、`unknown` 态）、`delivery-control/model.ts`（`pipelineOwner?`）、`use-delivery-requirements.ts`（挂 owner，不改接口）、`cockpit/workbench-model.ts`（显式映射、`workbenchStatusProjection`、unknown 切片），更新 `lifecycle.test.ts` / `workbench-model.test.ts`。
4. 研发工作台：按 3.4 改 `cockpit/dev/model.ts`（线性门禁、`devNodeProjection`、overview 字段）、`copy.ts`、`dev-workbench.tsx`（节点/负责人/下一步列、待确认徽标与去签认按钮、详情入口），补 `dev/model.test.ts` 与 `dev-workbench.test.tsx`。
5. 控制台深链：按 3.5 改 `pipeline-console/model.ts`、`console-page.tsx`、`inbox-view.tsx`，补 hash 解析与 InboxView 定位/未匹配提示测试。
6. 命名统一：按 3.6 改 `cockpit/docs/{split-tree-model.ts,copy.ts}`、`pipeline-console/copy.ts`、`workflow-stages.ts`、`cockpit/five-stage.ts`，补跨端一致性测试与映射测试；更新 `cockpit-page.test.tsx` 相关断言。
7. 验证并记录命令、退出码与输出摘要：
   - `pnpm --filter @multica/custom-requirements exec vitest run linear-flow/pipeline-nodes.test.ts lifecycle.test.ts cockpit/workbench-model.test.ts cockpit/dev/model.test.ts cockpit/dev/dev-workbench.test.tsx cockpit/cockpit-page.test.tsx cockpit/docs/split-tree-model.test.ts pipeline-console/console-page.test.tsx workflow-stages.test.ts cockpit/five-stage.test.ts`
   - `pnpm --filter @multica/custom-requirements typecheck`
   - `node scripts/check-ui-focus-outlines.mjs`、`radius-tokens`、`transition-properties`、`wildcard-exports`
   - `node scripts/check-branch-name.mjs xuhaibo/fea_237`
8. 走查与交付：用 MULT-236 类需求（`flow_design` / `flow_design_review`）在研发工作台确认节点、负责人、计数、待确认徽标与签认直达；记录改前/改后截图或 DOM 断言；提交代码并在 `station_7` 写 implementation + review 证据。

## 六、追溯

- Issue：`[MULT-237](mention://issue/01a29df2-e443-7637-9ebb-18a40b299cbe)` —「工作台状态投影补齐流水线节点：flow_design/flow_design_review 未识别导致研发工作台假空态与计数为 0」，来源：XHB 2026-12-22 对 MULT-236 的「文档工作台 → 研发工作台」完整走查结论（P0）
- 方案基线：`origin/main` `c5d57f2e84e53514e124af0915c7a0052b750c78`
- 流水线定义：`pipeline/state` 分支 `pipeline/workflow.yaml`（statuses：`todo`→`flow_design`→`flow_design_review`→`station_7`→`stage_4`→`flow_review`→`flow_merge`→`done`；人工门禁 `flow_design_review`、`flow_review`）；`runs/run-mult-237/state.json`
- 证据链引擎 / schema：`packages/custom-omac/server/pipeline/{evidence-chain.ts,schemas.ts}`
- 先例：`docs/MULT-236-docs-workbench-usability-design.md`、`docs/MULT-233-doc-workbench-home-layout-design.md`、`docs/MULT-231-split-tree-status-design.md`（同一工位、同一证据链格式）
