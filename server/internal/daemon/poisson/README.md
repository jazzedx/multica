# Multica 成员私聊工具

成员在个人设置保存、更新或清除自己的泊松域账号。绑定以 Multica 用户 ID 为主键，在该成员加入的工作区共用。只有经过网页会话验证的本人直接私聊可以调用。每次工具调用重新读取绑定，解除绑定后，已领取的任务也无法再次使用该账号。

## 从私聊到 YRF13311B

1. Multica 为合格的私聊任务提供 `poisson-services` MCP 工具。后端核对任务、成员、工作区、智能体和运行时，再读取发起人的绑定。
2. 请求经 YRF13311B 已有 daemon 的认证出站连接抵达 Windows。daemon 按次直接启动私有 `runtime_helper.py`，将一次操作和当前成员账号写入匿名 stdin 管道，关闭写端。成员密码不进入命令行、环境或聊天。helper 输出一个 JSON 结果后退出。模型只能看到工具参数和业务结果。
3. ONES 工作项、Confluence 页面、SonarQube 项目及质量门、公司 GitLab 均由 YRF13311B 直接通过 TLS 访问。每次操作独立认证。daemon 超时、断线或权限不足时调用失败。

## 部署与验收

- 在 Multica 生产配置中设置可信的 HTTPS 公开地址和前端来源。TLS 终止代理须覆盖 `X-Forwarded-Proto`，并把 `MULTICA_TRUSTED_PROXIES` 限制在实际代理。使用独立 `JWT_SECRET`。成员需通过 Multica 的交互式网页登录，在 HTTPS 个人设置中绑定域账号。
- 执行数据库迁移。迁移 90763 创建 `user_poisson_account`。通过 `MULTICA_POISSON_ACCOUNT_KEY_FILE` 或 `MULTICA_POISSON_ACCOUNT_KEY` 提供专用 32 字节密钥，支持 hex 和标准 Base64。将数据库备份和加密密钥分开保管。
- 在后端固定 YRF13311B 的一个 runtime UUID 作为查询出口。跨工作区使用时，daemon 以同一成员的凭据在各工作区注册，并在通过主机密钥验证的同一条 WSS 连接上订阅出口和任务的 runtime UUID。服务端在每次调用时核对这两个注册的 daemon ID、所有者及其工作区成员资格。单工作区 daemon token 仅适用于所属工作区。需要同步时另设 `MULTICA_POISSON_SYNC_AGENT_ID` 为代码同步智能体的 UUID。`GET /api/poisson/health` 可核对配置，站点连通性和成员真实权限需通过私聊验收。
- daemon 使用本目录的 `runtime_helper.py` 处理单次调用。与其一同分发 `gitlab_sync.py`、`query_tools.py` 和 `adapters/`，使用按 `requirements.txt` 安装依赖的私有 Python 解释器。运行账户必须信任公司 TLS 证书。把解释器、辅助模块、源仓令牌和子进程管道与模型终端账户隔离。安装路径和工作目录由管理员控制。
- daemon 使用固定解释器及脚本绝对路径，按 `python -I -B <脚本>` 启动。stdin 至多 32 KiB，stdout 至多 2 MiB。错误退出不得向模型返回 stderr；日志、APM 和崩溃转储不得收录凭据或请求正文。
- 用两名有不同权限的成员并发查询自己的工作项、页面和项目，检查换绑与解绑。运行时断线、错误 runtime、工单评论、频道和未完成交互式网页登录的调用者都应无法借用个人账号。

## GitLab 同步

`gitlab_sync_preview` 读取 `Vertex-Harness/ps-vertex-solution` 已合入 `main` 的双亲 merge commit，逐组件列出增删改、GitLab 基线、目标个人分支和预计提交 SHA。本人在同一网页私聊另发 `CONFIRM GITLAB SYNC <摘要>` 后，`gitlab_sync_publish` 才能创建个人分支并回读远端 SHA。每次确认只消费一次。现有分支必须精确匹配，冲突、非普通文件和超限内容需人工处理。评审、构建及合入另行授权。

配置仅记载 Gitea 的明文站点 `http://115.120.248.11:3300`。YRF13311B 的站点批准私有 Gitea API 入口待提供并验证。就绪前保持 `POISSON_SYNC_GITEA_ORIGIN` 未设置。可接受的入口是获准的 HTTPS 根地址，或由既有受信 SSH 连接独占的 `http://127.0.0.1:<端口>`。回环转发需固定 SSH 主机密钥，并保证隧道断开时端口不能被其他进程接管。私有源仓使用 HTTPS 根地址时，可通过 `POISSON_SYNC_GITEA_TOKEN_FILE` 指定只读令牌文件，Windows ACL 仅授权受信 daemon 账户。使用回环入口时须留空该配置。成员 GitLab 账号仅用于公司 GitLab。

上线前核对六个固定目标项目对 OAuth 密码授权、`read_api`、`read_repository`、`write_repository`、撤销和 Git smart HTTP 的支持。工具通过 upload-pack 校验基线树，通过 receive-pack 发布个人分支。管理员需核验项目分支保护、服务端 hooks 和 `[skip ci]` 策略。

## 本地验证

在本目录执行以下命令。

```sh
python -B -m unittest discover -s tests -v
```

测试使用已安装固定依赖的 Python 及本地 Git。完整服务端验证使用可丢弃且允许创建数据库的 PostgreSQL。设置 `POISSON_TEST_DATABASE_URL` 和 `POISSON_TEST_PYTHON`（已安装依赖的解释器绝对路径），运行 `bash verify_source.sh`。测试脚本执行迁移、账号与私聊授权测试、双成员集成测试和 Go 服务端构建。
