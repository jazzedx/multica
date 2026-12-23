# MULT-240 方案设计：分析助手超时降级、分析评论与门禁唤醒解耦、阶段产物真实作者

- Issue：MULT-240（`01a29df2-f74c-7e76-b9af-a37b685db4fa`）
- 工位：`flow_design`（方案设计）
- 来源：XHB 2026-12-22 对 MULT-236「文档工作台 → 研发工作台」走查的 P0/P1 项
- 状态：待 `flow_design_review` 人工确认，确认后进入 `station_7` 开发

## 一、问题复核（代码与现场证据）

### 1.1 `POST /api/workbench/assistant` 约 60s 返回 nginx 504，界面无降级与重试

现场行为（MULT-236 分析会话提问「请把这条 L0 需求拆分为 L1 Feature/Story…」）：

1. 前端先把用户提问写成 Issue 评论 `/note <!-- analysis:session requirement=MULT-236 role=user --> …`，再调用助手接口。
2. `POST /api/workbench/assistant` 约 60s 被网关截断为 504；用户评论已落库，但界面只渲染「分析助手请求失败：…504…」，没有「已排队/仍在分析，可稍后回看」状态，也没有重试入口；刷新后这条用户评论与助手结果无法关联。

代码事实：

- 服务端已经是异步排队模型：`server/internal/custom/workbench/async.go:104-214` `submitPrepared` 入队 agent 任务后返回 `{pending:true, requestId}`；`async.go:22-30` 定义 `pendingReply`；`async.go:226-271` `Poll` 轮询任务结果；`server/internal/custom/workbench/assistant.go:39-43` `defaultReplyTimeout = 5 * time.Minute`，`assistant.go:256-258` 给整次请求挂 5 分钟 context；`server/internal/handler/workbench_agent.go:97-117` `EnqueueTask` 只创建排队任务。
- 前端传输层 `packages/custom-requirements/workbench-async.ts:63-101` `requestWorkbenchEndpoint`：POST 阶段没有独立超时预算，若 POST 直接抛错（504/502/500/网络中断）原样抛出；只有拿到 `pending` 后才进入 800ms 轮询（`workbench-async.ts:20`）。
- 分析会话调用 `packages/custom-requirements/cockpit/docs/api.ts:335-357` `askAnalysisAssistant` 未传 `AbortSignal`；`packages/custom-requirements/cockpit/docs/requirement-analysis.tsx:1798-1838` `sendAnalysisMessage` 先写评论、再调用助手；`catch` 只 `setChatError(... + errorText(error))`，无降级态、无重试入口、无 turn 关联。助手结果同样以 `/note <!-- analysis:session ... role=assistant -->` 评论落库（`analysis-model.ts:251-258`）。
- 网关预算不一致：`apps/web/next.config.ts:47-52` 把 Next rewrite `proxyTimeout` 设为 120s（注释说明要高于服务端回复超时），但线上 nginx 默认 `proxy_read_timeout 60s` 先切断；仓库内只有 `deploy/nginx-omac-bridge.conf:17,33` 的 3600s 配置，线上主站 nginx 配置不在仓库内。
- 结论：服务端「异步 + 轮询」契约已经存在，缺口在于（a）提交阶段无短预算、线上网关 60s 与 120s/300s 预算不一致；（b）前端把 504/网络中断当作硬失败直接暴露原文；（c）用户评论与助手结果没有关联 ID，失败/超时后无法「稍后回看」。

### 1.2 分析区评论被门禁流程当成触发事件，反复唤醒阶段 Agent 并产生空回复

现场证据（MULT-236 评论时间线）：

