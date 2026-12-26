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
  instructions/design.md  dev.md  review.md  test.md  merge.md  collaboration-contract.md
```

路径相对配置目录，外部目录与内置默认同构。设置环境变量后**整体替换**内置默认，不做逐项合并；任何被引用的文件缺失或为空都会报错，不会静默回退。

### `pipeline.yaml` 字段

| 字段 | 说明 |
|---|---|
| `workflow.name` / `workflow.description` | 工作流名称与描述 |
| `workflow.initial_status_key` | 初始状态键，须在 `statuses` 中 |
| `workflow.reuse_named_statuses` / `restore_archived_statuses` / `refresh_status_descriptions` | 对应 `pipeline.Declaration` 的三个开关 |
| `workflow.human_owner` | 替换文本中 `{{human_owner}}` 的称呼，默认「负责人」；不能为空，也不能再包含占位符 |
| `workflow.circuit_breaker_rule` | 追加到带退回路由、且没有自带熔断规则的智能体状态指令后的熔断规则 |
| `workflow.collaboration_contract_file` | 公共协作契约文件，追加到每个智能体提示词后 |
| `workflow.legacy_status_keys` | 可选；声明状态键 → 旧状态键的映射。种入时若旧键在工作区仍有效（或已归档且开启 `restore_archived_statuses`），复用或恢复旧键下的状态，避免改键后旧工作区重复建列 |
| `statuses` | 按看板顺序的状态列，见下表 |
| `agents` | 智能体列表：`name`、`brief`、`role`、`prompt_file`；名称唯一（不区分大小写），提示词文件须存在且非空 |
| `squad` | 小队：`name`、`description`、`leader`、`members`；`members` 省略时按 `statuses` 中首次引用智能体的顺序推导，队长须是成员之一 |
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
| `confirm_before_advance` / `skippable` / `member_exit` / `own_breaker` | 规则开关；`own_breaker: true` 表示指令自带熔断规则，不再追加 `workflow.circuit_breaker_rule`（公共熔断规则只追加到带退回路由的智能体状态）；`skippable: true` 表示在上一环节可直接跳过本环节进入再下一环节（上一环节自动流转时同样提供跳过）；`member_exit: true` 表示人工状态是异常出口，其后没有智能体/小队环节（显式 `next_status_key` 指向智能体或小队时不需要设置） |
| `next_status_key` / `back_status_key` | 流转目标，须是 `statuses` 中的键 |

### 占位符

`pipeline.yaml` 的文本字段与引用的 Markdown 文件里可以写 `{{human_owner}}`，加载时替换为 `workflow.human_owner`。内置默认的智能体提示词用它代替了原先写死的人名。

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

`config_test.go` 覆盖默认配置加载、外部目录覆盖、读取失败、校验失败、旧版指令映射来自配置与 `human_owner` 替换。
