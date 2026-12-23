# [MULT-225] 流水线控制台研发视角改造 — 方案设计

- Issue：MULT-225（`01a29831-99f1-7ca1-b18d-b48bf0db3290`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-21
- 代码基线：`origin/main` `3e7845b2e3`；任务分支：`xuhaibo/fea_225`
- 控制台代码：`packages/custom-requirements/server/pipeline-console/*`、`packages/custom-requirements/pipeline-console/*`
- 数据源：`pipeline/state` 分支（`runs/index.json`、`runs/<run-id>/state.json`、`evidence/<run-id>/<node>/<seq>.json`）、`pipeline/workflow.yaml`、`.pipeline/config.yaml`、Multica Issue 事实

## 一、范围边界

### 1.1 目标

把流水线控制台（`/multica-cus/cockpit/pipeline`）从围绕 run / 工位 / 门禁 / 证据哈希组织的「运行审计台」，补齐为研发人员（阶段执行 Agent 及人工接管者）能直接上手的工作入口。P0 交付三块能力：**我的任务聚合**、**工位工作包**、**证据可读化与可复现**；同时保证既有能力零回归。

### 1.2 范围内（In scope）

1. **我的任务 / 待办聚合**：新增按成员 / Agent 聚合的任务视图，列出当前指派或等待其处理的工位节点，展示 Issue 标识与标题、工位、当前状态、已等待时长、阻塞或失败原因、下一步动作入口，并可跳转 Issue 与对应运行详情。数据从 `pipeline/state` 与派发事实计算，不硬编码；live 不可用时给出明确错误态，不用演示 fixture 冒充。
2. **工位工作包**：每个 run 的每个工位节点提供工作包视图，至少含目标与验收标准（工位 instructions / 必需证据要求）、上游输入（上游节点交付物与证据摘要）、输出要求与必需证据类型及格式、代码仓库与任务分支、允许路径白名单（来自 `.pipeline/config.yaml`）、下一步具体动作、人工门禁时的签认人与当前签认状态。
3. **证据可读化与可复现**：实现证据展开显示变更文件列表、命令及 exit_code、输出摘要（含 stdout_hash 等校验字段），并提供可复制的本地复现命令；门禁报告可展开逐项检查结果（通过 / 未通过项及原因）与失败修复提示；独立评审展示 findings 清单（严重度、描述、位置 / 关联文件）及处理状态，字段缺失时显式标注数据缺口；同一工位的多条证据按工位 / 时间线归组，不跨工位平铺混排。
4. **不回归既有能力**：运行总览、运行详情、追溯链、证据库、待我确认、工作流定义、设置等页面与证据哈希校验保持正常；证据链只追加的审计属性不变。
5. **本工位交付物**：仅新增本设计文档，并把 implementation 证据只追加到 `pipeline/state` 分支证据链。

### 1.3 范围外（Out of scope）

- 控制台写回类能力（认领工位、人工接管、提交修复、重新提测 / 复跑门禁）作为下一期单独立项；本票只给出可复制的动作指引，不执行写回。
- 不改 FlowPilot 引擎、状态机与驱动逻辑，不新增状态仓库或数据表。
- 不重构 `/cockpit` 下的研发工作台、文档工作台与调研工作台。
- 不改动已存在 run（`run-m1-196`、`run-mult-220` 等）的既有证据。
- 不自行推进 issue 状态或改派；到达人工门禁后等待 XHB 签认。

### 1.4 验收口径

对照 Issue 验收标准 6 项：我的任务字段齐全且与 state / 派发评论一致并有空态与错误态；以 MULT-220 或等价 run 验证三工位工作包字段齐全；证据展开可见变更文件 / 命令 / exit_code / 摘要 / 复现命令、门禁逐项结果、评审 findings 或数据缺口标注；同工位证据归组且哈希链有效；既有页面无回归且实际执行 lint / typecheck / test；分支命名与 `MULT-<编号>` 提交前缀规范且不提交密钥。

## 二、技术方案

### 2.1 总体原则：只读派生，不新增状态存储

所有新能力均为 `ConsoleSnapshot`（`packages/custom-requirements/pipeline-console/model.ts`）之上的**视图模型派生**，在 `packages/custom-requirements/server/pipeline-console/normalize.ts` 中从只读数据源计算后随快照下发；前端只做渲染与交互，不引入新的持久化。live 不可用时沿用 `SnapshotEnvelope: { available: false, code, message }` 错误态，不使用 `fixture.ts` 的演示数据冒充实时数据。

