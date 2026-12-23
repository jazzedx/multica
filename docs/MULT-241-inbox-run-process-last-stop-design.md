# [MULT-241] 流水线控制台「待我确认」补齐运行过程与最后停留信息 — 方案设计

- Issue：MULT-241（`01a29df5-4be4-76eb-9bd9-6205ffbf16df`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-22
- 代码基线：`origin/main` `a49578e15751247aa38105334f5b0038dce5bb73`；任务分支：`xuhaibo/fea_241`
- 主要代码：
  - 前端：`packages/custom-requirements/pipeline-console/{inbox-view.tsx,model.ts,inbox-model.ts,copy.ts}`
  - 服务端：`packages/custom-requirements/server/pipeline-console/requirements.ts`
  - 路由：`apps/web/app/pipeline-console/snapshot/route.ts`
  - 测试：`packages/custom-requirements/server/pipeline-console/requirements.test.ts`、`packages/custom-requirements/pipeline-console/{inbox-model.test.ts,stage2-views.test.tsx}`
- 只读参考：`server/internal/handler/daemon.go` 的 `ListTasksByIssue` 与 `agent.go` 的 `AgentTaskResponse`（确认 `/api/issues/{id}/task-runs` 可提供 `attempt` / `max_attempts` / `started_at` / `completed_at` / `error` / `failure_reason` / `result` / `agent_id`）
- 相关 issue：MULT-238（签认面板方案文档 hash 读取 `not_found`、签认人/负责人手工填写）是独立问题，本方案不重复其文档读取与签认人默认值修复

## 一、范围边界

### 1.1 目标

让「待我确认」中的**人工签认、升级决策、卡住处理**三类条目都能直接回答确认人三个问题：

1. 现在发生了什么（该节点任务由谁执行、第几次尝试、最近几次运行的开始/结束时间、耗时、状态、输出摘要）；
2. 为什么停在这里（停留工位/状态中文名、停留原因、已等待时长）；
3. 我需要判断什么（最后一条任务运行的状态与失败原因、最后输出、最后一条 Issue 评论、门禁自检项的业务语言结论与修复提示）。

同时把 `evidence_path`、`gate_hash`、run / node / condition id 等机器字段降为折叠的次要信息。

### 1.2 范围内（In scope）

1. **服务端事实装配**（`server/pipeline-console/requirements.ts`）：
   - `parseLatestTaskRun` 扩展为同时产出「最近任务运行列表」与「最新一条」，保留 `latest_task_run` 字段兼容卡住处理；
   - 任务运行事实补充 `id`、`started_at`、`completed_at`，并记录每个数据源的读取结果（成功 / 失败 / 未请求）；
   - 新增统一装配函数 `attachInboxFacts(envelope, facts)`：把需求文本、运行过程、最新任务运行、最新评论、读取状态同时附加到 `waiting_signoffs`、`escalations`、`stuck` 三类条目；保留现有 `attachInboxRequirements` / `attachStuckIssueFacts` 导出并改为复用新逻辑，避免破坏既有测试与调用。
2. **快照路由**（`apps/web/app/pipeline-console/snapshot/route.ts`）：
   - 收集 `waiting_signoffs` + `escalations` + `stuck` 的 issue 列表（现状漏掉 `escalations`）；
   - 只要任一列表非空就传 `includeTaskRuns: true`；
   - 对未能取得事实的条目补 `facts_status`（读取失败），仍返回可用 snapshot。
3. **前端数据模型与解析**（`pipeline-console/model.ts`）：
   - 扩展 `InboxStuckTaskRun`（或新增共用 `InboxTaskRun`）支持 `id` / `started_at` / `completed_at` / `duration_seconds` / `output` / `agent_name` / `failure_reason`；
   - 新增 `InboxFactsStatus`（`task_runs`、`comments` 的 `ok | failed | skipped`）；
   - `InboxSignoff` / `InboxEscalation` / `InboxStuck` 统一增加可选 `task_runs?: InboxTaskRun[]`、`latest_task_run?: InboxTaskRun | null`、`latest_comment?: InboxStuckComment | null`、`facts_status?: InboxFactsStatus`；
   - 解析函数对缺失/非法字段降级为空，不抛错。
