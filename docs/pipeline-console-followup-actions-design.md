# 流水线控制台「待我确认」后续操作闭环 — 设计稿

- 范围：`packages/custom-requirements/pipeline-console/*`、`packages/custom-requirements/server/pipeline-console/*`、`apps/web/app/pipeline-console/*`、`packages/custom-omac/server/pipeline/driver.ts`（仅 Phase 2 触发与心跳）
- 状态：设计稿（待评审，未进入实现）
- 相关页面：`03 待我确认`（卡住处理）
- 参考：`packages/custom-requirements/pipeline-console/README.md`、`packages/custom-omac/server/pipeline/DRIVER.md`

## 一、背景与问题

### 1.1 现状链路

1. 用户在「待我确认」页对卡住节点提交决策（`POST /pipeline-console/decision`），服务端 `executeDecision` 写入 `decisions/<id>.json`、Issue 评论、状态分支和 Issue 状态。
2. 真正的执行在页面之外：
   - 控制循环 driver 在 dev-server 由 systemd timer 每 30 秒执行一轮（`packages/custom-omac/server/pipeline/driver.ts`）；
   - driver 读取状态分支并推进：`sync → gate → advance`；根 Issue 状态为 `blocked` 时直接跳过该运行；
   - Agent 任务由 Multica 任务队列 / runtime 执行。
3. 三个处理选项的落地效果：
   - `redispatch`：清派发记录、节点置 `pending`，等控制循环下一轮判门或重派；
   - `manual_takeover`：节点与 Issue 置 `blocked`，控制循环跳过该运行；之后需要人工去仓库/分支处理，再通过 CLI `resume` 或改 Issue 状态恢复；
   - `terminate`：取消运行及活动 Issue。

### 1.2 问题

- **操作脱节**：选择「转人工接管」后，本页只写入 `blocked`，后续「取消排队任务 / 解除阻塞 / 重新派发 / 恢复推进」全部要离开本页到任务、Issue、仓库或命令行完成。
- **无法确认是否生效**：提交后页面不会立刻变化；控制循环是否在跑、任务是否真的被消费没有反馈。
- **典型场景 MULT-228**：09:20 已提交一次「重新派发 / 重新处理」，新任务从 09:20 起一直停在「排队中 · 第 1/2 次」，8 小时未被执行；页面建议「转人工接管」，但接管后本页没有下一步出口，且该选项本身不会取消已排队任务。

### 1.3 目标

把「接管后的后续操作」收回到「待我确认」页内，让一次卡住处理在同一个工作面上闭环：

1. 接管后可在页内直接 **取消排队/执行中的 Agent 任务**；
2. 接管后可在页内直接 **恢复自动推进（resume）** 或 **重新派发**；
3. 页内可 **终止运行**（沿用现有）；
4. 页面能展示控制循环与任务的当前状态；服务端在写回后 **可触发控制循环一轮**（Phase 2），并给出最近对账时间与超时提示；
5. 所有动作继续写回状态分支、决策记录与 Issue 评论，进入追溯链；证据链只追加规则不变。

### 1.4 非目标

- 不把控制循环引擎搬进 Next.js 服务端，不在网页里执行 gate/advance/merge；
- 不自动改代码、不自动合并、不自动替用户做决策；
- 不改变现有 `redispatch / manual_takeover / terminate` 三个首次决策的语义与接口（只扩展后续操作）；
- 不新增数据库表、不新增依赖、不改上游 Multica 后端接口（复用现有 `POST /api/tasks/{taskId}/cancel`、`PUT /api/issues/{id}`、`POST /api/issues/{id}/comments`、`GET /api/issues/{id}/task-runs`）；
- 不做国际化，新增文案按项目约定用中文常量。

## 二、方案总览

### 2.1 原则

- **单一工作面**：每个卡住项在决策提交后进入「后续操作」态，页面就地提供下一步按钮，不要求用户跳转。
- **状态以状态分支 + Multica 事实为准**：页面不做乐观状态；动作成功后立即 refetch，并在短时间内轮询确认。
- **前后端双校验**：按钮可用性由快照派生；服务端执行前用 `expected` 做乐观并发校验，状态已变化返回 409。
- **动作可追溯**：每个后续动作写一条 `decisions/<id>.json`（`kind: "followup"`）与 Issue 评论（带 `Idempotency-Key`）。
- **幂等与防重入**：重复提交同一动作不产生重复写回；控制循环触发复用 driver 现有 `lock.ts` 单实例锁。