- 2026-12-22T12:52:54 成员 XHB 的 `/note <!-- analysis:session requirement=MULT-236 -->` 分析会话创建评论，触发 agent 回复 `01a29dd0-b369-74c7-a50e-25700f8fa0ad`「已核验本次 wakeup 的触发结果，无需执行任何动作：触发评论…内容是 `/note` 分析会话创建提示…不构成有效签认」。
- 2026-12-22T13:00:07 成员 XHB 的 `/note <!-- analysis:session requirement=MULT-236 role=user --> 请把这条 L0 需求拆分为 L1…` 再次触发 agent 回复 `01a29dd7-52a3-7f05-8b05-47f179ed5dff`「本次触发仍不构成签认，无需动作…」。

代码根因（三处叠加）：

1. **事件捕获不识别 `/note` 退出语义**：平台评论触发路径 `server/internal/handler/comment.go:2077-2109` 用 `isNoteComment` 明确 `/note` 评论「永不触发 Agent」；但事务性 wakeup 捕获在数据库触发器 `server/migrations/520_collaboration_wakeup_events.up.sql:56-105` `capture_comment_wakeup`：任何 `comment` INSERT 都发出 `comment.created` 回执（`event_key = gen_random_uuid()`），不看 `/note` 与 `analysis:session` 标记。`532_wakeup_actor_capture.up.sql:24` 只按 `filter_actor_type/filter_actor_id` 匹配。
2. **门禁等待规则对「任意成员评论」都会唤醒**：`packages/custom-omac/server/pipeline/driver.ts:231-275` `ensureManualGateWakeup` 与 `packages/custom-omac/server/pipeline/engine.ts:1018-1045` 为人工门禁创建 `event: ["comment.created"]`、`filterActorType: "member"`、`filterActorId: <门禁成员>`、`mode=once` 的 wakeup，唤醒对象是下一工位 Agent。成员在分析区的每次 `/note` 评论都满足过滤条件。
3. **一次性 wakeup 被消费后又被驱动重建**：`driver.ts:218-229` `wakeupMatchesMember` 把 `enabled===false` 的规则判为「不匹配」，而一次性规则触发后会被平台自动禁用（`server/internal/service/issue_wakeup.go:1278-1281` `w.Mode=="once"` 时 `enabled=false`）。于是 driver 下一次 tick 在 `listed` 中找不到可用规则，又新建一条 `once` 规则 → 下一条分析评论再次唤醒 → 形成「反复唤醒 + 空回复」。`engine.ts:1027` 的 `state.wakeups` 键只在没有列表结果或已匹配时生效，挡不住这条路径。

### 1.3 研发工作台阶段产物、方案文档、拆分项作者统一显示「Mika」

代码事实：

- 阶段产物模型没有作者字段：`packages/custom-requirements/collab/stage-products.ts:67-83` `StageProduct` 只有 `title/taskLabel/versionOrTime/source/meta/docId/description/analysis`，构建函数（`stage-products.ts:190-320`）不携带评论作者、附件上传者、文档版本作者或拆分创建人。
- UI 把「处理者」（阶段负责 Agent）当成产物作者展示：`packages/custom-requirements/collab/mika-workbench.tsx:1066`、`1312` 渲染 `copy.producedBy(stage.handler.label)`（`copy.ts:485` `处理者：${name}`）；第 1 阶段处理者被固定为 Mika（`stage-view.ts:130-138` `stageHandlerOf("analysis", …) → {kind:"mika", label: mikaName…}`），审核提交人也取上游阶段处理者（`mika-workbench.tsx:1152,1582`）。
- 其他产物类型同样没有真实作者口径：
  - 文档版本账本 `packages/custom-requirements/cockpit/docs/ledger-model.ts:137-153` `formatVersionAuthor` 只输出 `AI 代理（<authorId>）`/`项目成员（<id>）` 原始 UUID，不做成员/Agent 名称解析；`artifact-ledger.tsx:274-276` 直接展示该字符串。
  - 协同评论映射 `packages/custom-requirements/collab/comments.ts:28-31,43-45` 仅用 `actor_name` 或角色兜底（「智能体/未知」），没有解析到具体 Agent 名称。
  - 分析会话把每轮助手回复统一标成固定文案 `DOCS_COPY.analysisSessionAssistantLabel`（`analysis-session.tsx:662-665`，`copy.ts:607`「分析助手」），不记录实际响应的智能体身份。
  - 拆分项创建在后端已经记录真实创建者（`server/internal/handler/requirement_split.go:210,224-237` `resolveActor` → `CreatorType/CreatorID`），但前端阶段产物/拆分展示没有读取该字段。