4. **前端纯函数**（`pipeline-console/inbox-model.ts`）：
   - `inboxTaskRuns(item)`：返回按时间倒序的最近运行记录（含缺省与读取失败状态判定）；
   - `inboxLastStop(item, snapshot)`：产出最后停留结论（停留工位/状态中文名、停留原因、已等待时长、最后任务运行状态与错误、最后输出、最后评论摘要）；
   - `gateConditionFixHint(condition)`：按门禁项 id 给出「检查了什么 / 结果如何 / 未通过时怎么修」中的修复建议；
   - `inboxRunSummary(item)`：执行人、attempt / max_attempts、最近一次状态与耗时。
5. **前端展示**（`pipeline-console/inbox-view.tsx`）：
   - 抽取共用组件 `InboxLastStopSection`、`InboxRunProcessSection`、`InboxTechDetails`；
   - `SignoffDetail`、`EscalationDetail`、`StuckDetail` 均展示「最后停留信息」「运行过程」；
   - `DetailHeader` 用一句人话给出停留结论（工位中文名 + 原因 + 已等待），不裸露 `status_key` / `node_id`；
   - `GateCheckRow` 与门禁区使用业务语言标签 + 结果 + 修复建议；机器字段折叠到「技术明细」；
   - 现有签认 / 升级 / 卡住处理的表单、提交载荷与写回逻辑保持不变。
6. **文案**（`pipeline-console/copy.ts`）：新增运行过程、最后停留、缺失/读取失败、技术明细、门禁修复建议等文案键；中文集中管理。
7. **测试**：
   - `requirements.test.ts`：多条任务运行倒序/截断、开始结束时间与耗时、读取失败状态、三类条目装配；
   - `inbox-model.test.ts`：`inboxTaskRuns` / `inboxLastStop` / 修复建议 / 缺失与失败降级；
   - `stage2-views.test.tsx`：签认项与升级项展示运行过程与最后停留、机器字段折叠、缺失/读取失败提示、既有签认/升级/卡住提交回归。
8. 本工位交付物：仅新增本设计文档；implementation 证据只追加到 `pipeline/state` 分支证据链。

### 1.3 范围外（Out of scope）

- 不改门禁判定、签认规则（`parseManualSignoff` 等）、`pipeline/state` 数据结构、FlowPilot 状态机、控制循环。
- 不改后端 Go API、数据库与任务运行接口字段。
- 不修复 MULT-238（方案文档 hash 读取 `not_found`、签认人/负责人默认值）。
- 不改控制台其他页面（总览、运行详情、追溯链、证据库、工作流、设置）的行为与路由。
- 不引入演示数据或推测内容填充缺失事实。
- 不自行推进 issue 状态或改派；方案确认后等待 XHB 在 `flow_design_review` 签认。

### 1.4 验收口径（对应 Issue 5 条 AC）

1. 签认项与升级项详情展示节点任务运行过程：执行人、attempt / max_attempts、最近运行记录（状态、开始/结束时间、耗时、输出摘要），可展开过程证据/派发记录。
2. 三类条目详情均展示最后停留信息：停留工位/状态中文名、停留原因、已等待时长、最后一条任务运行状态与 `error` / `failure_reason`、最后输出摘要、最后评论（作者/时间/摘要）。
3. 机器字段（`evidence_path`、`gate_hash`、run / node / condition id）不再作为主展示；门禁自检项用业务语言说明检查内容、结果与未通过时怎么修。
4. 事实缺失或接口失败时显式显示「暂无运行记录 / 读取失败」，snapshot 仍可用，且有单测覆盖。
5. 现有签认/升级/卡住处理操作与其余控制台页面无回归，相关单测通过并记录实际命令与结果。

## 二、根因（代码走查结论）

| 编号 | 位置 | 根因 |
| --- | --- | --- |
| R1 | `server/pipeline-console/requirements.ts:280-326` | `parseLatestTaskRun` 只返回排序后的最后一条，丢弃历史运行与 `started_at` / `completed_at`，无法呈现「运行过程」。 |
| R2 | `server/pipeline-console/requirements.ts:479-510`、`model.ts:381-419` | `attachStuckIssueFacts` 只处理 `stuck`，`waiting_signoffs`（`InboxSignoff`）与 `escalations`（`InboxEscalation`）只挂 `requirements`，没有 `latest_task_run` / `task_runs` / `latest_comment`。 |
| R3 | `apps/web/app/pipeline-console/snapshot/route.ts:84-96` | 路由只把 `signoffs` 与 `stuck` 传给 `fetchInboxIssueFacts`，漏掉 `escalations`；且 `includeTaskRuns` 仅在 `stuck` 非空时开启。 |
| R4 | `pipeline-console/inbox-view.tsx:1735-1800`、`1336-1450` | `SignoffDetail` / `EscalationDetail` 无运行过程与最后停留展示区；仅 `StuckDetail`（`1804-2180`）有部分运行事实展示。 |
| R5 | `pipeline-console/inbox-view.tsx:227-330`、`1859-1888` | `DetailHeader` 的流程说明直接拼接 `status_key` / `node_id` 等原始标识，且未给出「为什么停 / 停了多久」的一句话结论；机器字段直接作为正文或标签展示。 |
| R6 | `pipeline-console/inbox-view.tsx:1284-1325`、`model.ts:1256-1285` | `GateCheckRow` 只显示 `condition.label` 与已本地化的 `detail`，失败时仅有「未通过 · 只能退回修改」，没有「怎么修」的指引；`condition.id` 等机器信息无折叠区。 |
| R7 | `server/pipeline-console/requirements.ts:214-231,419-424` | 事实读取失败时直接省略字段，前端无法区分「确实没有运行记录」与「接口读取失败」，无法满足「读取失败」显式提示。 |

