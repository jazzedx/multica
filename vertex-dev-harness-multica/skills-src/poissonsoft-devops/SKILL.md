---
name: poissonsoft-devops
description: >-
  在 Multica 私聊中校验域账号登录，并查询或操作公司 GitLab、Review Board 与 DevOps
  （项目/分支/提交/MR、应用、流水线、构建/合入、评审）。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.4.0"
---

# 泊松 DevOps / GitLab / Review Board

在请求人当前的 Multica 私聊中，直接调用本轮 `poisson-services` 提供的个人工具。服务端按本轮发起人选择账号，工具参数只传业务字段。工单或群聊中的个人操作请发起人转到私聊。

## 连通

调用 `devops_check_logins`（`{}`）。`ok` 为真才算 GitLab、Review Board、DevOps 三套身份均已打通。也可用 `gitlab_whoami` 单独确认 GitLab。

## GitLab（对标 git 查询 / 推送 / 合并）

无本地 checkout：读操作用 REST；写操作经 Commits / Branches / Merge Requests API（推送与合并等价物）。`project` 为 `path_with_namespace`（如 `yf25006/ps-vertex-actor`）。

| 工具 | 用途 |
|------|------|
| `gitlab_whoami` | 当前 GitLab 登录名 |
| `gitlab_list_projects` | 列出可见项目；可用 `query` |
| `gitlab_get_project` | 读单个项目 |
| `gitlab_list_branches` / `gitlab_get_branch` | 分支列表 / 尖端提交 |
| `gitlab_create_branch` | 预览或从 `ref` 建分支；`confirm=true` 提交 |
| `gitlab_list_commits` / `gitlab_get_commit` | 提交列表 / 单次提交 |
| `gitlab_compare` | 对比 `target...source`（拉取/diff 等价） |
| `gitlab_repository_tree` | 列目录（拉取树等价） |
| `gitlab_get_file` | 读文本文件（拉取文件等价） |
| `gitlab_list_merge_requests` / `gitlab_get_merge_request` | MR 列表 / 详情 |
| `gitlab_create_merge_request` | 预览或创建 MR |
| `gitlab_merge_merge_request` | 预览或接受/合并 MR |
| `gitlab_create_commit` | 预览或推送提交；`actions` 为 JSON 数组字符串 |

写操作默认先 `confirm=false` 预览，取得本人确认后再 `confirm=true`。个人分支从 Gitea 同步仍用 `gitlab_sync_preview` / `gitlab_sync_publish`（仅代码同步智能体挂载）。

## DevOps（对标 team-code-submit）

| 工具 | 用途 |
|------|------|
| `devops_list_apps` | 列出可见应用；可用 `query` 过滤 |
| `devops_get_options` | 读构建环境、步骤、部署环境、分支；传 `app` 或 `repo` |
| `devops_list_logs` | 查构建/合并/部署日志；`kind`=`build`\|`merge`\|`deploy` |
| `devops_get_build` | 单次构建状态；可选 `tail` 控制台尾行 |
| `devops_build` | 预览或触发构建；必须 `branch`+`confirm`；`confirm=false` 只预览 |
| `devops_merge` | 预览或触发构建并合入；可带 `review_id`/`commit` 门禁 |
| `devops_stop_build` | 预览或停止构建 |
| `devops_get_ai_review` | 读平台 AI 评审结论 |

## Review Board

| 工具 | 用途 |
|------|------|
| `reviewboard_search_reviews` | 列出本人最近评审 |
| `reviewboard_get_review` | 读评审状态、最新差异、Ship It |
| `reviewboard_create_review` | 从 `repository`+`commit_id` 创建并发布评审 |
| `reviewboard_update_review` | 更新差异/摘要/审批人；可 `publish` |

不要用 shell、环境变量或本地脚本绕过。仅向请求人回复实际返回结果。

工具缺失时报告本轮缺少的工具名。账号未绑定或认证失效时，请本人打开「个人设置 → 泊松域账号」更新后开新会话。服务拒绝时报告脱敏错误并停止。不要从聊天索取凭据、执行命令、直连服务或借用本机连接。
