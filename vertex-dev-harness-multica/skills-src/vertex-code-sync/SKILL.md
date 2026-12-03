---
name: vertex-code-sync
description: 在成员的 Multica 私聊中预览已合入的 Gitea PR，经本人确认后同步到公司 GitLab 个人分支，回读 SHA 并交接 RBT 和 DevOps。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.2.0"
---

# 将 Gitea 合入内容同步到 GitLab 个人分支

**前提条件：须经用户明确同意后才触发本流程。** Gitea 合入完成后，不自动发起 GitLab 同步。只有在用户明确提出需要同步到内网时，才执行以下步骤。

**内网中转说明。** 公司 GitLab、RBT、DevOps 均位于内网。智能体绑定的运行时已接入内网；所有 push、评审、构建与合入都通过本轮 `poisson-services` 完成。

请工单发起人在 Multica 网页中直接私聊代码同步智能体。成员在「个人设置 → 泊松域账号」维护自己的绑定。只使用该次私聊的 `poisson-services` 工具。私聊工具缺失、绑定失效或认证失败时，报告阻塞。不要从聊天、工单、环境变量、文件、SSH、Git 凭据助手、终端或其他智能体取得登录信息。

1. 读取 `vertex-code-submit` 的交接，取得聚合仓 `Vertex-Harness/ps-vertex-solution` 的 Gitea PR 编号、目标 `main` 的合入前 SHA 和合入 SHA、实际变更文件、ONES 工单、测试依据和审批人。按项目配置逐组件核对 `yf25006` 项目、Review Board 仓库和 DevOps 应用。
2. 对一个组件调用 `gitlab_sync_preview(component, pr, before, merge, ticket, reviewers, test_evidence)`。
3. 展示返回内容并请本人发送 `CONFIRM GITLAB SYNC <digest>`。收到后调用 `gitlab_sync_publish`。只在 `verified` 后报告远程 SHA。

## 评审与构建交接

个人分支核验后，加载并执行 `poissonsoft-devops`（只调用本轮 `poisson-services`）：

1. `devops_check_logins` 确认三套身份。
2. 用 `reviewboard_create_review` / `reviewboard_update_review`（先 `confirm=false` 预览，本人确认后再 `confirm=true`）发起或更新评审；`ps-vertex-agent-tool` 仓库名为 `ps-vertex-caa`。用 `reviewboard_get_review` 回读编号与最新差异。
3. 向本人确认后，`devops_build` 或 `devops_merge`（同样先预览再 `confirm=true`）。Webs 按改动选择应用；可用 `devops_list_apps` / `devops_get_options` 核对。
4. 用 `devops_get_build` / `devops_list_logs` / `reviewboard_get_review` 回读任务、MR、SHA 与评审状态。只记录已取得的证据。