> 说明：以上为代码走查结论；实际交互与可读性效果须在 `station_7` 以真实控制台页面走查确认，不凭静态代码直接定最终像素细节。

## 三、技术方案

### 3.1 总体原则

**事实统一装配、三类条目共用展示、人话结论置顶、机器字段折叠、缺失显式降级**。不改门禁/签认/写回契约；服务端只扩展只读事实装配，前端只扩展展示层与纯函数，所有新文案集中在 `copy.ts`。

### 3.2 服务端事实模型（`requirements.ts`）

1. **任务运行记录**：
   ```ts
   export interface InboxTaskRunFact {
     id?: string;
     status: string;
     attempt: number | null;
     max_attempts: number | null;
     error: string | null;
     failure_reason?: string | null;
     started_at?: string | null;
     completed_at?: string | null;
     at: string | null;            // 兼容现有：completed_at || started_at || dispatched_at || created_at
     duration_seconds?: number | null;
     output?: string | null;       // 复用 taskRunOutput，上限 600 字符
     agent_name?: string | null;   // agent.name 或 nameDirectory[agent_id]
   }
   ```
   - `parseTaskRuns(raw, names)`：解析 `/api/issues/{id}/task-runs` 返回数组（兼容 `{ task_runs: [...] }`），按 `at` 倒序排序，最多保留 `MAX_INBOX_TASK_RUNS = 8` 条；`latest_task_run = list[0] ?? null`（兼容现有 `latest_task_run` 语义）。
   - 保留 `error` 上限 240 字符、`output` 上限 600 字符；`failure_reason` 与 `error` 都保留，前端优先展示 `error`，为空时展示 `failure_reason`。
   - 若任务运行接口返回非数组/空数组：`task_runs: []`、`latest_task_run: null`、状态 `ok`（确实没有记录）。
2. **读取状态**：
   ```ts
   export interface InboxFactsStatus {
     task_runs: "ok" | "failed" | "skipped";
     comments: "ok" | "failed" | "skipped";
   }
   ```
   - `fetchOptionalJson` 改为返回 `{ ok: true, data } | { ok: false }`（内部函数，不改变对外错误吞掉行为）：HTTP 非 2xx 或超时/异常记为 `failed`；`includeTaskRuns === false` 记 `skipped`。
   - `InboxIssueFact` 增加 `task_runs?: InboxTaskRunFact[]`、`facts_status?: InboxFactsStatus`；`latest_comment` 继续只在 comments 请求成功时给出（可为 `null`）。
   - `fetchInboxIssueFacts` 对请求的每个 issue 返回条目：即使 issue 详情接口失败，也返回 `{ status: "", facts_status }`，便于前端区分「读取失败」而不是静默省略。
3. **统一装配**：
   ```ts
   export function attachInboxFacts(
     envelope: SnapshotEnvelope,
     facts: ReadonlyMap<string, InboxIssueFact>,
   ): SnapshotEnvelope
   ```
   - 对 `waiting_signoffs`、`escalations`、`stuck` 三类条目按 `issue_id` 匹配，附加：`requirements`（存在时）、`task_runs`、`latest_task_run`、`latest_comment`、`facts_status`；
   - 不修改 `snapshot.inbox` 之外的任何字段，不改变条目顺序与 id；
   - `attachInboxRequirements` 保留（内部只装配 requirements），`attachStuckIssueFacts` 保留（内部复用同一套字段映射），避免现有调用与测试失效。

