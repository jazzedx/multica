# 工作台助手接入智能体（MULT-158 / MULT-164 / MULT-287）

工作台助手（调研工作台、文档工作台、需求分析助手、知识草稿抽取、知识缺口扫描、调研成稿/会议纪要、项目资源导入、文档工坊、4A 架构基线、Spec Studio Copilot）
不再调用服务端直连 LLM，而是封装「聊天」同一条链路：把服务端组装的固定提示词 + 上下文写为一次普通聊天任务的用户消息，交给工作区智能体执行，读取其最终输出再复用原有 JSON 校验/解析。
因此部署环境无需为工作台助手配置 `MULTICA_LLM_*`，也不要求运行时上报 `workbench-assistant-v1` 能力。

## 聊天任务链路（MULT-287）

- 每次助手请求（含 `auto` 多步链的每个 step）创建一个隐藏 chat session（`chat_session.origin = 'workbench'`），
  由 `server/internal/service/task_workbench.go` 的 `SendWorkbenchChatTurn` 在同一事务中创建隐藏会话、普通 `agent_task_queue` 聊天任务、
  任务 input owner（`chat_input_task_id = task.id`）与 `role='user'` 聊天消息（内容即完整 prompt），提交后通知 runtime。
- 隐藏会话在用户可见聊天查询（`ListChatSessionsByCreator`、`ListAllChatSessionsByCreator`、`GetPublicChatSessionInWorkspace`）中被
  `cs.origin = 'chat'` 过滤；carrier 任务（`workbench.IsChatCarrierTaskContext`）在完成/失败/取消路径跳过 assistant 消息写入、
  resume 指针更新、`chat:done` 广播、快捷回复、未读与标题副作用，只正常写入 `agent_task_queue.result`/状态供 Poll 读取。
- 执行会话与可见回写会话分离：`workbench.chat_session_id` 仅指 VTX-339 的可见共享会话（写入 `userMessage` 与解析后的展示回复），
  `workbench.carrier_chat_session_id` 指隐藏执行会话；固定 prompt 与原始 JSON 不进入可见会话。
- 任务 context 使用新 envelope `{"chat_input_actor_type":"member","workbench":{...}}`（`type=workbench_chat_turn`），
  `ParseTaskContext` 同时只读兼容旧顶层 `type=workbench_assistant` 任务；存量旧任务继续由旧 claim 分支处理，不再产生新任务。
- 日志字段（slog）：入队 `request_id/task_id/carrier_chat_session_id/transcript_chat_session_id/agent_id/kind/step`；
  终态 `request_id/task_id/carrier_chat_session_id/status`；可见回写 `workbench assistant chat transcript recorded chat_session_id/task_id/role`。
- 服务端模型 `h.LLM` 仅保留给「仅附件、无本地可解析正文」素材的可选直连解析；未配置时返回 `reasonModelUnconfigured`，
  文字素材与问答/缺口/成稿/导入等全部走聊天任务链路，不再因 `h.LLM` 缺失返回「助手暂时不可用」。
- 回滚：先回退本次代码（恢复旧 `workbench_assistant` 入队与能力判定逻辑）；`chat_session.origin` 列对旧代码无影响，
  确认无在途新请求后可执行 down 迁移（删除 `origin='workbench'` 会话并删列）。

## 助手类型与默认绑定

- 助手类型清单集中定义在 `server/internal/custom/workbench/kinds.go`（`AssistantKinds`）。
- 默认使用本工作区的 Mika（`agents.system_key = 'mika'`）；工作区没有 Mika、Mika 已归档、未绑定运行时或运行时离线时，
  接口返回 `{"available": false, "reason": "...", "retryable": ...}`，前端降级到评论区，不返回裸 500。
- 历史按助手类型绑定保存在 `workspace.settings` 的 `workbench_assistant_bindings`（`{"<kind>": "<agent uuid>"}`），
  仅作为服务端解析顺序中的兼容回退：**本次聊天框显式选择的 `agentId` → 旧 workspace 默认绑定 → Mika**。
- 服务端校验显式 `agentId`：必须是 UUID、属于当前工作区、未归档、运行时在线且当前成员可调用，否则拒绝执行并返回原因。

