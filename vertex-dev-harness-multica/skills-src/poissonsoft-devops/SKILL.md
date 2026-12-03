---
name: poissonsoft-devops
description: >-
  打通泊松内网 DevOps（devops.poissonsoft.com）、Review Board / RBT（rb.poissonsoft.com）与
  GitLab（gl.poissonsoft.com）：用 Multica 注入或环境中的域账号完成登录校验、GitLab 查询、
  rbt 登录与 DevOps 构建/合入。适用于代码同步智能体同步到内网仓后的评审与合入、poissonsoft-devops、
  内网 GitLab、RBT、DevOps 流水线，以及 VERTEX_DOMAIN_USER / VERTEX_DOMAIN_PASSWORD 域账号联动。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.0.0"
---

# 泊松内网 DevOps / RBT / GitLab

把公司三套内网研发服务接到同一套域账号上。凭证解析见 [域账号与地址](references/credentials.md)；各服务细则见对应参考文件。

## 选择执行流程

- 校验或建立三套服务连通：执行「连通检查」。
- GitLab 项目 / 分支查询、确认个人分支 SHA：执行 [GitLab](references/gitlab.md)。Multica 代码同步预览与发布仍优先用 `poisson-services` 的 `gitlab_sync_preview` / `gitlab_sync_publish`，本技能脚本不替代它们。
- Review Board 登录、`rbt post` / 更新评审、只读 AI 评审：执行 [Review Board](references/reviewboard.md)。
- DevOps 构建、单元测试、构建并合入、查日志：执行 [DevOps 流水线](references/devops-cicd.md)。

## 硬性规则

- **域账号优先**：`VERTEX_DOMAIN_USER` / `VERTEX_DOMAIN_PASSWORD`（Multica 任务 claim 注入）→ `DEVOPS_*` / `GITLAB_*` / `RB_*`。解析逻辑在 [scripts/credentials.py](scripts/credentials.py)。
- **Multica 私聊**：禁止向用户索要域账号密码；缺失或失效时请本人到「个人设置 → 泊松域账号」更新后开新会话。不要从聊天、工单、仓库文件、SSH 配置或其他智能体读取密码。
- **本地 Cursor**：会话无效时可按 [credentials](references/credentials.md) 用确认卡收集账号密码，只经环境变量传给脚本，禁止写入对话正文或仓库。
- 禁止打印密码、token、`session.json`、`.rbtools-cookies` 内容。
- 写操作（`rbt post`、DevOps `build` / `merge` / `stop`、推送个人分支）必须先预览并取得本轮明确确认；脚本默认不加 `--yes` 只预览。
- 内网服务只能在已接入内网的运行时上执行（例如 Multica 绑定的内网中转机）。无连通时报告阻塞，不要改连外网替代地址。

## 连通检查

根据当前已加载技能的绝对路径定位脚本。WSL / Linux 用 `python3`，Windows 用 `python` 或 `py -3`。先导出或确认域账号环境变量已存在，再依次：

```bash
S="/技能绝对路径/scripts"
python3 "$S/gitlab_api.py" whoami
python3 "$S/rbt_auth.py" whoami
# 无 cookie 时：
python3 "$S/rbt_auth.py" login
python3 "$S/devops_cicd.py" whoami --relogin
```

三项都返回当前域用户即视为打通。任一失败：报告失败步骤与脱敏原因并停止，不重试密码。

## 代码同步智能体用法

在 `vertex-code-sync` 完成 `gitlab_sync_publish` 且回读个人分支 SHA 之后：

1. 用本技能完成 RBT 登录（如需要）并按项目配置发起或更新评审，回读评审编号与差异版本。
2. 向本人确认后，用 [devops_cicd.py](scripts/devops_cicd.py) 触发构建或「构建并合入」，回读任务 ID、MR、最终 SHA 与评审状态。
3. 只记录已取得的证据；缺权限、缺内网或工具失败时标为阻塞，不要伪造结果。

详细命令与确认方式见各参考文件；提交流程中的仓库名单、审批人、应用对照仍以项目配置（`.vdh/profile.md` 或 Multica 项目配置）为准。