### 2.2 我的任务聚合（MyTask）

在服务端 `normalizeSnapshot` 之后派生 `MyTaskItem[]`，输入与推导规则：

| 字段 | 来源 | 推导 |
| --- | --- | --- |
| Issue 标识 / 标题 / 状态 | `snapshot.runs[].root_issue` / `snapshot.nodes[].issue_status` | 直接取用；Issue 事实由 state `issues` 表与派发评论提供 |
| 工位 | `ConsoleNode.station_key` / `station_name` | 直接取用 |
| 处理人 | `ConsoleNode.assignee` + `ConsoleStation.handler_type/handler_id` | 按成员 / Agent 分组；`handler_id` 为 agent UUID 时映射到显示名 |
| 当前状态 | `ConsoleNode.status` / `status_label`、`RunSummary.status` | 复用既有状态枚举，不新增状态 |
| 已等待时长 | `ConsoleNode.dispatched_at` / `updated_at` | `now - dispatched_at`（等待确认用 `inbox.waiting_signoffs[].waiting_since`） |
| 阻塞 / 失败原因 | `ConsoleNode.gate.reason`、`attempts[].reason`、`findings[]`、`blocked_by` | 优先门禁 reason，其次最近一次 attempt reason |
| 下一步动作入口 | `ConsoleStation.next_status_key/back_status_key/manual_gate`、`inbox` | 人工门禁指向「待我确认」；执行中指向工位工作包；失败指向修复 / 回流 |
| 跳转 | `buildConsoleHash({ view: "run", run, node, tab })` | 复用现有 hash 路由，打开运行详情对应节点 |

无待办返回空数组并渲染明确空态；live 不可用直接透传 `available:false` 错误态。

### 2.3 工位工作包（WorkPackage）

在 `ConsoleNode` 上派生 `WorkPackage` 视图模型，分节渲染，字段来源明确、缺口显式标注：

| 分节 | 内容 | 来源 |
| --- | --- | --- |
| 目标与验收标准 | 工位 instructions、`evidence_required[]`、Issue 验收标准 | `pipeline/workflow.yaml` 的 `statuses.<key>`（station / evidence_required）+ `RunSummary.acceptance`；工位派发评论作为补充事实，不硬编码 |
| 上游输入 | 上游节点交付物与证据摘要 | `ConsoleNode.deps` → `evidenceForNode(snapshot, depId)` + `contractRefsForNode` |
| 输出要求与必需证据 | 必需证据类型与格式 | `ConsoleStation.evidence_required[]` + `custom-omac/server/pipeline/schemas.ts`（implementation / review / gate / merge 字段契约） |
| 代码仓库与任务分支 | repo / branch | `RunSummary.repo` / `RunSummary.branch` |
| 允许路径白名单 | 可写路径 | `.pipeline/config.yaml`（通过现有 `config-store.readPipelineConfig` 读取）；不可读时标注「未配置 / 不可用」，不伪造 |
| 下一步具体动作 | 可复制命令与入口 | 由 station / manual_gate / gate verdict 推导；写回类动作只给指引不执行 |
| 人工门禁签认 | 签认人、签认状态、条件清单 | `ConsoleStation.handler_id/manual_gate` + `inbox.waiting_signoffs[]`（actor / conditions / waiting_since）+ `decisions[]` |

工位 instructions 未按结构化字段落入 `pipeline/state`，因此工作包对 instructions 的展示以 Issue 派发评论为事实来源，并在页面中标注「来源：Issue 派发评论」；缺失时不编造内容。

### 2.4 证据可读化与可复现

在 `evidence-model.ts` 增加结构化展开函数，在 `evidence-view.tsx` 与运行详情证据 tab 增加渲染：

