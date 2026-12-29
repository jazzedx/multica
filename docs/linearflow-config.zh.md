# 线性研发流水线配置

`linearflow` 在创建工作区时向工作区写入一条线性研发流水线：工作流、状态列与流转规则、各节点的交接指令、5 个智能体的提示词以及小队。这些内容默认随服务端内置一份，也可以由部署运维用外部目录整体替换。

配置是**部署级**的：同一部署的所有工作区共用一份配置，只影响之后新创建工作区或回填时缺失的数据；工作区里已有的工作流、状态、智能体和小队不会被覆盖。

## 与小队模板目录的区别

| | 线性研发流水线配置 | 小队模板（`docs/squad-templates.zh.md`） |
|---|---|---|
| 作用 | 创建工作区时自动 seed / 运维回填线性流水线 | 管理员在「小队」页手动安装现成的小队 |
| 内容 | 工作流、状态与流转/跳过/确认/熔断规则、节点指令、智能体提示词、小队、旧版指令映射 | 小队、智能体、技能 |
| 生效方式 | 下一次创建或回填时生效 | 安装时复制进工作区 |
| 环境变量 | `MULTICA_LINEARFLOW_CONFIG_DIR` | `MULTICA_SQUAD_TEMPLATES_DIR` |

两套机制互不引用，各自服务不同的生命周期：流水线配置管的是「工作区建好时自动种下什么」，小队模板管的是「管理员以后手动装什么」。

## 配置目录

```text
<配置目录>/
  pipeline.yaml
  agents/FlowDesigner.md  FlowDeveloper.md  FlowReviewer.md  FlowTester.md  FlowMerger.md
  instructions/design.md  design-review.md  dev.md  review.md  test.md  acceptance.md  blocked.md  merge.md  collaboration-contract.md
```

路径相对配置目录，外部目录与内置默认同构。设置环境变量后**整体替换**内置默认，不做逐项合并；任何被引用的文件缺失或为空都会报错，不会静默回退。

### `pipeline.yaml` 字段

| 字段 | 说明 |
|---|---|
| `workflow.name` / `workflow.description` | 工作流名称与描述 |
| `workflow.initial_status_key` | 初始状态键，须在 `statuses` 中 |
| `workflow.reuse_named_statuses` / `restore_archived_statuses` / `refresh_status_descriptions` | 对应 `pipeline.Declaration` 的三个开关 |
| `workflow.human_owner` | 替换文本中 `{{human_owner}}` 的称呼，默认「负责人」；不能为空，也不能再包含占位符 |
| `workflow.circuit_breaker_rule` | 追加到 `max_returns > 0` 且 `own_breaker: false` 的状态指令后的熔断规则；文本可写 `{{max_returns}}`，按该状态自身的 `max_returns` 替换 |
| `workflow.collaboration_contract_file` | 公共协作契约文件，追加到每个智能体提示词后 |
| `statuses` | 按看板顺序的状态列，见下表 |
| `agents` | 智能体列表：`name`、`brief`、`role`、`prompt_file`；名称唯一（不区分大小写），提示词文件须存在且非空 |
| `squad` | 小队花名册：`name`、`description`、`leader`、`members`；`members` 省略时按 `statuses` 中首次引用智能体的顺序推导，队长须是成员之一；seed 只创建工作区小队花名册，不参与工作流分派或调度 |
| `legacy_stage_instructions` | 旧版状态键 → 旧版指令文本，供 `Upgrade` 判断旧工作流是否需要改写；键与值非空 |

`statuses` 中每一项：

