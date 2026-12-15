---
name: vertex-code-submit
description: 将 Vertex Multica 工作项已验收的代码提交到「设置 → 代码」中配置的 Gitea 或 GitLab 仓库，并走 PR/MR 合并流程。用于代码合并智能体，工单任务与私聊均适用。
metadata:
  owner: ps-vertex-tools-collection
  version: "2.1.0"
---

# Multica 代码提交与合并（Gitea / GitLab）

输入是 Multica 主工单、ONES 工单号、验收结果及确认人、开发交接记录（主机、仓库绝对路径、分支、基线、批准的文件、检查和最终提交或待提交差异），以及目标仓库与目标分支。默认目标是工作区绑定的 Gitea 聚合仓 `Vertex-Harness/ps-vertex-solution`（[Gitea 仓库](http://115.120.248.11:3300/Vertex-Harness/ps-vertex-solution)）；用户指定 GitLab 项目时，按项目配置的子目录映射选仓库。

## 仓库与身份

- 只向工作区「设置 → 代码」中已配置的代码托管写入。`multica repo list` 列出可用仓库；本轮 checkout 的 `origin` 可能是 `<Multica>/api/relay/git/...` 代理地址，平台已为它配好短期凭据，按普通远端使用即可。需要其他已配置仓库时用 `multica repo checkout <url>`。
- 不把令牌或密码写进 URL、命令、文件或评论，不向用户索要密码，不改用个人保存的凭据，也不借用经 `multica server exec` 登录的服务器上保存的 Git 凭据（那不是请求人的身份）。认证失败、仓库不在列表或权限不足时停止写入，报告阻塞并说明需由管理员在「设置 → 代码」处理。
- GitLab 绑定中转站时，clone/fetch/push、`multica repo pr` 与 `multica repo api` 都经中转站以请求人的域账号执行，运行时不需要直连 GitLab。
- 在工单任务中只允许本工单项目的仓库；私聊中按当前会话可见的仓库处理。

## 提交与合并

1. 核对目标仓库、默认分支、工单写明的仓库根上 `git rev-parse --show-toplevel` 与 `git remote get-url --push origin`。开发路径默认在运行时 `/data/workspace` 下，代码范围来自交接，遇到其他工作项的未提交文件保留原状。
2. 只读复核验收结论、`git status --short`、分支与差异。把本轮路径逐个列出，检查环境文件、密钥、生成文件与外部凭据，按主题形成提交计划。已有提交时复用其 SHA，只有新差异时才需要提交。分支名遵循仓库规则（通常 `<用户名>/fea_<功能描述>`），提交说明用 `VERT-数字 【类型】描述`。
3. 由队长请用户一次确认本轮文件、提交说明、源分支、目标仓库与目标分支，以及是否合入。确认只对当时复核的内容有效。提交前 `git fetch` 读取最新基线，发现过期、漂移或冲突时交开发修复并回归。用 `git add -- <逐个批准的路径>` 暂存，复核暂存差异和测试结果后提交；以显式 refspec 推送源分支。同一工单串行处理 Git 写入，禁止强制推送和直推默认或受保护分支。
4. 推送后核对远端分支 SHA 等于批准提交（`git ls-remote origin <分支>`）。先用 `multica repo pr list --state open` 按源分支和目标分支查找已有 PR/MR，匹配即复用；否则 `multica repo pr create --base <目标分支> --title "<VERT-数字 描述>" --body-file <说明文件>`。用 `multica repo pr view <编号>` 核对源、目标、SHA、可合并状态与检查。存在冲突、缺权限、必需评审或检查未通过时回传阻塞。
5. 合入须有用户授权：`multica repo pr merge <编号> --method merge|squash|rebase`（GitLab 支持 merge 与 squash），按仓库保护规则选择方式，需要时加 `--delete-branch`。合并后用 `multica repo pr view <编号>` 回读为 merged，并记录目标分支合入的精确 SHA；squash 或 rebase 时区分源提交与合入提交。重试前按工单、分支和 SHA 查询既有 PR/MR 与合入状态，避免重复写入。

## 常见 Git 操作

`git fetch / pull --rebase / push / branch / tag / cherry-pick / rebase / revert / log / diff` 均直接对代理远端执行。打 tag 和删除远端分支属于写操作，需要用户确认。跨 Gitea 子目录拆分到 GitLab 项目时，按项目配置的映射逐仓创建分支和 MR，分别复核基线与测试。

其余代码托管操作（列出可访问的项目、查看保护分支、流水线、MR 评论与审批、议题等）用 `multica repo api <METHOD> <路径>`，路径相对 GitLab `/api/v4` 或 Gitea `/api/v1`，GitLab 项目路径需 URL 编码（`projects/yf25006%2Fps-vertex-solution/...`）。统计可访问项目：GitLab `multica repo api GET "projects?membership=true&simple=true&per_page=100" --paginate --host gl.poissonsoft.com`，Gitea `multica repo api GET "user/repos?limit=50" --paginate --host 115.120.248.11:3300`，结果里的 `count` 即数量。写操作（POST/PUT/PATCH/DELETE）同样需要用户确认。

## 交接

返回 Multica 与 ONES 工单、开发仓库路径和远端、PR/MR 链接、源分支及完整 SHA、目标分支、合入前基线、经核对的合入提交范围和合入后 SHA、文件范围、检查与确认依据。多提交记录顺序、合并策略及可复核差异。未合入时记录当前状态，留在本阶段。
