# FlowPilot 控制台（`/cockpit/pipeline`）

研发流水线控制台的实现与使用说明。页面在 `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/pipeline` 挂载，组件与纯模型收在 `packages/custom-requirements/pipeline-console/`，服务端读写收在 `packages/custom-requirements/server/pipeline-console/`，接口路由在 `apps/web/app/pipeline-console/`。

## 页面

| 页面 | 数据来源 | 写回通道 |
| --- | --- | --- |
| 01 运行总览 / 02 运行详情 | `pipeline/state` 分支的 `runs/index.json` 与各 `runs/<run-id>/state.json`（旧 `pipeline/state.json` 兼容只读） | 无 |
| 工作空间（`view=workspace`） | Multica API 的工作区项目、成员、Agent 与全部工作项；live 模式下用同一快照里的运行匹配工作项所属运行 | 无 |
| 03 待我确认 | 状态分支 + Multica Issue 事实；产物正文按需读取 `GET /pipeline-console/artifact` | `decisions/<id>.json` + Issue 评论/状态（`POST /pipeline-console/decision`）；接管后的后续操作（`POST /pipeline-console/followup`） |
| 04 追溯链（运行详情子页，从运行详情「查看追溯链」进入） | 状态分支证据链复算（按当前选中的 run-id 过滤） | 无 |
| 05 工作流定义 | 状态分支 `pipeline/workflow.yaml` | 校验后写回状态分支 `pipeline/workflow.yaml`（`POST /pipeline-console/workflow`） |
| 06 证据库 | 状态分支 `evidence/<run>/<node>/<seq>.json` | 无 |
| 07 设置 | 仓库 `.pipeline/config.yaml`（沿用 `pipeline/config.ts` 的 zod schema） | 校验后原子写入 `.pipeline/config.yaml`（`PUT /pipeline-console/config`） |
| 08 聊天（`view=chat`） | Multica 聊天会话 API（与工作区「聊天」页面共用会话、消息与实时事件） | 新建会话、发送/停止消息、归档/置顶/重命名会话（沿用共享聊天控制器） |

所有接口都走浏览器同源调用 `/pipeline-console/*`（不占用被代理到 Go 后端的 `/api/*` 前缀），并在路由内用调用者的 Cookie / `X-Workspace-ID` 向 Multica API 校验会话与工作区角色。

## 多运行状态结构

`pipeline/state` 分支保存每次运行的独立状态，控制循环新开运行不会覆盖历史运行：

```text
runs/index.json                          # 运行目录：id、标题、状态、根 issue、创建/更新时间、节点数、证据数等摘要，含 active_run
runs/<run-id>/state.json                 # 单次运行的完整状态（沿用原 state.json 结构）
evidence/<run-id>/<node-id>/<seq>.json   # 证据按运行隔离，路径格式保持兼容
pipeline/workflow.yaml                   # 全局工作流定义，保持不变
```

- **旧结构兼容与迁移**：状态分支没有 `runs/` 时，控制台按旧 `pipeline/state.json` 只读归一化；控制循环 CLI 的任意状态命令会自动把旧 `pipeline/state.json` 归并为 `runs/<run>/state.json` + `runs/index.json`，不改写任何证据文件内容，哈希链保持不变。迁移后旧 `pipeline/state.json` 被移除。
- **开发期测试数据排除**：`run-01a292df-…` 前缀的运行不进入正式 `runs/` 目录与 `runs/index.json`，控制台加载时也会过滤；CLI 拒绝创建该前缀的运行。
- **控制循环 CLI**：
  - `init` 创建 `runs/index.json`（不存在时）与当前运行目录；重复执行幂等。
  - `start [--run <run-id>] [--issue <root-issue>] [--title <标题>]` 新开一次运行：在 `runs/` 下新增目录并向 `runs/index.json` 追加摘要，同时把 `active_run` 指向新运行；同 run-id 重复执行返回已存在状态，不覆盖任何已完成运行的 state 与证据。
  - `sync` / `next` / `gate` / `advance` / `resume` / `merge` / `doctor` 均支持 `--run <run-id>`；未指定时使用 `runs/index.json` 的 `active_run`（缺失或失效时取最近更新的运行）。所有写入幂等，证据哈希链按运行独立校验。