| 字段 | 说明 |
|---|---|
| `key` / `name` | 状态键与名称；键唯一 |
| `category` | `unstarted` / `started` / `done` / `closed` |
| `color` | `#RRGGBB` |
| `description` | 状态描述 |
| `instructions_file` | 可选；节点交接指令文件，留空时用 `description` |
| `executor` | `agent` / `member` / `none` |
| `agent` | `executor: agent` 时必填，须在 `agents` 中；其他执行者时必须为空 |
| `confirm_before_advance` / `skippable` / `member_exit` | 规则开关；`skippable: true` 表示在上一环节可直接跳过本环节进入再下一环节（上一环节自动流转时同样提供跳过）；`member_exit: true` 表示人工处理列是异常出口（如 `blocked`），允许其后不接智能体列 |
| `own_breaker` | `own_breaker: true` 表示指令文件自带熔断规则，不再追加 `workflow.circuit_breaker_rule`；公共熔断规则只追加到 `max_returns > 0` 且 `own_breaker: false` 的状态 |
| `strict` | 严格要求运行该列的智能体只能把 issue 移到 `next_status_key`、`back_status_key` 或 `blocked`（对齐工作流引擎 `Step.Strict`）；人工与非智能体列不受约束 |
| `max_returns` | 限制运行该列的智能体把 issue 打回 `back_status_key` 的次数（0–20，对齐 `issueworkflow.MaxReturnsLimit`）；`> 0` 时工作流必须包含 `blocked` 列，达到上限后只能停在 `blocked` |
| `next_status_key` / `back_status_key` | 流转目标，须是 `statuses` 中的键 |

### 固定状态与顺序

`statuses` 需与工作流引擎的看板布局一致（见 `issueworkflow`）：

- 必须包含 `todo`、`done`、`cancelled`；`backlog`、`blocked` 可选。
- 列顺序固定为：`backlog`（若列出）在最前，`todo` 紧随其后；`blocked`（若列出）、`done`、`cancelled` 位于末尾，顺序为 `blocked → done → cancelled`。
- 终态列（`category: done` / `closed`）和停放列 `backlog` 的 `executor` 必须是 `none`，不得派发或人工处理；`backlog` 只能通过 `next_status_key` 指向 `todo`。
- `instructions_file`/`description` 中可写 `{{status:<key>}}` 引用状态列，引用的键必须是本流水线的状态。

### 校验（对齐工作流引擎）

除字段格式与执行者之外，`pipeline.Validate` 还校验以下与 `issueworkflow` 一致的规则，避免配置在写入工作区后才被引擎拒绝：

- 固定状态必须齐全且顺序正确（见上节）。
- 人工门禁列（`executor: member` 且未设 `member_exit`）只能位于两个智能体/小队列之间；仅首列可作人工入口。
- `max_returns` 取值 `0–20`；`> 0` 时必须包含 `blocked` 列。
- 指令中的 `{{status:<key>}}` 引用必须是本流水线列。
- 声明中任一列校验失败时不会写入任何数据库行。

### 小队语义

`squad` 只在 seed 时创建为工作区的小队花名册（名称、描述、队长与成员角色），**不参与工作流派发或调度**：每个状态列由 `executor`/`agent` 独立分派，没有“队长调度小队”或按通道分流执行的逻辑。智能体提示词与节点指令中的分支、提交与合并规则以仓库 `docs/branch-naming.md` 为准（默认集成分支 `origin/vertex-dev`、任务分支 `<user.name 原样小写>/fea_<标识>`、提交前缀 `MULT-<编号>`）。

### 生效前置条件与消费方约束

- 配置为**部署级**：只影响之后新创建工作区或回填时缺失的数据；已有工作区/工作流/状态/智能体/小队不会被覆盖，仅 `Upgrade` 会按 `legacy_stage_instructions` 等条件就地改写旧版线性流水线。
- 宿主机目录远程/容器部署时需按「部署」节设置 `MULTICA_ADDONS=linearflow-config` 与 `MULTICA_LINEARFLOW_CONFIG_PATH`，并重新构建镜像；否则运行进程继续使用内置默认配置。
- **状态键变更必须同步前端消费方**：`packages/custom-requirements/linear-flow/pipeline-nodes.ts`（状态键标签、阶段、流转动作的唯一模型）以及消费它的 `cockpit/`、`docs/split-tree-model.ts`、`pipeline-console/`、测试 fixture 与 demo 数据。修改状态键而不更新这些映射会导致节点文案、动作或门禁识别错误。
- 默认阻塞状态直接使用平台内建状态键 `blocked`（不再另设自定义阻塞键）。

