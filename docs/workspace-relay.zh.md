# 工作区中转站部署

## 路由

当前版本由一个 API 进程持有中转站的控制 WebSocket、待接入的调用和数据 WebSocket。最简单的部署是把中转站功能交给一个 API 实例。反向代理需要支持 WebSocket 升级、流式请求和响应，并为长期连接保留超过 90 秒的空闲超时。中转站客户端使用 HTTPS 注册、WSS 连接，服务端签发的任务 Git 地址也要求 HTTPS。

在多副本部署中，以下流量必须到达同一个持有控制连接的进程：

- 中转站客户端控制 `/api/relay/connect` 与数据 `/api/relay/calls/*`
- 工作区成员的 `/api/workspaces/*/vcs/connections/*/projects` 和 `/api/workspaces/*/vcs/connections/*/git/*`
- 任务 Git `/api/relay/git/*` 与 MCP `/api/relay/mcp/*`
- 服务器连接 `/api/workspaces/*/servers` 及其子路径。负责定时采样的 API 进程也需要能调用对应中转站；使用服务器中转时推荐单 API 实例部署。

单独按客户端 IP 或 Cookie 粘滞不能保证成员、任务和中转站客户端到达同一进程。PostgreSQL 保存中转站身份和当前会话编号，通知旧连接退出。其他进程收到调用时会返回中转站不可用错误。进程重启会中断进行中的调用，中转站客户端可使用原凭证重连。

## 注册与资源绑定

工作区 owner 或 admin 创建中转站，并将一次性、限时的注册码交给中转站客户端。注册成功后中转站客户端应持久保管返回的中转站凭证。撤销会使凭证失效，并关闭活动连接。中转站注册后即允许工作区连接，管理员可以绑定 GitLab、服务器和 MCP 服务器，站端清单里不需要为它们逐条登记；如需收紧，见下文「工作区连接」。只有在需要缩小 MCP 工具范围时，才需要在中转站绑定后取得该资源的 UUID 并写进站端清单。

进入工作区「设置 → 连接与扩展 → 中转站」，点击「注册中转站」。按站端操作系统选择安装指引，将安装、登记、后台启动三步命令依次复制到同一台主机执行。登记命令已包含当前服务器的 HTTPS 地址。在终端提示时粘贴登记码。站点上线后可关闭终端；关闭 WSL 发行版或主机会停止站端。已撤销的站点可从列表或详情中删除。若仍有关联资源，先到相应资源设置中更改绑定。

手工使用命名配置时，在站端用运行中转站的系统账号执行 `multica --profile station relay register --server-url https://multica.example.org`，在终端输入注册码。要在站端钉死某个目标时，GitLab 资源使用连接 UUID，四类 MCP 各用自己的 MCP 资源 UUID，两端使用相同值；未登记的资源按工作区连接处理。服务器连接的站端授权方式见下文「通过中转站连接内网服务器」。服务端的内置 MCP 资源选择 `relay-adapter`，填写对应的 `adapter` 名称。每个 MCP 资源可以独立选择 `fixed` 或 `personal`，包括 ONES Wiki。

升级已有中转站时，在列表点击**可升级**；版本未知时，点击**查看升级指令**。用原账号在站点主机执行安装命令，沿用原安装目录，再用原配置和原启动方式重启中转站进程，无需重新注册。列表会在站点重新连接并上报版本后更新。

### 工作区连接（注册后默认开启）

中转站注册成功即允许工作区连接，站端不需要额外配置。在工作区设置中新增 GitLab 连接，填写该连接专用的令牌并选择该中转站，即可访问绑定的实例：任务里 `git clone/fetch/pull/push` 走 Multica 代理的仓库地址，`multica repo pr` 管理合并请求，`multica repo api` 调用 GitLab REST API（`/api/v4`，创建或读取令牌、密钥、CI 变量与密文的接口除外），全部经该中转站以连接的身份执行。新增服务器时同样可直接绑定中转站，无需为每个目标编辑站端清单。首次使用 SSH 或 SFTP 时，将设置中显示的主机指纹与服务器管理员提供的值比对，核实后确认，无需预先写入 `known_hosts`。MCP 服务器同样开箱可用：在「设置 → 连接与扩展 → MCP」新建服务器并选择该中转站，站端按工作区给出的地址或内置适配器执行，不需要事先在站端清单里登记资源 UUID。站端清单仍然优先：登记了同一 UUID 的资源时以清单为准，工具范围也按清单限制。机构共享的个人凭据仍只发送到该中转站获授权的精确端点，详见下文「个人认证」。

