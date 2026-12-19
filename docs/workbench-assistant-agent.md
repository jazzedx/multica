# 工作台助手接入智能体（MULT-158）

工作台助手（调研工作台、文档工作台、需求分析助手、知识草稿抽取、知识缺口扫描、调研成稿/会议纪要、文档工坊、4A 架构基线）
不再调用服务端直连 LLM，改为把服务端组装好的固定提示词交给工作区智能体以普通 agent run 执行，读取其最终输出再复用原有 JSON 校验/解析。
因此部署环境无需再为工作台助手配置 `MULTICA_LLM_*`。

## 默认绑定与按助手类型覆盖

- 助手类型清单集中定义在 `server/internal/custom/workbench/kinds.go`（`AssistantKinds`），并通过配置 API 暴露给配置页；新增类型只需在该注册表加一项，配置页按 `groupLabel` 分组渲染，无需改页面结构。
- 默认使用本工作区的 Mika（`agents.system_key = 'mika'`）；工作区没有 Mika、Mika 已归档、未绑定运行时或运行时离线时，
  接口返回 `{"available": false, "reason": "...", "retryable": ...}`，前端降级到评论区，不返回裸 500。
- 可按助手类型分别绑定智能体：绑定保存在 `workspace.settings` 的 `workbench_assistant_bindings`（`{"<kind>": "<agent uuid>"}`），
  未配置的类型回退到 Mika；旧版全局键 `workbench_assistant_agent_id` 仍作为未显式配置类型的后备。空字符串表示显式清除该类型绑定、恢复默认 Mika。

  ```http
  GET  /api/workbench/assistant/config
  PUT  /api/workbench/assistant/config
  Content-Type: application/json

  {"kind": "<助手类型>", "agentId": "<agent uuid>"}   # agentId 传 "" 清除该类型绑定，恢复默认 Mika
  ```

  - 读接口返回 `defaultAgentKey`、`canEdit`、`assistants`（每个助手类型的名称、用途说明、当前绑定智能体、`source`=`default|configured`、
    可用状态与异常原因）以及 `agents`（当前工作区已启用、当前成员可调用的智能体及其运行时状态）。
  - 写接口仅工作区 owner/admin 可调用（普通成员 403）；仅允许绑定当前工作区未归档且当前成员可调用的智能体，未知助手类型返回 400。
  - 绑定解析只在服务端按助手类型进行；保存后对新发起的助手调用立即生效（已在运行中的调用不切换）。

## FDE 工作台配置页

- 入口路径：`/<workspaceSlug>/cockpit/assistants`（FDE 工作台 `/<workspaceSlug>/cockpit/*` 头部「助手配置」按钮直达）。
- 页面按工作台分组列出全部助手类型：每项显示助手名称与用途说明、当前绑定（未配置显示「默认：Mika（内置）」）、智能体选择器
  （只列出已启用可见智能体并标注运行时是否在线）、「保存」与「恢复默认 Mika」。
- 绑定智能体被停用、删除或运行时离线时，该行标记「异常」并显示原因，提供「恢复默认 Mika」。
- 普通成员只读（选择器禁用、无保存/恢复按钮）；修改仅限工作区管理员/拥有者。
- 前端实现收敛在 `packages/custom-requirements/cockpit/assistant-config*.ts(x)`，路由文件 `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/assistants/page.tsx` 仅做薄挂载。

## 给助手挂载 / 启用 skill（沿用现有入口，不另建配置）

1. 在工作区技能库中安装或导入 skill（如行业调研 skill）：Web 端「技能」页面，或 `POST /api/skills`。
2. 在目标智能体（默认 Mika，或配置的调研智能体）的「技能」设置里添加并启用该 skill：
   - `PUT /api/agents/{agentId}/skills` 设置智能体技能列表
   - `POST /api/agents/{agentId}/skills/add` 追加技能
   - `PUT /api/agents/{agentId}/skills/{skillId}/enabled` 启用/停用
   - `DELETE /api/agents/{agentId}/skills/{skillId}` 移除
3. 之后对应助手类型的调用都会以该智能体身份运行，运行时 brief 会带上智能体已绑定的 skill（`Agent.Skills`），
   助手调用即可感知该 skill，无需改动服务端配置。

## 异步执行协议

- `POST /api/workbench/assistant` / `POST /api/workbench/knowledge-drafts` 提交后立即返回：
  `{"available": false, "pending": true, "requestId": "<task id>", "retryable": true}`。
- 客户端轮询 `GET /api/workbench/assistant/requests/{requestId}`：运行中继续返回 pending；完成后返回原有应答结构
  （`available/reply/scopeDraft/...`、`entries`、`questions`、`results` 等），失败时返回 `available:false` + `reason` + `retryable`。
- 客户端取消：`POST /api/workbench/assistant/requests/{requestId}/cancel`，服务端取消对应 queued/running 任务。
- 服务端默认 5 分钟超时（`WORKBENCH` 端点 `defaultReplyTimeout`），超时或到截止时间会取消运行中任务并返回可重试的超时理由。
- 客户端仍只能传 `issueId/projectId/stageId/message/intent/materialIds/context`；`agentId/prompt/model` 等字段会被忽略，
  上下文仍由服务端按既有 `facts.prompt` / `analysis.prompt` / `projectFacts.prompt` / `gapCtx.prompt` / `draftPrompt` 组装，
  文档正文与附件内容仍不读取。自动意图路由（`auto`）按规则分流到问答/草稿/缺口能力，不额外调用智能体。

## 与上游接缝（新增文件为主）

- `server/internal/custom/workbench/{runner,async,kinds,config}.go`：异步任务编排、提示词、助手类型注册表和配置读写、解析与轮询/取消。
- `server/internal/handler/workbench_agent.go`、`workbench_assistant_async.go`：绑定解析、任务入队/读取/取消、配置接口的薄适配。
- 上游薄适配：`handler/workbench_assistant.go`、`handler/workbench_drafts.go` 改为注入 Runner；`handler/agent.go`、`daemon/types.go` 增加
  `workbench_assistant_prompt` 传输字段；`daemon/prompt.go` 在该字段存在时直接使用；`handler/daemon.go` claim 时从 task context 读取
  工作区与提示词；`service/task.go` 的 `ResolveTaskScopeChecked` 从任务 context 解析工作区；`router.go` 注册轮询/取消/配置路由。
