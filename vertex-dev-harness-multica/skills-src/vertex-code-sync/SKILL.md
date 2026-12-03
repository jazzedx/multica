---
name: vertex-code-sync
description: 将 Gitea 已合入且经核对的 Multica 改动同步到公司 GitLab 的个人分支，经 RBT 评审与 DevOps 构建后合入。用于代码同步智能体。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.0.0"
---

# Gitea 改动同步到公司 GitLab

输入是 `vertex-code-submit` 记录的 Gitea PR、合入前后完整 SHA、实际变更范围、ONES 工单和验收依据，以及项目配置中经验证的 GitLab 仓库、Review Board 仓库和 DevOps 应用映射。公司入口为 `https://gl.poissonsoft.com`、`https://rb.poissonsoft.com`、`https://devops.poissonsoft.com`。Gitea 合入授权与内网 GitLab 写入和主干合入授权各自记录。

## 预检与转移

1. 读 Gitea PR 合入状态及精确变更，固定合入范围。分别核对 GitLab 的 clone URL、默认分支、Review Board `REPOSITORY`、审批人名单以及 DevOps `apps`、`options` 中的应用。Gitea 仓名和 YF25006 路径形式只用于定位候选，目标仓库或实际应用缺少证据时暂停写入。
2. 在使用者自己的公司网络或 VPN 运行环境内，以自己的域账号登录 GitLab、RBT 和 DevOps。使用个人 Git 凭据、`rbt login` 和 DevOps 的个人会话。仅在调用方身份已核对且配置、缓存和运行环境都按用户隔离时使用 CLI，或由本人在私有终端执行。用户的凭据不会随代码或工单交接。
3. 从 GitLab 最新主干建立个人分支 `<用户名>/fea_<功能描述>`，与其他工作隔离。按项目配置把聚合仓的差异分给对应 GitLab 仓库。例如 `ps-vertex-webs/` 下的文件在 GitLab `ps-vertex-webs` 中去掉第一段路径，并对照改动前后的文件列表。以 Gitea PR 的已合入范围为准提取差异，按真实提交顺序应用。squash 使用合入提交，merge commit 使用核对后的目标分支第一父差异，rebase 使用经确认的连续范围。聚合仓根路径、跨组件改名或上下文不匹配时，先核对归属和测试。禁止镜像整个仓库、强推、推主干或覆盖 GitLab 独立改动。
4. 用工单与 Gitea PR/SHA 在 GitLab、RBT 与 DevOps 查询既有记录。个人分支或评审已存在时，只在证据确认它属于本次同步并且 SHA 对得上时续办。用 `git diff`、`git range-diff` 或等效方法核对范围，重新验证项目中的测试、冲突处理和敏感文件。对比已合入等效差异，避免重复同步。
5. 向用户展示 Gitea 依据、GitLab 仓库与基线、待写分支、审批人、文件、提交说明和测试。取得对本轮内网写入的确认后提交或复用本轮同步提交，推送个人分支，核对远程 SHA。任务可以有多个主题提交，提交说明遵循 `VERT-数字 【类型】描述`。

## RBT 与 DevOps

- 根据已核对的仓库配置，用 `rbt post -o --parent=<GitLab主干> --bugs-closed <工单> --target-people <已同意的审批人> --summary <摘要> --description <说明>` 发布 Review Board 评审。已有本轮评审时按编号更新。回读评审编号、仓库、发布状态和最新差异对应的 GitLab SHA。
- 使用团队工具仓 `vertex-dev-harness/extra-skills/team-code-submit/scripts/devops_cicd.py` 的 `whoami`、`apps`、`options` 命令确认本人会话及应用。从可信的团队工具仓取得脚本，读取 `references/devops-cicd.md` 的执行说明。该技能本身可以在个人内网执行器使用该脚本，Multica 公共技能库仅发布本技能。
- 用 `merge --repo <仓库> --branch <个人分支> --review-id <编号> --commit <完整SHA>` 预览。多应用仓库加已经核对的 `--app`。展示评审状态、构建及单测步骤、目标分支和影响，由用户独立确认是否运行构建并合入，以及是否等待该 SHA 的 AI 评审。获确认后使用 `--yes --wait`，选择等待时同时加 `--ai-review`。
- 记录构建、合入日志或任务 ID。操作中断时先按评审编号、SHA 查询已创建的任务，再决定是否重试。构建失败、评审/分支 SHA 漂移或 AI 评审拦截时报告阻塞，修复后用新 SHA 重新核对和授权。成功后核对 GitLab MR 已合入并确认 Review Board 状态。另行申请内网部署时按 DevOps 应用规则预览和确认。

返回 ONES 工单、Gitea PR 与合入 SHA、GitLab 仓库和个人分支、GitLab SHA 与 MR、RBT 链接、DevOps 任务及状态、验证依据和未完成事项。
