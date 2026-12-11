# 从外部知识库同步

知识库（Docs）可以单向镜像一个外部 Wiki：Confluence 空间或页面子树、ONES Wiki 空间。外部服务是唯一的作者——远程页面的文字、图片和附件会被复制成 Multica 文档；本地对同步文档的修改会在下一次同步时被覆盖，本地删除的文档在下次同步时会被重新创建。

## 配置

1. 在「设置 → 连接与扩展 → MCP」新建一个 MCP 资源：
   - 服务选择 `confluence`（Confluence）或 `ones-wiki`（ONES Wiki）；
   - 绑定一个已上线的工作区中转站；
   - 认证方式选择按成员（`personal`），工具至少放行 `confluence_sync_pages`、`confluence_sync_page`、`confluence_sync_attachment`，ONES 需要 `wiki_read_page_tree`、`wiki_read_page`。
2. 每位发起同步的成员在个人设置中绑定自己的域账号，并用原账号在站端完成一次 MCP 探测，确认工具列表可用。
3. 打开「知识库 → 新建菜单 → 从外部知识库同步」，填写来源名称、服务、MCP 资源、空间和可选的起始页面，选择同步到的目标目录后保存。保存会立即启动第一次同步。

只有工作区 owner 或 admin 可以新增来源；来源创建者或 owner/admin 可以修改、删除和手动触发同步。同步始终使用来源创建者的域账号读取外部内容。

## 同步规则

- 每个远程页面生成一个文档。有子页面的页面额外生成一个同名目录，子页面放在该目录中，从而保留远程的目录结构。
- 内容以 Markdown 保存。Confluence 的 storage 格式会转换为 Markdown：标题、列表、表格、代码块、提示框、任务列表、页面链接、附件图片。
- 图片与附件：Confluence 附件经中转站下载（单个附件上限 1 MiB），作为工作区附件保存后以稳定的 `/api/attachments/<id>/download` 链接写入正文；标题同名的附件按文件名匹配。ONES 页面的图片和文件保留远程可访问的外链。
- 增量同步按正文与标题的 SHA-256 比较，未变化的页面不产生新版本。
- 远程页面被删除时，本地对应文档会被删除；由同步创建的目录在清空后一并删除。
- 单次同步最多处理 5000 个页面，正文上限 2 MiB；单页失败不会中断整次同步，结果记为「部分同步」并保留错误信息。

## 依赖与限制

- ONES Wiki 的目录树读取需要站端安装 `ones-mcp-plus==0.5.0`（见 [工作区中转站部署](workspace-relay.zh.md)）。未安装时同步会返回明确的错误提示。ONES Wiki 页面正文按协作块转换为 Markdown，未知块类型保留其文本。
- 只支持单向同步；Multica 这边的改动不会写回外部知识库。
- 同步在后台执行，进度和结果通过来源列表查看。进程重启会中断进行中的同步，超过两小时仍为「运行中」的记录会被视为中断并允许重新发起。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/docs/sync/sources` | 列出工作区的同步来源与最近一次运行结果 |
| POST | `/api/docs/sync/sources` | 新增来源（owner/admin） |
| PATCH | `/api/docs/sync/sources/{id}` | 修改名称、空间、起始页面、目标目录或启用状态 |
| DELETE | `/api/docs/sync/sources/{id}` | 移除来源，已生成的文档保留 |
| POST | `/api/docs/sync/sources/{id}/run` | 触发一次同步，返回运行记录 |
| GET | `/api/docs/sync/sources/{id}/runs` | 查看最近的运行记录 |
