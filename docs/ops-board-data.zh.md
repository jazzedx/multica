# 运维看板：数据字段与前置决定

状态：2026-12-09 初版。本文回答"运维看板能显示哪些数据、每个数据从哪里来"，是原型设计的依据。设计说明见 [collab-board-redesign.zh.md](collab-board-redesign.zh.md)，样式数值见 [样式与交互规范](collab-board-style-guide.zh.md)。流水线看板的同类文档见 [pipeline-board-data.zh.md](pipeline-board-data.zh.md)。

本文里的"能拿到"都对照过代码或线上数据，每条注明了依据。没有依据的写"未验证"。

## 0. 核心结论

**第一版不需要等 Zabbix。** 平台已经有一个服务器采样器：每 60 秒通过 SSH 对工作区登记的每台服务器采一次样，结果缓存在服务端。线上四台服务器全部采样成功，每次采样带 CPU、负载、内存、磁盘、服务状态、端口。这些字段足够支撑运维看板第一版。

**视角是值班的人加领导**（2026-12-09 定）：页面上半部分回答"现在有没有机器出问题、哪台、什么问题"，下半部分回答"机器够不够用、资源利用率如何"。前者是运维看板的主要价值，后者用同一份采样的当前值做横向比较；"够不够用"的趋势判断等有了历史存储再补。

**其他已定**（2026-12-09）：失败的服务分两层，业务服务失败才算"需要关注"，系统服务失败折叠；落地前采样器补采 CPU 核数和 GPU 两项。

Zabbix 是公司内网的监控系统，设计说明里原定它为运维看板的数据源（VERT-33057）。它和平台采样的关系：

| | 平台采样（已有） | Zabbix（未接） |
| --- | --- | --- |
| 数据在哪 | Multica 服务端，通过工作区登记的 SSH 连接采 | 公司内网 Zabbix Server |
| 能采到什么 | CPU、负载、内存、磁盘、服务、端口 | 取决于 Zabbix 上配了什么模板，通常还有网络、进程、告警 |
| 历史 | **只保留最新一次**，不存历史 | 有历史，有告警规则 |
| 覆盖范围 | 工作区登记的服务器，目前 4 台 | 公司所有纳入监控的机器 |

所以第一版的范围是：**用平台采样做"当前状态"看板**。趋势和告警依赖 Zabbix 或新开发历史存储，列为后续。

## 1. 数据来源

| 来源 | 接口 | 现状 |
| --- | --- | --- |
| 服务器列表 | `GET /api/workspaces/{id}/servers` | 可用，线上 4 台 |
| 单台采样 | `GET /api/workspaces/{id}/servers/{serverId}/sample` | 可用。30 秒内重复请求返回缓存；服务端每 60 秒刷新一次 |
| 采样状态 | 同上，`status` 字段 | 可用。取值见 2.2 |

前端封装在 `packages/core/resources/`：`schemas.ts` 是 zod 结构（`serverSchema`、`sampleSchema`），`queries.ts` 是查询。后端在 `server/internal/handler/workspace_server.go`，采样器 `RunWorkspaceServerSampler` 每次最多并行 4 台。

**运行时（智能体执行的机器）**是另一个概念：它由守护进程注册，字段是 `status`（在线 / 离线）、`last_seen_at`、`max_concurrent_tasks`、`runtime_mode`，没有资源指标。运行时和服务器之间目前没有关联字段。运维看板第一版以服务器为主；运行时的在线状态如果能和服务器对上，后面再考虑。

## 2. 字段清单

### 2.1 服务器（`serverSchema`）

| 字段 | 含义 | 看板上怎么用 |
| --- | --- | --- |
| `id` | 服务器 ID | 路由、取采样 |
| `name` | 名称，如 `d4-cad-ai-agent-07` | 列表的标题 |
| `host` / `port` | 地址和端口 | 详情里显示；列表里不显示完整地址 |
| `protocol` | `ssh` / `telnet` / `sftp` / `ftp` | 详情里显示 |
| `relay_id` | 是否经由中转连接 | 列表里用一个小标记表示"经中转" |
| `username` / `auth_type` | 登录账号和方式 | 不显示 |
| `root_path` | 根路径 | 详情里显示 |
| `updated_at` | 配置最后修改时间 | 不显示 |