### 2.2 闭环状态流转

```text
                        ┌──────────────────────────────────────────────┐
                        │ 待我确认 · 卡住处理（stuck）                  │
                        └───────────────┬──────────────────────────────┘
                                        │ 首次决策
              ┌─────────────────────────┼─────────────────────────────┐
              ▼                         ▼                             ▼
        redispatch                  manual_takeover                terminate
    (节点 pending, 清派发)     (节点+Issue blocked, 暂停推进)      (run cancelled)
              │                         │
              │                         ▼
              │               ┌─────────────────────────────┐
              │               │ 后续操作面板（takeover 生效） │
              │               │  - 取消排队/执行中任务        │
              │               │  - 重新派发                   │
              │               │  - 恢复自动推进（resume）     │
              │               │  - 终止运行                   │
              │               └───────┬─────────────┬───────┘
              │                       │             │
              │            cancel_task│             │ resume / redispatch
              │                       ▼             ▼
              │              仍 blocked，无活动任务  节点 pending、Issue 恢复
              │                                  → 触发控制循环一轮
              └───────────────────────────────► 控制循环下一轮判门 / 派发
```

### 2.3 动作语义

| 动作 | 前置状态 | 状态分支 | Multica 调用 | 结果 |
| --- | --- | --- | --- | --- |
| `cancel_task` | takeover 生效，存在 `queued / pending / running / in_progress` 任务 | 不改节点/Issue 状态；记录决策 | `POST /api/tasks/{taskId}/cancel` | 任务取消，节点仍 `blocked`，等待下一步 |
| `resume`（恢复自动推进） | takeover 生效（节点/Issue `blocked`） | 节点置 `pending`、`dispatched_at=null`；保留/对齐当前派发事实；Issue 状态恢复为接管前状态；记录决策 | `PUT /api/issues/{id}` 恢复状态 + 写评论 | 解除阻塞，控制循环下一轮按现状对账推进 |
| `redispatch`（接管后重新派发） | takeover 生效 | 解除阻塞 + 节点 `pending` + 清除该节点派发记录；Issue 状态恢复；记录决策 | `PUT /api/issues/{id}` 恢复状态 + 写评论 | 控制循环下一轮用现有证据判门（证据齐不重跑 Agent）或重新派发 Agent |
| `terminate` | 任意卡住/接管态 | 复用现有 terminate：未完成节点与活动 Issue 置 `cancelled`，run 标记 `cancelled` | 取消活动 Issue；best-effort 取消活动任务 | 运行终止，未交付 |
| `trigger_loop`（Phase 2） | 状态已写回、等待控制循环 | 不改状态分支 | 调用触发端点 / 触发路径 | 立即启动一轮 driver tick |

> 说明：`manual_takeover` 之后仅调 `redispatch` 而不恢复 Issue 状态是无效的——driver 的 `SKIPPED_ISSUE_STATUSES` 包含 `blocked`，根 Issue 仍为 `blocked` 时整条运行会被跳过。因此接管后的 `resume / redispatch` 必须同时把 Issue 状态恢复到接管前的工位状态。

## 三、页面交互设计

### 3.1 接管后的「后续操作」面板

卡住处理详情在决策提交成功后不消失，切换为「已接管 · 后续操作」面板；页面加载时若快照显示该节点已处于 takeover 态，也直接展示该面板。

