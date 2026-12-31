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

- 开发管理智能体默认在运行时本机 `/data/workspace` 下开发；聚合仓与各子项目以该目录下已有检出为准。需要访问远端主机、指标或文件时，先 `multica server list`，选 Multica「设置 → 服务器」中已配置的连接，用 `multica server sample / files / read / exec` 操作，不硬编码固定 SSH 开发机。
- Gitea clone URL 为 `http://115.120.248.11:3300/Vertex-Harness/ps-vertex-solution.git`，默认分支 `main`。此仓库是聚合源码树，子目录不是各自独立的 Git 仓库。看根目录说明及涉及子目录的 `README.md`、`AGENTS.md` 和项目规则。
- 需要合入公司 GitLab 时，候选目标由下表逐目录决策。同一 Gitea PR 跨多个目录时，按子项目拆分差异并去掉路径的第一段，分别复核各仓库的 GitLab 基线和测试。聚合仓根目录文件需要单独明确归属，跨目录 rename 需要逐仓复核变更与影响。

| Gitea 子目录 | 公司 GitLab 项目路径 |
|---|---|
| `ps-vertex-actor/` | `yf25006/ps-vertex-actor` |
| `ps-vertex-agent-service/` | `yf25006/ps-vertex-agent-service` |
| `ps-vertex-agent-tool/` | `yf25006/ps-vertex-agent-tool` |
| `ps-vertex-ai-algorithm/` | `yf25006/ps-vertex-ai-algorithm` |
| `ps-vertex-cad-kernel/` | `yf25006/ps-vertex-cad-kernel` |
| `ps-vertex-webs/` | `yf25006/ps-vertex-webs` |

GitLab 以 `https://gl.poissonsoft.com/<项目路径>.git` 的实际地址为准。表中的 GitLab 项目已核对存在。只有在「设置 → 代码」中已配置的 GitLab 仓库才能写入；内网 GitLab 经中转站访问，地址以 `multica repo list` 与本轮 checkout 为准。

## 领域技能路由

阶段技能使用小队角色所绑定的 Multica Skills。Gitea 与 GitLab 的提交、PR/MR 和合入使用 `vertex-code-submit`；远端主机使用 `multica server` 命令。项目特有技能和工具以目标子仓库的规则为准。ONES、Confluence、SonarQube、DevOps、RBT 使用已绑定的 Multica 应用：先 `apps_list` 确认应用与连接状态，再用 `apps_search_tools` 查找工具、`apps_get_tool` 读取入参、`apps_run_tool` 执行，查询工作项、页面、项目、默认分支质量门及 DevOps / Review Board 记录。

## 提交与评审

按 `vertex-code-submit` 完成确认、个人分支推送与 PR/MR 合入，默认目标是 Gitea 聚合仓。分支通常为 `<用户名>/fea_<功能描述>`，说明格式为 `VERT-数字 【类型】描述`。PR/MR 用 `multica repo pr list / view / create / merge`，以代码托管回读的状态和合入 SHA 为准。

**合入公司 GitLab 为可选步骤，须经用户明确同意后才执行。** Gitea 合入完成后不主动向 GitLab 发起合入；用户明确要求时，按上表把差异拆到对应 GitLab 项目，逐仓推送个人分支、创建 MR，并分别取得确认后合入。

## 验证环境

开发与模块自测在 `/data/workspace` 下已确认的子项目内运行；工单若指定共享预览或 `:82` 等环境，通过工作区服务器连接在远端按项目说明部署与验证。开发还原依赖时按子项目锁文件执行。用当前服务的 HTTP 响应或 `multica server sample` 复核工作目录和目标。并行开发时保持各自的 Git 工作树，验证环境切换按工单串行。

**部署验证顺序（强制）。** 产品代码改动在工单写明的仓库根（默认 `/data/workspace` 下对应检出）完成。每个开发任务完成后，按受影响模块现有机制构建并在约定环境冒烟（本地或经服务器连接可达的预览入口）。**验证确认无误后，才允许合入 Gitea 聚合仓主干**；验证不通过时修复并重新验证，不发起合入。

共享开发入口（若工单启用）依赖项目配置中的工作树与在线进程；部署前核对基线和变更，使用受影响模块现有启动机制更新指定版本。部署后通过实际运行版本、受影响接口或 UI 进行冒烟，再把依据交给验收角色。CAD 真机验证仅使用个人已获得访问权且本轮明确允许的设备。

## 设计检查补充

区分聚合源码树与 GitLab 各子项目的路径和依赖。设计同时说明即时开发环境与内网上线这两个阶段的影响、验证、回退和权限。跨子项目改动按可发布差异拆分并保留次序。

## 代码审计

可选，默认跳过。用户选择时基于本轮差异核对代码质量、规范、许可证、自主可控和安全。用已绑定的 SonarQube 应用查询项目与默认分支质量门（`SONARQUBE_SEARCH_MY_SONARQUBE_PROJECTS`、`SONARQUBE_GET_PROJECT_QUALITY_GATE_STATUS` 等，经 `apps_run_tool` 调用）；需要其他 SonarQube 数据时说明本轮工具覆盖范围。

## 安全规则

共享技能与智能体只提供流程、地址和权限规则。Git 只使用「设置 → 代码」中配置的连接（个人授权模式下即请求人本人身份），远端主机只使用「设置 → 服务器」中配置的连接，应用使用请求人自己的授权身份（在「应用」页连接的个人账号，或「个人设置 → 个人账号」保存的域账号）。内网服务查询的个人身份由 Multica 按本轮发起人的泊松域账号绑定提供。身份、网络或工作目录无法核对时暂停相关写入。部署限定本工单对应的开发服务和隔离工作树，禁止共享环境生产写入。

## 界面原型

优先加载目标 `ps-vertex-webs` 仓库专有界面规范、原型技能和组件。通用 `ui-prototype`、`ui-ux-design` 补充选择、状态与验收做法。选定原型和确认依据交给队长，然后进入开发。
