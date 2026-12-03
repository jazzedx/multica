---
name: poissonsoft-devops
description: >-
  打通泊松内网 DevOps（devops.poissonsoft.com）、Review Board / RBT（rb.poissonsoft.com）与
  GitLab（gl.poissonsoft.com）：必须用 Multica 注入的 VERTEX_DOMAIN_USER / VERTEX_DOMAIN_PASSWORD
  （或本地 DEVOPS_*）完成三套服务的身份登录校验，再做 GitLab 查询、rbt 评审与 DevOps 构建/合入。
  适用于连通检查、代码同步、内网 GitLab / RBT / DevOps、poissonsoft-devops、域账号登录。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.1.1"
---

# 泊松内网 DevOps / RBT / GitLab

把公司三套内网研发服务接到同一套域账号上。凭证解析见 [域账号与地址](references/credentials.md)；各服务细则见对应参考文件。

## 选择执行流程

- **连通 / 能否登录**：必须执行「三套身份登录」，不得只做 DNS/TCP/curl 首页。
- GitLab 项目 / 分支查询、确认个人分支 SHA：执行 [GitLab](references/gitlab.md)。Multica 代码同步预览与发布仍优先用 `poisson-services` 的 `gitlab_sync_preview` / `gitlab_sync_publish`，本技能脚本不替代它们。
- Review Board 登录、`rbt post` / 更新评审、只读 AI 评审：执行 [Review Board](references/reviewboard.md)。
- DevOps 构建、单元测试、构建并合入、查日志：执行 [DevOps 流水线](references/devops-cicd.md)。

## 硬性规则

- **域账号优先**：`VERTEX_DOMAIN_USER` / `VERTEX_DOMAIN_PASS`（Multica 任务 claim 注入；兼读 `VERTEX_DOMAIN_PASSWORD`）→ `DEVOPS_*` / `GITLAB_*` / `RB_*`。解析逻辑在 [scripts/credentials.py](scripts/credentials.py)。
- **DSH bash 注意**：子进程会 scrub 名字含 `PASSWORD`/`TOKEN`/`SECRET`/`KEY` 的环境变量。连通检查必须依赖 `VERTEX_DOMAIN_PASS`，不要因为 `echo $VERTEX_DOMAIN_PASSWORD` 为空就认定未绑定。
- **三套身份都必须登录**：GitLab OAuth、Review Board 会话、DevOps AD/Bearer。网络通但未认证 = 未打通。
- **Multica 私聊**：禁止向用户索要域账号密码；缺失或失效时请本人到「个人设置 → 泊松域账号」更新后开新会话。不要从聊天、工单、仓库文件、SSH 配置或其他智能体读取密码。运行时已注入 `VERTEX_DOMAIN_*` 时直接使用，不要因为没有 `~/.netrc` 就判定「无身份」。
- **本地 Cursor**：会话无效时可按 [credentials](references/credentials.md) 用确认卡收集账号密码，只经环境变量传给脚本，禁止写入对话正文或仓库。
- 禁止打印密码、token、`session.json`、`.rbtools-cookies` 内容。
- 写操作（`rbt post`、DevOps `build` / `merge` / `stop`、推送个人分支）必须先预览并取得本轮明确确认；脚本默认不加 `--yes` 只预览。
- 内网服务只能在已接入内网的运行时上执行。无连通时报告阻塞，不要改连外网替代地址。

## 三套身份登录（连通检查的唯一合格标准）

根据当前已加载技能的绝对路径定位脚本。WSL / Linux 用 `python3`，Windows 用 `python` 或 `py -3`。

先确认环境中已有域账号（Multica 注入时通常已有，不要向用户询问）：

```bash
test -n "$VERTEX_DOMAIN_USER" && { test -n "$VERTEX_DOMAIN_PASS" || test -n "$VERTEX_DOMAIN_PASSWORD"; } && echo domain_env_ok
```

然后**一次跑完三套登录**（推荐）：

```bash
S="/技能绝对路径/scripts"
python3 "$S/check_logins.py"
```

`check_logins.py` 会对 GitLab、Review Board、DevOps 分别用域账号完成认证并回读当前用户，输出 JSON；`ok: true` 才算打通。也可分步：

```bash
python3 "$S/gitlab_api.py" whoami
python3 "$S/rbt_auth.py" login
python3 "$S/rbt_auth.py" whoami
python3 "$S/devops_cicd.py" whoami --relogin
```

报告时列出三套服务各自的登录用户名与失败原因。任一失败：报告失败步骤与脱敏原因并停止，不重试密码。  
**禁止**把「首页 HTTP 200 / 302 到登录页」写成已连通身份。

## 代码同步智能体用法

在 `vertex-code-sync` 完成 `gitlab_sync_publish` 且回读个人分支 SHA 之后：

1. 若本轮尚未做三套身份登录，先执行 `check_logins.py`。
2. 按项目配置发起或更新 RBT 评审，回读评审编号与差异版本。
3. 向本人确认后，用 [devops_cicd.py](scripts/devops_cicd.py) 触发构建或「构建并合入」，回读任务 ID、MR、最终 SHA 与评审状态。
4. 只记录已取得的证据；缺权限、缺内网或工具失败时标为阻塞，不要伪造结果。

详细命令与确认方式见各参考文件；仓库名单、审批人、应用对照仍以项目配置为准。