如需关闭工作区连接，在中转站当前使用的配置目录中编辑 `relay/resources.json`，在与 `resources` 同级的位置设置 `"trust_workspace_connections": false`，保留已有条目，再按原启动方式重启一次中转站。

```json
{
  "trust_workspace_connections": false,
  "resources": []
}
```

关闭后中转站只服务于清单里显式写出的资源，工作区发起的 GitLab、服务器与 MCP 连接都会被拒绝，服务端会说明该设置已关闭。

## 安装站端程序和适配器

Linux 和 Windows 使用对应平台的 `multica` CLI。也可以用与 [Go 模块](../server/go.mod) 匹配的 Go 工具链从仓库根目录构建，Linux 执行 `go -C server build -o ../multica ./cmd/multica`，Windows 执行 `go -C server build -o ../multica.exe ./cmd/multica`。从构建目录调用本地产物时，分别使用 `./multica` 和 `./multica.exe`。

内置适配器还需要站端 Python 3.10+。适配器包（[poisson 目录](../server/internal/daemon/poisson/) 中的 [入口脚本](../server/internal/daemon/poisson/relay_mcp.py)、[工具描述](../server/internal/daemon/poisson/query_tools.py) 和 [adapters 子目录](../server/internal/daemon/poisson/adapters/)）已编入 `multica` 程序：资源省略 `bundle_dir` 时，中转站启动时把它解到 `relay/adapters-<内容摘要>/`，远程升级中转站即同时升级适配器。省略 `python` 时使用 `PATH` 上的 `python3`（Windows 为 `python`）。仍可用 `bundle_dir`、`python` 指定站端自备目录和解释器的**绝对路径**。中转站每次调用都会执行 `python -I -B <bundle_dir>/relay_mcp.py`。上游服务地址由适配器定义，部署前请核对站端到对应服务的网络和证书信任。

资源 `tools` 写 `["*"]` 表示放行该服务提供的全部工具，适配器新增工具后随升级直接可用；写具体名称则只放行所列工具。

### 中转站池与故障切换

工作区所有者和管理员可在**设置 → 中转站 → 中转站池设置**中集中设置中转站池的主站和备用站（最多 8 个）。只有一个站点时，池中只有主站；有两个及以上站点时，可以设置主备关系，所有使用中转模式或自适应模式的服务都会连接这个中转站池，不再为每项服务单独选站。尚未保存池配置时，每项连接以自身绑定的中转站作为只含一个主站的池，仍按同一池路径选站。普通成员直接使用服务，无需选站。Multica 会根据各站访问该服务的情况、响应时间和负载自动选站，条件相同时优先使用主站。网络故障时，只有可安全重复的读取才会换站重试。写入操作和权限被拒的请求不会换站重试。

每项连接统一使用**连接模式**：

- **自适应**：优先直连目标服务；直连无法访问时自动通过中转站池转发，适用于服务器与智能体运行环境处于不同网络的场景。
- **中转**：始终通过中转站池转发。
- **直连**：不经过中转站。

- 要更换某项服务的主站，选择已获批准、在线且未暂停的备用站，点击**设为主站**。原主站自动变为备用站。下一次符合条件的请求优先使用新主站，此后继续自动选站。连接最初绑定的站点作为备用站时不能取消勾选，可以重新设为主站。仅限指定站点的授权始终留在原站。
- **最近使用**显示上一次成功处理该服务请求的站点和时间。这条记录只临时保留，服务重启后可能为空。
- 维护站点前，点击**暂停使用**。整个工作区都会停止向该站发送新的服务请求，正在进行的传输不受影响。若没有其他获授权的站点可用，新请求会失败。维护结束后，点击**恢复使用**。直连的 Gitea 等服务不受影响。

管理员可在**设置 → 服务器**中为 SSH、SFTP、FTP 和 Telnet 连接选择中转站或直连。通过中转站连接时，中转站池中的主站和备用站按顺序使用。编辑连接后，请重新确认凭据。

管理员添加备用站前，应确认站点能访问相同的目标，且允许使用相同的工具和账号。添加后，该站可以接收这项服务允许转发的凭据。新注册的站点不会自动取得其他服务的访问权。在服务的访问设置中更改绑定站点、连接凭据或工具配置后，请重新选择可信的备用站。在中转站页面互换主备会保留其他备用站。

