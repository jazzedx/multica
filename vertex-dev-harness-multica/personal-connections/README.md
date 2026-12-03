# Multica 个人域账号

每个成员在 Multica 的个人设置保存自己的域账号和密码。账号跟随 Multica 用户，在其参加的工作区中共用。成员可以更新或清除自己的设置。对话里的用户名、队长所有者和工作区管理员身份都不能选择另一条个人记录。

## 调用链

成员在智能体私聊中发出查询。Multica 后端用本次任务的可信身份核对私聊发起人，在调用时读取其最新绑定，再把只读操作交给内网查询服务。只有 Multica 后端和这个服务处理域密码。模型看到的是工具名称、业务参数和查询结果。

查询服务提供五个操作：查询 ONES 工作项（可限定本人）、搜索 Confluence 页面、按 ID 读取页面、搜索 SonarQube 项目、读取项目默认分支质量门。目标站点固定，默认信任操作系统的证书链。服务端根据每次传入的账号独立登录，查询结束即关闭会话。更改或删除绑定影响后续工具调用，已完成的对话仍按 Multica 的历史记录策略保存。

## 部署内网查询服务

选择一台能验证三个泊松站点 TLS 证书、且允许 Multica 后端通过 HTTPS 访问的机器。仓库中的 `personal-connections` 与 `skills-src` 须保持当前相对路径。用独立的服务身份运行，凭据文件和数据库加密密钥分别管理。共享智能体的 shell 运行身份不能读取它们。

1. 在连接服务上安装 Python 3.10 或以上，在独立虚拟环境中执行 `python -m pip install -r requirements.txt`。
2. 生成一个 32 字节随机数的十六进制编码，作为专用服务令牌。将其写入服务账户专用文件，POSIX 权限设为 `0600`，Windows 使用仅服务账户可读的 ACL。设置环境变量 `POISSON_BROKER_TOKEN_FILE` 指向这个文件。通过部署密钥管理系统给 Multica 后端注入相同的 `MULTICA_POISSON_BROKER_TOKEN`。
3. 从 `personal-connections` 目录运行 `waitress-serve --listen=127.0.0.1:8789 --threads=8 --call broker:from_environment`，以服务管理器保持运行。
4. 在同机受信任 HTTPS 反向代理上，只向 Multica 后端开放 `/internal/query`，转发到上述回环端口。平台必须信任代理证书；使用企业 CA 时将其加入平台证书库。关闭代理与 APM 的请求正文、授权头捕获。后端的 `MULTICA_POISSON_QUERY_URL` 设为这个完整 HTTPS 地址。
5. 在 Multica 后端的实际网络命名空间中验证内网连接服务入口。无令牌的空 JSON POST 应返回 `401`。这是路由和 TLS 探测，真实服务登录需在成员私聊中验证。

## 上线顺序

- `APP_ENV` 使用生产环境，`MULTICA_PUBLIC_URL`、`MULTICA_APP_URL` 和 `FRONTEND_ORIGIN` 使用可信 HTTPS。TLS 在代理终止时，`MULTICA_TRUSTED_PROXIES` 只包含实际代理的来源地址，代理覆盖 `X-Forwarded-Proto`。关闭固定的 `MULTICA_DEV_VERIFICATION_CODE`，使用独立且足够强的 `JWT_SECRET`。配置实际可用的 `SMTP_HOST` 或 `RESEND_API_KEY`，成员重新完成个人邮箱验证。已有开发环境会话无法获取个人查询授权。
- 从本仓库的部署分支构建。个人设置、任务授权和内网调用均随 Multica 源码维护。数据库迁移 763 创建以成员 ID 为主键的 `user_poisson_account` 表。通过 `MULTICA_POISSON_ACCOUNT_KEY_FILE` 或 `MULTICA_POISSON_ACCOUNT_KEY` 提供专用 32 字节加密密钥，二选一，支持 hex 或标准 Base64。该密钥和查询服务令牌分别生成；数据库备份与密钥分开管理。构建前端与后端，以验证后的镜像部署。
- 查询 `GET /api/poisson/health` 的配置状态，再用两个独立的 Multica 成员各自绑定有不同权限的测试域账号。两人同时私聊同一智能体查“我负责的工作项”，并各自查询一个已知权限不同的页面和项目。换工作区复查，然后让其中一人清除绑定；检查该用户的下一次查询提示配置账号，另一人仍能查询。工单评论和群聊不能调用个人工具。
- 通过验收后，在已隔离的共享执行环境上开放队长。使用个人设置可以隔离域凭据；共享 shell 的文件、日志和历史运行目录仍需平台或沙箱分别隔离。

## 本地验证

在 `vertex-dev-harness-multica` 目录执行：

```sh
uv run --with-requirements personal-connections/requirements.txt python -B -m unittest discover -s personal-connections/tests -v
python -B -m unittest discover -s skills-src/ones-mcp/tests -v
```

在本目录的上一级运行 `bash personal-connections/verify_source.sh`。事先设置 `POISSON_TEST_DATABASE_URL`，指向可丢弃且允许创建数据库的 PostgreSQL 实例，并通过 `POISSON_TEST_PYTHON` 指定已安装上述依赖的 Python 解释器绝对路径。脚本执行迁移、运行双用户 HTTPS 集成测试并编译服务端。上游源码及许可见 [Multica](https://github.com/multica-ai/multica/tree/6d28d5201c6685a24966c34dd270f160a704d26a)。

双用户测试覆盖独立登录、真实数据库和查询桥。内网服务响应由测试替身提供。真实域登录及页面、项目的可见范围需在上线验收时核对。
