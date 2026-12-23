# [MULT-222] oh-my-multica 交付机制对标与采纳建议 — 方案设计

- Issue：MULT-222（`01a297c1-1515-778d-b8c7-f4d30cfa965e`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-21
- 样本：oh-my-multica（github.com/xiaohei-info/oh-my-multica，MIT，v3.0.9）
- 依赖素材：[MAT-001 原始素材](mention://doc/1488c9fc-22cf-4909-9bee-f1c02d0f1084)、[原始调研记录](mention://doc/8553c510-187b-46a5-93dd-38e3aa321055)

## 一、范围边界

- 目标：以 oh-my-multica 为样本完成一次真实调研，沉淀核心机制事实，对本平台四工作台与 FlowPilot 流水线逐项对标，输出按优先级排序的采纳建议，作为后续需求拆分输入。
- 范围内（In scope）：公开资料调研（README v3.0.9、docs/design、releases、Discussion #5545）；机制对标矩阵；调研记录与知识条目沉淀；采纳建议与最小改造范围；本工位仅新增本文档，implementation 证据只追加到 `pipeline/state` 分支证据链。
- 范围外（Out of scope）：不直接改动运行时实现、配置或 `.env`，不引入外部依赖；采纳建议的落地另行拆单；不覆盖/删除既有 run 与证据；不自行推进 issue 状态或改派；到达人工门禁后等待 XHB 签认。
- 验收口径：核心机制均有原始出处；对标矩阵覆盖控制流归属、证据与门禁、评审独立性、恢复与停止条件、成本与并发；采纳建议逐条标注优先级与影响面；明确未核实项与局限。

## 二、技术方案

### 2.1 核心机制事实（来自 README 原文，高可信）

| 机制 | 事实 | 出处 |
| --- | --- | --- |
| 交付循环 | `reconcile → collect_results → 证据与交付门禁 → ready nodes → dispatch → converged / exit 20` | MAT-001 §三；原始摘录 §3 |
| 控制面分工 | 外层控制面是确定性 workflow，自主 Agent 只在 DAG 节点内部工作；"Dynamic planning, deterministic execution" | MAT-001 §三；原始摘录 §3 |
| Harness 二维 | Guides（行动前前馈约束）+ Sensors（行动后反馈）；Computational（确定性软件）+ Inferential（模型语义分析） | MAT-001 §四 |
| 三端口 | `WorkItemStore` / `AgentRuntime` / `CodeHost`；仅适配器访问 Multica 与 GitHub；CI 校验分层；换平台只新增适配器 | MAT-001 §五；原始摘录 §4 |
| 可恢复状态 | 每节点一个纯文本状态文件经 git 同步；阶段决策是"事实→计划"的纯函数，可表驱动测试；重跑从 reconcile 开始 | MAT-001 §五、§六 |
| 节点契约 | 每节点声明依赖、owner、reviewer、验收、验证命令与集成门禁；Wave 0/1/2 按真实架构边界规划 | MAT-001 §五、§七 |
| 证据与独立评审 | 验证/评审/验收有 schema 与提交门禁；Worker 不能自证、Reviewer 独立复现、Acceptor 最终用户旅程验收；失败进入有界重做 | MAT-001 §四、§六、§七 |
| 退出码 | 0 完成；10 仍在推进（同命令续跑）；20 需决策/人工判断，附结构化报告与可复制命令 | MAT-001 §八；原始摘录 §6 |
| 模型分层 | 旗舰模型做设计规划、次旗舰做评审验收、高性价比模型做开发测试；`src/omac/agents/` 内置角色模板 | MAT-001 §九 |
| 内网 Git 支持 | `.omac/config.yaml` 配 `code_host.type: git`、`base_branch`、`ci.check_command`；隔离 worktree 检查合并 | MAT-001 §八；原始摘录 §9 |
| 不适用 | 不适合一次性代码片段生成，不替代业务决策；要求已初始化 Git 且可推送 remote；仅覆盖 inner loop | MAT-001 §十二；原始摘录 §9 |

### 2.2 对标矩阵

| 维度 | oh-my-multica | 本平台现状（FlowPilot / 四工作台） | 差异与可复用点 | 适用性 |
| --- | --- | --- | --- | --- |
| 控制流归属 | 确定性 Loop 拥有完整执行循环；Agent 仅在 DAG 节点内自主；规划动态、执行确定 | 六阶段线性流水线由 `flowpilot-driver.timer` 驱动 `sync → gate → advance`，工位 Agent 按阶段执行 | 共同点：控制流与 Agent 执行分离。差异：本平台固定六阶段，非动态 DAG，无节点级依赖计算 | 部分适用：现阶段保留线性；长周期、多独立节点场景再评估 DAG |
| 证据与门禁 | 验证/评审/验收有 schema + 提交门禁，机器可校验、可追溯 | `pipeline/state` 追加式 JSON 证据链（`prev_hash`/`hash`，canonical JSON 递归排序）；gate 校验 schema、哈希链、必需证据、changed_files 白名单 | 本平台已有证据链雏形；可复用其 schema 化与门禁思想，把"检查存在"提升为契约化复算 | 高适用（已有基础，宜固化） |
| 评审独立性 | Worker 不能批准自己；Reviewer 独立复现；Acceptor 最终流程验收；reviewer ≠ author | 驱动派发独立评审 Agent（reviewer ≠ author）针对 station_7 / stage_4；`flow_review` 由 XHB 人工签认 | 机制方向一致。差异：本平台 flow_design 阶段暂无独立评审；人工门禁不可替代自动复现 | 高适用：建议把设计阶段也纳入独立评审 |
| 恢复与停止条件 | 幂等 tick + reconcile；状态存 manifest/平台/Git；exit 0/10/20；越界返回 exit 20 + 结构化报告 | 驱动幂等 tick、互斥锁、指数退避、状态同步；`flow_review` 人工门禁停下；无显式 exit 10/20 语义映射 | 可复用幂等 reconcile 与可恢复持久化；需将"需人工决策"显式状态化并产出结构化报告，避免自动化越权 | 中高适用 |
| 成本与并发 | 按真实依赖与 `max_parallel` 计算就绪节点；模型按决策影响分层（旗舰规划 / 次旗舰评审 / 性价比开发测试） | 单 run 一次一工位；并发粒度为 Issue 级 + 多 worktree；未显式模型分层 | 模型分层与角色模板可直接借鉴；DAG 级并行依赖当前六阶段线性结构，暂不适用 | 分层适用：模型分层可采纳，DAG 并发暂缓 |

### 2.3 采纳建议（按优先级排序，逐条标注影响面与最小改造）

**P0-1 结构化证据 schema 与提交门禁固化**
- 内容：将 evidence JSON 校验从"存在性检查"固化为契约化复算——`stdout_hash = sha256(tail)` 逐条重算、`hash = sha256(canonical_json(record 无 hash))`、`prev_hash` 连续性、changed_files 白名单。
- 影响面：`packages/custom-omac/server/pipeline/{schemas.ts,evidence-chain.ts,gate.ts}`；不改运行时行为。
- 最小改造：复用现有 schema 与 gate 规则，补充一条针对 `commands[].stdout_hash` 的复算检查与回归用例；现有哈希链与白名单校验保持不动。
- 依据：原始调研记录 §结论摘要 2；本平台 pipeline/state 已有 prev_hash/hash 雏形。

**P0-2 reconcile 状态对齐**
- 内容：每轮驱动在 gate 前将流水线状态与平台 issue / PR / 证据对齐，发现状态漂移则记录并暂停判门，避免脏状态下误判。
- 影响面：`packages/custom-omac/server/pipeline/{driver.ts,state-sync.ts}`。
- 最小改造：在现有 `syncState` 之后增加一次"issue 状态 vs run 状态"一致性校验，漂移时写日志并跳过该 run 的 gate/advance。

**P1-3 独立评审与有界重做显式化**
- 内容：把 `reviewer != author`、重做上限与失败回流路径（`station_7 → flow_design`、`stage_4 → station_7`）显式记录进证据，防止作者自证与无限重做。
- 影响面：`packages/custom-omac/server/pipeline/{gate.ts,workflow.ts,driver.ts}`。
- 最小改造：在 `independent_review` gate 检查中保留 reviewer != author 硬校验，并新增重做次数计数与回流证据字段；路由已存在，不改状态机拓扑。

**P1-4 退出码 / 人工决策语义映射**
- 内容：将"需人工决策"显式映射为状态 + 结构化报告（含可复制命令），对齐 exit 20 语义，避免自动化越权。
- 影响面：`packages/custom-omac/server/pipeline/{workflow.ts,driver.ts}`；`flow_review` 人工门禁。
- 最小改造：在 escalated/blocked 分支产出结构化报告（决策点、证据引用、可复制命令）；不向 Multica CLI 引入新退出码。

**P2-5 模型分层与角色模板**
- 内容：借鉴 planner/orchestrator/worker/reviewer/acceptor 角色与"旗舰规划、次旗舰评审、性价比开发测试"分层策略。
- 影响面：四工作台 Agent 配置与工位说明文档；不改运行时代码。
- 最小改造：在研发/流水线工作台的工位说明中标注推荐模型层级；作为编排规范落地，无需新增依赖。

**P2-6 动态 DAG 与 max_parallel（暂缓）**
- 内容：仅当出现多个可独立验证的节点且需要细粒度并发时再评估；当前六阶段线性流水线不适用。
- 影响面：大（涉及引擎与状态机）；最小改造：无。
- 结论：列为架构储备，不在本需求落地，另行拆单评估。

**明确不适用**：一次性代码片段生成、替代业务决策（oh-my-multica 自述不适用）；本平台小型调研/文档任务无需引入完整交付循环。

## 三、影响面

- 代码仓库仅新增一份 Markdown 设计文档（位于 `docs/**` 白名单内），无运行代码、配置或 `.env` 变更，无需单测/类型检查。
- `pipeline/state` 分支仅新增一条 implementation 证据（1.json），不影响历史 run 与证据链；只追加、不改既有记录。
- 采纳建议 P0/P1/P2 均为后续拆单输入，本需求不实施；若落地，将分别影响 pipeline 引擎门禁、驱动状态对齐与工作台编排规范，需单独评审与回归。

## 四、实施步骤

1. 基于 `origin/main` 创建分支 `xuhaibo/fea_222`。
2. 新增本文档 `docs/MULT-222-oh-my-multica-benchmark-design.md`，`git diff --check` 校验无空白错误。
3. 提交并推送 origin，记录短 sha；保留 `git show HEAD:<file> | tail -8` 作为命令证据（`stdout_hash = sha256(tail)`）。
4. 在 `pipeline/state` 证据链追加 `evidence/run-mult-222/01a297c1-1515-778d-b8c7-f4d30cfa965e/1.json`（首条 `prev_hash` 全零，`hash` 为去 hash 后 canonical JSON 的 sha256），复核链后推送，绝不 force。
5. 在 issue 评论给出方案结论、证据路径与 hash；保持 issue 当前状态 `flow_design`，等待人工确认后再进入下一阶段。

## 五、可信度与局限

- 高可信：项目定位、Loop/Harness 概念、三端口架构、增量机制表、CLI 与退出码、生产级八项保证、局限——均为 README 原文直读（见 MAT-001 摘录）。
- 中可信：awesome-personal-agent 规模（61 业务流、约 200 节点、240+ PR）与 Demo 86 个测试来自项目 README 与 Discussion #5545 自述，未独立核对该仓库 `.omac/` 编排记录与 PR 列表。
- 未验证：未安装 `omac` 运行、未阅读 `src/omac` 源码，"实现与 README 一致"未验证；本平台差距与优先采纳方向为桌面调研初步判断，需结合本仓库源码（FlowPilot engine/driver、pipeline-console、四工作台门禁）逐项核对后才能作为实施依据。
- 局限：仅公开资料调研；Discussion #5545 采集时 0 回复；GitHub 星数与推送时间随采集时点变化。候选风险均按"待核实"记录，未写成已确认结论。

## 六、来源追溯

- 原始素材：[MAT-001 oh-my-multica 交付循环与 Harness Engineering 机制](mention://doc/1488c9fc-22cf-4909-9bee-f1c02d0f1084)
- 原始调研记录：[oh-my-multica 交付机制调研 原始调研记录](mention://doc/8553c510-187b-46a5-93dd-38e3aa321055)
- 上游仓库：https://github.com/xiaohei-info/oh-my-multica
- 社区讨论：https://github.com/multica-ai/multica/discussions/5545
- 本平台代码：`packages/custom-omac/server/pipeline/{DRIVER.md,evidence-chain.ts,schemas.ts,gate.ts,driver.ts}`