```text
┌─ 已转人工接管 ───────────────────────────────────────────────────────┐
│ 节点与 Issue 已置为 blocked，控制循环已暂停该运行的自动推进。          │
│ 接管时间 12-23 09:20 · 操作人 xhb                                     │
│                                                                       │
│ 当前 Agent 任务   run-mult-228 · 排队中 · 第 1/2 次 · 09:20            │
│ 已等待 8h3m · 执行 Agent FlowMerger                     [取消排队任务] │
│                                                                       │
│ 接下来怎么做：                                                        │
│ ┌───────────────────────────────────────────────────────────────────┐ │
│ │ 重新派发                                                          │ │
│ │ 解除阻塞并清除派发记录，控制循环下一轮按现有证据判门或重新派发。  │ │
│ │                                                    [重新派发]     │ │
│ ├───────────────────────────────────────────────────────────────────┤ │
│ │ 恢复自动推进                                                      │ │
│ │ 解除阻塞并恢复 Issue 状态，控制循环按当前状态对账继续推进。        │ │
│ │                                                [恢复自动推进]     │ │
│ ├───────────────────────────────────────────────────────────────────┤ │
│ │ 终止运行                                                          │ │
│ │ 取消本次运行及未完成 Issue，未交付改动不再推进。                  │ │
│ │                                                    [终止运行]     │ │
│ └───────────────────────────────────────────────────────────────────┘ │
│                                                                       │
│ 控制循环：最近对账 2 分钟前 · 状态分支更新于 12-23 09:20              │
│ 长时间无变化？[立即触发一轮]（未配置触发能力时置灰并说明）             │
└───────────────────────────────────────────────────────────────────────┘
```

要点：

- 顶部保留原有决策上下文（任务要求、为什么卡住、决策依据、证据是否齐全），只是把「处理方式」区替换为「后续操作」区，避免信息丢失。
- 活动任务行只在 `latest_task_run.status ∈ queued/pending/running/in_progress` 且已拿到 `task_id` 时显示；`queued` 文案为「取消排队任务」，`running` 文案为「停止执行任务」，走同一个取消接口。
- 存在活动任务时，「重新派发」按钮下方追加警告：「存在排队/执行中的任务，建议先取消任务，避免重复执行」；点击后二次确认。
- 「恢复自动推进」说明文案区分两种情况：有活动任务时说明「将保留当前任务，控制循环等待其完成」；无活动任务时说明「控制循环将按现有证据判门或重新派发」。
- 每个动作都需要填写「操作人」（沿用现有签认人输入；可从最近一次决策带入并允许修改），点击后弹确认（说明将写入状态分支与 Issue 评论），提交期间禁用所有按钮。
- 演示数据模式下后续操作区只读并说明原因，不伪装可操作。

### 3.2 决策后等待与状态刷新

- 首次决策或后续动作成功后：
  - 立即 `refetch()` 快照；
  - 进入短轮询：5 秒间隔，最长 60 秒，或直到该节点状态发生变化（`blocked → pending/running/passed`、活动任务消失、run 状态变化）即停止；
  - 轮询期间展示「已写入，等待控制循环下一轮处理…」与已等待秒数。
- 超过 2 分钟仍无变化，或快照中的状态分支更新时间超过 5 分钟未变：
  - 展示提示：「控制循环可能未运行或状态分支未同步，请先核实，不要重复提交」；
  - 若服务端配置了触发能力，展示「立即触发一轮」；否则只给排查指引（检查 dev-server `flowpilot-driver.timer` 与任务执行环境）。
- 任务长时间 `queued`（例如超过 10 分钟）：在活动任务行追加诊断提示「任务排队过久，请检查对应 runtime / daemon 是否在线并消费队列」，不自动重派。

### 3.3 按钮可用性矩阵

| 条件 | cancel_task | resume | redispatch | terminate | trigger_loop |
| --- | --- | --- | --- | --- | --- |
| 非 takeover 态（普通 stuck） | 否 | 否 | 是（沿用现有） | 是（沿用现有） | 是（仅等待中） |
| takeover 态，有活动任务 | 是 | 是 | 是（带警告确认） | 是 | 是 |
| takeover 态，无活动任务 | 否 | 是 | 是 | 是 | 是 |
| 演示模式 / 快照不可用 | 否 | 否 | 否 | 否 | 否 |
| 服务端未配置触发能力 | — | — | — | — | 否（置灰并说明） |

服务端对每个动作独立校验前置条件，前端可用性仅作提示；不一致时返回 409 并提示刷新。

### 3.4 可交互 UI 原型

原型文件：`packages/custom-requirements/pipeline-console/prototype-inbox-followup-actions.html`（浏览器直接打开，示例数据，不写回真实状态分支）。沿用当前「待我确认」页的侧边栏 + 列表 + 详情 + 右侧栏布局，底部切换条或 `← / →` 切换四种状态：