- 结论：不是历史数据被写坏，而是读模型与展示口径把「阶段负责处理者/默认助手名」当成了「产物提交人」；历史记录也应按真实来源字段统一推导，无法推导时显示「未记录」，不再回退为 Mika。

## 二、范围边界

### 范围内（In scope）

1. 分析助手/工作台助手调用的超时预算、异步降级状态、重试入口与「用户评论 ↔ 助手结果」关联（前端传输层、分析会话 UI、服务端提交预算与响应字段）。
2. 分析会话评论与门禁/阶段 wakeup 解耦：`/note`/机器标记评论不产生 `comment.created` wakeup 回执；同一评论只派发一次；人工门禁等待规则改为只被显式门禁签认/澄清评论触发且不会反复重建；不再产生无效空回复。
3. 阶段产物、方案文档、拆分项记录并展示真实提交者（成员/Agent 名称或 ID）；历史与新记录同一推导口径。
4. 生产网关超时预算变更清单（nginx 配置）与本地验证方式。

### 范围外（Out of scope）

- 不改变分析会话的用户提问语义、已有评论内容与历史数据（不迁移、不改写既有评论/文档内容）。
- 不改变门禁签认判定规则本身（`packages/custom-omac/server/pipeline/workflow.ts` `parseManualSignoff`、`server/internal/custom/requirementmgmt` 的 G2–G5 流程）。
- 不恢复通用 LLM 代理、不改动智能体运行时协议与工作台助手提示词语义（除新增关联字段）。
- 不重构协同工作台整体布局、不新增 i18n 命名空间。

## 三、技术方案

### 3.1 助手调用：明确预算 + 可恢复降级 + 评论关联

#### 3.1.1 统一传输层状态机（`packages/custom-requirements/workbench-async.ts`）

为 `requestWorkbenchEndpoint` 增加可选配置 `{ submitTimeoutMs = 20_000, pollTimeoutMs = 330_000, onPhase? }` 与结构化错误：

```ts
type WorkbenchTransportErrorKind =
  | "submit_timeout"      // POST 超过 submitTimeoutMs 被本地中止
  | "gateway_timeout"     // 502/503/504 网关超时
  | "network"             // 断网/连接重置
  | "server_error"        // 其他 5xx/4xx
  | "poll_timeout";       // 轮询超出 pollTimeoutMs（服务端已排队，仍可稍后回看）
```

- POST 阶段使用独立 `AbortController` 定时器（与外部 signal 合并），超时后中止请求并抛 `submit_timeout`；`504` 识别为 `gateway_timeout` 且标记 `unknownInFlight = true`（服务端可能已入队）。
- 收到 `pending` 后进入轮询，沿用 800ms 间隔；轮询单次请求失败（非 Abort）按短退避重试（最多 3 次，间隔 1s/2s/4s），遇到 `404` 才判定请求已失效；总轮询预算 330s（大于服务端 300s deadline，保证拿到结构化 `reasonModelTimeout`）。
- 返回新增可选 `requestId`（从 `pending` 或轮询响应透传），供调用方把用户评论与助手结果关联。
- 未定义新预算的既有调用方行为不变（默认值兼容），所有工作台助手（调研/文档/协同）统一受益。

#### 3.1.2 服务端提交预算与响应（`server/internal/custom/workbench`）

