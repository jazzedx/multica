---
# 项目名称，出现在 ONES 页面与审计报告中
project: 示例项目
# ONES 工作项编号的正则，例如 "PROJ-[0-9]+"
issue_key: "[A-Z][A-Z0-9]*-[0-9]+"
issue_example: PROJ-123
sprint_example: V1.0.0
# ONES 知识库中存放迭代页面的目录路径，层级用「 / 」分隔
ones_root: "研发空间 / 版本研发"
# ONES 上存放文档模板与范例的目录；概要设计的范例页面写在正文「项目概况」中
ones_templates: "研发空间 / 版本研发 / 研发文档模板"
# 每个阶段的文档完成后归档到 ONES。confirm：每次发布前取得用户同意；auto：预先授权，只在本工作项的页面下新建或更新，发布后告诉用户链接
ones_archive: confirm
# 随方法论一起安装的扩展技能（vertex-dev-harness/extra-skills/ 下的目录名），不需要时删除；在 Multica 中 ONES、Confluence、DevOps、SonarQube、RBT 通过「应用」页连接，无需 MCP 扩展技能
extra_skills: [team-code-submit]
# 扩展技能的脚本读取的服务地址，不使用对应平台时删除
ones_site: https://ones.example.com
sonarqube_site: https://sonar.example.com
review_board_url: https://rb.example.com
devops_url: https://devops.example.com
audit:
  # 本次新增的漏洞达到这些级别时阻断
  block_severities: [CRITICAL, HIGH]
  # 公司或项目自研组件的名称模式，用于计算依赖组件口径的自主可控率
  internal_packages: ["com.example*", "@example/*"]
  # 仓库中拷贝进来的三方源码
  third_party_paths: ["**/vendor/**", "**/third_party/**", "**/*.min.js"]
  # 不计入代码行的文件：生成物、锁文件、工作项目录
  exclude_paths: ["docs/workitems/**", "**/dist/**", "**/build/**", "**/target/**", "**/node_modules/**", "**/*.lock", "**/package-lock.json", "**/pnpm-lock.yaml"]
  # 自主可控率阈值（百分比），null 表示只度量不判定
  autonomy_min:
    code: null
    dependency: null
  # 许可证分级覆盖默认策略时填写，未填的级别使用默认值
  # licenses:
  #   allow: [MIT, Apache-2.0]
  #   review: [LGPL-*, MPL-*]
  #   deny: [GPL-*, AGPL-*]
---

# 示例项目 项目配置

<!-- 本文件是 Vertex 研发方法论在本项目上的配置，放在工作区根目录的 .vdh/profile.md。技能中的方法与项目无关，项目事实写在这里。各章节标题不要改名；不涉及的章节写「不涉及」。 -->

## 项目概况

<!-- 工作区结构、ONES 工作项编号与迭代、ONES 文档归档目录（研发目录、迭代页面如何确定、哪些位置不能放工作项页面）、代码托管与代码质量平台（例如 GitLab 组、SonarQube 项目与连接方式）、跨仓库的关键事实。团队有写得好的概要设计时，写一行「概要设计范例」给出页面位置，写概要设计前先参考它。
在 Multica 中，ONES、Confluence、DevOps、SonarQube、RBT 通过「应用」页以个人账号连接，由 Multica 应用网关提供工具（`apps_list` / `apps_search_tools` / `apps_get_tool` / `apps_run_tool`）；需要补充站点信息时写站点地址与账号类型，不写密码或令牌。本地 Harness 使用 ones-mcp、ones-mcp-plus 扩展技能时加小节「### ONES 连接」：ONES 站点与 MCP 地址、登录账号类型、mcp.json 所在的工作区根、ones-mcp-plus 运行目录、网络要求。 -->

## 仓库

<!-- 表格：仓库 | 用途 | 主要技术 | 入口文档与规则 | 常用检查命令 | 代码质量平台项目。另列已弃用或只读的仓库与处理方式。 -->

## 领域技能路由

<!-- 表格：场景 | 技能 | 路径。列出编码规范、框架最佳实践、测试、端到端用例、提交评审等技能，以及仓库规则文件。 -->

## 提交与评审

<!-- 用哪个技能或流程提交与发起评审；个人分支命名；提交说明格式；评审链接写在哪里。
使用 team-code-submit 时加以下小节，技能只读这里的团队信息：
### 仓库名单：按确认时列出的顺序；origin 地址格式；名单外仓库的处理方式；可以提交的 .env；冲突处理时要遵守的仓库规则
### 审批人名单：全部可选账号
### 工单与敏感词：新建工单无法确定项目时用哪个 ONES 项目；敏感词名单（使用技能默认名单时写明）
### Review Board：地址、评审链接格式、.reviewboardrc 的例外
### DevOps 流水线：地址、是否校验 Ship It、AI 评审、表格「仓库 | DevOps 应用 | 构建并合入用的应用 | 说明」；不使用时写「不涉及」 -->

## 验证环境

<!-- 本机与共享测试环境的端到端验证方式、需要授权的操作、账号的存放位置（不写账号本身）、回归冒烟命令。 -->

## 设计检查补充

<!-- 本项目方案设计必须考虑的约束：各仓库的规则、跨仓库约定、部署与私有化要求、安全重点。 -->

## 界面原型

<!-- 可选章节，有界面的项目填写；没有界面时删除本章节或写「不涉及」。方案设计时判断需求需要界面原型，就调用这里指定的技能出原型，请用户选定后再开发（方法见 vertex-solution-design 的 references/ui-prototype.md）。出几套、什么风格、覆盖哪些状态由原型技能定义。
原型技能与界面规范技能放在项目仓库中随项目维护，这里只写指向。没有自己的原型技能时，可以写 `ui-prototype`（vdh 自带的通用做法，需列入头部 `extra_skills`）；没有界面规范时，可以写 `ui-ux-design`：
表格：应用或仓库 | 原型技能（路径相对于工作区） | 界面规范技能 | 组件目录
另写：原型源文件放在哪里（被 git 忽略）、HTML 怎么构建与截图、输出到工作项目录的 prototypes/。 -->

## 代码审计

<!-- 许可证策略与交付形态（私有化部署、SaaS、内部使用）、自主可控率阈值与特殊仓库的统计方式、漏洞阻断级别、代码质量平台的门禁要求。代码审计是可选阶段（默认跳过），这些策略同时用于方案设计时评估三方件风险。 -->

## 安全规则

<!-- 本项目在通用安全底线之外的规则：提交评审流程、可以提交的配置文件、需要授权的共享资源、生产环境限制。 -->

## AI 视觉测试

<!-- 可选章节，使用扩展技能 ai-visual-test 时填写；不使用时删除本章节或写「不涉及」。aivt init --profile 把本章节中以「语言 文件名」标注的代码块复制到工作区的 .aivt/：
```json config.json 写 aivt 的项目配置（被测仓库与应用、角色、环境地址与账号变量名、只读拦截规则、独占资源），$schema 与 workspace_root 初始化时自动填写；账号只写环境变量名，不写账号本身。
```yaml provisioning.yaml 写缺账号时新建测试账号的步骤，没有时省略。
另用几句话写明被测环境、角色、独占资源与需要授权的操作。 -->
