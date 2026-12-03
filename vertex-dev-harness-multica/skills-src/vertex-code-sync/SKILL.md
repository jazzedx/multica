---
name: vertex-code-sync
description: 在成员的 Multica 私聊中预览已合入的 Gitea PR，经本人确认后同步到公司 GitLab 个人分支，回读 SHA 并交接 RBT 和 DevOps。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.1.0"
---

# 将 Gitea 合入内容同步到 GitLab 个人分支

**前提条件：须经用户明确同意后才触发本流程。** Gitea 合入完成后，不自动发起 GitLab 同步。只有在用户明确提出需要同步到内网时，才执行以下步骤。

**内网中转说明。** 公司 GitLab（`https://gl.poissonsoft.com`）和 DevOps 系统（`https://devops.poissonsoft.com`）均位于内网，无法从外部直接访问。智能体绑定的运行时机器已同时接入内网和开发机 `d4-cad-ai-agent-07`，承担两个网络的中转：指令在该运行时上执行时，既可通过 SSH 操作开发机上的聚合仓，也可直接访问内网的 GitLab、RBT（`https://rb.poissonsoft.com`）和 DevOps。所有内网操作——push 个人分支到 GitLab、发布 RBT 评审、调用 DevOps 触发构建与合入——都在该运行时上执行，不能在其他无内网连通的环境里直接完成。智能体负责在运行时上执行这些操作并回读任务 ID、MR 编号和最终 SHA，只记录已取得的证据。

请工单发起人在 Multica 网页中直接私聊代码同步智能体。成员在「个人设置 → 泊松域账号」维护自己的绑定。只使用该次私聊的 `poisson-services` 工具。私聊工具缺失、绑定失效或认证失败时，报告阻塞。不要从聊天、工单、环境变量、文件、SSH、Git 凭据助手、终端或其他智能体取得登录信息。

1. 读取 `vertex-code-submit` 的交接，取得聚合仓 `Vertex-Harness/ps-vertex-solution` 的 Gitea PR 编号、目标 `main` 的合入前 SHA 和合入 SHA、实际变更文件、ONES 工单、测试依据和审批人。按项目配置逐组件核对 `yf25006` 项目、Review Board 仓库和 DevOps 应用。查明已存在的同步、评审、构建，若有等效改动或归属不清，先核实。跨组件改名和依赖次序由请求人复核。
2. 对一个组件调用 `gitlab_sync_preview(component, pr, before, merge, ticket, reviewers, test_evidence)`。参数均为字符串，PR 为十进制编号，SHA 为完整小写 SHA，工单格式为 `VERT-数字`，审批人用逗号分隔。测试依据给出本次版本和实际结果。只支持合入 `main` 的双亲 merge commit。其他合入策略、范围冲突和不支持的变更交给本人复核。
3. 展示返回的 PR/SHA、涉及的全部组件、本轮 GitLab 项目、主干名称与 SHA、目标个人分支和预期提交 SHA。逐项说明去掉第一段目录后的文件增删改、提交说明、审批人及测试证据，提供可供本人对照的 Gitea PR 和 GitLab 项目位置。一次只确认一个项目。`blocked` 表示本次操作受阻。
4. 请本人核对并单独从同一网页私聊发送 `CONFIRM GITLAB SYNC <digest>`，其中 `<digest>` 替换为预览返回的 64 位摘要值。收到该条新消息后，使用原参数及 `digest` 调用 `gitlab_sync_publish`。只在结果为 `verified` 后报告回读的远程 SHA。分支变化或响应中断时重新预览，核实已有 SHA，再取得新确认。不要执行 Git 命令或运行项目内脚本替代同步工具。

## 评审与构建交接

个人分支核验后，加载并执行 `poissonsoft-devops`（使用本轮注入的 `VERTEX_DOMAIN_USER` / `VERTEX_DOMAIN_PASSWORD`，禁止向用户索要密码）：

1. 按项目配置发起或更新 RBT 评审，回读评审编号与差异版本。`ps-vertex-agent-tool` 的评审仓库为 `ps-vertex-caa`，`ps-vertex-cad-kernel` 需要核实实际映射。
2. 向本人确认后，用该技能脚本触发 DevOps 构建或「构建并合入」。Webs 需按改动选择实际应用。
3. 回读任务 ID、GitLab MR、最终 SHA 和评审状态。只记录已经取得的证据；缺权限、缺内网或脚本失败时标为阻塞。