- `Endpoint` 新增 `SubmitTimeout`（默认 15s，可由配置覆盖），仅约束「上下文读取 + 入队」阶段（`assistant.go:236-280` 到 `submitPrepared` 入队返回）；agent 执行仍由 `Timeout`（默认 5 分钟）约束，由 `Poll` 判定 `ReasonModelTimeout`。
- 入队成功但尚未完成时保持 `200 {available:false, pending:true, requestId, status:"pending", retryable:true}`（`async.go:207-213`）；提交阶段超时/失败返回 `200 {available:false, retryable:true, reason:"助手提交超时，请稍后重试"}`（新增常量），不再依赖网关把它变成 504。
- 轮询响应保留 `requestId`、`status`（`queued/dispatched/running`）、`retryable`；终态 `available:true` 时携带 `requestId` 便于前端关联（在 `availableReply` 增加可选 `RequestID` 字段，`assistant.go:161-174`）。
- 服务端不在 POST 内同步等待任务终态；`Poll` 仍以请求者 + 工作空间校验所有权（`async.go:244-251`）。

#### 3.1.3 分析会话降级 UI 与评论关联（`requirement-analysis.tsx` / `analysis-session.tsx` / `analysis-model.ts`）

- 关联键：`analysisChatComment`（`analysis-model.ts:251-258`）在标记中追加 `turn=<turnId>`；助手回复标记追加 `requestId=<requestId>`（新记录）；`analysisSessionTurns`（`analysis-model.ts:273+`）按 `turn` 配对 user/assistant，历史无 `turn` 的记录沿用现有顺序配对（向后兼容）。
- 状态展示（`analysis-session.tsx` 消息流 + `requirement-analysis.tsx:1798-1838`）：
  - `sending/queued`：「已提交，助手已排队/正在分析…」；
  - `submit_timeout`/`gateway_timeout`/`network`：「仍在分析 / 已排队，可稍后回看」，保留已落库的用户评论并显示「重试」按钮；不再渲染原始 504 文本；
  - `poll_timeout`：「分析仍在进行，可稍后刷新查看」，可手动「刷新」拉取时间线；
  - 明确失败（`available:false` 且 `retryable:false`）：展示原因与手动填写提示（沿用现有文案 `analysisSessionUnavailable`）。
- 重试语义：重试只针对该 `turnId` 重新发起助手调用，**不重复创建用户评论**；若时间线已出现该 `turnId` 的助手回复，直接收敛为完成；重试使用幂等键/同 turn 去重。刷新页面后：`analysisSessionTurns` 发现某条用户评论无对应助手回复时，仍显示「仍在分析，可稍后回看」+ 重试入口（不伪造失败）。
- 复用现有助手消息的错误/重试模式（参考 `docs-workbench.tsx:2030-2110` 的 `data-retry-assistant`），文案集中在 `copy.ts`（`analysisSession*` 键区 `copy.ts:602-617`）。

#### 3.1.4 网关/nginx 配置变更清单与本地验证

需要生产/预发网关调整（配置不在本仓库，需运维同步）：

- 对 `/api/workbench/assistant`（或 `/api/` 统一 location）设置 `proxy_read_timeout 330s; proxy_send_timeout 330s;`（高于 Next `proxyTimeout: 120_000` 与服务端 300s 运行上限；若暂不希望放开长连接，可仅保持「提交快速返回 pending」后 60s 不影响，但轮询为高频短请求，建议仍显式配置并以 330s 为准）。
- 确认 Next `proxyTimeout` 与服务端预算关系：提交预算 15s < nginx 60s/330s < Next 120s < 轮询 330s；三处预算写在注释/配置中避免再次错配。

本地验证方式（不依赖线上 nginx）：

1. 单元测试：`workbench-async.test.ts` 覆盖 504/502/网络错误/超时/轮询恢复/重试不重复写评论；`requirement-analysis`/`analysis-session` 测试覆盖降级文案与「稍后回看」。
2. 本地反向代理模拟：起一个 nginx/本地代理容器把 `/api/workbench/assistant` 的 `proxy_read_timeout` 设为 2s，请求一个被故意延迟 5s 的 mock 端点，验证客户端只出现降级态与重试入口（无裸 504 文案）；再对 mock 服务返回 `pending` 验证轮询在 2s 超时之外仍能完成。
3. 控制器/后端：`go test ./internal/custom/workbench/...` 覆盖提交超时返回结构化不可用。

