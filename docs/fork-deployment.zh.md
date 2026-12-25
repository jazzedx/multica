# 私有部署的开关

二开只在企业内部以网页端运行。上游面向公开产品的入口不是删掉，而是关掉：代码和上游一致，
关与不关由下面两处决定。合并上游版本时，这些入口背后的代码不会产生冲突。
合并的步骤和每种裁剪靠什么守住，见 [合并上游版本](upstream-merge.zh.md)。

## 网页端：`apps/web/platform/deployment.ts`

这个文件在页面渲染前执行一次，把 `@multica/core/deployment` 里的开关设成私有部署的取值。
开关默认全开，也就是上游的样子；共享组件的测试不经过这个文件，所以上游的测试不用为二开改写。

| 开关 | 关掉后不再出现 |
| --- | --- |
| `marketing` | 更新日志、Discord、GitHub 标星、标星提示、新版本公告、注册来源问卷 |
| `desktopApp` | 下载桌面端的提示、"在桌面端打开"、登录页的桌面端下载链接 |
| `hostedRuntimes` | Qoder 等厂商托管的运行时，以及"即将推出"的云端服务 |
| `channels` | 列表以外的消息渠道；现在只有 `lark`（飞书） |

要重新开放某一项，改这个文件里对应的值即可。新增入口时，在渲染入口的地方读
`deploymentOffers()`，不要删上游的组件。

## 服务端：`server/cmd/server/deployment.go`

由 `main` 在启动时应用，路由表、处理函数和它们的测试保持上游原样。

- **环境变量默认值**：`DO_NOT_TRACK=1`、`ANALYTICS_DISABLED=true`。上游的自托管遥测默认开启并发往
  Multica 的收集端，这里默认关闭；运维显式把变量设成 `0` 或 `false` 才会打开。
  另有 `ALLOW_PRIVATE_CLI_CALLBACK=true`：上游从 v0.14.0 起默认只允许命令行的浏览器登录回到本机地址，
  内网其他电脑上的命令行（回调地址是它自己的内网 IP）会被网页端拒绝。私有部署本来就用内网地址访问，
  所以默认放开 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`；运维设成 `false` 即恢复上游的默认，
  此时其他电脑改用 `multica login --token`。
- **不提供的路由**：路由照常注册，请求到达时返回 404。按路由模式匹配而不是按请求路径匹配，
  所以名字恰好叫 `slack` 的工作区不受影响，上游在同一类下新增的路由也会自动关闭。
  - 路径段为 `slack`、`dingtalk`、`wecom`、`weixin`、`telegram`、`qoder` 的路由；
  - `/api/cloud-billing`、`/api/cloud-subscriptions`、`/api/webhooks/stripe`、
    `/api/contact-sales` 及其下的路由。

  `deployment_routes_fork_test.go` 遍历真实的路由表：安装、绑定、回调类路由里出现的渠道或厂商，
  除了白名单（飞书等）都必须关掉；路径里带计费、销售、推广字样的路由要么关掉，要么写明理由放行；
  关闭清单里的每一项都要还能匹配到路由，上游改名会被发现。

## 上游自带开关、二开不用改的

- 计费界面由功能开关 `billing_workspace_subscriptions` 控制，插件目录由 `plugins_v1` 控制，
  Composio 应用由 `composio_mcp_apps` 控制，都默认关闭。上游一旦改成默认开启或去掉开关，
  `server/internal/featureflags/keys_fork_test.go` 会失败或编译不过。
- 前端埋点在服务端不返回 PostHog 密钥时不初始化；Google Analytics 只有设置了
  `GOOGLE_ANALYTICS_ID` 才加载。

## 仍然直接删除的

- 营销页（`apps/web/app/(landing)`、`apps/web/features/landing`）：带上游品牌和对外内容。
- 商业许可证目录 `server/ee`、`packages/ee`。

完整清单和理由在 `scripts/vertex/trims.json`，`pnpm test:scripts` 检查它们没有回来。

## 分离服务器看板和任务的 SSH 授权

直连 SSH 的服务器可以为看板单独设置只读密钥。定时采集和看板刷新使用该密钥。连接测试和任务执行仍使用工作区保存的账号。未配置独立密钥的服务器保持原有行为。

在目标主机上为采集创建专用普通账号，每台主机生成独立的密钥对。将公钥限制为仅允许后端来源、禁止转发和交互登录、强制执行固定的只读采集程序。程序只接受与 `server/internal/serverconn/sample.go` 中 `sampleCommand` 完全一致的请求，其他命令一律拒绝。只允许读取所需的容器列表和端口信息，避免给账号授予 Docker 管理权限。修改采集命令时，同步检查目标主机的限制。

将配置文件放在仓库外，仅允许服务账号读取。通用部署用 `MULTICA_SSH_SAMPLER_CONFIG` 指定服务端文件路径。使用 `docker-compose.vertex-harness.yml` 时，部署前准备好宿主机文件 `/etc/multica/ssh-samplers.json`，也可以通过 `MULTICA_SSH_SAMPLER_FILE` 指定其他路径。文件以只读方式挂载，权限设为 0600。

配置是非空的 JSON 数组。每项包含 `workspace_id`、`server_id`、`host`、`port`（数字）、`host_fingerprint`、`username`（采集账号）和 `private_key`（私钥文本）。前五项应与工作区记录一致。配置无效时服务拒绝启动。目标变化、改走中转或密钥失效时，采集会失败，系统不会改用任务账号重试。更新文件后重新部署，核对连续两次采集和目标机的登录记录。

## 核对发布目录

使用双环境发布脚本时，`/var/lib/multica-release/current` 指向验收通过的版本，`previous` 指向切换前的版本。可以用 `VERTEX_RELEASE_STATE` 指定其他受保护的绝对路径。清理旧目录前，核实这两个链接、当前服务实际挂载的目录及未提交的内容。首次使用前的历史版本可能没有链接记录。