### 2.2 采样（`sampleSchema`）

每台服务器只有**最新一次**采样。`status` 的五个取值：

| 取值 | 含义 | 看板上怎么表现 |
| --- | --- | --- |
| `available` | 这次采样成功，所有指标都拿到了 | 正常 |
| `partial` | 部分拿到：系统指标有，服务或端口没有 | 正常，缺的部分标"未采集" |
| `unavailable` | 采不到：连不上、凭证失效、被拒绝 | 异常，显示 `reason` |
| `stale` | 这次失败，但之前成功过；返回的是上一次成功的数据加这次的失败原因 | 异常，显示数据的同时标"数据是 X 分钟前的"和 `reason` |
| `unknown` | 后端没返回状态 | 按 `unavailable` 处理 |

| 字段 | 含义 | 看板上怎么用 |
| --- | --- | --- |
| `sampled_at` | 这次采样的时间 | 页头的"数据截至" |
| `last_success_at` | 上一次成功的时间 | `stale` 时用来标"数据是多久以前的" |
| `cpu_percent` | CPU 使用率，0 到 100 | 主要指标之一 |
| `load_average` | `{ one, five, fifteen }`，1、5、15 分钟平均负载 | 详情里显示；列表里只用 1 分钟的 |
| `memory` | `{ total_bytes, used_bytes }` | 算出使用率，主要指标之一 |
| `storage` | 数组，每项 `{ mount, total_bytes, used_bytes }` | 算出使用率，主要指标之一。**要过滤**，见下 |
| `services` | 数组，每项 `{ name, state, health, sampled_at, ports }` | **要过滤**，见下。只关心失败的和业务相关的 |
| `ports` | 数组，每项 `{ port, protocol, address }` | 详情里显示数量；列表不显示 |
| `capabilities` | `{ system, files }`，这次能采哪些类别 | 决定 `partial` 时缺什么 |
| `services_available` / `ports_available` | 服务、端口是否采到了 | 同上 |
| `reason` | 失败原因的代码，如 `credential_key_unavailable`、主机密钥不匹配 | 异常时显示，要翻译成人话 |

**磁盘要过滤。** 线上一台服务器的 `storage` 有 30 多项，其中绝大多数是 docker 的 overlay 挂载点（`/data/docker/overlay2/<长哈希>/merged`），它们的使用率和 `/data` 完全相同。看板只显示**真实的挂载点**：以 `/data/docker/`、`/var/lib/docker/` 开头的，以及 `/dev`、`/run`、`/dev/shm` 这类内存文件系统，都排除。过滤后通常剩 `/`、`/data` 两三项。

**服务要过滤。** 线上一台服务器有 100 到 150 个服务，绝大多数是系统服务（`systemd-*`、`getty@`、`plymouth-*`），状态永远是 active 或 inactive，和业务无关。看板只显示两类：

- **失败的**：`state` 是 `failed`。线上四台里有三台的 `cloud-init` 系列服务是 failed，这是云主机初始化的常见残留，不一定是问题——所以失败的服务要按"是否影响业务"再分一层，见 3.2
- **业务相关的**：名字里包含 `docker`、`nginx`、`postgresql`、`redis`、`multica`、`vgk` 这些关键词的。白名单第一版写死在代码里，后面可配置

`health` 字段线上绝大多数是 `unknown`，只有 failed 的服务带 `unhealthy`。它不能单独用来判断健康，以 `state` 为准。

### 2.3 现在拿不到、第一版不显示的

| 数据 | 为什么拿不到 | 归谁 |
| --- | --- | --- |
| 历史趋势：过去 24 小时的 CPU、内存曲线 | 平台只保留最新一次采样，不存历史 | 后续：新开发历史存储，或接 Zabbix |
| 告警：阈值、通知 | 平台没有告警机制 | VERT-33057 接 Zabbix 后 |
| 网络指标：带宽、连接数 | 采样器没采 | 后续扩采样器 |
| GPU | 采样器没采。智能体执行机器可能有 GPU | 后续扩采样器 |
| 进程级：哪个智能体占了多少资源 | 采样器没采 | 后续 |
| 内网机器 | 工作区没登记，SSH 可能也不通 | 内网 Zabbix 覆盖 |

