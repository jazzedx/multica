---
name: vertex-code-sync
description: 在成员的 Multica 私聊中预览已合入的 Gitea PR，经本人确认后同步到公司 GitLab 个人分支，回读 SHA 并交接 RBT 和 DevOps。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.1.0"
---

# 将 Gitea 合入内容同步到 GitLab 个人分支

请工单发起人在 Multica 网页中直接私聊代码同步智能体。成员在「个人设置 → 泊松域账号」维护自己的绑定。只使用该次私聊的 `poisson-services` 工具。私聊工具缺失、绑定失效或认证失败时，报告阻塞。不要从聊天、工单、环境变量、文件、SSH、Git 凭据助手、终端或其他智能体取得登录信息。

1. 读取 `vertex-code-submit` 的交接，取得聚合仓 `Vertex-Harness/ps-vertex-solution` 的 Gitea PR 编号、目标 `main` 的合入前 SHA 和合入 SHA、实际变更文件、ONES 工单、测试依据和审批人。按项目配置逐组件核对 `yf25006` 项目、Review Board 仓库和 DevOps 应用。查明已存在的同步、评审、构建，若有等效改动或归属不清，先核实。跨组件改名和依赖次序由请求人复核。
2. 对一个组件调用 `gitlab_sync_preview(component, pr, before, merge, ticket, reviewers, test_evidence)`。参数均为字符串，PR 为十进制编号，SHA 为完整小写 SHA，工单格式为 `VERT-数字`，审批人用逗号分隔。测试依据给出本次版本和实际结果。只支持合入 `main` 的双亲 merge commit。其他合入策略、范围冲突和不支持的变更交给本人复核。
3. 展示返回的 PR/SHA、涉及的全部组件、本轮 GitLab 项目、主干名称与 SHA、目标个人分支和预期提交 SHA。逐项说明去掉第一段目录后的文件增删改、提交说明、审批人及测试证据，提供可供本人对照的 Gitea PR 和 GitLab 项目位置。一次只确认一个项目。`blocked` 表示本次操作受阻。
4. 请本人核对并单独从同一网页私聊发送 `CONFIRM GITLAB SYNC <digest>`，其中 `<digest>` 替换为预览返回的 64 位摘要值。收到该条新消息后，使用原参数及 `digest` 调用 `gitlab_sync_publish`。只在结果为 `verified` 后报告回读的远程 SHA。分支变化或响应中断时重新预览，核实已有 SHA，再取得新确认。不要执行 Git 命令或运行项目内脚本替代同步工具。

## 评审与构建交接

- 个人分支核验后，把工单、项目、分支、基线、完整提交 SHA、评审仓库、审批人和测试证据交给本人。RBT 发布或更新由本人在已授权的私有评审流程内执行，并回读评审编号和差异版本。`ps-vertex-agent-tool` 的评审仓库为 `ps-vertex-caa`，`ps-vertex-cad-kernel` 需要核实实际映射。
- 另行展示评审、构建、单测和目标分支，请本人独立确认 DevOps 构建并合入。Webs 需按改动选择实际应用。回读任务 ID、GitLab MR、最终 SHA 和评审状态。只记录已经取得的证据，缺少 RBT、构建或合入结果时将该步骤标为待办。