- **控制台**：`normalize.ts` 读取 `runs/index.json` + 每个 `runs/<id>/state.json`，快照返回全部运行及各自节点、证据、门禁、时间线与待确认项；01 总览列出全部运行并按状态筛选统计指标，02 详情按 `run-id` 定位，其余页面继续工作（待我确认等按当前选中运行解析）；追溯链不再作为左侧导航单列，它是某个运行的审计视图，从运行详情「查看追溯链」进入并携带该 `run-id`，返回按钮回到对应运行详情。演示 fixture 仍明确标注「演示数据」，不混入 live 运行列表；live 不可用时保留错误态，不用 fixture 冒充。

## 运行总览与工作空间的边界

- 运行总览（`overview`）只列状态分支里的流水线运行，回答「运行跑到哪、卡在哪个门禁」；工作空间（`workspace`）列当前 Multica 工作区的项目与全部工作项，回答「工作区里有哪些任务、谁负责」，工作项不会混入 `runs/`。
- 工作空间「流水线」列用 live 快照匹配工作项与运行：工作项 ID 优先匹配运行的 `root_issue.id`，其次按编号（忽略大小写）匹配 `root_issue.identifier` 或该运行 `node_ids` 对应节点的 `identifier`；多条命中时取最近更新的运行，同一时间优先入口 Issue 而非节点。匹配到节点时点击「查看运行」会带上 `node` 参数定位到该节点。
- 演示数据模式、快照加载中或不可用时，工作空间该列显示「—」且不生成跳转，不用演示运行冒充真实工作项的运行；未匹配到 live 运行的工作项显示「未进入运行」，仍保留在工作项列表中。

## Stage 3：工作流定义

- 读取状态分支 `pipeline/workflow.yaml`，展示工位 / 门禁 / 状态流转 / 负责人 / 返工路径，KPI 实时由步骤推导。
- 右侧检查器可编辑工位名称、负责人（类型 + UUID）、工位指令、通过/退回状态与交接选项；必需证据与证据格式标注只读（由证据 schema 约束）。
- 保存前做引用校验（状态 key 必须存在、不接受自引用、非 `none` 负责人必须是有效 UUID），通过后弹出字段级 diff 确认，再以 `base_revision` 做乐观锁写回状态分支；冲突返回 409，不会覆盖他人修改。
- 写入只替换 `statuses` 映射中的步骤字段，`workflow` 元信息、`evidence`、`review_comment_template`、`manual_gate_wait` 原样保留。
- 演示数据模式（`?demo=1` 或 `mode=demo`）只预览演示工作流，页面明确展示只读原因，不伪装成可保存。
- 权限不足（当前工作区角色不是 owner / admin）时，接口返回 `editable=false` 与只读原因，页面降级只读。

## Stage 3：设置

- 读取仓库根目录 `.pipeline/config.yaml`；文件不存在时展示默认值并提示保存后创建。
- 使用 `packages/custom-omac/server/pipeline/config.ts` 的 `pipelineConfigSchema` 做服务端校验，客户端做同名界的提前校验；`max_parallel`（1–64）、`max_retries`（0–20）、`escalation_exit_code`（1–125）非法值被拒绝并提示。
- 合并策略严格使用 schema 允许的 `squash` / `merge` / `rebase`（`rebase` 即线性历史，等价 ff-only）。
- 锁定项：`gate.rules.independent_review` 与 `gate.rules.evidence_chain` 在前端禁用、服务端拒绝关闭。
- 不在 schema 内的项（控制循环运行位置、波次策略、单节点超时、自动 fix 节点、通知方式）以只读说明展示并标注原因，不写假开关。
- 写入使用临时文件 + rename 原子落盘；控制循环 CLI 下次执行 `loadCliConfig` 即按同一 schema 读取（可用 `pnpm exec tsx packages/custom-omac/server/pipeline/cli.ts doctor` 验证）。
- 危险操作（暂停流水线、清空状态分支等）不在本页开放，仅保留说明入口。

## 待我确认：主从布局与产物预览