## 聊天框内智能体选择器（MULT-164）

- FDE 工作台不再提供独立「助手配置」页和头部「助手配置」入口（`/<workspaceSlug>/cockpit/assistants` 已移除）。
- 各助手聊天输入框内显示当前智能体选择器（默认显示 Mika）：调研工作台助手输入区、调研成稿/会议纪要修订输入区、
  需求分析会话输入区、Spec Studio Copilot、文档工坊成稿/修订、变体自动草稿、4A 架构基线输入区。
- 点击选择器展开当前工作区已启用、当前成员可见的智能体列表；列表展示运行时状态，不可用项置灰并标注原因，支持按名称筛选。
- 选择按「工作区 + 需求（或项目）+ 助手类型」存入 `localStorage`，同一窗口刷新/续聊保持；不同助手、需求/窗口互不影响；新窗口默认 Mika。
- 选择后随请求发送 `agentId`；所选智能体不可用（停用、删除、不可见或运行时离线）时输入框显示明确原因并提供「切回 Mika」；
  服务端仍会二次校验，拒绝越权调用。
- `GET /api/workbench/assistant/config` 保留为内部/选择器读取接口（当前成员成员校验），返回 `defaultAgentId/Name/Available/Reason`、
  可选择的 `agents`（含运行时状态）与历史 `assistants` 绑定状态；`PUT /api/workbench/assistant/config` 保留为内部默认绑定维护接口，
  仍仅工作区 owner/admin 可调用（普通成员 403）。二者不再有用户配置页面入口。

## 给助手挂载 / 启用 skill（入口不变）

1. 在工作区技能库中安装或导入 skill（如行业调研 skill）：Web 端「技能」页面，或 `POST /api/skills`。
2. 在目标智能体（默认 Mika，或会话中选中的智能体）的「技能」设置里添加并启用该 skill：
   - `PUT /api/agents/{agentId}/skills` 设置智能体技能列表
   - `POST /api/agents/{agentId}/skills/add` 追加技能
   - `PUT /api/agents/{agentId}/skills/{skillId}/enabled` 启用/停用
   - `DELETE /api/agents/{agentId}/skills/{skillId}` 移除
3. 之后对应助手调用都会以该智能体身份运行，运行时 brief 会带上智能体已绑定的 skill（`Agent.Skills`）。

## 异步执行协议

- `POST /api/workbench/assistant` / `POST /api/workbench/knowledge-drafts` 提交后立即返回：
  `{"available": false, "pending": true, "requestId": "<task id>", "retryable": true}`。
- 客户端轮询 `GET /api/workbench/assistant/requests/{requestId}`：运行中继续返回 pending；完成后返回原有应答结构
  （`available/reply/scopeDraft/...`、`entries`、`questions`、`results` 等），失败时返回 `available:false` + `reason` + `retryable`。
- 客户端取消：`POST /api/workbench/assistant/requests/{requestId}/cancel`，服务端取消对应 queued/running 任务。
- 服务端默认 5 分钟超时（`WORKBENCH` 端点 `defaultReplyTimeout`），超时或到截止时间会取消运行中任务并返回可重试的超时理由。
- 客户端仍只能传 `issueId/projectId/stageId/message/intent/materialIds/context/agentId`；`prompt/model` 等字段会被忽略，
  上下文仍由服务端按既有 `facts.prompt` / `analysis.prompt` / `projectFacts.prompt` / `gapCtx.prompt` / `draftPrompt` 组装，
  文档正文与附件内容仍不读取（项目资源文件由智能体在任务环境里只读查看，见下节）。自动意图路由（`auto`）按规则分流到问答/草稿/缺口能力，不额外调用智能体。

## 项目资源与素材导入（调研工作台）

调研工作台绑定在项目上的 Git 仓库 / 本地目录（`/api/projects/{id}/resources`）会作为只读证据接入助手：

