---
project: Vertex
issue_key: "VERT-[0-9]+"
issue_example: VERT-32505
sprint_example: V100R001B090
ones_root: "05.软件开发（Software Development） / 04.AI 驱动版本研发"
ones_templates: "05.软件开发（Software Development） / 04.AI 驱动版本研发 / 研发文档模板"
ones_archive: confirm
ones_site: https://ones.poissonsoft.com
confluence_site: https://wiki.poissonsoft.com
sonarqube_site: https://sonar.poissonsoft.com
review_board_url: https://rb.poissonsoft.com
devops_url: https://devops.poissonsoft.com
audit:
  block_severities: [CRITICAL, HIGH]
  internal_packages: ["com.vertex*", "com.poissonsoft*", "@vertex/*", "ps-vertex-*", "ps-cad-*"]
  third_party_paths: ["**/vendor/**", "**/third_party/**", "**/third-party/**", "**/3rdparty/**", "**/*.min.js", "**/*.min.css", "**/static/lib/**"]
  exclude_paths: ["docs/workitems/**", "**/dist/**", "**/build/**", "**/target/**", "**/node_modules/**", "**/*.lock", "**/package-lock.json", "**/pnpm-lock.yaml"]
  autonomy_min:
    code: null
    dependency: null
---

# Vertex Multica 项目配置

## 项目概况

`Vertex-AI` 工作区由 `Vertex Harness` 小队处理需求和缺陷。主工单记录阶段、验收材料、确认和链接。工作项目录是运行时的临时副本或由配置指定的私有工作区，用 `vdh` 校验。归档到源项目的 ONES 迭代目录，确认归档范围后使用请求人授权的连接。

## 仓库

- 开发机 `d4-cad-ai-agent-07`，工作目录 `/data/vertex`，本流水线检出位置 `/data/vertex/ps-vertex-solution`。YRF13311B 的私有 Windows 帐户可以调用 `$env:LOCALAPPDATA\VertexHarness\ssh-dev.ps1`，传入一个远端命令。包装器验证 SSH 主机指纹并在 Windows 用户范围内解封个人登入配置。只可用于运行时所有者授权的工单。
- Gitea clone URL 为 `http://115.120.248.11:3300/Vertex-Harness/ps-vertex-solution.git`，默认分支 `main`。此仓库是聚合源码树，子目录不是各自独立的 Git 仓库。看根目录说明及涉及子目录的 `README.md`、`AGENTS.md` 和项目规则。
- GitLab 的候选目标由下表逐目录决策。同一 Gitea PR 跨多个目录时，按子项目拆分差异并去掉路径的第一段，分别复核各仓库的 GitLab 基线和测试。聚合仓根目录文件需要单独明确归属，跨目录 rename 需要逐仓复核变更与影响。

| Gitea 子目录 | 公司 GitLab 项目路径 | RBT 仓库 | DevOps 构建并合入 |
|---|---|---|---|
| `ps-vertex-actor/` | `yf25006/ps-vertex-actor` | `ps-vertex-actor` | `ps-vertex-actor` |
| `ps-vertex-agent-service/` | `yf25006/ps-vertex-agent-service` | `ps-vertex-agent-service` | `ps-vertex-agent-service` |
| `ps-vertex-agent-tool/` | `yf25006/ps-vertex-agent-tool` | `ps-vertex-caa` | `ps-vertex-agent-tool` |
| `ps-vertex-ai-algorithm/` | `yf25006/ps-vertex-ai-algorithm` | `ps-vertex-ai-algorithm` | `ps-vertex-ai-algorithm` |
| `ps-vertex-cad-kernel/` | `yf25006/ps-vertex-cad-kernel` | 按仓库与服务核对 | 原项目配置没有应用映射，按本人实际 `apps` 核实 |
| `ps-vertex-webs/` | `yf25006/ps-vertex-webs` | `ps-vertex-webs` | `ps-vertex-ui-vue3`、`ps-vertex-admin`、`ps-vertex-design`，按改动范围选 `--app` |

GitLab 以 `https://gl.poissonsoft.com/<项目路径>.git` 的实际地址为准。表中的 GitLab 项目已核对存在。RBT 与 DevOps 映射继承团队配置，每次同步按本人权限和目标应用实时核对。

## 领域技能路由

