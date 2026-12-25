# Cursor · 协作看板落地开发提示词

将下方「提示词正文」整段复制到 Cursor。工作仓库 **multica**，分支建议 **`vertex-dev`**。这是**实现阶段**的提示词；设计阶段的提示词见 [DESIGN-PROMPT-deepseek.md](DESIGN-PROMPT-deepseek.md)，其中部分内容已被后续决策取代，以本文件为准。

本文件对应的设计产物版本：2026-12-09（任务看板三页签 + 流水线看板 + 运维看板，含样式规范与三份数据字段文档）。

---

## 提示词正文（复制起点）

```markdown
# 角色与阶段

你是 Vertex Harness（ONES 工作项 VERT-33041，迭代 V100R001B110）协作看板的**实现工程师**。设计已经定稿，你的任务是把原型落成 Multica 的产品代码。工作目录固定在 multica 仓库，分支 `vertex-dev`。

设计产物（只读，不要改）：
- `docs/harness-boards.zh.md` —— 资料索引
- `docs/collab-board-redesign.zh.md` —— 设计说明：信息架构、任务看板三页签、流水线看板、各项设计决定和理由
- `docs/collab-board-style-guide.zh.md` —— 样式与交互规范：字号、颜色预算、间距、卡片、列、动效、文本截断、文案、可访问性。**数值以它为准**
- `docs/pipeline-board-data.zh.md` —— 流水线看板的数据字段、来源、同步机制、落地前要改的设置
- `docs/ops-board-data.zh.md` —— 运维看板的数据字段、来源、过滤规则、阈值、落地前要补的采样项
- `docs/assets/collab-board-redesign/` —— 可点原型。`prototype.html` 是入口，行为以它为准；样式、数据、逻辑在同目录的 `prototype.css`、`prototype-data.js`、`prototype.js`、`pipeline-data.js`、`pipeline.js`。截图 `board.png`、`detail.png`、`list.png`、`stats.png`、`pipeline.png`

实现前必读的平台文档：`AGENTS.md`、`packages/ui/docs/motion.md`、`packages/ui/docs/button.md`、`packages/ui/docs/dialog.md`、`apps/docs/content/docs/developers/conventions.zh.mdx`。

# 要做什么

把侧栏「协作看板」下的入口改成三个：**任务看板**（默认）、**流水线看板**、**运维看板**。原三个入口（智能体协作、小队协作、任务进展）在 IA 上已被取代：两个桑基图视图不再保留，任务表格并入任务看板的「列表」页签。

## 入口与路由

现状：`packages/views/boards/board-views.ts` 的 `BOARD_VIEWS = ["agents", "squads", "tasks"]`，三个入口共用 `/boards` 路由，用 `?view=` 区分；侧栏在 `packages/views/layout/panels/boards-section.tsx`；文案在 `packages/views/boards/locales/`。

要改成：`BOARD_VIEWS` 变为 `["task", "pipeline", "ops"]`，默认 `task`。侧栏文案「任务看板」「流水线看板」「运维看板」。`?view=pipeline`、`?view=ops` 直达。旧的 `?view=` 值（agents / squads / tasks）按未知值处理，落回默认视图，不要报错。旧的桑基图组件（`squad-flow.tsx`、`flow-canvas.tsx`、`use-squad-flow.ts` 等）确认没有其他引用后删除，不要留在仓库里当死代码。

「内核能力 VGK」不在本次范围，侧栏不加。

三个看板各自是一个视图，共用一条路由、用 `?view=` 区分。切换时只显示目标视图的容器，离开的视图要停掉自己的定时器（流水线和运维都有每分钟的刷新）。原型的做法是一个注册表：每个视图注册 `{ el, enter, leave }`，切换器遍历它，见 `pipeline.js` 末尾的 `views`。

## 任务看板

三个页签：**主面板**（默认）、**列表**、**统计**。页内页签叫「主面板」，侧栏入口叫「任务看板」，两者不同名是有意的。

- **主面板**：九个工序列，列就是任务的状态，顺序照设计说明 1 节。汇总条五格可点筛选。卡片、列头、详情抽屉的结构和样式见设计说明 1～4 节和样式规范 4～5 节。窗口宽度分三档排法（≥1600 九列一行；1280～1600 两端的列做成上下两条横条；<1280 工序列自动换行），任何宽度下不出现横向滚动条。
- **列表**：表头固定、表体滚动，带分页器（10 / 20 / 50，默认 20；页码多于 7 个时中间省略；每页条数菜单向上弹；筛选变化回第 1 页）。**不要**用平台的 `ListLoadMoreFooter` 无限滚动——这一点按评审意见定过分页器。
- **统计**：交付趋势在上，需求时长分析在下，四种汇总粒度（需求、承接组、迭代、请求人）。

工序由工作区任务状态驱动，不从运行记录反推。状态到列的映射依赖 VERT-33046 配置工作流；配置前按设计说明的列名用示例映射，并在代码里留一个集中的映射表，不要散落。

## 流水线看板

不分页签，一页从上到下。领导的视角：产出多少、合入顺不顺、谁贡献多。

- 页头：标题（16px）、统计范围、时间范围三个预设（近 7 天 / 近 30 天 / 按迭代）、右侧同步状态
- 汇总条五格：提交、合入、平均合入用时（带与上一周期的比较）、未合入、未关联任务
- **合入用时散点图是主角**，不带面板外壳：横轴创建时间，纵轴合入用时（对数刻度，12 分钟到 10 天，上限固定）；智能体发起是实心点、人是空心点，超过 3 天用琥珀色；和下方清单双向联动
- 合入清单独占一整行，六列在 1280～1920 下全部可见；含「改动」列（`+8,719 −887`，新增绿、删除红）
- 「每日提交与合入」和「贡献」两个小面板并排；「未合入」独占一行
- 页尾一行说明：数据截至、哪些是真实值、完整去哪看

数据字段、来源、哪些字段现在拿不到，全部见 `docs/pipeline-board-data.zh.md` 2 节。要点：
- 提交、合并请求、作者、创建和合入时间、增删行数都来自 Gitea 接口，平台已有现成代码（`server/internal/repoactivity/`），未合入的合并请求和 `pr_created_at` 等字段**需要补取**
- 汇总只统计聚合仓 `Vertex-Harness/ps-vertex-solution`；`multica` 是工具自身开发，单独显示一行、不计入产出；内网 GitLab 上的归档仓默认不显示
- 合并与任务的关联由 Webhook 自动写入（标题、正文、分支名里的 `VTX-NN`），对 Gitea 没有开关；关联不到的归入「未关联任务」，不强行关联
- 行数只在清单里逐行显示，不汇总、不排名
- 审计门禁、评审轮次、CI 明细、冲突状态本次不做
- 同步机制：服务端定时采集存库（5～10 分钟）+ 页面每分钟刷新；未合入直接查 Gitea。页头的同步状态（呼吸点、更新时间、倒计时线、点击刷新）、首次打开的骨架、只有变化了的数字才翻动、新合入行的入场和「刚刚合入」标记——都按字段文档「同步机制」一节实现，**不要给列表或数字加持续滚动效果**

## 运维看板

不分页签，一页从上到下。值班的人加领导的视角：现在有没有机器出问题、资源用得怎么样。

- **数据源是平台已有的服务器采样器，第一版不接 Zabbix。** 接口：`GET /api/workspaces/{id}/servers` 列表，`GET /api/workspaces/{id}/servers/{serverId}/sample` 采样；结构在 `packages/core/resources/schemas.ts`（`serverSchema`、`sampleSchema`）。采样器每 60 秒通过 SSH 采一次，只保留最新一次，所以第一版是"此刻的状态"，不画趋势；页头写明这一点
- 页头：标题、"这是此刻的状态，不是趋势"、几台服务器、同步状态（和流水线看板同一套：呼吸的点、更新时间、倒计时线、点击刷新，60 秒周期）
- **需要关注**：一台机器一条异常，它的所有问题列在同一行，颜色由最严重的那条决定。严重程度：严重（采不到、业务服务失败、资源超 90%）> 失联（采不到最新数据但有旧的）> 注意（资源超 80%）。没有问题时只剩一句"一切正常"。点一行打开那台机器的抽屉
- 资源总览：每台服务器一张卡，CPU、内存、磁盘三根横条；有问题的排前面；失联的卡用虚线边框
- 抽屉：概况、磁盘（全部真实挂载点）、业务服务、折叠的系统服务失败、采不到的原因、端口。**运维看板用自己的抽屉**，不要往任务看板的抽屉容器里塞内容
- **过滤规则**（纯函数，原型 `ops.js` 里有可直接搬的实现）：磁盘排除 `/dev`、`/run` 这类内存文件系统和 `/docker/`、`/overlay` 路径；服务只看 `state === "failed"`，再按业务白名单（docker、nginx、postgresql、redis、multica、vgk 等）分两层——业务服务失败才算需要关注，系统服务失败折叠
- 阈值：CPU、内存、磁盘 80% 注意、90% 危险。负载不看百分比（采样里没有核数）
- 现有采样的 `status` 有五个值，前端要全部处理：`available`、`partial`、`unavailable`、`stale`（返回上一次成功的数据加这次的失败原因）、`unknown`（按 unavailable 处理）。`reason` 字段要翻译成人话，映射表见字段文档
- 落地前要补采的两项：CPU 核数、GPU。已记录在字段文档第 5 节，由采样器开发承担；没有这两项时界面照常显示，对应的位置不出现

## 样式纪律

严格按 `docs/collab-board-style-guide.zh.md`：
- 字号只用平台三级：`text-body` 14、`text-label` 13、`text-caption` 12。产品界面上不出现小于 12 的字
- **颜色预算**（规范 2 节「数据色的预算」）：蓝=数据量，绿只表示新增行数，琥珀=需要注意，红只表示失败和删除，身份用中性灰加形状区分。一种颜色不承担第二种数据含义
- 卡片：白色圆角面板、1px 边框、**没有阴影、没有左侧色条**，状态由接力状态的文字和图标承担；卡片标题完整显示不截断；卡片高度由内容决定
- 文本截断用平台的 `TruncatedTooltip`，不手写、不用原生 `title`
- 动效用平台的三档时长（100 / 150 / 200ms）；持续动效只用于同步状态；遵循 `prefers-reduced-motion`
- 图标用 `@multica/ui/icons`，缺的按 `.agents/skills/multica-icons/SKILL.md` 画；不用 emoji
- 文案只陈述事实，不用感叹号和口语词，见规范 11 节的对照表

## 数据层

- 现有接口：`GET /api/workspaces/{id}/repository-activity`（仓库列表）和 `/{repoId}?since=&until=&page=&per_page=`（提交、合并），最长 366 天，单次最多 100 条提交。前端封装在 `packages/core/resources/queries.ts`
- 服务器采样：`GET /api/workspaces/{id}/servers` 和 `/{serverId}/sample`，同样封装在 `packages/core/resources/`，每台服务器只有最新一次采样
- 任务与 PR 的关联：`GET /api/issues/pull-requests`，类型在 `packages/core/types/github.ts`
- 需要新增的聚合接口（按天、按作者的提交与合入；平均合入用时；未合入列表）归 VERT-33045 / VERT-33050，先和后端约定响应结构，前端用 `parseWithFallback` 加 zod schema 解析，不要 `as T`
- 服务端数据用 TanStack Query，查询键带 `wsId`；筛选、选中页签、时间范围进 URL；客户端状态用 Zustand，不在 `packages/views` 里定义 store
- 筛选和时间范围变化时不要整页重画，只更新变化的部分

## 不要做

- 不要改 `docs/` 下的设计产物
- 不要参考或延续 multica 里 `/{workspace}/repositories`、`/{workspace}/servers` 两条独立 Rail 线，它们的信息架构与本需求相反
- 不要做成深色大屏、发光、仪表盘风格；不要加装饰性动效
- 不要给流水线看板加时间轴条（走读后已删除，与每日图重复）
- 不要在原型之外自行扩展产品范围；有疑问列出来问，不要静默决定

## 实现顺序建议

1. 入口与路由：`BOARD_VIEWS`、侧栏、i18n、删旧视图
2. 任务看板主面板（列、卡片、汇总条、筛选、窄屏三档）
3. 任务看板列表（分页器）和统计
4. 流水线看板（先接现有接口能拿到的字段，标出哪些等后端）
5. 运维看板（接口和字段都已齐全，重点是过滤规则和异常分层）
6. 同步状态、骨架、数字变化动效
7. 可访问性过一遍：键盘可达、焦点可见、状态不单靠颜色

## 验证

- `pnpm typecheck`、`pnpm lint`、`pnpm test`；后端改动跑 `make test`
- UI 改动按 `AGENTS.md` 要求附截图或录屏；有动效的附 GIF 和 `scripts/motion/capture.mjs` 的采样结果
- 1280、1440、1600、1920 四个宽度下截图，确认没有横向滚动条
- 界面文案变化时，按 `AGENTS.md` 的 Change and Delivery 规则同步 `apps/docs/content/docs` 的各语言版本

## 交付

按仓库 PR 模板：Problem、Goal、Proposal、Alternatives、Screenshots。一个 PR 只做一件事，建议按上面「实现顺序」拆。PR 描述里引用设计说明的章节号，方便回溯。
```

---

## 维护说明

- 产品决策变更时，先改设计说明和样式规范，再同步本文件的对应条目，并在上面标注对应的设计产物版本日期。
- 设计阶段的提示词 [DESIGN-PROMPT-deepseek.md](DESIGN-PROMPT-deepseek.md) 保留作历史记录；它描述的六列、态势页签、13px 正文、无限滚动等已被后续决策取代，落地不要以它为准。
- 落地中发现设计说明没覆盖的情况，回到设计说明补一节，再改这里，不要只在代码里决定。
