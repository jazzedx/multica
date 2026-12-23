# 工作台助手接入智能体（MULT-158 / MULT-164）

工作台助手（调研工作台、文档工作台、需求分析助手、知识草稿抽取、知识缺口扫描、调研成稿/会议纪要、项目资源导入、文档工坊、4A 架构基线、Spec Studio Copilot）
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
  文档正文与附件内容仍不读取（项目资源文件由智能体在任务环境里只读查看，见下节）。自动意图路由（`auto`）按规则分流到问答/草稿/缺口能力，不额外调用智能体。

## 项目资源与素材导入（调研工作台）

调研工作台绑定在项目上的 Git 仓库 / 本地目录（`/api/projects/{id}/resources`）会作为只读证据接入助手：

- 调研阶段（`stageId` 为空、`research.*`，即非 `docs.*`）的项目问答在项目确实有资源时，任务 context 带
  `attach_project_resources: true`；`handler/daemon.go` 的 claim 分支在 `workbench` 任务上调用
  `resolveClaimProjectContext` 并 `applyTo(&resp)`，把 `project_resources` / `repos` 下发给 daemon。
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
- 旧运行时（`outdated.go`）没有文件系统/仓库访问权限，`import_resources` 直接返回 `reasonAssistantRuntimeOutdated`；
  调研问答仍走服务端模型直答，但不附带项目资源。

## 与上游接缝（新增文件为主）

- `server/internal/custom/workbench/{runner,async,kinds,config,project,project_resources,project_import,citations,workshop,outdated}.go`：
  异步任务编排、提示词、助手类型注册表、选择器/默认绑定解析与轮询/取消、项目资源与导入意图、引用校验。
- `server/internal/handler/workbench_agent.go`、`workbench_assistant_async.go`：绑定解析、任务入队/读取/取消、配置接口的薄适配。
- 上游薄适配：`handler/workbench_assistant.go`、`handler/workbench_drafts.go` 改为注入 Runner；`handler/agent.go`、`daemon/types.go` 增加
  `workbench_assistant_prompt` 传输字段；`daemon/prompt.go` 在该字段存在时直接使用；`handler/daemon.go` claim 时从 task context 读取
  工作区与提示词，并在 `attach_project_resources` 时解析项目上下文下发项目资源；`daemon/execenv/runtime_config_sections.go` 的
  workbench brief 在带项目资源时允许只读查看资源；`service/task.go` 的 `ResolveTaskScopeChecked` 从任务 context 解析工作区；
  `router.go` 注册轮询/取消/配置路由。