### 3.3 快照路由（`apps/web/app/pipeline-console/snapshot/route.ts`）

- `withLiveIssueFacts` 收集三类条目：`const allItems = [...signoffs, ...escalations, ...(stuck ?? [])]`；任一非空即请求 `includeTaskRuns: true`。
- 现有 Issue 状态覆盖逻辑扩展到 `escalations`（与 `signoffs` 一致，用实时状态清除已处理的旧条目）。
- 用 `attachInboxFacts(current, facts)` 替换 `attachInboxRequirements` + `attachStuckIssueFacts` 两次调用。
- 对未出现在 `facts` 中的条目（issue 详情接口失败）由路由补一条 `facts_status: { task_runs: "failed", comments: "failed" }` 的降级条目后再装配，保证前端显示「读取失败」；若 `facts.size === 0` 且确有 inbox 条目，仍返回原 envelope 并在条目上标记失败，不返回 500。

### 3.4 前端模型与解析（`model.ts`）

- 将 `InboxStuckTaskRun` 扩展为共用 `InboxTaskRun`（保留 `InboxStuckTaskRun` 类型别名，避免破坏已有引用），新增可选字段：`id`、`started_at`、`completed_at`、`duration_seconds`、`output`、`failure_reason`、`agent_name`。
- 新增 `InboxFactsStatus` 类型；`InboxSignoff`、`InboxEscalation`、`InboxStuck` 增加可选 `task_runs`、`latest_task_run`、`latest_comment`、`facts_status`（`latest_comment` 复用 `InboxStuckComment`）。
- 新增 `parseInboxTaskRun` / `parseInboxTaskRuns` / `parseInboxFactsStatus`，在 `parseInboxSignoff`、`parseInboxEscalation`、`parseInboxStuck` 中防御性解析；缺失字段保持 `undefined`，不抛错。

### 3.5 前端纯函数（`inbox-model.ts`）

1. `inboxTaskRuns(item)`：返回 `{ runs: InboxTaskRun[], state: "ok" | "failed" | "empty" }`：
   - `item.task_runs` 存在且非空 → `ok`；
   - `item.facts_status?.task_runs === "failed"` → `failed`；
   - 否则 `empty`（含 `skipped` 与 demo/fixture 未提供事实）。
2. `inboxLastStop(item, snapshot)`：返回结构化结论，供 `DetailHeader` 与 `InboxLastStopSection` 共用：
   - `stationLabel`：优先 `item.status_name`（签认）或 `stationName(snapshot, station_key)`，再回退 `item.station_name`，不直接显示 `station_key`；
   - `reasonText`：签认 →「门禁检查通过/存在 N 项未通过，等待你签认」；升级 →「连续 N 次门禁未通过，已超过重试上限 M 次，需要人工决策」；卡住 → 业务化 kind 文案（`inboxStuckKindDispatched` 等）；
   - `waitedText`：签认/升级用 `waitSeconds(item.waiting_since)`，卡住用 `item.waited_seconds`；
   - `latestRun`：最后一条任务运行的状态中文名、错误/失败原因、输出摘要；`latestComment`：作者名（`author_name` 或 Agent/成员）、时间、摘要；
   - 各字段缺失时返回明确的空态标记（`missing` / `failed`），不在纯函数里拼演示数据。
3. `gateConditionFixHint(condition)`：按 `condition.id` 返回修复建议（schema / evidence_chain / required_evidence / independent_review / commands / ci / changed_files / 未知 id 回退通用建议），失败行展示。
4. 复用 `formatAssignee` / `formatDuration` / `formatClock`；不引入新的第三方依赖。

### 3.6 前端展示（`inbox-view.tsx` + `copy.ts`）

1. **`DetailHeader` 一句话结论**：
   - 标题保持 `node_identifier + node_title`（升级项保留尝试次数说明）；
   - 流程说明改为「停留工位中文名 + 停留原因 + 已等待时长」的人话句子；`status_key`、`node_id`、`run_id` 从主行移入右侧「技术明细」折叠区（`<details data-inbox-tech-details>`），同时包含 `evidence_path`、`gate_hash`（如有）、节点/条件 id。
   - 现有 `issue_identifier`、等待时钟、`查看运行详情` 按钮保留。
