# 人机协同研发流水线 v1.1 试运行说明（Sprint 1）

| 项目 | 内容 |
|---|---|
| 文档版本 | v1.1 |
| 状态 | 试运行 |
| 范围 | `milestone:sprint-1` 批次 |
| 日期 | 2026-12-19 |

本文档沉淀提案 v1.1 八阶段流水线的阶段准出契约、流转标签旁路规则与分支/合并规则，作为各工位与人工审核的统一参考。

## 1. 八阶段与准出契约

流水线按以下八个阶段列依次流转：

| 阶段列 | 责任工位 | 准出契约 |
|---|---|---|
| `Backlog` | 需求方 / 排期 | 需求已入池登记，等待排期与拆分；尚未进入设计与开发。 |
| `Design / Spec` | TechLead（必要时含 UED） | 在 Issue 评论区输出 Tech Spec，包含接口契约、数据模型/表结构、目标文件清单、测试计划、风险与回滚；挂 `needs-ui` 时补齐 UED 交互规范，挂 `needs-db-migration` 时补齐 SQL 变更/回滚脚本与备份检查。产出齐备后流转下一个门禁。 |
| `Ready` | TechLead | 核验前置依赖（`blocked_by` 与子任务）全部解决，验收标准、Tech Spec 及（如挂 `needs-ui`）UED 交互规范齐备；满足后推入 `In Progress` 并指派 Engineer。未满足则评论说明阻塞项并保持本列。 |
| `In Progress` | Engineer | 在隔离 worktree 中按 TDD 开发；本地单测与类型检查全绿；仅推送特性分支、不创建 PR/MR；在评论区提交分支名、HEAD SHA、实际执行的测试命令与结果，并将 Issue 推入 `Code Review`。 |
| `Code Review` | CodeReviewer | 审查特性分支 Diff 的代码规范、边界、安全与迁移风险，并复跑或核验关键测试证据；通过后流转 `Biz Audit`，不通过则逐条列出文件、行号、原因与期望并打回 `In Progress` 自愈修复。 |
| `Biz Audit` | XHB（人工） | 审阅 QA 业务验收包（预览环境、截图、接口响应、自动化测试）与需求一致性；通过后添加 `biz-approved` 标签并流转 `Ready to Release`，驳回则写明原因退回。 |
| `Ready to Release` | Integrator | 仅当 Issue 已挂 `biz-approved` 时继续：自动创建指向集成分支 `xuhaibo/fea_flow` 的 PR 并合并，成功后删除远端特性分支与本地 worktree，在评论区记录 PR 链接后流转 `Released`。 |
| `Released` | Integrator | 同一 `milestone:sprint-1` 批次内全部任务合入 `xuhaibo/fea_flow` 后，发起 `xuhaibo/fea_flow → main` 汇总 PR 并合并，完成上线验证与发布说明，关闭该 Milestone 下全部关联 Issue。 |

## 2. 流转标签与里程碑旁路规则

| 标签 | 触发时机 / 场景 | 执行者 | 效果与旁路规则 |
|---|---|---|---|
| `needs-ui` | Issue 涉及界面或交互变更 | TechLead、UED | 在 `Design / Spec` 阶段唤醒 UED 输出原型/交互规范并回填 Tech Spec；未挂该标签则跳过 UED，无需交互规范。 |
| `needs-db-migration` | Issue 涉及数据库结构或数据变更 | TechLead、Integrator | TechLead 必须输出 SQL 变更脚本、回滚 SQL、备份检查与锁表风险评估；合入 `xuhaibo/fea_flow` 前触发数据库备份检查，缺失则不得合入。 |
| `biz-approved` | `Biz Audit` 人工业务审核通过 | XHB | 业务通过的唯一凭证；挂载后自动唤醒 Integrator 创建 PR 并合入 `xuhaibo/fea_flow`。缺失时 `Ready to Release` 工位应评论说明并停止。 |
| `need-human-help` | 自愈打回达到 3 次或流程阻塞无法自动推进 | TechLead / 流水线 | 自愈熔断：暂停自动流转与自动修复，通知人类研发介入并给出方向后再继续。 |
| `milestone:sprint-1` | 本批次任务标识（作用于 Issue 的里程碑旁路规则） | 需求方 / 排期 | 标记任务归属 Sprint 1 批次，批内任务统一按批次上线；仅带该标签且 Milestone 一致的任务进入 `xuhaibo/fea_flow` 批次集成与汇总发布，不单独合入 `main`。 |

## 3. 分支与合并规则

### 3.1 分支命名

- **集成分支**：`xuhaibo/fea_flow`（基于 `main`），作为 `milestone:sprint-1` 批次所有特性分支的合并目标。
- **特性分支**：以仓库权威规范 [分支命名规范](branch-naming.md) 为准，实际格式为 `<git user.name>/fea_<编号>`，例如本批次任务 MULT-147 对应 `xuhaibo/fea_147`。命名必须全小写、不含连字符、总长度不超过 15、满足 `fea_` 前缀且用户段等于 `git config user.name`；远端 `pre-receive` hook 会拒绝不符合规范的名称。
- **关于 `feat/issue-<id>`**：需求提案中出现的 `feat/issue-<id>` 写法与仓库远端 hook 及流水线命名规则冲突，会被 `pre-receive` hook 拒绝，**不作为可推送分支名**。实际请使用 `xuhaibo/fea_<number>`（`<number>` 为 Issue 编号的数字部分），并在推送前运行预检：

  ```bash
  node scripts/check-branch-name.mjs xuhaibo/fea_<number>
  ```

### 3.2 合并规则

1. 特性分支必须从最新 `origin/xuhaibo/fea_flow` 拉出，开发与自愈修复均在同一个 `xuhaibo/fea_<number>` 分支上提交并推送。
2. Engineer 阶段仅 `git push` 特性分支，**禁止创建 PR / MR**，禁止直接 push 到 `main` 或 `xuhaibo/fea_flow`。
3. Code Review 与自愈修复循环通过后，由 Integrator 在 `biz-approved` 标签存在时创建指向 `xuhaibo/fea_flow` 的 PR 并合并，合并后删除远端 `xuhaibo/fea_<number>` 分支并清理本地 worktree。
4. 批次内全部 `milestone:sprint-1` 任务合入 `xuhaibo/fea_flow` 后，由 Integrator 发起 `xuhaibo/fea_flow → main` 汇总 PR 并合并，完成整批发布。