### 3.2 分析评论与门禁 wakeup 解耦

#### 3.2.1 `/note` 与机器标记评论不产生 `comment.created` 唤醒回执

- 在数据库触发器函数 `capture_comment_wakeup`（新迁移覆盖 `server/migrations/520_collaboration_wakeup_events.up.sql` 中定义）对 `INSERT` 增加前置判断：若评论内容首 token 为 `/note`（大小写不敏感，等价 Go `server/internal/handler/comment.go:2083-2089` `isNoteComment`）或包含机器标记 `<!-- analysis:session` / `<!-- workbench:chat` / `<!-- analysis:decision`，直接 `RETURN c`，不为 `comment.created` 生成回执。`comment.updated/deleted/resolved` 不在本次过滤范围（保持现有语义）。
- 同一规则需要在 Go 侧作为共享契约暴露（`eventcontract` 或 `handler` 导出的 `IsAgentOptOutComment`），避免 DB 函数与 `isNoteComment` 两套规则漂移；迁移内用正则/前缀匹配，并加迁移/服务测试。
- 影响面：`/note` 已明确声明「不会触发 Agent」，把同一语义扩展到事件型 wakeup 规则，与 `comment.go:2101-2103` 一致；不改变任何正常人工评论（未加 `/note`、无机器标记）的唤醒。

#### 3.2.2 同一评论不重复派发（幂等事件键）

- `capture_comment_wakeup` 的 `comment.created` 事件键由 `gen_random_uuid()::text` 改为确定性键 `c.id::text || ':created'`（沿用现有 receipt 唯一约束 `(wakeup_id, revision, event_key)`，重复捕获/重试 `ON CONFLICT DO NOTHING`）。
- `Poll/Trigger` 侧不新增调度：仍由现有 wakeup 服务按回执消费；同一评论对同一规则最多一条回执、一次任务。

#### 3.2.3 人工门禁等待规则只被显式签认/澄清评论唤醒，且不反复重建

- 新增规则过滤字段 `filter_comment_marker text`（`issue_wakeup` 表，迁移；校验仅 `kind='event'` 且 `event_types` 含 `comment.created` 时允许；CLI `multica issue wakeup create --filter-comment-marker "## 人工门禁签认"`）。`capture_comment_wakeup` 与 `capture_issue_wakeup` 在写入回执前要求 `filter_comment_marker IS NULL OR comment.content LIKE '%'||filter_comment_marker||'%'`；为控制范围，首批只在 `comment.created` 路径生效。
- 流水线 `ensureManualGateWakeup`（`driver.ts:231-275`）与 `engine.ts:1027-1045` 创建人工门禁 wakeup 时：
  - `event: ["comment.created"]`、`filterActorType: "member"`、`filterActorId: memberId`、`filterCommentMarker: "## 人工门禁签认"`（与 `workflow.ts` 签认模板标题一致）；
  - 改为 `mode: "continuous"`（不再用一次性规则），由平台循环保护（`issue_wakeup.go:1320-1340` 同链/小时限流）兜底；或保留 `once` 但由 driver 以 `state.wakeups[`${issueId}:${status}`]` + 已存在（含 disabled）规则判定「已确保」，不得因 `enabled=false` 重复创建。推荐 **continuous + marker 过滤**，语义最简单且不会每条评论后重建。
