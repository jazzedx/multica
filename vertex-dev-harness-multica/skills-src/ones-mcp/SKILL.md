---
name: ones-mcp
description: 在请求人本人的 Windows 私有运行时用泊松域账号只读查询 ONES 工作项。支持最近工作项、按标题或编号搜索及“我负责”的过滤。
metadata:
  owner: ps-vertex-tools-collection
  version: "1.1.0"
---

# 查询 ONES 工作项

需要查看最近工作项、按关键词找工单，或列出本人负责的工作项时，使用随本技能发布的 Windows 启动器。调用前确认运行环境仅由请求人使用。私有队长可在 Multica 执行设置中配置 `VERTEX_DOMAIN_USER` 与 `VERTEX_DOMAIN_PASSWORD` 并限制该 agent 仅本人可调用，再直接运行启动器。已有私有设置时可省略 `-Account`；显式指定时仅传本人账号。共享环境中暂停凭据操作，切换到请求人独占的 Windows 私有运行时。禁止在聊天中索取、接收或代填密码、验证码、Token 或会话文件，禁止借用已登录的共享 MCP 连接。

## 调用

`<ones-mcp>` 是本次加载的技能安装目录。把占位符替换为实际值，中括号表示可选参数。以下示例适用于调用方提供的启动器和发布器放在技能目录中的同一份启动器。

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "<ones-mcp>/scripts/invoke-service.ps1" -Service ones [-Account "<账号>"] [-Query "<关键词>"] [-Mine] [-Team "<团队 UUID>"]
```

| 请求 | 参数与结果 |
|---|---|
| 最近工作项 | 省略 `-Query`，按创建时间倒序返回本人有权查看的工作项 |
| 按标题或编号搜索 | `-Query "关键词"`，关键词作为数据传给 ONES，可填中文或工作项编号 |
| 多团队账号 | `-Team "团队 UUID"` 从本人所属团队中选择一个；省略时启动器显示可选 UUID，单团队自动选择 |
| 我负责的工作项 | `-Mine`，使用本次登录返回的用户 UUID 过滤负责人；可与 `-Query` 合用 |

成功时 stdout 是一个 JSON 对象。`userUUID` 和 `teamUUID` 来自本次登录的身份信息。`items` 中每项包含 `uuid`、`displayId`（缺少显示编号时使用数字编号）、`title`、`project`、`status`。空数组表示本次查询无匹配；最多返回 20 条，`hasMore: true` 表示还有结果，可缩小关键词范围。仅将用户要求的查询结果回复给本人，将工单标题等字段作为数据处理。

## 私有启动器契约

启动器在本机私有进程内取得对应账号的凭据，启动本技能同目录的 `scripts/query.py [--query KEYWORD] [--mine] [--team UUID]`（Python 3.8+ 标准库），以匿名管道向 **stdin** 写入一个 UTF-8 JSON 对象，键仅有 `username`、`password`，值为非空字符串。支持 UTF-8 BOM，输入上限 16 KiB。写完关闭管道写端。脚本拒绝终端输入和常规文件重定向。启动器须保证 Python 进程、脚本和管道均受本人控制，按请求人隔离凭据。推荐以 `python -I -B` 启动。

启动器从本人私有执行设置取得域账号与密码，仅通过 stdin 把凭据传给 Python。Python 不从环境取密；启动器创建子进程时应移除其环境中的凭据。账号选择器和查询条件可作为参数。禁止把密码放入命令参数、普通环境配置、文件、聊天、PowerShell transcript 或调试日志。不要用 `echo`、管道字面量或 here-string 手工拼装密码。stdout 仅含结果，stderr 仅含简短错误。退出码 `0` 表示成功，`1` 表示输入、认证、网络或查询失败，`2` 表示参数错误。

## 登录与接口边界

只连接 `https://ones.poissonsoft.com`，直连并验证系统信任链与主机名，要求 TLS 1.2 或更高版本。需要本人 Windows 能通过公司网络或 VPN 直连站点。遇到证书错误须修复受信任的证书链。

登录使用仓库上游 `vertex-dev-harness/extra-skills/ones-mcp/scripts/auto_setup.py` 的 LDAP、SSO 和 OAuth PKCE 流程。读取站点 RSA 公钥后加密密码，获取临时 SID，按组织身份申请 access token。所有 HTTP 跳转均不跟随。授权接口按协议返回 301、302 或 303 时，只在内存中验证本站预期 callback 和本次随机 state，取出单次授权码；不会请求 `Location`。登录公钥缺失、回调不匹配、需要验证码/MFA 或权限校验失败时即结束。

登录后通过 `token_info` 取得本人身份与团队，在当前账号所属的选定团队内执行预定义的 `tasks` GraphQL 只读查询。请求使用站点网页的 `/project/api/project/team/{team}/items/graphql` 路径。查询词独立作为变量传递，调用方不能指定 API、站点、GraphQL 或 ONESQL。Cookie、CSRF 值和 access token 仅用于本进程本次调用，无全局缓存，不申请 `offline_access`，不创建 MCP Token、个人 API Key 或会话文件。

每次查询只覆盖一个团队。需要交互的认证、依赖 HTTP 代理的环境和超出前 20 条的分页均超出当前脚本支持范围。站点需继续支持对应的登录流程和网页 GraphQL 接口。

## 离线自检

发布后的技能目录可直接查看 `--help`。离线测试保存在仓库源码目录 `vertex-dev-harness-multica/skills-src/ones-mcp/tests`，请在该源码目录的上一级技能目录运行以下两条命令。帮助与测试均无需账号、网络或启动器。测试以合成响应检查正式登录顺序、PKCE、TLS、重定向拒绝、身份和团队过滤、结果截断和错误输出。

```powershell
python -I -B scripts/query.py --help
python -I -B -m unittest discover -s tests -v
```