2. **新增 `InboxLastStopSection`（「最后停留」）**，三类详情共用：
   - 停留工位 / 状态（中文名）、停留原因、已等待时长；
   - 最后一条任务运行：状态（中文）、`attempt/max_attempts`、执行人、失败原因（`error || failure_reason`）、最后输出摘要（`Markdown mode="minimal"`，可展开）；
   - 最后一条 Issue 评论：作者、时间、摘要；
   - 缺失展示：`facts_status.task_runs === "failed"` →「运行记录读取失败，请稍后刷新」；无记录 →「暂无运行记录」；评论读取失败 →「回复读取失败」；无评论 →「暂无回复记录」。
3. **新增 `InboxRunProcessSection`（「运行过程」）**，签认/升级/卡住详情共用：
   - 摘要行：执行人（`latest_task_run.agent_name` 或 `formatAssignee(node?.assignee)` 回退「暂无运行记录」）、`第 attempt/max_attempts 次`；
   - 最近任务运行记录列表（按时间倒序，最多 8 条，来自 `task_runs`）：每条展示状态、开始/结束时间（`formatClock`）、耗时（`formatDuration`）、输出摘要（折叠展开 `Markdown`）、错误/失败原因；空态与读取失败态同上；
   - 过程证据 / 派发记录：复用 `snapshot.evidence` 中该 `node_id` 的非 gate 记录（`record.type_label` / `record.summary` / 时间），默认收起、可展开详情；派发评论使用 `latest_comment` 或需求文本中已解析的工位要求，不新增接口。
4. **门禁自检项**：
   - `GateCheckRow` 保持 `gateConditionState` 判定不变；标签使用 `gateCheckLabel(condition.id)`（若 `condition.label` 为空或等于原始 id）与 `gateCheckDetailText` 结果；未通过时追加 `gateConditionFixHint(condition)` 的修复建议行；
   - `condition.id`、原始 `condition.detail` 诊断文本放入该行或整段的「技术明细」折叠区，不作为主文案；
   - 通过项/不适用项保留现有摘要与折叠逻辑。
5. **StuckDetail 收敛**：把现有 `StuckDetail` 内联的 `latest_task_run` / `latest_comment` 展示替换为共用 `InboxLastStopSection` + `InboxRunProcessSection`，保留「为什么卡住」「决策依据」「建议处理方案」「处理方式」与 `recommendStuckAction` 逻辑不变；`inboxStuck*` 既有测试断言保持可通过（必要时补充兼容文案）。
6. **文案**：新增键集中在 `copy.ts`，例如：
   - `inboxLastStopTitle: "最后停留"`、`inboxRunProcessTitle: "运行过程"`、`inboxTechDetailsTitle: "技术明细（路径与编号）"`；
   - `inboxNoTaskRuns: "暂无运行记录"`、`inboxTaskRunsReadFailed: "运行记录读取失败，请稍后刷新"`、`inboxCommentsReadFailed: "回复读取失败"`；
   - `inboxLastStopReasonSignoff` / `inboxLastStopReasonEscalation`、`inboxRunStarted` / `inboxRunFinished`、`inboxGateFixHint` 映射。
7. **操作与写回不回归**：`SignoffDetail` / `EscalationDetail` / `StuckDetail` 的 state、`submit`、`DecisionRequest` 字段与 `postDecision` 调用保持原样；新增区块为只读展示，不拦截、不改变表单默认值。

### 3.7 数据缺失降级

| 场景 | 服务端 | 前端展示 |
| --- | --- | --- |
| 接口成功但无运行记录 | `task_runs: []`、`latest_task_run: null`、`task_runs: "ok"` | 「暂无运行记录」 |
| 任务运行接口失败/超时 | `task_runs` 省略、`facts_status.task_runs: "failed"` | 「运行记录读取失败，请稍后刷新」 |
| 评论接口失败 | `latest_comment` 省略、`facts_status.comments: "failed"` | 「回复读取失败」 |
| 评论成功但无内容 | `latest_comment: null` | 「暂无回复记录」 |
| 整个 issue 事实读取失败 | 路由补 `facts_status` 为 `failed` | 同失败文案；snapshot 其余部分正常 |
| demo 模式 / 旧 fixture 无事实字段 | 无附加字段 | 按「暂无运行记录 / 暂无回复记录」显示，不伪造数据 |

任何情况下 `withLiveIssueFacts` 不抛错、不返回 500；`fetchOptionalJson` 保持吞掉网络错误。

## 四、影响面与风险