- `wakeupMatchesMember`（`driver.ts:218-229`）匹配条件扩展为「agent + member 过滤 + 同 marker + continuous」，不再要求 enabled；driver/engine 在创建前先查找同一 issue + agent + member 的旧规则（包括 legacy once 规则）：若存在旧规则则停用/替换为新的 continuous 规则（仅停用，不删除审计记录），避免同一门禁存在两条活跃规则造成重复唤醒。
- 唤醒指令补充：「仅当评论是有效的人工门禁签认/明确要求门禁澄清时才处理；若评论不匹配签认模板，不发表任何评论，直接结束」。同时流水线侧在派发/门禁评论写入之后才创建 wakeup 的顺序保持不变（`engine.ts:1020-1025` 注释；MULT-221 已踩坑）。
- 预期结果：分析区普通 `/note` 评论（即使由成员 XHB 发出）既不会通过平台评论触发路径（`isNoteComment`），也不会通过事件 wakeup 回执路径触发；只有显式带 `## 人工门禁签认` 的成员评论唤醒目标 Agent；同一评论仅一次；不再出现「本次触发仍不构成签认」类空回复。

### 3.3 阶段产物、方案文档、拆分项的真实作者

#### 3.3.1 数据与读模型

- `StageProduct`（`collab/stage-products.ts:67-83`）新增：

```ts
export interface ProductAuthor {
  type: "member" | "agent" | "squad" | "system" | "unknown";
  id?: string | null;
  name?: string | null; // 目录解析：成员名 / Agent 名；解析不到时保留 id
}
// StageProduct 增加 author: ProductAuthor | null
```

- 各来源的作者填充规则（`buildStageProducts`，`stage-products.ts:190-320`）：
  - 评论产物：`comment.author_type/author_id`（现有 `ProductCommentInput` 增加这两个字段，服务端 `products` 数据/需求时间线已返回作者，`server/pipeline-console/requirements.ts:340-342` 已有目录解析先例）；
  - 附件产物：上传者 `uploader_type/uploader_id`；
  - 文档产物：对应文档最新版本 `authorType/authorId`（或 artifact 记录的创建者），无版本信息时为 `null`；
  - 分析结果产物：实际响应的工作台助手 Agent（见 3.3.2）；
  - 拆分任务产物：子 Issue 的 `CreatorType/CreatorID`（`requirement_split.go:224-237` 已写入）；MR 产物：MR 作者；
  - 打回记录：执行打回/记录的操作者（没有则 `null`）。
- 目录解析统一用工作空间已加载的成员/Agent 列表（`collab/handler-label.ts` 的 `WorkbenchDirectory` 同源），不在 UI 里写死名称。

#### 3.3.2 分析会话与助手实际身份

- `analysisChatComment` 助手回复标记追加 `agent=<agentId>`（`analysis-model.ts:251-258`）；`analysisSessionTurns` 解析并回传 `agentId`。分析会话 UI 的助手标签改为按 `agentId` 解析出的真实 Agent 名称（解析不到显示 `Agent(<id 前 8 位>)` 或「助手未记录」），不再统一显示「Mika/分析助手」；选择器仍默认 Mika，但「实际回答的是谁」如实显示。
- 文档工作台/调研/协同的既有助手身份展示沿用同一目录解析函数，避免出现「选择的是 A、展示的是 Mika」。

#### 3.3.3 展示口径（新产品与历史记录一致）

- 产物卡片（`mika-workbench.tsx:1320-1355` 及预览 `ProductPreview`）：每张产物卡展示「提交人：<name>」（`author`），缺失时「提交人：未记录」；阶段面板头部的「处理者」保留为阶段负责者（`copy.producedBy` 改名/改义为「负责处理者」），不再充当产物作者。删除 `mika-workbench.tsx:1066,1312` 以 `stage.handler.label` 充当产物作者的展示。
- 审核「提交人」（`mika-workbench.tsx:1152,1582`）：取上一阶段已登记产物/门禁评论的真实作者（优先该阶段最新产物的 `author.name`），没有则「未记录」，不再用上游阶段处理者 label。
- 文档版本账本：`ledger-model.ts:137-153` `formatVersionAuthor` 入参增加目录解析结果（`authorName`），输出 `成员：<名>` / `Agent：<名>`；只有目录查不到时才显示 `AI 代理（<id>）` 类兜底，历史版本与新版本同一函数、同一口径；`artifact-ledger.tsx:274-276` 不变只换文案值。
- 拆分树/拆分项：子 Issue 创建人（成员/Agent 名称）展示在拆分项卡片；历史拆分项按 `CreatorType/CreatorID` 现查目录，查不到显示「未记录」。