- 左侧列表按「人工签认 / 升级决策」分组，右侧详情固定三块：**任务上下文**（标题本身是 Issue 链接，任务状态、负责执行人、当前环节与同意/退回后的去向只出现一次；下方直接展示任务描述与需要满足的要求）、**判断依据**（四格判断摘要 + 一句话证据总览 + 文档预览卡 + 节点级「对应的要求」与「涉及的文件」只展示一次；证据卡按提交去重：同一工位内容相同的重复上报合并到一张卡并标注合并次数与时间，每类证据只展开最新一份，较早记录收在默认折叠的「历史记录」；每条命令标注检查类型、是否运行了自动化测试、评审结论；设计类门禁的「方案产物」「门禁报告」收进默认折叠的「证据记录与门禁报告（仅供审计追溯）」）、**检查与签认**（系统检查结论与签认面板）。哈希链与证据文件路径不进入签认页，在「证据库」查看。
- 卡住处理详情先展示**任务要求**（Issue 描述、验收 / 工位要求、本工位需要提交的证据与字段、通过后的去向），再展示**为什么卡住**与**决策依据**：最后一次 Agent 执行的 Agent、耗时、失败原因与执行输出，执行完成却无证据时的缺失说明，已到证据，以及最近一条有效评论（剔除 HTML 内部注释与 `/note` 前缀）；任务状态用可读环节名展示，不直接露出 flow_design 等原始 key。
- 卡住处理先回答"能不能直接推进"：展示**证据是否齐全**（按必需证据逐项列出已收到 / 未收到，实现证据给出改动文件数与命令执行结果，评审证据给出结论与是否独立评审，并显示最近一次门禁结论与一句决策结论）；处理选项写明对当前节点的具体后果（已有齐全证据时，重新处理会保留现有证据直接判门、不重跑 Agent；证据缺失或未完成时才会重新派发 Agent），并提示提交后需控制循环下一轮执行才会生效、若长时间无变化应先核实控制循环，避免重复提交。
- 签认页文案面向签认人：先回答问题（这是什么任务、拿什么判断、决定后会怎样），内部字段名与环节 key 降级为副标或悬浮提示；负责执行人是 UUID 时截短显示并在悬浮中保留完整编号。任务要求正文由 snapshot 路由按需从 Multica API 读取：Issue 描述中的「验收标准」与最近一次派发评论中的「工位要求」拆成逐条要求，并标明方案证据是否声明对应；读取不到时退回引用标签与「在任务中查看要求内容」入口，不编造内容。
- 产物正文不进入快照：首份 Markdown 产物卡默认展开并按需请求 `GET /pipeline-console/artifact?mode=&run=&node=&path=`，服务端用实现证据记录里的 `commit` 执行 `git show <commit>:<path>`；只允许预览该节点实现证据 `changed_files` 中声明且扩展名在白名单内（Markdown / 文本）的文件，演示数据模式返回不可用。设计类门禁（`gate_name` 或 `status_name` 含「设计」）按方案评审呈现：产物标签为「方案文档」，要求正文与方案文档排在最前，实现证据与门禁报告收进折叠的审计记录。
- 系统检查直接展示系统结论：未通过项逐项列出并阻止签认，只能「退回修改」，按钮旁提示原因；通过项压缩为一行「系统检查通过 N 项 · 不适用 M 项」，明细按需展开，不再要求签认人逐项勾选「已核对」；不适用项合并为一行「不适用的 N 项」。检查详情以中文结果句展示（如「2 条命令全部成功执行，输出已核对」）。
- 判断依据卡按签认判断需要展示：节点级「对应的要求」与「涉及的文件（本次改动 / 只作参考分开并说明后者不计入改动范围）」只出现一次；实现证据卡只展示该条提交的作者、提交版本、本次提交文件数与自测命令，区分自动化验证与仅文档/差异检查（未运行自动化测试时明确说明不能当作测试通过），并给每张卡标注「最新 / 历史」与提交时间；内容相同的重复上报合并为一张卡并注明合并条数与上报时间，较早的提交收进默认折叠的历史记录。评审证据展示结论、评审人与作者是否独立、发现项；系统检查（门禁报告）逐项列出具体检查项及结果（通过 / 未通过 / 不适用，附中文结果说明），未通过项阻止签认。顶部四格摘要汇总方案文档、要求对应、检查结果与独立评审状态，其下用一句话说明该节点共收到哪些证据、重复上报是否合并；系统自动检查（门禁）只判断材料是否齐全、格式与记录是否完整，不评价方案内容。

### 接管后的后续操作

