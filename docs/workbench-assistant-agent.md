# 工作台助手接入智能体（MULT-158 / MULT-164）

工作台助手（调研工作台、文档工作台、需求分析助手、知识草稿抽取、知识缺口扫描、调研成稿/会议纪要、文档工坊、4A 架构基线、Spec Studio Copilot）
不再调用服务端直连 LLM，改为把服务端组装好的固定提示词交给工作区智能体以普通 agent run 执行，读取其最终输出再复用原有 JSON 校验/解析。
因此部署环境无需再为工作台助手配置 `MULTICA_LLM_*`。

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
  文档正文与附件内容仍不读取。自动意图路由（`auto`）按规则分流到问答/草稿/缺口能力，不额外调用智能体。

## 与上游接缝（新增文件为主）

- `server/internal/custom/workbench/{runner,async,kinds,config}.go`：异步任务编排、提示词、助手类型注册表、选择器/默认绑定解析与轮询/取消。
- `server/internal/handler/workbench_agent.go`、`workbench_assistant_async.go`：绑定解析、任务入队/读取/取消、配置接口的薄适配。
- 上游薄适配：`handler/workbench_assistant.go`、`handler/workbench_drafts.go` 改为注入 Runner；`handler/agent.go`、`daemon/types.go` 增加
  `workbench_assistant_prompt` 传输字段；`daemon/prompt.go` 在该字段存在时直接使用；`handler/daemon.go` claim 时从 task context 读取
  工作区与提示词；`service/task.go` 的 `ResolveTaskScopeChecked` 从任务 context 解析工作区；`router.go` 注册轮询/取消/配置路由。