## 四、影响面

| 模块 | 文件/位置 | 影响 |
| --- | --- | --- |
| 前端传输 | `packages/custom-requirements/workbench-async.ts`、`workbench-async.test.ts` | 新增超时/错误类型/轮询退避/requestId 透传；所有工作台助手共用，默认兼容 |
| 分析会话 | `cockpit/docs/{requirement-analysis.tsx,analysis-session.tsx,analysis-model.ts,api.ts,copy.ts}` 及测试 | 降级态/重试/评论关联/真实助手名 |
| 助手服务端 | `server/internal/custom/workbench/{assistant.go,async.go}` 及测试 | 提交短预算、返回 requestId/状态，不改提示词与权限 |
| 评论与唤醒 | `server/internal/handler/comment.go`（共享 helper）、`server/migrations/*_wakeup_comment_filter.up.sql`、`server/internal/service/issue_wakeup*.go`、CLI wakeup 参数 | `/note`/机器标记不进回执；确定性事件键；`filter_comment_marker` |
| 流水线驱动 | `packages/custom-omac/server/pipeline/{driver.ts,engine.ts}`、`multica-cli.ts` 及相关测试 | 人工门禁 wakeup 改为 continuous + marker 过滤，去重/替换旧规则，不再重建 |
| 产物作者 | `collab/{stage-products.ts,mika-workbench.tsx,stage-view.ts,comments.ts,copy.ts}`、`cockpit/docs/{ledger-model.ts,artifact-ledger.tsx}`、拆分树组件、`server/pipeline-console/requirements.ts`（作者字段透出） | 新增 author 字段与解析、展示口径调整；无数据库破坏性变更 |
| 部署 | 线上 nginx（仓库外）+ 文档说明 | `proxy_read_timeout 330s`，本地用代理 mock 验证 |

风险：数据库触发器迁移影响所有 `comment.created` 事件规则（需明确只过滤 `/note` 与机器标记，不影响普通评论）；流水线旧 `once` 规则残留可能导致过渡期重复唤醒（停用 legacy 规则时记录 state，保留审计）；文档账本作者解析对已删除成员/Agent 只能回退 ID。

## 五、实施步骤（`station_7` 开发计划）

1. **平台侧解耦**：新增迁移覆盖 `capture_comment_wakeup`（跳过 `/note` 与机器标记评论；comment.created 事件键改为确定性键）；抽出 Go 侧共享判断；补迁移/服务/处理器测试（`issue_wakeup_collaboration_test.go`、`trigger_test.go` 等）。
2. **wakeup 过滤能力**：`issue_wakeup.filter_comment_marker` 迁移 + 创建/校验/CLI + `capture_issue_wakeup` 匹配 + 单测；`packages/custom-omac/server/pipeline/workflow.ts` 暴露签认模板常量供 marker 复用。
3. **流水线侧**：`driver.ts` / `engine.ts` 人工门禁规则改为 `mode=continuous` + `filterCommentMarker="## 人工门禁签认"`，匹配/去重/停用 legacy 规则；补 `driver.test.ts` / `engine.test.ts`：`/note` 评论不触发、非签认成员评论不触发、同一评论只派一次、触发后下一次签认仍有效、不重复建规则。
4. **助手超时降级**：`workbench-async.ts` 预算/错误类型/退避与 `workbench-async.test.ts`；服务端 `SubmitTimeout` 与 `requestId` 透传 + Go 测试；分析会话降级 UI、重试不重复评论、`turn` 关联与 `analysis-session.test.tsx`/`requirement-analysis` 测试。
5. **真实作者**：`StageProduct.author` 读模型与各来源填充 + 目录解析；分析会话 `agent=` 标记与真实名称；文档账本名称解析；协同工作台产物卡/审核提交人/拆分项展示；补 `stage-products.test.ts`、`mika-workbench` 测试、`ledger-model.test.ts`。
6. **网关与验证**：更新部署说明/nginx 配置清单；按 3.1.4 做本地代理超时模拟并留存命令与输出；运行受影响包测试与 `typecheck`/`lint`。
7. **交付**：提交代码与测试到任务分支，向 `pipeline/state` 追加 `implementation`（+ 独立评审后的 `review`）证据并更新本方案文档（若契约变化）。