阶段技能使用小队角色所绑定的 Multica Skills。地址查询使用 `vertex-env-mangement`，Gitea 提交使用 `vertex-code-submit`，GitLab 同步使用 `vertex-code-sync`；内网 DevOps / RBT / GitLab 连通使用 `poissonsoft-devops`。项目特有技能和工具以目标子仓库的规则为准。在发起人当前私聊按三个服务技能调用本轮 `poisson-services` 查询工作项、页面、项目与默认分支质量门。

## 提交与评审

先按 `vertex-code-submit` 在 Gitea 完成确认、个人分支与 PR 合入，再按 `vertex-code-sync` 向 GitLab 个人分支同步对应内容、发 RBT、按单独确认触发 DevOps。分支通常为 `<用户名>/fea_<功能描述>`，说明格式为 `VERT-数字 【类型】描述`。审批候选、Webs 多应用选择和构建步骤沿用团队工具仓中 `vertex-dev-harness/profiles/vertex.md` 的「提交与评审」。每次内网同步以该配置及 GitLab、Review Board 与 DevOps 的实际结果核对。

**GitLab 同步为可选步骤，须经用户明确同意后才触发。** GitLab、Review Board 与 DevOps 均位于公司内网，无法从外部直接访问。智能体绑定的运行时机器同时接入内网和开发机网络（既连 `d4-cad-ai-agent-07`，也连内网），承担两个网络的中转：指令在该运行时上执行时，既可通过 SSH 操作开发机上的聚合仓，也可直接访问内网的 GitLab、RBT 和 DevOps。Gitea 合入完成后，不主动发起 GitLab 同步；只有在用户明确提出需要同步到内网时，才按 `vertex-code-sync` 的流程在该运行时上执行同步、发 RBT 和触发 DevOps 构建。

## 验证环境

开发与模块自测在目标开发机已确认的子项目内运行。开发还原依赖时按子项目锁文件执行。前端用户端已经有 `/data/vertex/ps-vertex-solution/ps-vertex-webs/apps/ps-vertex-ui-vue3` 的 Vite 预览，监听 `127.0.0.1:15173`，从本人授权的 SSH 连接转发。用 `tmux list-panes -a` 和当前服务的 HTTP 响应复核工作目录和目标。并行开发时保持各自的 Git 工作树，验证环境切换按工单串行。

**部署验证顺序（强制）。** 所有产品代码改动都在 `d4-cad-ai-agent-07:/data/vertex/ps-vertex-solution` 下开发。每个开发任务完成后，主动触发受影响模块的构建部署，使代码修改实时在服务器上生效（以 `Vertex-V4-CAD` 工作树和 `:82` 开发入口为准），通过实际运行版本、受影响接口或 UI 冒烟确认效果。**服务器上验证确认无误后，才允许合入 Gitea 聚合仓主干**；验证不通过时修复并重新部署验证，不发起合入。

共享 `:82` 开发入口依赖 `Vertex-V4-CAD` 工作树的在线进程。该工作树的 `vertex-harness` 远端指向本流水线的 Gitea 聚合仓。部署前核对两个工作树基线和变更，使用受影响模块现有启动机制更新指定版本。部署后通过实际运行版本、受影响接口或 UI 进行冒烟，再把依据交给验收角色。CAD 真机验证仅使用个人已获得访问权且本轮明确允许的设备。

## 设计检查补充

区分聚合源码树与 GitLab 各子项目的路径和依赖。设计同时说明即时开发环境与内网上线这两个阶段的影响、验证、回退和权限。跨子项目改动按可发布差异拆分并保留次序。

## 代码审计

可选，默认跳过。用户选择时基于本轮差异核对代码质量、规范、许可证、自主可控和安全。按 `sonarqube-mcp` 查询项目与默认分支质量门；需要其他 SonarQube 数据时说明本轮工具覆盖范围。

## 安全规则

共享技能与智能体只提供流程、地址和权限规则。Git、SSH、MCP、RBT、DevOps 都用请求人自己的授权身份。内网服务查询的个人身份由 Multica 按本轮发起人的泊松域账号绑定提供。身份、网络或工作目录无法核对时暂停相关写入。部署限定本工单对应的开发服务和隔离工作树，禁止共享环境生产写入。

## 界面原型

优先加载目标 `ps-vertex-webs` 仓库专有界面规范、原型技能和组件。通用 `ui-prototype`、`ui-ux-design` 补充选择、状态与验收做法。选定原型和确认依据交给队长，然后进入开发。
