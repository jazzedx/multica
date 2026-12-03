---
name: vertex-code-submit
description: 将 Vertex Multica 工作项已验收的代码从开发机提交到绑定的 Gitea 仓库，并走拉取请求合并流程。用于代码合并智能体。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.0.0"
---

# Multica 开发代码提交到 Gitea

输入是 Multica 主工单、ONES 工单号、验收结果及确认人、开发交接记录（主机、仓库绝对路径、分支、基线、批准的文件、检查和最终提交或待提交差异）。代码仓库为工作区绑定的 `Vertex-Harness/ps-vertex-solution`，认准 [Gitea 仓库](http://115.120.248.11:3300/Vertex-Harness/ps-vertex-solution)。环境位置按 `vertex-env-mangement` 核对。

## 提交与合并

1. 核对目标仓库的绑定 ID、Gitea 默认分支、开发机上 `git rev-parse --show-toplevel` 与 Gitea 远端的实际 URL。采用 `git remote get-url --push <远端>` 核对写入地址，保留仓库已有的 GitLab 远端。开发路径在 `d4-cad-ai-agent-07:/data/vertex/` 下，代码范围来自交接，遇到其他工作项的未提交文件保留原状。
2. 只读复核验收结论、`git status --short`、分支与差异。把本轮路径逐个列出，检查环境文件、密钥、生成文件与外部凭据，按主题形成提交计划。已有提交时复用其 SHA，只有新差异时才需要提交。分支使用调用者本人分支，名称遵循仓库规则，提交说明用 `VERT-数字 【类型】描述`。
3. 由队长请用户一次确认本轮文件、提交说明、个人分支、Gitea 目标分支及是否合入。确认只对当时复核的内容有效。提交前读取 Gitea 最新基线，发现已过期、漂移或冲突时交开发修复并回归。使用 `git add -- <逐个批准的路径>` 暂存，复核暂存差异和测试结果后提交；使用显式个人分支 refspec 推送。为同一工单串行处理 Git 写入，禁止强制推送和直推默认分支。
4. 使用调用者本人的 Gitea 账号、SSH 或项目授权连接。确认 Gitea 个人分支的远程 SHA 等于批准提交。先按源分支及目标分支查找已有拉取请求，匹配即复用。创建或更新后核对 PR 的源、目标、SHA、评审和检查状态。存在冲突、缺权限、必需评审或检查未通过时回传阻塞。合入动作须有用户授权，按仓库保护规则使用 Gitea 支持的合并方式。
5. 从 Gitea 回读 PR 为 merged，并记录目标分支合入的精确 SHA。如果是 squash 或 rebase 合并，读取 PR 结果和实际合入范围，区分源提交与合入提交。重试前按工单、分支和 SHA 查询既有 PR 与合入状态，避免重复写入。

## 交接给代码同步智能体

返回 Multica 与 ONES 工单、开发仓库路径和远端、Gitea PR 链接、源分支及完整 SHA、目标分支、合入前基线、经核对的合入提交范围和合入后 SHA、文件范围、检查与确认依据。多提交记录顺序、合并策略及可复核差异。未合入时记录当前状态，留在本阶段。