## 六、验收标准对照

| 验收项 | 对应实现/测试 |
| --- | --- |
| 助手调用超时展示可理解降级与重试，不出现裸 504；有超时与重试用例 | 3.1.1–3.1.3；`workbench-async.test.ts`（504/超时/轮询恢复）、分析会话组件测试（降级文案+重试不重复写评论）；本地代理 mock 记录 |
| 普通分析评论不再触发门禁 wakeup；同一澄清事件不重复派发；评论区无空回复 | 3.2.1–3.2.3；DB/服务测试 + `driver.test.ts`/`engine.test.ts` 断言 `/note` 不产生回执、确定性事件键去重、continuous+marker 只被签认评论触发；MULT-236 时间线回归回放 |
| 阶段产物作者显示真实提交人（成员/Agent），有测试或走查记录 | 3.3；`stage-products.test.ts`（评论/文档/拆分作者）、`mika-workbench` 渲染测试、`ledger-model.test.ts`（名称解析与历史兜底） |

## 七、追溯

- 来源走查：MULT-236（`01a29dc3-42c1-7615-a8d9-8718463b972e`）评论 `01a29dcf-da0d-7c71-b806-0497fec53313`、`01a29dd6-7531-7d28-92fb-a895e7064576` 及其触发的 agent 回复 `01a29dd0-b369-74c7-a50e-25700f8fa0ad`、`01a29dd7-52a3-7f05-8b05-47f179ed5dff`
- 助手异步与预算：`server/internal/custom/workbench/{assistant.go:39-43,236-280;async.go:22-30,104-214,226-271}`、`server/internal/handler/workbench_agent.go:97-117`、`apps/web/next.config.ts:47-52`、`packages/custom-requirements/workbench-async.ts:63-101`
- 分析会话：`packages/custom-requirements/cockpit/docs/{requirement-analysis.tsx:1798-1838;analysis-model.ts:244-300;analysis-session.tsx:641-690;copy.ts:602-617;api.ts:335-357}`
- 评论与 wakeup：`server/internal/handler/comment.go:2077-2109,2823-2970`、`server/migrations/520_collaboration_wakeup_events.up.sql:56-105`、`server/migrations/532_wakeup_actor_capture.up.sql:24`、`server/internal/service/issue_wakeup.go:1266-1290,1398-1404`、`packages/custom-omac/server/pipeline/{driver.ts:218-275;engine.ts:1018-1045}`
- 作者归属：`packages/custom-requirements/{collab/stage-products.ts:67-83,190-320;collab/stage-view.ts:130-148;collab/mika-workbench.tsx:1066,1152,1312,1582;collab/handler-label.ts:12-29;collab/comments.ts:28-45;collab/copy.ts:485;cockpit/docs/ledger-model.ts:137-153;cockpit/docs/artifact-ledger.tsx:274-276}`、`server/internal/handler/requirement_split.go:210-237`、`packages/custom-requirements/server/pipeline-console/requirements.ts:340-342`
- 证据链格式：`packages/custom-omac/server/pipeline/{schemas.ts,evidence-chain.ts}`；方案文档 hash 由 `station_7` 实现完成后按同一口径复核