### 占位符

`pipeline.yaml` 的文本字段与引用的 Markdown 文件里可以写占位符，加载时替换：

- `{{human_owner}}`：替换为 `workflow.human_owner`。内置默认的智能体提示词用它代替了原先写死的人名。
- `{{max_returns}}`：替换为熔断次数。状态列指令与追加的 `circuit_breaker_rule` 用该列自己的 `max_returns`；其余文本（智能体提示词、协作契约、状态描述、旧版指令映射）用工作流内各列的最大值，列未设置（`0`）时也回退到工作流最大值；整个工作流都没有配置 `max_returns` 时按 `3` 渲染。内置默认配置用它代替了原先写死的「3 次」。

### 校验

加载顺序：读 `pipeline.yaml` → 解析 YAML（拒绝未知字段）→ 读取引用文件 → 替换占位符 → 构建声明 → 校验（配置自身校验与 `pipeline` 包校验）。失败时返回带配置来源（内置默认或外部目录路径）与具体状态键/字段的错误，例如：

```text
linearflow config 外部配置目录 /etc/multica/linearflow: read pipeline.yaml: open pipeline.yaml: no such file or directory
linearflow config 外部配置目录 /etc/multica/linearflow: status "flow_design": instructions_file "instructions/design.md": file does not exist
linearflow config 外部配置目录 /etc/multica/linearflow: column "flow_design" routes to "flow_xxx", which is not another column of this pipeline
```

配置错误发生在任何数据库写入之前：新建工作区的接口返回 500 并回滚事务；回填命令在遍历工作区前退出，不触碰任何工作区。

## 部署

后端容器或 `multica backfill_linear_pipeline` 进程读取 `MULTICA_LINEARFLOW_CONFIG_DIR`：

- 未设置或为空串：使用内置默认配置。
- 设置为目录：读取该目录并整体替换默认。

用自托管的 compose 部署时，在 `.env` 里启用附加件，把宿主机目录只读挂进容器：

```bash
MULTICA_ADDONS=linearflow-config
MULTICA_LINEARFLOW_CONFIG_PATH=/srv/multica-linearflow-config
```

- `MULTICA_LINEARFLOW_CONFIG_PATH` 是配置目录在宿主机上的绝对路径。
- `MULTICA_ADDONS` 已有别的值时用逗号追加，例如 `proxy,squad-templates,linearflow-config`。
- 改完后执行 `make selfhost-build`。附加件 `docker-compose.linearflow-config.yml` 把该目录挂到 `/linearflow-config:ro` 并设置 `MULTICA_LINEARFLOW_CONFIG_DIR=/linearflow-config`。
- 不经过 `make` 时，把 `docker-compose.linearflow-config.yml` 加进 compose 的文件列表即可。
- `backfill_linear_pipeline` 命令读取同一环境变量；需要回填时在进程环境里设置它。

## 更新配置

配置不做缓存：`Ensure` / `Upgrade` 每次调用重新读取目录，`Backfill` 每次运行读取一次（一次回填内所有工作区用同一份配置）。更新宿主机目录后，下一次新建工作区或下一次回填即生效，无需重启。

## 本地检查

改完配置后可以运行配置测试确认能加载并通过校验：

```bash
cd server && go test ./internal/custom/linearflow/...
```

`config_test.go` 覆盖默认配置加载、外部目录覆盖、读取失败、校验失败、`strict`/`max_returns` 映射、旧版指令映射来自配置与 `human_owner`、`max_returns` 占位符替换。