- 只选择当前工作区中已获授权、在线且未暂停的站点。暂停期间仍可管理站点。撤销连接最初绑定的站点会停用整条连接，即使该站目前是备用站。要删除已撤销的站点记录，先解除引用该站的所有绑定。
- 每个服务单独记录请求结果、响应时间和进行中的请求数。网络故障发生后，优先使用其他可用站点，30 秒后可通过下一次安全读取重新尝试。连续失败的读取最多尝试三个站点。管理页显示当前服务进程观测到的最近切换，重启后重新统计。服务日志记录配置变更和每次成功切换。
- GitLab 看板、可重复的 Git 查询、受支持的个人工具查询和已确认主机指纹的 SSH、SFTP 读取可使用备用站。推送、创建、执行命令和结果不明的写入不会自动重发。访问被拒时保留原错误。
- 个人 ONES 授权、站端固定账号和需要原站操作记录的 Wiki 写入仍使用原站。可通过 ONES Wiki 和 Confluence 工具查询知识库。旧版独立文档同步已停用。

### 各服务的工具

适配器以请求成员自己的域账号登录各服务，权限等同本人。

| 服务 | 工具来源 | 数量 | 站端前提 |
| --- | --- | ---: | --- |
| ONES | 代理 ONES 官方 `/mcp` 全部工具（工作项、流转、迭代、测试用例、工时、知识库等）；站端用域账号登录后按 `ones-mcp-plus` 同样方式签发一枚 MCP Token，官方 `/mcp` 只接受这种 Token，网页登录的访问令牌会被拒（HTTP 401） | 官方（2026-12 为 71） | 站端可访问 ONES，成员在「已授权 MCP 客户端」可用 |
| ONES Wiki | 内置页面读写、目录读取、移动与上传；安装 `ones-mcp-plus==0.5.0` 时委托该包 | 9 | 见下文 |
| Confluence | 每次调用以域账号启动 `mcp-atlassian==0.24.1`（读写页面、评论、标签、附件上传下载、权限等） | 35 | 站端安装 `uv`（`uvx` 在 `PATH` 或 `~/.local/bin`），首次运行需能下载该包 |
| SonarQube | 内置，按官方 SonarQube MCP 的工具名和参数实现于 Web API：项目、分支、PR、问题与状态、安全热点与状态、质量门、规则、度量、覆盖率、重复代码 | 17 + 2 | 站端可访问 SonarQube |

数量按「该服务自己的工具集」计。内置的 `ones_search_tasks`、`confluence_search_pages` 和两个知识库同步读取只在对应上游不可用时顶替，上游可用时不显示，因此客户端看到的数字与 ONES、Confluence 自身一致。ONES Wiki 显示 `ones-mcp-plus` 的 9 个工具名：未安装该包时由内置实现提供目录读取、移动与上传，装上 `ones-mcp-plus==0.5.0` 后委托该包；内置的建页与空间列举仍可调用，但不计入。

Confluence 中读取站端本机文件路径的附件上传会让远端调用方把中转站自身的文件（包括中转站凭据）发布到 Wiki，因此 `confluence_upload_attachment` 只保留 `content_base64` 形式，`confluence_upload_attachments` 改用 `files` 数组（每项为 `filename` 与 `content_base64`），逐文件经 base64 上传，不读取站端路径。SonarQube 官方的 `analyze_code_snippet` 需要本地分析器，未提供；内置多出的两个（项目搜索、质量门）与官方同名工具重复。上游不可用时工具列表退回内置工具，并多出 `ones_official_status` 或 `confluence_full_status`，调用即可看到原因。

### 选择 Wiki 能力

表中为 ONES Wiki 放行全部工具时的数量。只需轻量功能时，可使用新建的 Python 3.11+ 虚拟环境，跳过下面的 wheel 安装。完整版需要发行方或站点批准的制品库提供 `ones_mcp_plus-0.5.0-py3-none-any.whl`。部署只使用该发行包及其依赖，Multica 仓库提供适配器。部署流程不需要发布或安装 Skill。

**准备离线制品。** 在与站端操作系统、架构和 Python 版本匹配的备包机上，按发行方提供的 SHA-256 清单核对扩展 wheel。可使用 Linux 的 `sha256sum` 或 PowerShell 的 `Get-FileHash -Algorithm SHA256`。用配置了受信任依赖索引的同版本 Python 收集全部依赖 wheel，将生成的 `wheelhouse` 和校验清单交给站端。以下命令假定发行包已放在当前目录的 `release` 下。