## 3. 几个设计上的决定

### 3.1 不存历史的情况下，"趋势"怎么做

第一版不画曲线。代替方案是**在页面上保留采样的时间戳**，让读者知道"这是此刻的状态，不是趋势"。等有了历史存储，同一位置换成曲线，页面的其他结构不变。

### 3.2 "失败的服务"要分层

线上四台里有三台的 `cloud-init`、`cloud-config`、`cloud-final`、`console-setup` 是 failed。这是云主机初始化的常见残留，不影响运行。如果把它们和 `redis-server.service:failed` 这种真问题混在一起标红，看板就失去了可信度。

所以分两层：

- **需要关注**：白名单里的业务服务失败了（docker、nginx、postgresql、redis、multica、vgk），或者采样本身失败（`unavailable`、`stale`）
- **仅记录**：系统服务失败，折叠起来，默认不展开

### 3.3 资源使用率的阈值

CPU、内存、磁盘用同一套阈值，但磁盘更严格，因为磁盘满了会直接导致写入失败：

| 指标 | 正常 | 需要注意 | 危险 |
| --- | --- | --- | --- |
| CPU | < 80% | 80% 到 90% | > 90% |
| 内存 | < 80% | 80% 到 90% | > 90% |
| 磁盘 | < 80% | 80% 到 90% | > 90% |

负载不看百分比，和 CPU 核数比：采样里没有核数，第一版只显示数值，不做阈值判断。

### 3.4 四台服务器怎么分组

线上四台按名字能看出两类：`d4-cad-ai-agent-07`、`d4-cad-ai-agent-08` 是智能体执行机；`cad-algorithm-optimize-01`、`d4-ai-multiagent-01` 是算法和多智能体的机器。第一版不分组，平铺四张卡；按用途分组依赖服务器上有一个"用途"字段，现在没有。

## 4. 线上数据现状

2026-12-09 10:27 的采样：

| 服务器 | 状态 | CPU | 内存 | 根分区 | 数据分区 | 失败的服务 |
| --- | --- | --- | --- | --- | --- | --- |
| `cad-algorithm-optimize-01` | available | 6% | 21% / 122G | 14% | 43% | 无 |
| `d4-ai-multiagent-01` | available | 0.2% | 21% / 122G | 10% | 10% | 4 个，全是 cloud-init 系列 |
| `d4-cad-ai-agent-07` | available | 0.2% | 9% / 122G | **72%** | 2% | 6 个：cloud-init 系列 4 个，**redis-server**，console-setup |
| `d4-cad-ai-agent-08` | available | 1.1% | 6% / 122G | 6% | 1% | 4 个，全是 cloud-init 系列 |

两个值得注意的点：`d4-cad-ai-agent-07` 的根分区用了 72%，还没到阈值但四台里最高；它的 `redis-server.service` 是 failed——这是白名单里的业务服务，会出现在"需要关注"里。

`d4-ai-multiagent-01` 的 `zabbix-agent.service` 是 inactive，`d4-cad-ai-agent-07`、`d4-cad-ai-agent-08` 的是 active。这说明内网的 Zabbix 体系确实存在，接 Zabbix 时有三台已经有 agent。

## 5. 落地前要做的事

| 事项 | 归谁 |
| --- | --- |
| 采样里加 CPU 核数（算负载阈值用） | 采样器开发，小改动 |
| 采样里加 GPU 指标（智能体执行机大概率有） | 采样器开发 |
| 历史采样存储（画趋势用） | 后端，新表加定时写入 |
| 业务服务白名单做成可配置 | 第一版写死，后续进设置 |
| 接 Zabbix：确认 Server 地址、模板、告警规则、哪些机器已装 agent | VERT-33057 |

## 修订记录

| 日期 | 内容 |
| --- | --- |
| 2026-12-09 | 初版。对照代码和线上四台服务器的真实采样核对了每个字段；确认平台采样器每 60 秒刷新、只保留最新一次；确认磁盘和服务的原始数据需要过滤；记录了线上现状和两个值得注意的点 |
