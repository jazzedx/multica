# 工作台助手接入智能体（MULT-158）

工作台助手（调研工作台、文档工作台、需求分析助手、知识草稿抽取、知识缺口扫描）不再调用服务端直连 LLM，
改为把服务端组装好的固定提示词交给工作区智能体以普通 agent run 执行，读取其最终输出再复用原有 JSON 校验/解析。
因此部署环境无需再为工作台助手配置 `MULTICA_LLM_*`。

## 默认绑定与切换

- 默认使用本工作区的 Mika（`agents.system_key = 'mika'`）；工作区没有 Mika、Mika 已归档、未绑定运行时或运行时离线时，
  接口返回 `{"available": false, "reason": "...", "retryable": ...}`，前端降级到评论区，不返回裸 500。
- 可在 `workspace.settings` 的 `workbench_assistant_agent_id` 覆盖默认绑定（例如绑定到挂了「行业调研」skill 的专属调研智能体）。
  通过以下接口读写（仅工作区 owner/admin 可修改；成员需可调用该智能体）：

  ```http
  GET  /api/workbench/assistant/config
  PUT  /api/workbench/assistant/config
  Content-Type: application/json

  {"agentId": "<agent uuid>"}   # 传空字符串 "" 清除覆盖，恢复默认 Mika
  ```

- 未配置 `MULTICA_LLM_*` 时，工作台助手仍可使用。

## 给助手挂载 / 启用 skill（沿用现有入口，不另建配置）

1. 在工作区技能库中安装或导入 skill（如行业调研 skill）：`POST /api/skills` 或 Web 端「技能」页面。
2. 在目标智能体（默认 Mika，或配置的调研智能体）的「技能」设置里添加并启用该 skill：
   - `PUT /api/agents/{agentId}/skills` 设置智能体技能列表
   - `POST /api/agents/{agentId}/skills/add` 追加技能
   - `PUT /api/agents/{agentId}/skills/{skillId}/enabled` 启用/停用
   - `DELETE /api/agents/{agentId}/skills/{skillId}` 移除
3. 之后工作台助手的每次调用都会以该智能体身份运行，运行时 brief 会带上智能体已绑定的 skill（`Agent.Skills`），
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
  文档正文与附件内容仍不读取。

## 与上游接缝（新增文件为主）

- `server/internal/custom/workbench/{runner,async}.go`：异步任务编排、提示词、解析与轮询/取消。
- `server/internal/handler/workbench_agent.go`、`workbench_assistant_async.go`：绑定解析、任务入队/读取/取消、配置接口。
- 上游薄适配：`handler/workbench_assistant.go`、`handler/workbench_drafts.go` 改为注入 Runner；`handler/agent.go`、`daemon/types.go` 增加
  `workbench_assistant_prompt` 传输字段；`daemon/prompt.go` 在该字段存在时直接使用；`handler/daemon.go` claim 时从 task context 读取
  工作区与提示词；`service/task.go` 的 `ResolveTaskScopeChecked` 从任务 context 解析工作区；`router.go` 注册轮询/取消/配置路由。