```shell
python -m pip download --only-binary=:all: --dest wheelhouse ./release/ones_mcp_plus-0.5.0-py3-none-any.whl
```

**安装到指定解释器。** 以下命令从仓库根目录执行，在当前目录新建 `.relay-venv`。`wheelhouse` 由备包机提供。站端使用匹配平台的文件，按清单校验后离线安装。`pip check` 检查传递依赖，随后的命令检查包版本、关键接口，以及模块是否位于这个虚拟环境。指向开发机源码目录的 editable 安装无法通过最后一项检查。

Linux 示例：

```sh
python3.11 -m venv .relay-venv
PY="$(pwd)/.relay-venv/bin/python"
BUNDLE="$(pwd)/server/internal/daemon/poisson"
"$PY" -m pip install --no-index --only-binary=:all: --find-links ./wheelhouse ./wheelhouse/ones_mcp_plus-0.5.0-py3-none-any.whl
"$PY" -m pip check
"$PY" -I -B -c "import sys; from pathlib import Path; from importlib.metadata import version; from ones_mcp_plus import service; from ones_mcp_plus.service import EditorService; from ones_mcp_plus.movement import PageMovementService; assert version('ones-mcp-plus') == '0.5.0' and Path(service.__file__).resolve().is_relative_to(Path(sys.prefix).resolve())"
```

Windows PowerShell 示例：

```powershell
py -3.11 -m venv .relay-venv
$py = (Resolve-Path .relay-venv/Scripts/python.exe).Path
$bundle = (Resolve-Path server/internal/daemon/poisson).Path
& $py -m pip install --no-index --only-binary=:all: --find-links ./wheelhouse ./wheelhouse/ones_mcp_plus-0.5.0-py3-none-any.whl
& $py -m pip check
& $py -I -B -c "import sys; from pathlib import Path; from importlib.metadata import version; from ones_mcp_plus import service; from ones_mcp_plus.service import EditorService; from ones_mcp_plus.movement import PageMovementService; assert version('ones-mcp-plus') == '0.5.0' and Path(service.__file__).resolve().is_relative_to(Path(sys.prefix).resolve())"
```

**离线核对发现结果。** 在同一终端发出 `tools/list`。这里的空账号字段仅用于查询本地工具清单。Linux 可将结果交给同一解释器统计，Windows 可用 PowerShell 解析 JSON。

```sh
printf '%s' '{"adapter":"ones-wiki","username":"","secret":"","rpc":{"jsonrpc":"2.0","id":1,"method":"tools/list"}}' | "$PY" -I -B "$BUNDLE/relay_mcp.py" | "$PY" -c 'import json,sys; tools=json.load(sys.stdin)["result"]["tools"]; print(len(tools), *(t["name"] for t in tools))'
```

```powershell
$probe = '{"adapter":"ones-wiki","username":"","secret":"","rpc":{"jsonrpc":"2.0","id":1,"method":"tools/list"}}'
$list = ($probe | & $py -I -B "$bundle/relay_mcp.py") | ConvertFrom-Json
$list.result.tools.Count
$list.result.tools.name
```

轻量环境应返回 7 项，完整版应返回 11 项。若安装后仍返回 7 项，先检查资源使用的解释器、上面的版本及导入检查。站端探测成功后，实际 MCP 客户端只会看到资源 `tools` 放行的工具。

## 站端资源清单

默认 profile 的清单位于运行账号主目录下的 `.multica/relay/resources.json`，命名 profile `station` 使用 `.multica/profiles/station/relay/resources.json`。用下面的 JSON 作模板，替换五个示例 UUID、GitLab 地址，以及解释器和凭证文件的绝对路径。示例中 ONES、Confluence、SonarQube 使用内置适配器包和 `PATH` 上的 Python 并放行全部工具；ONES Wiki 指定装有 `ones-mcp-plus` 的虚拟环境（按上节命令建在 `/opt/multica`）。Windows 使用同一结构，可把路径写成 `C:/Multica/.relay-venv/Scripts/python.exe`、`C:/Multica/server/internal/daemon/poisson` 和运行账号私有目录中的凭证文件路径。JSON 不展开环境变量、波浪线或 shell 命令。