1. **接管后 · 有排队任务**：展示 MULT-228 接管态、排队任务行、排队超时诊断、四个后续动作与「重新派发」的重复执行警告；
2. **接管后 · 无活动任务**：隐藏取消任务，任务区说明节点仍为 blocked，默认建议切到「恢复自动推进」；
3. **已写回 · 等待控制循环**：展示写回步骤、已等待秒数、最近对账时间与「立即触发一轮 / 刷新快照」；
4. **状态冲突提示**：展示 409 冲突横幅与「刷新快照」入口。

页面内动作按钮可点击体验确认弹窗、取消排队任务、重新派发 / 恢复自动推进后的等待态，以及触发控制循环与刷新快照的反馈。

## 四、数据契约

### 4.1 快照扩展（`packages/custom-requirements/pipeline-console/model.ts`）

```ts
export interface InboxStuckTaskRun {
  task_id: string | null; // 新增：取 GET /api/issues/{id}/task-runs 返回项的任务 ID
  // ...现有字段不变
}

export interface InboxStuckFollowup {
  active: boolean;                 // takeover 生效中
  blocked_at: string | null;       // 最近一次 manual_takeover 决策时间
  actor: string | null;            // 接管操作人
  station_key: string;             // 节点当前工位 key
  resume_status_key: string | null;// 恢复时 Issue 应回到的状态（优先取接管决策的 status_from）
  active_task: {
    task_id: string;
    status: string;
    attempt: number | null;
    max_attempts: number | null;
    at: string | null;
    waited_seconds: number | null;
  } | null;
  actions: {
    cancel_task: boolean;
    resume: boolean;
    redispatch: boolean;
    terminate: boolean;
    trigger_loop: boolean;
  };
}

export interface InboxStuck {
  // ...现有字段
  followup?: InboxStuckFollowup;
}
```

派生规则（`normalize.ts`）：

- `followup.active`：该节点状态为 `blocked`（或对应 Issue 事实为 `blocked`），且该节点最近一条 `intervention` 决策为 `manual_takeover`，其后没有 `followup` 决策把状态解除。
- `resume_status_key`：优先取该 `manual_takeover` 决策记录的 `status_from`（需为 workflow 中存在的状态 key）；缺失时退回节点 `station_key`；仍缺失则 `resume` 不可用。
- `active_task`：`latest_task_run` 为活动状态且 `task_id` 非空时生成；`waited_seconds = now - at`。
- `actions.trigger_loop`：服务端配置了触发能力且非 demo；`resume/redispatch/terminate` 在 takeover 态可用；`cancel_task` 仅在存在 `active_task` 时可用。
- 快照不新增任何持久化数据；`task_id` 由 `requirements.ts` 的 `parseLatestTaskRun` 从任务列表项解析并透传（需核对 `AgentTaskResponse` 的 JSON 字段名，当前为 `id`）。

### 4.2 决策记录扩展

- `DecisionKind` 增加 `"followup"`；`parseDecision` 保留该 kind（老记录默认行为不变）。
- 后续动作写入 `decisions/<id>.json`：

```json
{
  "id": "dec-...",
  "run_id": "run-mult-228",
  "kind": "followup",
  "node_id": "...",
  "node_identifier": "MULT-228",
  "issue_id": "...",
  "issue_identifier": "MULT-228",
  "gate_name": "G7 代码合并 · 卡住",
  "choice": "resume",
  "choice_label": "恢复自动推进",
  "actor": "xhb",
  "comment": "...",
  "auto_advance": true,
  "status_from": "blocked",
  "status_to": "flow_merge",
  "conditions": [],
  "at": "2026-12-23T...",
  "path": "decisions/dec-....json"
}
```

- `cancel_task` 的 `status_to` 为 `null`，记录被取消的 `task_id`（可放 `conditions` 或扩展字段，保持兼容解析）。
- Issue 评论标题使用「## 后续操作」并写明动作、操作人、结果与下一步；评论 `Idempotency-Key` 使用 `followup:<action>:<run_id>:<node_id>:<expected-hash>`。
- 「最近已处理」列表展示 `followup` 记录，并标注动作标签。

## 五、服务端接口与实现

### 5.1 新接口