- 卡住节点被「转人工接管」后不会从列表消失：节点与 Issue 已置为 `blocked`，快照按最近一条非签认决策把该节点归入 `inbox.stuck`，附带 `followup`（接管时间、操作人、可恢复的 Issue 状态、活动 Agent 任务与各动作可用性）；列表与详情徽标切换为「已转人工接管」，处理方式区切换为「后续操作」。
- 活动任务取 `GET /api/issues/{id}/task-runs` 最新一条，仅 `queued` / `pending` / `running` / `in_progress` 且带 `task_id` 时视为活动任务：`queued` 显示「取消排队任务」、`running` 显示「停止执行任务」；排队超过 10 分钟追加 runtime / daemon 诊断提示，不自动重派。
- 后续动作：`cancel_task`（调用 Multica 取消任务，只写 `followup` 决策与评论，不改节点/Issue 状态，不触发控制循环）、`resume`（恢复 `status_from` 对应的 Issue 状态，保留派发记录）、`redispatch`（恢复 Issue 状态并清除该节点派发记录）、`terminate`（取消运行、未完成节点与活动 Issue）。`resume` / `redispatch` 都要求节点与 Issue 为 `blocked` 且目标状态存在于 `pipeline/workflow.yaml`，成功后写决策与评论、恢复 Issue 状态并尽力触发控制循环；`trigger_loop` 目前服务端返回未配置，页面置灰并说明等待下一轮定时对账。
- 每个动作都要先确认再提交；写回成功后立即刷新快照并进入等待态（5 秒轮询、最长 60 秒，直到节点签名变化），展示已等待时间、最近对账时间与超时排查提示；超过 2 分钟或状态分支 5 分钟未更新时提示控制循环可能未运行或状态分支未同步，不要重复提交。服务端校验前置状态不一致返回 409，页面展示冲突横幅与「刷新快照」入口。
- 演示数据模式下后续操作区只读并说明原因，不伪装可操作。

## 聊天（`view=chat`）

- 左侧导航「工作台」分组新增「聊天」入口，进入 `#view=chat`；页面复用 Multica 聊天控制器的同一套会话/消息缓存，因此与工作区「聊天」菜单共享对话列表、未读状态、排队任务和实时流式回复。
- 左侧为会话列表（新建对话按钮可挑选智能体），右侧为会话头部、消息列表、待确认状态提示、排队任务与输入框；支持切换/归档/置顶/重命名会话、项目上下文与快捷操作。
- 进入页面且当前没有选中会话时，只要工作区有可用智能体就直接进入新对话编辑态（会话仍在首次发送时才创建），无需先点「+」；没有可用智能体时说明前置条件。
- 聊天是真实工作区会话，不参与演示数据模式：演示徽标与演示横幅仅用于流水线快照页面；当前工作区没有可用智能体时直接说明前置条件，不展示不可用的输入框。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `PIPELINE_CONSOLE_REPO_PATH` / `MULTICA_PIPELINE_CONSOLE_REPO` | 控制台读取的本地仓库路径；默认从当前工作目录向上查找 `.git` |
| `PIPELINE_CONSOLE_PRODUCT_REPO_PATH` | 读取产物正文的产物仓库路径（需包含实现证据提交）；未配置时回退到 `PIPELINE_CONSOLE_REPO_PATH` |
| `PIPELINE_CONSOLE_STATE_BRANCH` | 状态分支，默认 `pipeline/state` |
| `PIPELINE_CONSOLE_SKIP_AUTH=1` | 本地调试跳过会话校验（同时放开写权限） |
| `PIPELINE_CONSOLE_READONLY=1` | 配合 `SKIP_AUTH=1`，强制配置页与服务端写接口只读 |

## 远程部署与状态分支刷新

远程 `docker-compose.selfhost.yml` 把部署目录内的 `./.pipeline-state` 挂到 frontend 容器的 `/pipeline-state`，并通过 `PIPELINE_CONSOLE_REPO_PATH=/pipeline-state`、`PIPELINE_CONSOLE_STATE_BRANCH=pipeline/state` 指向该仓库；`Dockerfile.web` 的 runner 镜像已安装 `git` 以支持 `git show` / `git commit-tree` / `git update-ref`。

### 统一状态仓库与自动同步

控制台读取的 `.pipeline-state` 是唯一权威状态仓库（驱动 clone 与本地写入都向它合并推送）：

```bash
# 仅首次：远程准备裸仓库（由容器内 nextjs 用户写入）
ssh dev-server 'git init --bare /data/ps_harness/ps-harness-platform/.pipeline-state'

# 本地 clone / worktree：配置 console remote 并安装自动发布 hook
bash packages/custom-omac/server/pipeline/deploy/install-local-state-sync.sh \
  --remote dev-server:/data/ps_harness/ps-harness-platform/.pipeline-state

# 手动发布一次（hook 未安装或需补推时）
pnpm exec tsx packages/custom-omac/server/pipeline/cli.ts state-sync

# 发布后如远端由 root 写入，修正挂载目录属主为容器运行用户（uid/gid 1001）
ssh dev-server 'chown -R 1001:1001 /data/ps_harness/ps-harness-platform/.pipeline-state'
```