```json
{
  "resources": [
    {
      "id": "20000000-0000-4000-8000-000000000001", "kind": "gitlab",
      "target": "https://gitlab.example.org"
    },
    {
      "id": "20000000-0000-4000-8000-000000000002", "kind": "mcp", "adapter": "ones",
      "tools": ["*"]
    },
    {
      "id": "20000000-0000-4000-8000-000000000003", "kind": "mcp", "adapter": "ones-wiki",
      "python": "/opt/multica/.relay-venv/bin/python",
      "credential_file": "/var/lib/multica/credentials/wiki.json",
      "tools": [
        "wiki_tool_info", "wiki_list_spaces", "wiki_read_page", "wiki_create_page",
        "wiki_preview_edit", "wiki_edit_page", "wiki_operation_status",
        "wiki_read_page_tree", "wiki_move_page", "wiki_upload_file", "wiki_resume_upload"
      ]
    },
    {
      "id": "20000000-0000-4000-8000-000000000004", "kind": "mcp", "adapter": "confluence",
      "tools": ["*"]
    },
    {
      "id": "20000000-0000-4000-8000-000000000005", "kind": "mcp", "adapter": "sonarqube",
      "tools": ["*"]
    }
  ]
}
```

模板中的 Wiki 使用固定账号，另外三个内置 MCP 资源使用个人账号。切换任何内置 MCP 到固定账号时，在服务端选择 `fixed`，在该资源增加 `credential_file`。文件由站端管理员创建，内容如下，部署时替换示例值。切换为 `personal` 时，在服务端选择个人身份，移除该资源的 `credential_file`，并配置下一节的服务端许可。GitLab 固定身份在工作区连接中配置访问令牌，个人模式使用成员自己的凭证。

```json
{"username":"example-service-account","secret":"REPLACE_WITH_UPSTREAM_SECRET"}
```

Linux 上以中转站账号持有 `relay` 私有目录及清单和凭证文件，目录使用 `0700`，文件使用 `0600`。Windows 上用运行中转站的账号创建文件，设置私有 DACL，仅给该账号、SYSTEM 和本机 Administrators 必需的访问权。站端读取配置后才接收调用；保存清单后，用注册时的 profile 重新启动 `multica --profile station relay run`。

### 通过中转站连接内网服务器

Multica API 用 `MULTICA_VCS_SECRET_KEY` 加密保存服务器凭据。部署管理员应为该实例持久配置此密钥（32 个随机字节，标准 Base64 编码）。API 重启或更换容器时需继续加载同一密钥，才能读取已保存的连接凭据。

使用独立的 SSH known_hosts 模式时，站点操作员可在 `relay/resources.json` 顶层设置 `"trust_ssh_known_hosts": true`。显式服务器资源优先。没有匹配的资源时，中转站只接受运行账号的 `~/.ssh/known_hosts` 中与目标主机和端口完全匹配的普通主机公钥。请通过服务器管理渠道核实公钥后再记录，非默认端口使用 `[host]:port`。新增或移除信任记录从下次连接起生效，无需重启中转站。

若使用固定资源模式，由站点管理员在 `resources` 数组中添加服务器，例如下面的 SFTP 连接。将示例主机、账号、目录和指纹换成实际值。指纹应通过服务器管理渠道独立核实。服务器条目的资源键由协议、主机、端口、用户名、认证方式和根目录共同确定，清单里省略 `id`。相同端点可在不同站点分别配置。

```json
{
  "kind": "server",
  "server": {
    "protocol": "sftp",
    "host": "files.example.org",
    "port": 22,
    "username": "reader",
    "auth_type": "private_key",
    "root_path": "/srv/multica",
    "host_fingerprint": "SHA256:<已核实的主机公钥指纹>"
  }
}
```

1. 修改 `relay/resources.json` 后，重新启动该 profile 的 `relay run`，确认工作区设置显示站点在线。
2. 在工作区的「设置 → 服务器」中新建或编辑连接，选择该中转站。填写目标、账号和凭据。对已获站端信任的 SSH 主机，新建或撤销工作区连接无需重启中转站。
3. 点击「测试连接」。若使用 known_hosts 模式且提示主机尚未受信任，请联系站点操作员核对主机和端口，记录可信公钥后再试。网页要求确认 SSH 或 SFTP 指纹时，对照管理员提供的指纹，核实后确认即可固定指纹并继续测试。看到连接成功后保存。
4. 打开连接详情查看状态采样。SSH 和 Telnet 提供既有的系统指标及有限的 `/proc` 读取，SFTP 和 FTP 提供传输连接状态及所配根目录内的只读访问。工作区中的其他服务器可以独立选择直连或不同中转站。