- 路由：`apps/web/app/pipeline-console/followup/route.ts`（薄适配，复用 `decision/route.ts` 的 `authorizeLive`、`forwardedHeaders`、`apiBase`、`upstreamError` 逻辑）。
- 服务模块：`packages/custom-requirements/server/pipeline-console/followup.ts`，导出 `executeFollowup(port, options)`。
- 方法：`POST /pipeline-console/followup`。

请求体：

```ts
export type FollowupAction =
  | "cancel_task"
  | "resume"
  | "redispatch"
  | "terminate"
  | "trigger_loop";

export interface FollowupRequest {
  action: FollowupAction;
  run_id: string;
  node_id: string;
  issue_id: string;
  node_identifier: string;
  issue_identifier: string;
  task_id?: string;            // cancel_task 必填
  actor: string;               // 必填
  comment?: string;
  expected: {                  // 乐观并发校验
    node_status: string;       // 例如 "blocked"
    issue_status: string;      // 例如 "blocked"
    active_task_id?: string | null;
  };
}
```

响应体（成功 `200`，校验失败 `400`，冲突 `409`，上游失败 `502`，写状态失败 `500`）：

```ts
export interface FollowupOutcome {
  ok: boolean;
  action: FollowupAction;
  stage?: "validate" | "conflict" | "state" | "task" | "issue" | "comment" | "trigger";
  error?: string;
  decision_id?: string;
  decision_path?: string;
  status_to?: string | null;
  task_cancelled?: boolean;
  loop_triggered?: boolean;
  loop_message?: string;
}
```

### 5.2 执行流程

通用前置：

1. 校验请求字段与 `actor` 非空；
2. `loadRunStateForWrite` 读取状态分支，定位节点与 Issue 状态；
3. 与 `expected` 对比，不一致返回 `409`（提示「状态已变化，请刷新后重试」）；
4. 执行动作；写状态分支与 `decisions/<id>.json` 在同一提交（复用 `appendDecisionFile` 的 `extraFiles`）；写 Issue 评论；更新 Issue 状态；
5. 除 `cancel_task`、`trigger_loop` 外，写回后按配置触发控制循环一轮（失败不使动作失败，返回 `loop_triggered:false` 与原因）。

各动作细节：

- **cancel_task**：校验 `task_id` 与 `expected.active_task_id` 一致且任务仍为活动状态；调 `POST /api/tasks/{taskId}/cancel`（issue 任务不需要 `expected_status/chat_session_id` 参数）；成功后写 followup 决策与评论，节点/Issue 保持 `blocked`。
- **resume**：要求节点/Issue 为 `blocked`；目标状态取 `resume_status_key` 且必须在 workflow 状态集合中；状态分支：`node.status="pending"`、`dispatched_at=null`、`updated_at=now`，`issues[issueId].status=目标状态`、`status_category` 按目标状态对应类别更新；**保留** `dispatch` 记录；`PUT /api/issues/{id}` 更新状态为目标状态；写决策与评论；触发控制循环。
- **redispatch**：在 `resume` 的基础上额外删除该节点的 `dispatch` 记录（`nodeKey`、`nodeId`、`nodeIssueId`、`station:<issue>:*`、`review:<node>:*`），语义为强制重新走派发/判门；写决策与评论；触发控制循环。
- **terminate**：先 best-effort 取消活动任务（失败不阻塞），再复用现有 `prepareTerminateState` 与 Issue 取消逻辑；写决策与评论。
- **trigger_loop**：不改状态分支，不写 Issue 评论；只调用触发端口并返回结果（写一条服务端日志即可）。

### 5.3 端口扩展

`DecisionPort`（`decision.ts`）扩展或新建 `FollowupPort`：

```ts
export interface FollowupPort extends DecisionPort {
  cancelTask(taskId: string): Promise<void>;
  triggerLoop(runId: string): Promise<{ triggered: boolean; message?: string }>;
}
```

`apps/web/app/pipeline-console/followup/route.ts` 中实现 `cancelTask`（`POST /api/tasks/{id}/cancel`）与 `triggerLoop`（见 5.4），其余复用现有 `addComment` / `updateIssueStatus`。

### 5.4 控制循环触发（Phase 2）

driver 运行在 dev-server 宿主机（systemd timer，每 30 秒），Next.js 运行在容器内，服务端不能直接执行宿主机命令。设计三选一，推荐 A：

