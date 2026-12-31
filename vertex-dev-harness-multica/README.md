# vertex-dev-harness-multica

把 [Vertex 研发方法论](skills-src/vertex-dev-harness/SKILL.md) 迁到 Multica 的工单、小队和 Skills。队长维护验收标准和用户确认，按阶段分派工作。开发管理智能体在运行时 `/data/workspace` 本地实施；远端环境经工作区「服务器」连接访问。再由代码合并智能体向「设置 → 代码」中配置的 Gitea 或 GitLab 仓库发起 PR/MR 并按确认合入。

- [Multica 小队](https://vertex-harness.poissonsoft.com/vertex-ai/squads/b63cfc86-e148-4bf2-ae73-9afe5dffbdce)
- [小队角色与技能配置](agents/roles.json) · [Harness 协议](harness-protocol.md) · [Vertex 项目配置](profiles/vertex-multica.md)
- [Multica 发布目标](multica.json) · [Gitea 聚合仓](http://115.120.248.11:3300/Vertex-Harness/ps-vertex-solution)

## 在 Multica 使用本人泊松域账号

从可信 HTTPS 入口登录 Multica，在「应用」页以个人账号连接 ONES、Confluence、DevOps、SonarQube、RBT（连接时可直接使用已保存的个人账号），或在**个人设置 → 个人账号**保存本人的泊松域账号和密码。凭据跟随 Multica 用户，可在同一部署的不同工作区和智能体的新运行中使用。账号变更或授权失效时回到对应位置更新，解除连接后个人查询停止。请只在设置表单输入密码。

在与队长的新私聊里说「列出我负责的 ONES 工作项」「搜索 Confluence 的上线手册」「读页面 12345」「找 SonarQube 的演示项目」或「查该项目的质量门」。智能体通过已绑定的 Multica 应用（`apps_list` / `apps_search_tools` / `apps_get_tool` / `apps_run_tool`）查询，平台根据任务发起人选取个人身份。个人结果留在私聊，适合团队公开的结论再由请求人决定是否放进工单。[五项查询和队长协作协议](shared/leader.md)

## 用小队处理工单

在 `Vertex-AI` 创建或打开工单，把工单分配给 `Vertex Harness` 小队。提供 ONES 编号、希望达成的结果和涉及的仓库或环境。按工作类型由队长依次组织需求分析、方案设计、开发管理、测试验收和代码合并（Gitea / GitLab）。最终用户确认留在主工单。代码审计智能体已配置为可选角色，由用户选择后进入阶段。

## 技能资产

Multica 小队使用的技能全部在本目录 `skills-src/` 归档，代码仓是唯一来源，`scripts/publish.py` 只负责把它们发布到 Multica。改技能时改这里，再执行 `apply`。

| 技能 | 用途 |
|---|---|
| [vertex-dev-harness](skills-src/vertex-dev-harness/SKILL.md) | 方法论入口，含 Multica 协议与项目配置附件 |
| [vertex-requirement-analysis](skills-src/vertex-requirement-analysis/SKILL.md) | 需求分析与验收 Checklist |
| [vertex-solution-design](skills-src/vertex-solution-design/SKILL.md) | HLD/LLD 与界面原型 |
| [vertex-acceptance-test](skills-src/vertex-acceptance-test/SKILL.md) | 独立验收 |
| [vertex-code-audit](skills-src/vertex-code-audit/SKILL.md) | 可选代码审计 |
| [vertex-code-submit](skills-src/vertex-code-submit/SKILL.md) | 提交到 Gitea / GitLab，发起并合入 PR/MR |
| [ui-prototype](skills-src/ui-prototype/SKILL.md) | 界面原型 |
| [ui-ux-design](skills-src/ui-ux-design/SKILL.md) | 界面设计评审 |

ONES、Confluence、DevOps、SonarQube、RBT 通过 Multica「应用」页以个人账号连接，由 Multica 应用网关（`multica_apps`）提供工具，不再使用工作区中转 MCP 服务，也不再单独发布 MCP 技能。技能正文统一写应用名与调用顺序，不写凭据。

`ai-visual-test` 和 `team-code-submit` 不在 Multica 发布，仍以 `vertex-dev-harness/extra-skills/` 为准。

## 旧版私有小队的运行时与个人身份

发布时从 `Vertex-Harness` 读取运行时 ID、模型、思考、并发与服务等级。当前基准为个人私有的 DeepSeek Harness（YRF13311B），模型 `codex/codex%2Fgpt-6.2-astra`，High，并发 6。小队智能体的调用权限跟随该私有运行时的所有者。其他成员可将共享技能绑定到自己的 Multica 智能体与独立运行时，使用本人获授权的公司账号。团队共用小队需要部署按请求者隔离的运行环境或经本人授权的分发方式。

在 YRF13311B 上，用户通过已绑定的 Multica 应用（ONES、Confluence、SonarQube、DevOps、RBT）查询。用户在「应用」页以个人账号连接，或在个人设置保存常用域账号，工具由平台按本轮发起人提供。代码合入按[代码提交技能](skills-src/vertex-code-submit/SKILL.md)执行。

服务器和代码托管的凭据只由管理员在 Multica「设置 → 服务器」「设置 → 代码」中维护，智能体通过 `multica server`、代理 Git 远端和 `multica repo pr` 使用，**不经手密码**。共享技能发布到 Multica 公共工作区，任何凭据都不得写入技能正文。

## 开发工作树与预览

- 开发管理智能体默认在运行时 `/data/workspace` 下的检出目录改代码，`origin` 指向绑定的 Gitea 聚合仓（见 [multica.json](multica.json)）。开发或部署前核对仓库根、身份与目标服务。根据工单创建隔离工作树。
- 需要远端主机、采样或读远端文件时，先 `multica server list`，选 Multica「设置 → 服务器」中已配置的连接，用 `multica server sample / files / read / exec` 操作。
- 工单若指定共享预览、`:82` 入口等验证环境，在对应服务器连接上按 [项目配置](profiles/vertex-multica.md) 部署与冒烟。
- 需要合入公司 GitLab 时，使用 [项目配置](profiles/vertex-multica.md) 中核验过的六个项目，按 Gitea 聚合仓的 `ps-vertex-*` 路径拆分，目标仓库须已在「设置 → 代码」中配置。

## 私有小队重复发布与核验

在 Multica 仓库的 Git 工作树中执行。发布程序读取本目录 `skills-src/` 的正文与附件。三个个人查询技能只发布技能正文。新版 YRF13311B daemon 在每次调用时启动查询程序，调用结束后程序退出。入口技能的协议与项目配置取自 `harness-protocol.md` 和 `profiles/vertex-multica.md`。`plan` 只生成本地清单，`apply` 为本小队增量创建或更新，`verify` 从 Multica 读回校验。令牌用个人 `MULTICA_TOKEN` 或 `--token-file` 传入。令牌文件由调用者拥有，只允许本人读写。

```bash
cd vertex-dev-harness-multica
python3 scripts/publish.py plan
python3 scripts/publish.py apply --token-file "$MULTICA_TOKEN_FILE"
python3 scripts/publish.py verify --token-file "$MULTICA_TOKEN_FILE"
```

`apply` 按姓名识别非归档智能体和小队，按技能名识别 Skills，保留已有的 Gitea 连接和其他工作区仓库。跨账号复制时，先在目标工作区配置该用户自己的基准运行时，然后调整发布清单中的工作区与角色命名，避免碰撞。部署接口基于 Multica App API，升级后先用 `verify` 检查。

## 将现有队长切换为共享查询模式

全局个人设置由 Multica 服务端提供。用户绑定账号后即可在支持原生工具的任务中使用。以下步骤仅用于把本小队的旧版私有队长迁移到隔离运行时，并由所有者选择是否开放调用。发布程序不处理域密码。

1. 在目标部署安装带原生泊松域账号功能的服务端、数据库迁移和设置页面，配置该部署的加密密钥和服务地址。发布器以本人 Multica 令牌读取 `GET /api/poisson/health`，要求 HTTP 200 和 `configured=true`。此检查只反映服务端配置。功能尚未安装或未配置时，先完成平台部署。
2. 准备一台全新的专用虚拟机或等效的强隔离环境，使用独立 OS 账号、HOME 和 daemon 注册在线运行时，只允许发布者绑定它。运行任务可能执行 shell、CLI 或读取本地文件，隐藏技能、移除环境变量和改变调用权限都不足以隔离这些能力。管理员须确认任务进程无法访问 daemon 管理令牌、其他用户的登录状态、SSH 包装器、转发的 SSH agent、Poisson/Git 凭据、共享开发机工作树或宿主机套接字。限制网络与文件系统访问，将会话和工作目录按用户及任务隔离。授权 daemon 使用受管模型服务，避免借用个人开发机配置。发布器能比较 daemon/运行时 ID 和可见配置，宿主机隔离需要管理员实际验证。
3. 安排无并发配置变更的维护窗口。暂停本队长的新任务，确认运行中、排队和延后的任务已结束或取消；Multica 切换运行时会迁移排队任务。检查队长执行设置并清空历史个人环境、自定义参数、MCP 和应用绑定。使用当前用户或管理员可见的配置核对清理结果。旧版私有队长若仍需保留个人凭据，请继续使用私有模式。在专用运行时启动全新会话，避免复用旧队长的历史会话与缓存。
4. 从小队目录执行下列命令。`MULTICA_HTTPS_ORIGIN` 是该工作区的可信源站，`SHARED_RUNTIME_UUID` 是已验证隔离的运行时 ID，`MULTICA_TOKEN_FILE` 是队长所有者的个人 Multica 令牌文件。通过受保护的 SSH 隧道时也可传其 HTTP 回环源站。

```bash
opts=(--url "${MULTICA_HTTPS_ORIGIN:?}" --token-file "${MULTICA_TOKEN_FILE:?}" --isolated-runtime "${SHARED_RUNTIME_UUID:?}")
python3 scripts/publish.py shared-stage "${opts[@]}"
python3 scripts/publish.py shared-verify "${opts[@]}"
```

`shared-stage` 更新现有队长和小队指令，将五项只读技能内嵌到共享协议，解除队长原有技能绑定，工具明细访问设为 restricted。首次迁移从 Only me 开始。其余队员保持私有，工作区保留清单中的智能体和技能。已按验证配置共享的队长可重复执行 stage 或 verify。私有 `apply` 发现共享标记或非私有调用权限会在写入前退出。已开放时出现配置漂移，请先在队长的调用权限中选 Only me，排空任务并核对变更来源，再重新 stage。

需要在此队长上进行双人验收时，只对两名指定工作区成员开放试用。提供两名真实成员的 Multica **用户 UUID**，队长所有者始终可调用。此步骤是可选的，个人设置本身对整个部署生效。

```bash
python3 scripts/publish.py shared-pilot "${opts[@]}" --member "${MEMBER_A_UUID:?}" --member "${MEMBER_B_UUID:?}"
```

A、B 各自设置本人域账号，在各自的新私聊中对经双方同意的测试样本执行五项查询。核对「我的工作项」分别归属本人，并用已知权限不同的测试页面或项目检查访问边界。在第二个工作区或另一智能体上确认配置复用。解除 A 的绑定后用新任务核对 A 收到设置提示，B 仍能查询。核对没有发起人的任务无法使用个人凭据。记录测试版本、通过项和脱敏的任务引用。SDK 模拟测试、服务健康检查或成功保存设置都不能替代这次验收。

确认同一部署与共享运行时已通过真实验收后，所有者可显式允许本工作区非访客成员调用队长。`--e2e-verified` 记录在本次命令中的人工确认，发布器不读取私聊或服务查询结果。只开放队长，调用者仍须自己设置账号。若需撤回，在 Multica 队长的调用权限中选择 Only me，并结束已有的共享任务。

```bash
python3 scripts/publish.py shared-open "${opts[@]}" --e2e-verified
python3 scripts/publish.py shared-verify "${opts[@]}"
```

离线发布器回归测试可在同一目录运行。

```bash
python3 -B -m unittest discover -s tests -p test_shared_publish.py -v
```