- 本地状态写入（CLI/engine 的 `GitStateBranch`，以及 Agent 通过 git plumbing 追加的证据提交）会自动与远端三方合并并非强推推送，不触碰当前工作树分支；同一路径双方改写时报告冲突路径并保持两侧不变，需人工处理后重跑 `state-sync`。
- 历史遗留分叉（本地旧证据序号与远端 1..N 证据链冲突）第一次合并时需人工以远端为准解决一次冲突再推送。
- 控制台总览健康面板显示「状态分支提交」时间（状态分支 HEAD 的提交时间）与「最近对账」时间；运行详情与总览会对活跃工位超过 10 分钟仍缺少 implementation/review 证据的运行显示「证据待同步」提示，提示检查本地 `pipeline/state` 是否已发布到状态仓库。

`rsync --delete` 同步部署目录时必须排除 `.pipeline-state`（否则会清空状态仓库）；`/.pipeline-state/` 已加入 `.dockerignore`，不会进入前端构建上下文。

### 历史写入方式（兼容）

写法与示例（在本地仓库执行）：

```bash
pnpm exec tsx packages/custom-omac/server/pipeline/cli.ts init --issue <root-issue>
pnpm exec tsx packages/custom-omac/server/pipeline/cli.ts start \
  --run <new-run-id> --issue <new-root-issue> --title "新需求标题"
pnpm exec tsx packages/custom-omac/server/pipeline/cli.ts sync --run <new-run-id>
pnpm exec tsx packages/custom-omac/server/pipeline/cli.ts next --run <new-run-id>
```

若本地仓库已有旧单运行结构，先执行任意状态命令（例如 `next`）即可触发迁移；随后用 `git show pipeline/state:runs/index.json` 确认运行目录，用 `git show pipeline/state:runs/run-m1-196/state.json` 与 `evidence/run-m1-196/...` 核对原运行与证据未变。

写回边界：

- 工作流定义写回 `pipeline/state` 分支的 `pipeline/workflow.yaml`（`git commit-tree` + `update-ref`），待我确认写回 `decisions/<id>.json` 与 Issue 评论/状态；两者都要求 `/pipeline-state` 对容器内 uid 1001 可写，且写入成功后新的 commit 立即生效（不依赖工作树检出）。
- 接管后的后续操作走 `POST /pipeline-console/followup`：服务端在状态分支写入 `decisions/<id>.json`（`kind: "followup"`，`choice` 为 `cancel_task / resume / redispatch / terminate`）与 Issue 评论；`cancel_task` 调用 `POST /api/tasks/{id}/cancel`，`resume / redispatch` 同时更新状态分支里的节点与 Issue 状态并通过 `PUT /api/issues/{id}` 恢复 Issue 状态，`terminate` 取消未完成节点与活动 Issue。请求需携带 `expected` 前置状态，不一致返回 409 且不写入；`trigger_loop` 尚未接入控制循环触发能力，返回 `loop_triggered: false`。
- 升级决策选择「终止运行」时，除写入决策记录与评论外，还会在同一状态分支提交中把该运行未完成节点与活动 Issue 标记为 `cancelled`、清除升级项并将 `runs/index.json` 对应运行标记为 `cancelled`，同时通过 Multica API 取消活动 Issue；快照也会把已记录的 `terminate` 决策视为已终止，历史决策无需重提即可生效。
- 设置页读写 `/pipeline-state/.pipeline/config.yaml`（宿主机 `./.pipeline-state/.pipeline/config.yaml`），与状态分支 refs 相互独立；该文件位于挂载目录内，容器重建后仍保留。
- 控制循环在本地仓库继续 `advance` / `merge` 更新 `pipeline/state`（写入对应 `runs/<run-id>/state.json`、`runs/index.json` 与 `evidence/<run-id>/...`）后，若已配置 `console` remote 会自动发布；未配置时执行 `state-sync` 或 `git push dev-server:/data/ps_harness/ps-harness-platform/.pipeline-state pipeline/state:refs/heads/pipeline/state` 快进推送，不要强推覆盖人工决策记录。远程状态分支没有 `runs/` 时仍可按旧 `pipeline/state.json` 读取，但执行 CLI 迁移后应以 `runs/index.json` 为准。

## 验证命令

```bash
pnpm --filter @multica/custom-requirements exec vitest run pipeline-console server/pipeline-console
pnpm --filter @multica/custom-requirements typecheck
pnpm --filter @multica/custom-requirements lint
pnpm --filter @multica/web typecheck
pnpm --filter @multica/web lint
```