| 维度 | 说明 |
| --- | --- |
| 改动文件 | 前端 4 个（`inbox-view.tsx`、`model.ts`、`inbox-model.ts`、`copy.ts`）+ 服务端 `requirements.ts` + 路由 `snapshot/route.ts` + 3 个测试文件 |
| 接口影响 | 不新增/不改后端接口；复用现有 `/api/issues/{id}`、`/comments`、`/task-runs` |
| 数据兼容 | `InboxStuck` 现有 `latest_task_run` / `latest_comment` / `requirements` 字段保留；新增字段全部可选，旧 fixture 与 demo 可正常解析 |
| 现有功能 | 签认/升级/卡住处理提交载荷与写回逻辑不变；`recommendStuckAction`、`gateConditionState`、`parseManualSignoff` 等约定不变；其他控制台页面不触碰 |
| 性能 | 快照请求对每个 issue 增加一次 `task-runs` 请求（已有 `includeTaskRuns` 机制），`MAX_REQUIREMENT_ISSUES = 16` 与 5s 超时不变；前端列表截断 8 条，避免长列表 |
| 风险与缓解 | ① 事实装配扩大到三类条目可能影响既有 `attachStuckIssueFacts` 断言 → 保留旧导出并只扩展字段，新增 `attachInboxFacts` 单测；② `facts_status` 增加模型字段可能导致 fixture 解析差异 → 全部可选并补解析降级测试；③ `StuckDetail` 替换内联区块可能影响既有 `stage2-views` 断言 → 保留现有 `inboxStuck*` 文案键与关键文本，逐条回归；④ 失败/空态误显示 → 纯函数单测覆盖 `ok/failed/empty/skipped` 四态 |
| 约束检查 | 不触碰门禁判定/签认规则/`pipeline/state` 数据结构/FlowPilot；不改 `pnpm-lock.yaml`；沿用现有 UI token 与 `focus-visible` 样式 |

## 五、实施步骤（station_7 待执行）

1. `server/pipeline-console/requirements.ts`：扩展 `InboxTaskRunFact`，实现 `parseTaskRuns`（倒序、截断、耗时/输出/执行人）、读取状态 `InboxFactsStatus`、`attachInboxFacts`；保留 `attachInboxRequirements` / `attachStuckIssueFacts` 兼容导出。
2. `apps/web/app/pipeline-console/snapshot/route.ts`：收集三类条目、开启 `includeTaskRuns`、实时状态覆盖扩展到升级项、使用 `attachInboxFacts`、失败条目补 `facts_status`。
3. `pipeline-console/model.ts`：扩展任务运行类型与 `InboxFactsStatus`，三类条目增加可选事实字段，补解析函数。
4. `pipeline-console/inbox-model.ts`：实现 `inboxTaskRuns`、`inboxLastStop`、`inboxRunSummary`、`gateConditionFixHint` 等纯函数。
5. `pipeline-console/copy.ts`：新增最后停留、运行过程、缺失/失败、技术明细、门禁修复建议文案。
6. `pipeline-console/inbox-view.tsx`：新增 `InboxLastStopSection` / `InboxRunProcessSection` / `InboxTechDetails`，改造 `DetailHeader`、`GateCheckRow`、`SignoffDetail`、`EscalationDetail`、`StuckDetail`；保持表单与提交逻辑不变。
7. 测试：补 `requirements.test.ts`、`inbox-model.test.ts`、`stage2-views.test.tsx` 用例，覆盖运行过程展示、最后停留结论、机器字段折叠、缺失/读取失败降级、既有操作回归。
8. 验证：执行 `pnpm --filter @multica/custom-requirements exec vitest run server/pipeline-console/requirements.test.ts pipeline-console/inbox-model.test.ts pipeline-console/stage2-views.test.tsx`、`pnpm --filter @multica/custom-requirements typecheck`，记录命令、exit_code、输出摘要；在 station_7 写 implementation + review 证据。

## 六、追溯

- Issue：`[MULT-241](mention://issue/01a29df5-4be4-76eb-9bd9-6205ffbf16df)` —「流水线控制台「待我确认」可读性不足：看不到节点任务运行过程与最后停留信息」，来源：XHB 2026-12-22 聊天反馈
- 方案基线：`origin/main` `a49578e15751247aa38105334f5b0038dce5bb73`
- 流水线定义：`pipeline/state` 分支 `pipeline/workflow.yaml`；`runs/run-mult-241/state.json`
- 证据链引擎 / schema：`packages/custom-omac/server/pipeline/{evidence-chain.ts,schemas.ts}`
- 先例：`docs/MULT-233-doc-workbench-home-layout-design.md`、`docs/MULT-237-workbench-pipeline-node-projection-design.md`（同一工位、同一证据链格式）