SSH 和 Telnet 的读目录为 `/proc`。SFTP 和 FTP 使用管理员指定的非根目录。FTP 和 Telnet 沿用原协议的明文认证，在受信任的内网使用。切换中转站时重新填写凭据，SSH 和 SFTP 还需核对该站点看到的主机指纹。站点断开后，新测试会失败；状态页可能暂时显示最近一次成功采样，核对采样时间及状态即可辨别。

### Wiki 调用约定

- 原生块编辑先用 `wiki_read_page` 并设置 `native=true`，将返回的 `base_revision` 用于预览或保存。同空间移动先用 `wiki_read_page_tree` 取得 `tree_revision`。
- 上传使用 `filename`（显示文件名）和 `content_base64`（标准 Base64）。解码后上限为 **512 KiB，即 524288 字节**。站端只接收调用方提供的字节。修改正文时需提供原生 `base_revision`。上传已成功但正文尚待保存时，`wiki_resume_upload` 使用原上传编号、当前阅读基线和新的保存编号。
- 写入中断时，用原 `request_id` 调用 `wiki_operation_status`。遇到重叠修改先确认差异，再基于新读取的版本提交。Wiki 按 ONES 验证的站点、组织、成员和团队管理记录。使用同一固定账号的调用共享该上游身份的记录。

## 个人认证

如需单独允许 Gitea 或 Forgejo 的备用站转发成员的代码仓令牌，可在部署环境中用 `MULTICA_RELAY_GIT_TOKEN_TARGETS` 指定站点和完整的 HTTPS 地址。例如 `{"00000000-0000-4000-8000-000000000001":["https://forge.example.org"]}`。该设置不支持通配符，不向其他服务开放域账号。管理员还需在工作区为对应连接选中备用站。

在 **Multica API 服务进程**设置 `MULTICA_RELAY_PERSONAL_TARGETS`，选择允许接收成员凭证的目标。JSON 对象的键是小写规范格式的中转站 UUID 或 `*`，数组元素是精确匹配的 HTTPS 目标地址或带 `adapter:` 前缀的内置适配器名。

内置适配器无需登记：注册到本站的中转站自带 ONES、ONES Wiki、Confluence、SonarQube 适配器，它们访问的站点由站端自己的适配器包决定，因此工作区选中某个适配器即可直接使用个人身份，新注册的中转站不需要在中转站那台机器上补清单，也不需要在这里加键。

由工作区设置决定的地址（GitLab 实例、自建 MCP 服务器的 HTTPS 地址）仍必须由部署侧列出，因为成员凭证最终发往的就是这个地址。用 `*` 作键可以一次覆盖本站已注册和以后注册的全部中转站，新增工作区就不用再改这个环境变量：

```json
{"*":["https://gl.poissonsoft.com","https://mcp.example.com/rpc"]}
```

如需只对某几台中转站放行，改用中转站 UUID 作键；某台中转站写了自己的一项时以该项为准，写成空数组即表示这台站不接受个人身份。修改后重启 API 服务以加载环境变量。

任务领取时，服务端返回与该任务和仓库绑定的 Git URL 及独立的短期凭证。每次 Git 请求均重新核对任务、当前调度、工作区、仓库和连接绑定。固定身份使用工作区配置的 GitLab 凭证。个人身份还会核验发起成员及其授权记录。聊天任务需要关联可见项目。中转站控制连接只接收调用标识、资源标识、类型及操作。实际 Git 或 MCP 凭证仅通过该次请求的数据连接传输。

个人身份的服务令牌只签发一次，之后反复使用。GitLab 用域账号以 `api` 范围换取 OAuth 令牌，SonarQube 用域账号生成名为 `multica-relay` 的用户令牌。站端把新令牌放在响应头里交回服务端，服务端按成员、中转站和服务加密存入 `user_poisson_service_token`。下次调用时站端先核对缓存令牌，GitLab 用 `/api/v4/user`，SonarQube 用 `/api/users/current`。被拒绝（401）时才重新签发，SonarQube 会同时撤销同名旧令牌。成员重新绑定或解绑域账号时，服务端删除该成员的全部缓存令牌。旧版中转站不交回令牌，服务端也不会向它发送令牌，其行为不变。

## 数据库回滚

回滚第 90774 步主键迁移时，请一并回滚第 90773 步索引迁移，再执行升级。PostgreSQL 撤销主键时会删除该主键接管的索引，第 90773 步升级会并发重建它。

回滚第 90779 步会删除缓存的服务令牌，之后的首次调用会重新签发。