1. **实现证据**：新增 `implementationDetails(payload)`，从 `changed_files[]`、`commands[]`（`cmd`、`exit_code`、`stdout_hash`、`tail`）、`contract_refs[]` 生成结构化区块；每条命令的 `stdout_hash` 与 `tail` 一一对应展示；提供「复制本地复现命令」按钮，按顺序拼接 `commands[].cmd`。保留 `chain_ok` 校验徽标与「只追加 / 不可变」标识；`stdout_hash` 的复算规则为 `sha256(tail)`，与 `custom-omac/server/pipeline/evidence-chain.ts` 一致。
2. **门禁报告**：直接复用 `GateReport.checks[]`（`id`、`passed`、`detail`）逐项展开；未通过项高亮并给出修复提示（基于 `check.id` / `detail` 映射与 `back_status_key` 回流路由），不再只显示「N / N 项检查通过」胶囊。
3. **独立评审**：渲染 `payload.findings[]`（`id`、`severity`、`message`、`file`、`line`）清单与 `verdict` 处理状态；老证据若无 `findings` 字段，显式标注「当前证据结构暂无 findings 字段」，不伪造清单。
4. **同工位归组**：`EvidenceView` 与运行详情证据 tab 增加按 `node_id` / `station_key` 的分组，组内按 `seq` 时间线排列；复用 `evidenceForNode` / `evidenceChainLinks`，不再把不同工位证据平铺混排。

### 2.5 哈希链与只读约束

- 任何新视图都不得改变 `canonicalJson` / `computeRecordHash` / `verifyEvidenceChain` 的复算结果；本工位只追加证据，不改写、不删除既有记录。
- 证据链首条 `prev_hash = 0`.repeat(64)；记录 `hash = sha256(canonical_json(record 除 hash 外所有字段))`；`canonical_json` 递归按键排序。
- 改动仅限视图模型与渲染层，不触碰控制循环写路径与 gate 规则。

## 三、影响面

- **代码仓库**：`packages/custom-requirements/pipeline-console/{model.ts,copy.ts,evidence-model.ts,evidence-view.tsx,run-detail-view.tsx,console-page.tsx,sidebar.tsx}`（新增视图模型、结构化展开、归组渲染与文案）；`packages/custom-requirements/server/pipeline-console/{normalize.ts,index.ts}`（派生 MyTask / WorkPackage 并随快照下发，复用 config-store 读取白名单）。均为只读派生，不改引擎、状态机、驱动与写回路径。
- **依赖 / 配置 / 环境**：不新增依赖，不改 `.env`、lockfile，不新增数据表。
- **证据链**：`pipeline/state` 分支仅新增本工位 implementation 证据 `1.json`，不影响历史 run 与证据；只追加、不 force。
- **测试**：现有 vitest 用例（`evidence-model.test.ts`、`console-page.test.tsx` 等）需补充新视图模型与渲染用例；lint / typecheck / test 由 station_7 开发工位在真实代码改动后执行并记录，本工位为纯文档交付，不声称已运行代码测试。

## 四、实施步骤

1. 基于 `origin/main` 使用隔离 worktree 创建分支 `xuhaibo/fea_225`。
2. 新增本文档 `docs/MULT-225-pipeline-console-research-view-design.md`，`git diff --check` 校验无空白错误。
3. 以 `MULT-225 docs(pipeline): ...` 前缀提交并推送 origin，记录短 sha；保留 `git show HEAD:<file> | tail -8` 作为命令证据（`stdout_hash = sha256(tail)`）。
4. 在 `pipeline/state` 分支追加 `evidence/run-mult-225/01a29831-99f1-7ca1-b18d-b48bf0db3290/1.json`（首条 `prev_hash` 全零，`hash` 为去 hash 后 canonical JSON 的 sha256），复核链后推送，绝不 force。
5. 归档技术方案到知识库并在 Issue 评论回执；评论给出方案结论、证据路径与 hash；保持 issue 状态 `flow_design`，等待 XHB 签认后再进入下一阶段。

## 五、已知风险与数据缺口

- **工位 instructions 未结构化**：workflow.yaml 的 `statuses.<key>` 不含 instructions 正文，工作包只能从 Issue 派发评论取事实；页面须标注来源，不得编造。
- **findings 字段历史缺失**：老评审证据可能没有 `findings`，评审清单须显式标注数据缺口。
- **白名单读取不可用**：`.pipeline/config.yaml` 在只读环境可能不可读，工作包须标注「未配置 / 不可用」而非空列表冒充。
- **本工位无运行时验证**：纯文档交付，lint / typecheck / test 与业务场景验收由后续 station_7 / stage_4 完成，本设计不声称已执行。

## 六、追溯

- Issue：`[MULT-225](mention://issue/01a29831-99f1-7ca1-b18d-b48bf0db3290)`
- 证据链（引擎 / schema）：`packages/custom-omac/server/pipeline/{evidence-chain.ts,schemas.ts}`
- 控制台契约：`packages/custom-requirements/pipeline-console/model.ts`、`packages/custom-requirements/server/pipeline-console/normalize.ts`