- 调研阶段（`stageId` 为空、`research.*`，即非 `docs.*`）的项目问答在项目确实有资源时，工作台元数据带
  `attach_project_resources: true`；新聊天任务由 `handler/daemon.go` 的 chat claim 分支解析工作台元数据
  （同工作区 + `attach_project_resources` + `project_id`）后调用 `resolveClaimProjectContext` 并 `applyTo(&resp)`，
  旧 `workbench` 任务仍走旧 claim 分支的同等处理，把 `project_resources` / `repos` 下发给 daemon。
  daemon 运行 brief（`daemon/execenv/runtime_config_sections.go`）在该任务带项目资源时说明资源只读可用、
  `local_directory` 是当前工作目录、`github_repo` 可用 `multica repo checkout <url>` 拉取，引用文件时使用仓库相对路径。
- 提示词在 `【项目】` 后渲染 `【项目资源】`（`workbench/project_resources.go`），只列资源指针、不读取文件正文；
  有资源时系统提示词允许引用 `{"type":"file","path":"相对路径","quote":"原文片段"}`。
  `workbench/citations.go` 仅在 `allowFiles`（项目有资源）时接受 `type=file`，把路径归一化为仓库相对路径，
  拒绝绝对路径、盘符/冒号、`..` 和超长路径，`quote` 截断到 500 字。
- `import_resources` 意图（`POST /api/workbench/assistant`，body `{projectId, intent:"import_resources", message?, agentId?}`）：
  `workbench/project_import.go` 读取项目与资源；项目没有资源时立即返回空列表（`immediate: empty_project_import`，不入队）；
  有资源时以固定导入提示词入队调研问答智能体，解析其返回的 `{"materials":[{path,title,materialType,content}]}`，
  校验最多 8 份、去重、路径归一化、内容截断 6000 字、标题截断 120 字、类型枚举回退，返回
  `{available:true, reply, materials}`。前端「从项目仓库 / 本地目录导入」弹窗（`cockpit/research/import-resources-dialog.tsx`）
  让用户勾选候选素材，再通过普通文档 API 写成 `01 原始素材` 下的 `MAT-NNN` 素材。
- 服务端直连兜底（旧 `outdated.go` 的 `serveOutdatedFallback` 与运行时能力判定）已下线：任何智能体运行时（含无
  `workbench-assistant-v1` 的旧 CLI）都按普通聊天任务执行新请求，不再回退到服务端模型。

## 与上游接缝（新增文件为主）

- `server/internal/custom/workbench/{runner,async,kinds,config,project,project_resources,project_import,citations,workshop}.go`：
  异步聊天任务编排、提示词、助手类型注册表、选择器/默认绑定解析与轮询/取消、项目资源与导入意图、引用校验。
- `server/internal/handler/workbench_agent.go`：绑定解析（无运行时能力门槛）、通过 `service.TaskService.SendWorkbenchChatTurn` 入队普通聊天任务、任务读取/取消。
- `server/internal/service/task_workbench.go`：`SendWorkbenchChatTurn` 隐藏会话 + 普通聊天任务事务适配；
  `server/internal/service/task.go` 在完成/失败/取消路径对 carrier 任务静默（跳过 assistant 消息、resume 指针、广播、快捷回复与自动重试）。
- `server/pkg/db/queries/chat.sql` 与迁移 `20261228080023_chat_session_origin`：`chat_session.origin`、三处用户查询过滤、`CreateWorkbenchChatSession`。
- 旧链路兼容保留：`handler/daemon.go` 的旧 `workbench_assistant` claim 分支、`handler/agent.go` / `daemon` 的 `workbench_assistant_prompt` 字段。
- `server/internal/handler/workbench_agent.go`、`workbench_assistant_async.go`：绑定解析、任务入队/读取/取消、配置接口的薄适配。
- 上游薄适配：`handler/workbench_assistant.go`、`handler/workbench_drafts.go` 改为注入 Runner；`handler/agent.go`、`daemon/types.go` 增加
  `workbench_assistant_prompt` 传输字段；`daemon/prompt.go` 在该字段存在时直接使用；`handler/daemon.go` claim 时从 task context 读取
  工作区与提示词，并在 `attach_project_resources` 时解析项目上下文下发项目资源；`daemon/execenv/runtime_config_sections.go` 的
  workbench brief 在带项目资源时允许只读查看资源；`service/task.go` 的 `ResolveTaskScopeChecked` 从任务 context 解析工作区；
  `router.go` 注册轮询/取消/配置路由。