- **A. systemd path 单元触发（推荐）**：控制台容器已挂载 `/pipeline-state`；服务端写入触发标记文件（如 `/pipeline-state/.driver-trigger`，带时间戳与 run_id），宿主机新增 `flowpilot-driver-trigger.path` 监听该文件并启动 `flowpilot-driver.service`。不新增网络端口与密钥，权限沿用状态仓库挂载目录；driver 的 `lock.ts` 保证与定时 tick 不并发。
- **B. 宿主机受保护 HTTP 触发端点**：新增本地触发脚本，校验 bearer token 后调用 `systemctl start flowpilot-driver.service`；服务端通过 `PIPELINE_CONSOLE_DRIVER_TRIGGER_URL` / `PIPELINE_CONSOLE_DRIVER_TRIGGER_TOKEN` 调用。需要额外网络可达与运维配置，作为 A 不可行时的备选。
- **C. 依赖 30 秒定时 tick（零改造兜底）**：动作写完后不做触发，页面轮询快照并在 2 分钟无变化时提示排查。Phase 1 采用此方案；Phase 2 再接入 A。

配套增强：

- driver 每轮 tick 在状态分支写入 `driver/heartbeat.json`（`last_tick_at`、`result`、`locked`），快照透传 `driver_last_tick_at`；页面显示「控制循环最近对账 N 分钟前」，超过 2 分钟未更新时提示控制循环可能未运行。
- 触发限流：同一 run 10 秒内最多触发一次（服务端内存/时间戳校验 + driver 锁）。
- 触发失败不影响状态写回结果，页面展示原因并继续轮询。

### 5.5 代码落点

| 文件 | 变更 |
| --- | --- |
| `packages/custom-requirements/pipeline-console/model.ts` | `InboxStuckTaskRun.task_id`、`InboxStuckFollowup`、`DecisionKind` 增加 `followup`、解析函数 |
| `packages/custom-requirements/server/pipeline-console/requirements.ts` | `parseLatestTaskRun` 透传 `task_id`（与发起时间字段） |
| `packages/custom-requirements/server/pipeline-console/normalize.ts` | 派生 `followup`（active、resume_status_key、active_task、actions）与最近决策关联 |
| `packages/custom-requirements/server/pipeline-console/decision.ts` | 抽出 `prepareUnblockState` 复用；`DecisionPort` 扩展或拆分 `FollowupPort` |
| `packages/custom-requirements/server/pipeline-console/followup.ts`（新） | `validateFollowupRequest` / `executeFollowup` |
| `packages/custom-requirements/server/pipeline-console/index.ts` | 导出 followup 模块 |
| `apps/web/app/pipeline-console/followup/route.ts`（新） | 薄路由：鉴权、转发头、端口实现、调用 `executeFollowup` |
| `packages/custom-requirements/pipeline-console/inbox-model.ts` | 后续操作可用性/下一步建议纯函数（便于单测） |
| `packages/custom-requirements/pipeline-console/inbox-view.tsx` | 接管后后续操作面板、活动任务行、轮询与错误/冲突提示 |
| `packages/custom-requirements/pipeline-console/copy.ts` | 新增中文文案常量 |
| `packages/custom-omac/server/pipeline/driver.ts`（Phase 2） | 心跳写入状态分支；按需响应触发标记（如采用 A 也可仅靠 path 单元） |
| `packages/custom-requirements/pipeline-console/README.md` | 补充后续操作与触发说明 |

## 六、边界与异常场景

- **接管前无 `status_from`**：历史 `manual_takeover` 决策缺少 `status_from` 时退回节点 `station_key`；两者都不可用则 `resume/redispatch` 禁用并说明，允许 `terminate`。
- **任务已被取消或已终态**：`cancel_task` 返回 409 或上游 409/404，页面提示刷新，不把节点误解除阻塞。
- **取消 running 任务**：取消是停止信号，不保证瞬时终止；提示「任务将收到停止信号，请稍后刷新确认」。
- **动作与 driver 并发**：driver 每轮 tick 可能与用户操作同时进行；`expected` 校验 + driver 单实例锁 + 状态分支提交冲突检测，冲突时提示刷新重试，不静默覆盖。
- **Issue 状态恢复目标非法**（不在 workflow 中）：服务端拒绝并说明，不改状态分支。
- **trigger 未配置/失败**：动作本身成功，页面展示「已写入，等待控制循环下一轮」并保留「立即触发一轮」置灰说明或重试。
- **控制循环停摆 / runtime 未消费队列**：页面只提示与给出排查方向（driver timer、runtime/daemon），不自动重复派发、不自动终止。
- **演示模式 / 快照不可用**：后续操作区只读或隐藏，不写回。
- **证据链不变**：所有 followup 动作不修改 `evidence/` 下任何记录，哈希链校验结果不受影响。

