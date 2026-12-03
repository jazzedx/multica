# 域账号与服务地址

## 默认地址

| 服务 | 默认 URL | 环境变量 |
|------|----------|----------|
| DevOps | `https://devops.poissonsoft.com` | `DEVOPS_URL` |
| Review Board | `https://rb.poissonsoft.com` | `REVIEW_BOARD_URL` / `RB_URL` |
| GitLab | `https://gl.poissonsoft.com` | `GITLAB_URL` |

项目配置 `.vdh/profile.md` 头部的 `devops_url` / `review_board_url` 可覆盖 DevOps 与 Review Board；都未写时用上表默认值。

## 域账号优先级

用户名与密码各自按下列顺序取第一个非空值（见 [credentials.py](../scripts/credentials.py)）：

1. `VERTEX_DOMAIN_USER` / `VERTEX_DOMAIN_PASS` — Multica 在任务 claim 时注入（`VERTEX_DOMAIN_PASSWORD` 仍会注入，但 **DSH bash 会 scrub 掉名字含 PASSWORD 的变量**，脚本优先读 `PASS`）
2. `DEVOPS_USER` / `DEVOPS_PASSWORD`
3. `GITLAB_USER` / `GITLAB_PASSWORD`
4. `RB_USER` / `RB_PASSWORD`
5. `POISSON_DOMAIN_USER` / `POISSON_DOMAIN_PASS`

`devops_cicd.py` 启动时会把已解析的域账号同步到 `DEVOPS_USER` / `DEVOPS_PASSWORD`，并在未设置时填入默认 DevOps / Review Board URL。

## Multica

- 成员在可信 HTTPS 入口打开**个人设置 → 泊松域账号**保存绑定。
- 智能体运行时只使用平台注入的 `VERTEX_DOMAIN_*`；私聊中不要索要密码。
- 绑定缺失或认证失败：请本人更新绑定并开新会话；报告阻塞即可。
- 连通检查必须跑 `scripts/check_logins.py`（或三个 whoami/login），用注入的域账号登录 GitLab、Review Board、DevOps；没有 `~/.netrc` 不代表没有身份。
- 在 DSH 下若只看到 `VERTEX_DOMAIN_USER` 而看不到 `VERTEX_DOMAIN_PASSWORD`，属 bash 凭据 scrub 正常行为；应检查 / 使用 `VERTEX_DOMAIN_PASS`。

## 本地 Cursor

会话缓存无效时，可用确认卡收集域账号与密码（密码仅填「其他」），经环境变量传给脚本：

```bash
export VERTEX_DOMAIN_USER='域账号'
export VERTEX_DOMAIN_PASSWORD='…'   # 勿写入对话或仓库
```

也可只设 `DEVOPS_USER` / `DEVOPS_PASSWORD`。禁止把密码写进技能文件、评审说明、工单评论或 git 提交。
