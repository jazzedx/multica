# vertex-dev-harness-multica

把 [Vertex 研发方法论](skills-src/vertex-dev-harness/SKILL.md) 迁到 Multica 的工单、小队和 Skills。队长维护验收标准和用户确认，按阶段分派工作。开发在 `d4-cad-ai-agent-07` 执行，经过 Gitea 合入，再按组件同步到公司 GitLab、Review Board 与 DevOps。

- [Multica 小队](http://115.120.248.11:3000/vertex-ai/squads/b63cfc86-e148-4bf2-ae73-9afe5dffbdce)
- [小队角色与技能配置](agents/roles.json) · [Harness 协议](harness-protocol.md) · [Vertex 项目配置](profiles/vertex-multica.md)
- [Multica 发布目标](multica.json) · [Gitea 聚合仓](http://115.120.248.11:3300/Vertex-Harness/ps-vertex-solution)

## 在 Multica 使用本人泊松域账号

部署原生功能后，从可信 HTTPS 入口登录 Multica，打开**个人设置 → 泊松域账号**，填写本人的泊松域账号和密码并保存。凭据跟随 Multica 用户，可在同一部署的不同工作区和智能体的新运行中使用。账号变更或授权失效时回到此处更新，解除绑定后个人查询停止。请只在设置表单输入密码。

在与队长的新私聊里说「列出我负责的 ONES 工作项」「搜索 Confluence 的上线手册」「读页面 12345」「找 SonarQube 的演示项目」或「查该项目的质量门」。共享队长使用当前任务的 `poisson-services`。平台根据任务发起人选取个人身份。个人结果留在私聊，适合团队公开的结论再由请求人决定是否放进工单。[五项查询和队长协作协议](shared/leader.md)

## 用小队处理工单

在 `Vertex-AI` 创建或打开工单，把工单分配给 `Vertex Harness` 小队。提供 ONES 编号、希望达成的结果和涉及的仓库或环境。按工作类型由队长依次组织需求分析、方案设计、开发管理、测试验收、Gitea 合并和 GitLab 同步。最终用户确认留在主工单。代码审计智能体已配置为可选角色，由用户选择后进入阶段。

## 技能资产

Multica 小队使用的 15 个技能全部在本目录 `skills-src/` 归档，代码仓是唯一来源，`scripts/publish.py` 只负责把它们发布到 Multica。改技能时改这里，再执行 `apply`。

| 技能 | 用途 |
|---|---|
| [vertex-dev-harness](skills-src/vertex-dev-harness/SKILL.md) | 方法论入口，含 Multica 协议与项目配置附件 |
| [vertex-requirement-analysis](skills-src/vertex-requirement-analysis/SKILL.md) | 需求分析与验收 Checklist |
| [vertex-solution-design](skills-src/vertex-solution-design/SKILL.md) | HLD/LLD 与界面原型 |
| [vertex-dev-management](skills-src/vertex-dev-management/SKILL.md) | 开发、自测与部署 |
| [vertex-acceptance-test](skills-src/vertex-acceptance-test/SKILL.md) | 独立验收 |
| [vertex-code-audit](skills-src/vertex-code-audit/SKILL.md) | 可选代码审计 |
| [vertex-code-submit](skills-src/vertex-code-submit/SKILL.md) | 提交到 Gitea 并联 PR |
| [vertex-code-sync](skills-src/vertex-code-sync/SKILL.md) | Gitea 改动同步到 GitLab，走 RBT 与 DevOps |
| [vertex-env-mangement](skills-src/vertex-env-mangement/SKILL.md) | 环境地址与账号查询，密码指向 ONES |
| [ui-prototype](skills-src/ui-prototype/SKILL.md) | 界面原型 |
| [ui-ux-design](skills-src/ui-ux-design/SKILL.md) | 界面设计评审 |
| [ones-mcp](skills-src/ones-mcp/SKILL.md)、[ones-mcp-plus](skills-src/ones-mcp-plus/SKILL.md)、[confluence-mcp](skills-src/confluence-mcp/SKILL.md)、[sonarqube-mcp](skills-src/sonarqube-mcp/SKILL.md) | 个人域账号连接说明 |

`ai-visual-test` 和 `team-code-submit` 不在 Multica 发布，仍以 `vertex-dev-harness/extra-skills/` 为准。

## 旧版私有小队的运行时与个人身份

发布时从 `Vertex-Harness` 读取运行时 ID、模型、思考、并发与服务等级。当前基准为个人私有的 DeepSeek Harness（YRF13311B），模型 `codex/codex%2Fgpt-6.2-astra`，High，并发 6。小队智能体的调用权限跟随该私有运行时的所有者。其他成员可将共享技能绑定到自己的 Multica 智能体与独立运行时，使用本人获授权的公司账号。团队共用小队需要部署按请求者隔离的运行环境或经本人授权的分发方式。

队长可在私聊查询 ONES 工作项、搜索及读取 Confluence 页面、查询 SonarQube 项目和质量门。已绑定且核对过身份的个人 MCP 仍可执行其余工具。通过 HTTPS 或受保护的隧道打开 Multica，在私有队长（Only me）的执行设置中填写环境变量 `VERTEX_DOMAIN_USER` 和 `VERTEX_DOMAIN_PASSWORD`，然后开始新运行。也可由专属运行时在启动时注入这两个变量。普通聊天只填域账号与查询目标。Multica 自托管版会把智能体环境变量存入服务端数据库，静态加密取决于部署配置；当前清单中的入口使用 HTTP，请通过可信的加密入口配置这些值，或使用专属运行时注入。同步到 GitLab 时在个人内网环境中使用原团队 DevOps 脚本。

环境技能只记录地址、端口和登录账号，**不记录密码**。需要登录时按主机名到 ONES「环境地址」页的「账号密码」字段查询，取到后只在本次连接使用并存入个人加密凭据。共享技能发布到 Multica 公共工作区，任何凭据都不得写入技能正文。

## 开发工作树与预览

- 工作树为 `d4-cad-ai-agent-07:/data/vertex/ps-vertex-solution`，`origin` 指向绑定的 Gitea 聚合仓。开发或部署前核对执行主机、身份、工作树与目标服务。根据工单创建隔离工作树，核对共享预览应加载的提交或精确差异。
- 用户端独立 Vite 预览使用 `127.0.0.1:15173` 和 `tmux` 会话 `vertex-harness-ui-dev`。通过已授权的 SSH 可在自己的终端做端口转发，再打开 `http://127.0.0.1:15173/`。`ps-vertex-solution` 工作树中的修改可在该预览中验证。切换预览到工单工作树前核对占用者，与其他工单串行操作。
- 现有 `:82` 环境由 `Vertex-V4-CAD` 工作树的进程提供服务。该工作树已增加 `vertex-harness` Gitea 远端，可以读取聚合仓的版本。它的分支与聚合仓主干分叉。需要共享正式开发入口生效时，在具体工单核对差异、服务与依赖，按目标子项目的现有部署方式更新已确认版本。
- 任一角色在其他主机运行时，经调用者的个人 SSH 连接进入开发机。当前 Windows 私有运行时安装 [PowerShell 包装器](scripts/ssh-dev.ps1) 和 [SSH 连接脚本](scripts/ssh-dev.py)，以 Windows 当前用户保护连接信息，并检查目标主机指纹。运行时没有相应 SSH 会话时，在工单回报该阻塞。
- 公司 GitLab 同步使用 [项目配置](profiles/vertex-multica.md) 中核验过的六个项目，按 Gitea 聚合仓的 `ps-vertex-*` 路径拆分。

从已配置的私有 Windows 运行时核对开发机，无需交互式登录。

```powershell
$connector = Join-Path $env:LOCALAPPDATA 'VertexHarness\ssh-dev.ps1'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $connector 'hostname -s && git -C /data/vertex/ps-vertex-solution rev-parse --show-toplevel'
```

## 私有小队重复发布与核验

在完整的工具仓 Git 工作树中执行。发布程序读取本目录 `skills-src/` 的正文与附件，把 [Windows 查询入口](scripts/invoke-service.ps1) 放进三个服务技能各自的 `scripts/` 目录。入口技能的协议与项目配置取自 `harness-protocol.md` 和 `profiles/vertex-multica.md`。`plan` 只生成本地清单，`apply` 为本小队增量创建或更新，`verify` 从 Multica 读回校验。令牌用个人 `MULTICA_TOKEN` 或 `--token-file` 传入。令牌文件由调用者拥有，只允许本人读写。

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
2. 准备一台全新的专用虚拟机或等效的强隔离环境，使用独立 OS 账号、HOME 和 daemon 注册在线运行时，只允许发布者绑定它。运行任务可能执行 shell、CLI 或读取本地文件，隐藏技能、移除环境变量和改变调用权限都不足以隔离这些能力。管理员须确认任务进程无法访问 daemon 管理令牌、其他用户的登录状态、SSH/DevOps 包装器、转发的 SSH agent、Poisson/Git 凭据、共享开发机工作树或宿主机套接字。限制网络与文件系统访问，将会话和工作目录按用户及任务隔离。授权 daemon 使用受管模型服务，避免借用个人开发机配置。发布器能比较 daemon/运行时 ID 和可见配置，宿主机隔离需要管理员实际验证。
3. 安排无并发配置变更的维护窗口。暂停本队长的新任务，确认运行中、排队和延后的任务已结束或取消；Multica 切换运行时会迁移排队任务。检查队长执行设置并清空历史个人环境、自定义参数、MCP 和应用绑定。使用当前用户或管理员可见的配置核对清理结果。旧版私有队长若仍需保留个人凭据，请继续使用私有模式。在专用运行时启动全新会话，避免复用旧队长的历史会话与缓存。
4. 从小队目录执行下列命令。`MULTICA_HTTPS_ORIGIN` 是该工作区的可信源站，`SHARED_RUNTIME_UUID` 是已验证隔离的运行时 ID，`MULTICA_TOKEN_FILE` 是队长所有者的个人 Multica 令牌文件。通过受保护的 SSH 隧道时也可传其 HTTP 回环源站。

```bash
opts=(--url "${MULTICA_HTTPS_ORIGIN:?}" --token-file "${MULTICA_TOKEN_FILE:?}" --isolated-runtime "${SHARED_RUNTIME_UUID:?}")
python3 scripts/publish.py shared-stage "${opts[@]}"
python3 scripts/publish.py shared-verify "${opts[@]}"
```

`shared-stage` 更新现有队长和小队指令，将五项只读技能内嵌到共享协议，解除队长原有技能绑定，工具明细访问设为 restricted。首次迁移从 Only me 开始。七名队员保持私有，工作区保留原有 8 个智能体和 15 个技能。已按验证配置共享的队长可重复执行 stage 或 verify。私有 `apply` 发现共享标记或非私有调用权限会在写入前退出。已开放时出现配置漂移，请先在队长的调用权限中选 Only me，排空任务并核对变更来源，再重新 stage。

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