## 七、测试计划

只跑受影响包，遵循仓库测试约定：

- 服务端单测（`packages/custom-requirements/server/pipeline-console/followup.test.ts`，参照 `decision.test.ts` 的 fakePort 风格）：
  - 每个动作的校验、状态分支写回、Issue 状态与评论、决策文件、幂等与 409 冲突；
  - `resume` 恢复 `status_from`、缺失时退回 `station_key`、非法状态拒绝；
  - `redispatch` 清除派发记录且解除阻塞；
  - `cancel_task` 调取消端口、失败不改节点状态；
  - `terminate` 复用现有终止并取消活动任务；
  - `trigger_loop` 未配置/成功/失败分支。
- 路由测试（`apps/web/app/pipeline-console/followup/route.test.ts`）：鉴权、转发、错误映射。
- 快照单测（`normalize.test.ts` / `requirements.test.ts`）：`task_id` 透传、`followup` 派生与按钮可用性矩阵、历史决策兼容。
- 视图模型单测（`inbox-model.test.ts`）与组件测试（`stage2-views.test.tsx`）：接管面板渲染、活动任务行、按钮禁用/警告、提交后轮询与状态变化、冲突提示、演示模式只读。
- 验证命令（改动完成后按实际改动包执行）：
  ```bash
  pnpm --filter @multica/custom-requirements exec vitest run pipeline-console server/pipeline-console
  pnpm --filter @multica/custom-requirements typecheck
  pnpm --filter @multica/custom-requirements lint
  pnpm --filter @multica/web typecheck
  pnpm --filter @multica/web lint
  ```
  Phase 2 涉及 driver 时追加 `pnpm --filter @multica/custom-omac exec vitest run server/pipeline`。

## 八、分阶段实施

1. **Phase 1（最小闭环）**：快照透传 `task_id` 与 `followup`；`POST /pipeline-console/followup`；接管后面板与 `cancel_task / resume / redispatch / terminate`；提交后 refetch + 短轮询；决策记录与评论；README 更新。控制循环仍由 driver 30 秒定时 tick 驱动，页面明确提示「下一轮生效」。
2. **Phase 2（触发与心跳）**：driver 心跳写入状态分支；页面展示最近对账时间与超时提示；接入触发能力（推荐 systemd path 方案）与「立即触发一轮」；触发限流与失败降级。
3. **Phase 3（可选）**：卡住时长与队列超时自动提示升级；后续操作建议（如「先取消任务再重新派发」一键串联）。

## 九、风险与待确认项

- **取消任务接口权限**：`POST /api/tasks/{taskId}/cancel` 对 issue 任务要求任务对调用者可见且所属 Agent 在工作区可见；需确认流水线 Agent 任务满足条件，以及任务终态时的返回码（409/404）。
- **恢复状态来源**：需确认历史 `manual_takeover` 决策是否都带 `status_from`（`decision-model.ts` 当前已写入）；对老数据用节点 `station_key` 兜底。
- **driver 对解除阻塞的处理**：`nextNodeStatus` 在 Issue 非 blocked 时会把 `blocked` 节点恢复为 `pending`；`ensureStationAgent` 依赖 `dispatch` 幂等键判断是否重派，因此 `resume` 保留派发记录、`redispatch` 清除派发记录的分工需在实现时用真实 driver 行为验证。
- **触发方案依赖运维**：systemd path 单元或 HTTP 触发端点都涉及 dev-server 部署改动，需与运维确认；未配置时 Phase 1 功能完整可用，仅无法立即触发。
- **任务排队根因**：MULT-228 的排队 8 小时属于任务执行环境问题（runtime/daemon 未消费），页面只能取消/重派与提示，不能替代执行环境排查。
