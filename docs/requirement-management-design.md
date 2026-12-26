# 需求管理界面设计（Epic → Feature/Story → 研发 Issue）

- 代码基线：`vertex-dev` `128848726`（初版设计基线 `main` `d63ec4878`）；日期：2026-12-23，2026-12-25 口径对齐；阶段：需求管理台账与三工作台改造已实现
- 界面设计稿（可交互，示例数据）：[`docs/requirement-management-design.html`](./requirement-management-design.html)，含 4 屏：需求管理 / 调研工作台 / 文档工作台 / 研发工作台
- 相关代码：
  - `server/internal/custom/requirementmgmt/p2_level_split.go`（需求层级属性：L0 包需求 / L1 Feature/Story / L2 Task）
  - `server/internal/handler/requirement_split.go`、`packages/custom-requirements/cockpit/docs/{split-tree-model.ts,split-model.ts,analysis-session.tsx,api.ts}`（文档工作台 L0→L1 拆分与创建子 Issue）
  - `packages/custom-requirements/cockpit/research/research-workbench.tsx`（候选需求创建，MULT-217 单入口）
  - `packages/custom-requirements/cockpit/dev/{dev-workbench.tsx,api.ts,model.ts}`（研发工作台与直接输入）
  - `packages/custom-requirements/delivery-control/{model.ts,use-delivery-requirements.ts}`（需求投影与工作区级查询）
  - `packages/custom-requirements/cockpit/{cockpit-page.tsx,workbench-model.ts,five-stage.ts,model.ts}`（FDE 工作台壳与需求池）
  - `packages/core/issue-workflows/queries.ts`（`issueWorkflowListOptions`、`resolveProjectWorkflow`、`workflowStartStatus`）
  - `packages/core/issues`（`useCreateIssue`、`childrenByParentsOptions`、`childIssueProgressOptions`）
- 参考：`docs/MULT-231-split-tree-status-design.md`、`CUSTOMIZATIONS.md` 的 `cockpit`（CUST-14）、`linearflow`（CUST-17）、`需求管理 P2/P3`（MULT-149 / MULT-150）

## 已确认口径（2026-12-25 设计评审）

以下四条是设计评审确认、实现与文档共同遵循的唯一口径；原型与 `CUSTOMIZATIONS.md` 与此一致。

1. **需求管理保留「手工录入 Epic」入口**：需求管理页提供「手工录入」（`manual-requirement-dialog.tsx`），直接创建带「需求」标签、`需求层级 = L0 包需求`、归属项目与「## 来源追溯」的 Epic；不收敛到只走调研工作台。「去调研工作台新建 Epic」与「手工录入」两条路径并存。
2. **研发工作台保留「工程师直接输入轻量需求」入口**：工程师可在研发工作台直接输入并创建轻量需求（`origin = direct_input`，来源追溯记「工程师直接输入」），不强制全部经 Feature/Story；需求管理「来源」筛选显示为「研发直接输入」。
3. **「推送研发」是纯推导，不持久化**：数据模型没有推送状态字段，也不新增。Feature/Story 的 PRD 与 UED 均确认后（`docState.prd === "confirmed" && docState.ued === "confirmed"`，当前 `docStateOf` 在生命周期为 `ready_for_dev` 及之后时置为 confirmed），自动进入研发工作台队列并允许创建研发 Issue——「就绪即出现在研发队列」。对应模型字段 `devState`：未就绪为 `needs_docs`（文案「待 PRD/UED 完成」），就绪且尚无研发 Issue 为 `no_issue`（文案「待创建研发 Issue」），之后按研发 Issue 状态取 `blocked` / `done` / `in_dev`。文档工作台不提供写库的「推送」动作，也不记录推送人、推送时间或评论 / 属性标记；取消确认即退出研发队列。
4. **研发 Issue 的判定规则**：研发 Issue = Feature/Story（带「需求」标签的 L1 Issue）的**子 Issue 中不带「需求」标签**的条目（`parent_issue_id = Feature/Story Issue`）。`devIssuesOf` 过滤掉带「需求」标签的子 Issue（那是更深层需求），其余全部计入。因此工程师后续在 Multica 直接新建、挂在 Feature/Story 下且不带「需求」标签的普通子 Issue **同样计入**研发 Issue；当前不需要也不引入显式标记。若后续需要区分来源，见 7.2。

## 一、业务模型与三工作台分工

### 1.1 需求层级

| 层级 | 展示名 | 产生方 | 载体与判定 | 说明 |
| --- | --- | --- | --- | --- |
| L0 | Epic（包需求） | 调研工作台（AI 提炼草稿 + 人工确认；或手工输入）；手工新建也只产出 Epic | 带「需求」标签的 Issue，属性 `需求层级 = L0 包需求`；无父需求 | 登记来源追溯、业务来源、优先级、目标版本、开放问题、NFR 六项 |
| L1 | Feature / Story | 文档工作台：选择 Epic → PRD / UED 设计 → 拆分并确认产出 | 带「需求」标签的 Issue，属性 `需求层级 = L1 Feature/Story`，`parent_issue_id = Epic Issue` | 继承 Epic 范围与受影响质量属性，各自有验收标准、PRD 条目引用；是研发工作台的唯一输入 |
| 研发 Issue | Multica Issue | 研发工作台：选择 Feature / Story → 创建 Multica Issue | 普通 Multica Issue（不带「需求」标签），`parent_issue_id = Feature/Story Issue`；归属所选项目，按项目绑定的工作流推进 | 一个 Feature / Story 可关联多个研发 Issue；状态/阶段回显到 Feature / Story 与需求管理 |

### 1.2 工作台职责与交接

```
调研工作台                         文档工作台                              研发工作台
┌──────────────────┐              ┌──────────────────────────────┐        ┌────────────────────────────┐
│ 产出 Epic (L0)   │  选择 Epic   │ PRD / UED 设计（Epic 级）     │ 推送    │ 选择 Feature / Story (L1)   │
│ · AI 提炼草稿    │ ───────────▶ │ G2 范围 / G3 PRD / G4 UED     │ ──────▶ │ 创建 Multica Issue          │
│ · 手工输入       │              │ G5 契约 → 产出 Feature/Story  │        │ 选项目 / 工作流（可配置）    │
│ · 来源追溯登记   │              │ 确认拆分为 L1 子需求           │        │ 选初始阶段 / 负责人 / 优先级 │
└──────────────────┘              └──────────────────────────────┘        └────────────────────────────┘
        │                                    │                                      │
        └────────────── 需求管理：Epic → Feature/Story → 研发 Issue 台账 ───────────┘
```

- 调研工作台只产出 Epic，不产生 Feature/Story；手工输入与 AI 提炼最终都落为 L0 包需求。
- 文档工作台只选择 Epic 做 PRD / UED 设计；在 Epic 下产出并确认 Feature / Story（L1），再交给研发。
- 研发工作台只消费 Feature / Story，不直接消费 Epic；由 Feature / Story 创建 Multica Issue 进入可配置工作流。
- 需求管理不复制写操作：新建 Epic 默认跳调研工作台，需求管理页保留「手工录入 Epic」入口（已确认口径）；PRD/UED 与 Feature/Story 编辑跳文档工作台，创建研发 Issue 跳研发工作台。

### 1.3 与现状代码的映射（设计落地口径）

1. **层级属性已存在**：`requirementmgmt/p2_level_split.go` 定义 `需求层级` 三个选项（`L0 包需求` / `L1 Feature/Story` / `L2 Task`），`seed.go` 已播种固定 option id。当前前端 `Requirement` 投影尚未读取它，需新增 `level` 字段（见 4.1）。
2. **Epic → Feature/Story 已有数据通道**：`POST /api/requirements/split-children`（`requirement_split.go`）会为 L0 批量创建 L1 子 Issue（父子关系 + 需求标签 + 需求层级 L1）；文档工作台的拆分树（`split-tree-model.ts`）已按 `parent_issue_id` 构建 L0→L1。设计保留该通道，只补齐界面呈现与入口收敛。
3. **调研工作台创建 Epic**：`research-workbench.tsx:7047` 已用 `useCreateIssue` 创建带「需求」标签的需求；需要补写 `需求层级 = L0`，并把文案与表单语义统一为「Epic 需求（手工输入 / AI 提炼草稿）」。
4. **Feature/Story → 研发 Issue 是新增能力**：研发工作台当前直接围绕需求 Issue 展示交付切片与门禁，尚无「由 Feature/Story 创建研发 Issue」的界面。目标实现复用现有 `useCreateIssue`：
   - `project_id` = 所选目标项目；项目绑定的工作流由 `resolveProjectWorkflow(workflows, project)` 得到，初始状态取 `workflowStartStatus(workflow)`（不硬编码 `todo`）；
   - `parent_issue_id` = Feature/Story 的 Issue UUID；这样研发 Issue 作为其子 Issue，可被 `childrenByParentsOptions` 批量读取并在需求管理回显；
   - 不附加「需求」标签（避免被 `useDeliveryRequirements` 当成需求条目）；项目绑定工作流即「工作流可配置」（在项目/工作流设置中调整），创建表单展示当前绑定工作流与阶段预览；
   - 一个 Feature/Story 允许多个研发 Issue：父关系不变，列表按项目/工作流/阶段并排展示。
5. **不新增服务端接口 / 表**：研发 Issue 复用 Issue 创建与查询接口；需求层级复用现有属性；若后续要求「单个 Issue 逐条指定与项目绑定不同的工作流」，需新增后端能力，列为后续问题（见 7）。

## 二、界面设计稿

交互原型见 `docs/requirement-management-design.html`，顶部切换四屏：

1. **需求管理**：Epic 层级台账 + 筛选 + 按需右侧详情 Sheet。
2. **调研工作台 · 产出 Epic**：AI 提炼 / 手工输入只产出 L0 Epic，登记来源追溯。
3. **文档工作台 · PRD/UED → Feature/Story**：左侧只选 Epic，中间 PRD/UED 与门禁，右侧 Feature/Story 产出与确认。
4. **研发工作台 · Feature/Story → 创建 Multica Issue**：左侧 Feature/Story 队列，中间创建表单（项目 / 工作流 / 初始阶段），右侧关联 Issue 与流水线状态。

### 2.1 屏 1：需求管理

**页面结构**

- 入口：FDE 工作台页头保留「需求管理」文字跳转（`/cockpit/requirements`，三个工作台切换组不变），应用左侧 rail 无独立「需求管理」菜单（rail 空间 `requirements` 已于 MULT-264 移除，该路由归回 `cockpit` 空间并点亮「FDE 工作台」）；不属于 FDE 工作台的三个工作台。
- 顶部：标题「需求管理」+ 一句职责说明；主按钮「新建 Epic」（去调研工作台）、次级按钮「手工录入 Epic」（打开手工录入 Epic 弹窗，已确认口径）。「进入文档工作台」仅在选中 Epic 后的详情面板操作区提供；无 Epic 的空态保留同样两条路径与主次。
- 指标卡：`Epic` 总数（按来源拆分）、`Feature/Story` 总数（待创建 Issue 数）、`研发 Issue` 总数（进行中 / 已完成）、`需关注`（阻塞数）。
- 阶段页签（按 Epic 汇总状态过滤，带计数）：`全部 / 调研中 / 文档设计 / 研发中 / 已交付 / 已终止`。
- 筛选栏：关键字搜索（Epic / Feature / Story / Issue 编号与标题）、项目、来源（调研工作台 / 手工输入 / 文档工作台 / 研发直接输入）、优先级、`仅看阻塞` 开关；已生效筛选显示「清空筛选」。
- 主体：层级表格占满内容宽度；点击行后从右侧滑出详情 Sheet（480px，小屏占满），未选中时不占位；关闭 Sheet 即清除 `?req=` 并取消选中。

**层级表格列**

| 列 | Epic 行 | Feature/Story 子行 |
| --- | --- | --- |
| 需求 / 层级 | 展开 / 收起按钮（并入编号前）+ 编号 + `Epic` 徽标 + 标题（超长截断，悬停看全文）；次行：优先级 · 项目 | 展开按钮占位 + 编号 + `Feature` / `Story` 徽标 + 标题；次行：父 Epic + PRD 引用 |
| 当前进展 | 汇总阶段徽标（调研中 / 文档设计 / 研发中 / 已交付 / 已终止，悬停显示阶段说明）+ 子需求数；未拆分时显示「尚未拆分 Feature/Story」+「去文档工作台拆分」 | 研发状态：待 PRD/UED 完成 / 待创建研发 Issue / 研发中 / 阻塞 / 已交付 |
| 研发 Issue | 已创建 Issue 编号 chips（`编号 · 状态`，不换行）+ `已创建 N 个 Issue`；未创建显示「尚未创建」 | 关联 Issue 编号 chips；未创建显示「尚未创建」 |
| 更新 / 操作 | 更新时间；「文档」「研发」快捷跳转 | 更新时间；「文档」「研发」（无 Issue 时为「创建 Issue」）快捷按钮 |

- 表格固定列宽（需求列自适应，其余 136 / 284 / 136px），最小宽 600px，在 1280 / 1440 屏与 Multica 壳内不横向滚动；标题、副信息超长截断，chips 不换行（紧凑内边距，可在 284px 列内两两并排）。
- 「来源」「文档 / 拆分」不再作为行内列：来源工作台、业务来源、来源追溯与 PRD / UED / 契约状态只在详情 Sheet 中展示；来源筛选仍保留在筛选栏。
- 行点击 → 选中并更新 `?req=`，右侧滑出详情 Sheet；关闭 Sheet 清除 `?req=` 并把焦点还给触发行（该行被筛选隐藏时聚焦表格区）；展开/收起只影响表格，不改变 URL；`Enter / Space` 与点击等价；展开按钮不触发行选中。
- 默认排序：最近更新倒序；展开时子项按拆分顺序（Priority / 创建顺序）。
- 列表尾部提示当前统计口径与最近同步时间；研发 Issue 状态由工作流列实时回显。

**详情 Sheet（按需右侧抽屉）**

- 容器：`Sheet` 右侧浮层，宽 480px（小屏占满）；未选中时不渲染、不占位；所有宽度（含窄屏）统一走 Sheet，不再堆到表格下方。

- 头部：层级与状态徽标、编号 + 标题、项目 / 优先级 / 来源 / 更新时间、主操作按钮（进入文档工作台 / 进入研发工作台 / 创建研发 Issue）。
- **链路**：四步纵向链：`Epic（调研工作台）→ PRD / UED（文档工作台 + 门禁状态）→ Feature / Story（已产出 x 条）→ 研发 Issue（x 个，含阶段状态）`；每步标注已完成 / 进行中 / 待开始，并列出可点击的产物与 Issue。
- **来源追溯**：业务来源、素材、知识条目、外部反馈、备注；可回跳调研工作台对应区域。
- **研发 Issue 与流水线**：每个 Issue 显示编号、标题、所属项目、绑定工作流、当前阶段与阶段轨道（阶段标签取工作流步骤名）。
- **最近动态**：需求与 Issue 的关键事件（门禁通过、拆分确认、Issue 创建、阶段变更）。
- 选中 Feature / Story 时：详情聚焦该条，展示父 Epic、PRD 条目 / 验收标准、关联研发 Issue；未创建 Issue 时提供「前往研发工作台创建 Issue」。
- 关闭：Esc、关闭按钮或点遮罩都清除 `?req=` 并取消选中；带 `?req=` 进入或刷新时自动打开。

**状态与边界**

| 场景 | 呈现 |
| --- | --- |
| 加载中 | 指标、表格、详情显示骨架 / `role="status"` |
| 加载失败 | 错误卡片 + 重试；不显示演示数据 |
| 未初始化需求管理（缺少「需求」标签 / 需求层级属性） | 明确空态与初始化提示 |
| 没有任何 Epic | 空态说明「Epic 来自调研工作台」，主按钮进入调研工作台新建 |
| 搜索 / 筛选无结果 | 「没有符合条件的需求」+ 清空筛选 |
| 选中项被筛选隐藏 | 详情 Sheet 保持打开并在顶部提示 +「清空筛选」 |
| 项目 / 工作流 / 子 Issue 加载失败 | 对应列降级显示「—」或「加载失败」，其余内容正常 |
| Epic 下尚无 Feature/Story | 「当前进展」列显示「尚未拆分 Feature/Story」+ 「去文档工作台拆分」链接 |

### 2.2 屏 2：调研工作台 · 产出 Epic

- 页面定位：`需求产出` 区展示当前项目 Epic 列表（`Epic` 徽标、来源、追溯摘要、文档进展），操作「查看 PRD/UED」「进入文档工作台」「补充来源追溯」。
- 新建入口：提供两种方式，最终都创建 L0 Epic：
  - **手工输入**：Epic 标题、业务来源、优先级、目标版本（可选）、需求描述、来源追溯（素材 / 知识条目 / 外部反馈 / 备注）。
  - **AI 从素材 / 知识提炼**：输入原始描述或引用已有素材 / 知识，AI 只生成草稿并填入表单，缺失字段标「待确认」，**人工确认后才创建**；不自动创建需求。
- 创建结果：`需求层级 = L0 包需求`，出现在需求管理「调研中」页签，并可在文档工作台中被选择。
- 调研工作台不提供 Feature/Story 创建入口；层级提示明确「Epic 进入文档工作台后才拆出 Feature/Story」。

### 2.3 屏 3：文档工作台 · 选择 Epic 做 PRD/UED → 产出 Feature/Story

- 左栏「选择 Epic」：只列出 Epic（L0 / 未拆分的根需求），每条显示 PRD / UED 进展与已产出 Feature/Story 数量；支持搜索。
- 中栏「Epic 设计区」：
  - 头部：Epic 编号 + 标题 + `Epic` 徽标 + 项目 / 目标版本 / 业务来源；
  - 文档切换：`PRD / UED / 契约`，支持「AI 起草 PRD / UED」；
  - 门禁条：`G2 范围确认 / G3 PRD 确认 / G4 设计确认 / G5 契约确认`，状态区分已完成 / 进行中 / 待处理（沿用现有门禁状态与文案）；
  - 文档预览：PRD 按需求条目列（`REQ-101-01…`，作为后续拆分依据）与验收标准；UED 展示关键状态（正常 / 空 / 加载 / 异常）与桌面 / 移动稿摘要；
  - 提示：PRD / UED 是 Epic 级文档，Feature / Story 继承范围与属性并引用对应 REQ 条目。
- 右栏「Feature / Story 产出」：
  - 每条卡片：`Feature` / `Story` 徽标、编号、标题、来源 PRD 条目、验收标准数量、状态（待 PRD/UED 完成 / 待创建研发 Issue / 已进研发，均由 `devState` 推导）、操作「查看研发 Issue」；
  - 「＋ 新建」与「AI 拆分建议」：从 PRD 需求条目生成可编辑拆分建议，人工确认后创建 L1 子需求；
  - 「推送研发」不是独立写操作：PRD 与 UED 均确认后，Feature/Story 自动进入研发工作台队列（`devState` 从 `needs_docs` 变为 `no_issue`），不直接创建 Multica Issue；不持久化推送状态（见「已确认口径」第 3 条）。
- 交接规则：Feature/Story 须在 PRD 与 UED 均确认（`docState.prd === "confirmed" && docState.ued === "confirmed"`）后才进入研发队列并允许创建研发 Issue；未完成时 `devState = needs_docs`，研发工作台禁用创建并说明原因。

### 2.4 屏 4：研发工作台 · Feature/Story → 创建 Multica Issue

- 左栏「Feature / Story」队列：
  - 页签：`待创建 Issue` / `已关联 Issue`；搜索；只列 Feature/Story（不列 Epic）。
  - 卡片：`Feature` / `Story` 徽标 + 编号 + 标题、父 Epic、PRD 关联状态、当前状态（未创建 Issue / 已关联 MULT-xxx · 阶段名）；未满足 PRD/UED 条件的显示「待 PRD/UED 完成」且不可创建。
  - 工程师直接输入：研发工作台保留「工程师直接输入」入口（已确认口径），创建轻量需求（`origin = direct_input`），不强制全部经 Feature/Story；该需求出现在需求管理「来源 = 研发直接输入」。
- 中栏「创建 Multica Issue」表单（或已关联 Issue 的详情）：
  - 来源条：`Story/Feature · REQ-xxx 标题` + 父 Epic 链接 + PRD 链接；
  - 字段：
    - Issue 标题：默认带入 Feature/Story 标题，可编辑；
    - 描述：默认带入 `来源：Feature/Story + 父 Epic`、PRD 条目与验收标准，可编辑；
    - 目标项目：下拉（工作区可见项目），选择后决定绑定工作流；
    - 工作流：只读展示当前项目绑定的工作流（例如「线性研发流水线」），带「配置工作流」链接跳转工作流设置；提示修改项目或工作流绑定即可切换；
    - 初始阶段：默认工作流首列（`workflowStartStatus`），展示阶段名；
    - 负责人、优先级（可选）。
  - 提交「创建 Issue 并进入流水线」：调用现有 Issue 创建接口，表单原位切换为已创建 Issue 卡片（编号、项目、工作流、阶段轨道）；创建失败显示原因并保留表单。
  - 一个 Feature/Story 可「＋ 再创建一个研发 Issue」，适用于需要并行交付或分属不同项目的情况。
- 右栏「关联研发 Issue 与流水线」：
  - Issue 卡片列表：编号、标题、当前状态、绑定工作流；
  - 流水线阶段轨道：按工作流步骤名顺序展示，已完成 / 当前 / 待进入；随 Issue 状态更新回显；
  - 未创建 Issue 时显示说明与当前项目工作流预览。
- 工作流可配置口径：
  - 工作流由项目绑定决定（现有 `project.workflow_id` + `resolveProjectWorkflow`）；创建表单不提供逐 Issue 覆写工作流，避免与项目看板不一致；
  - 修改工作流（步骤、handler、门禁）仍在工作流设置完成；需求管理只读展示当前工作流名称与阶段。

## 三、数据与模型设计

### 3.1 投影扩展（增量可选字段）

`packages/custom-requirements/delivery-control/model.ts` 的 `Requirement` 新增可选字段，在 `useDeliveryRequirements` 映射时填充（不影响现有调用方）：

```ts
export type RequirementLevel = "L0" | "L1" | "L2";

export interface Requirement {
  // ...既有字段保持不变
  updatedAt?: string;
  createdAt?: string;
  /** 来自「需求层级」属性；历史无值时按父子关系回退。 */
  level?: RequirementLevel;
  /** 业务来源名：客户 / 内部 / 用户反馈 / 工单 / 其他。 */
  sourceName?: string | null;
  /** Feature/Story 的 PRD 条目引用（从标题/正文/关联文档解析，可空）。 */
  prdRefs?: string[];
}
```

- `level` 解析：读取 `需求层级` 属性的 option 名称（L0/L1/L2 中文名映射）；缺失时：无父需求或父不在需求池 → `L0`，父在需求池 → `L1`。
- `useDeliveryRequirements` 返回值追加 `total`（`api.listIssues` 的 total）与 `notSeeded`（缺少「需求」标签）。
- 研发 Issue 不是需求池条目：在需求管理页通过 `childrenByParentsOptions(wsId, featureIssueIds)`（现有批量子 Issue 接口）读取 Feature/Story 的子 Issue，过滤掉带「需求」标签的条目（这些是更深层需求）后作为「研发 Issue」；不使用新表、不新增字段。工程师后续在 Multica 直接新建、挂在 Feature/Story 下且不带「需求」标签的普通子 Issue 同样计入（判定规则见「已确认口径」第 4 条）。

### 3.2 新增纯模型（`packages/custom-requirements/management/model.ts` 与 `cockpit` 共享扩展）

```ts
export type ManagementPhase = "research" | "docs" | "dev" | "done" | "terminated";

export interface ManagedDevIssue {
  id: string; issueId: string;
  title: string;
  projectId: string | null;
  projectTitle: string | null;
  workflowName: string | null;
  statusKey: string;
  statusLabel: string;
  statusCategory: "unstarted" | "started" | "done" | "closed";
}

export interface ManagedRequirementNode {
  requirement: Requirement & { level: RequirementLevel; updatedAt?: string };
  parentId: string | null;
  children: ManagedRequirementNode[];   // 仅 Epic 层挂载 Feature/Story
  devIssues: ManagedDevIssue[];         // 仅 Feature/Story 挂载
  phase: ManagementPhase;
  sourceWorkbench: "research" | "docs" | "manual" | "dev" | "unknown";
  docState: { prd: "none" | "draft" | "confirmed"; ued: "none" | "draft" | "confirmed"; contract: ... };
  devState: "needs_docs" | "no_issue" | "in_dev" | "blocked" | "done";
}

export function buildRequirementHierarchy(input: {
  requirements: readonly Requirement[];
  devIssuesByParentId: ReadonlyMap<string, readonly Issue[]>;
  projects: readonly Project[];
  workflows: readonly IssueWorkflow[];
  statusNames: Readonly<Record<string, string>>;
}): ManagedRequirementNode[];
```

- 层级构建复用 `split-tree-model.ts` 的 `parentRequirementIdOf` 判定与 `parentIssueId`；Epic 根 = 无父需求或父不在需求池的 L0（兼容历史无层级数据）；Feature/Story = 挂在其下的 L1。
- `phase` 汇总规则：
  - `terminated`：Epic 自身或全部子项终止；
  - `done`：全部 Feature/Story 都有已完成的研发 Issue，且 Epic 状态完成；
  - `dev`：任一 Feature/Story 有关联研发 Issue 或处于研发中/阻塞；
  - `docs`：已有 PRD / UED / 契约进展或已产出 Feature/Story，但尚未进入研发；
  - `research`：Epic 刚创建、尚无文档与拆分。
- `devState`：无 PRD/UED 确认 → `needs_docs`；无关联研发 Issue → `no_issue`；存在阻塞/需介入 → `blocked`；全部 Issue done → `done`；其余 → `in_dev`。
- 筛选与 URL 状态：`parseManagementQuery` / `serializeManagementQuery` 维护 `?phase=&source=&project=&priority=&blocked=1&q=&req=`；页签计数在除 phase 外的当前条件下计算。
- 复用纯函数：`requirementFromIssue`、`parseSourceTrace`、`requirementMetaFromIssue`、`requirementWorkbenchSlices`、`findCollabWorkflow` / `resolveProjectWorkflow`、`workflowStartStatus`、`planLinearStage`（详情展示下一步动作与阶段轨道）。

### 3.3 工作台改造点

| 工作台 | 现状 | 目标改造 |
| --- | --- | --- |
| 调研工作台 | 候选需求创建（已统一到需求产出区，`research-workbench.tsx`） | 创建时补写 `需求层级 = L0 包需求`；界面文案改为 Epic；提供「手工输入 / AI 提炼草稿」双入口，AI 草稿必须确认；产出列表标明 Epic 与来源 |
| 文档工作台 | PRD / UED / 契约与 G2–G5、L0→L1 拆分树与创建子 Issue 已存在（`docs/`） | 左栏收口为「选择 Epic」；右栏明确「Feature / Story 产出」与推送研发状态；推送后可进入研发工作台；未完成 PRD/UED 的 Feature/Story 不允许推送 |
| 研发工作台 | 交付切片、直接输入、协同工作台、门禁（`dev/`）；无「Feature / Story → 新建研发 Issue」 | 输入队列改为 Feature / Story（不再消费 Epic）；新增「创建 Multica Issue」表单与关联 Issue 流水线面板；`createIssue` 复用现有接口（`project_id`、`parent_issue_id`、`status`、`priority`、`assignee_*`），创建成功后刷新关联 Issue 列表；保留工程师直接输入入口（创建轻量需求，不强制全部经 Feature/Story，已确认口径） |

## 四、实现拆分与上游接缝

### 4.1 新增定制文件

| 文件 | 职责 |
| --- | --- |
| `packages/custom-requirements/management/model.ts` | 层级构建、Epic 阶段 / 子项 devState / 文档状态汇总、筛选与计数、URL 查询解析、工作流阶段投影、研发 Issue 视图模型（纯函数） |
| `packages/custom-requirements/management/copy.ts` | 全部中文文案（标题、表头、状态、空态、表单提示），组件不写死文本 |
| `packages/custom-requirements/management/use-management-requirements.ts` | 组装 `useDeliveryRequirements()`、项目 / 工作流 / 状态查询、`childrenByParentsOptions` 批量读研发 Issue、URL 状态与选中节点 |
| `packages/custom-requirements/management/requirement-management-page.tsx` | 需求管理页：指标、页签、筛选、层级表格、空 / 错 / 加载态 |
| `packages/custom-requirements/management/hierarchy-table.tsx` | 层级表格行（Epic 展开、Feature/Story 子行、Issue chips） |
| `packages/custom-requirements/management/requirement-detail-panel.tsx` | 右侧链路详情：链、来源追溯、PRD/UED、Feature/Story、研发 Issue 与阶段轨道、动态 |
| `packages/custom-requirements/management/*.test.ts(x)` | 纯模型单测与页面集成测试（见 6.1） |
| `packages/custom-requirements/cockpit/research/`（改造） | Epic 创建补写层级属性；手工输入 / AI 草稿双入口与文案 |
| `packages/custom-requirements/cockpit/docs/`（改造） | Epic 选择器、Feature/Story 产出与推送研发入口；复用既有拆分与门禁 |
| `packages/custom-requirements/cockpit/dev/`（改造） | Feature/Story 队列 + 创建 Multica Issue 表单 + 关联 Issue 流水线面板 |
| `packages/custom-requirements/model.ts` / `delivery-control/`（增量） | 读取 `需求层级` 属性、`Requirement.level`、`sourceName`、`updatedAt`、`total/notSeeded` |

- `packages/custom-requirements/package.json` 的 `exports` 增加 `"./management": "./management/index.ts"`；`linear-flow/model.ts` 等现有纯函数直接复用。
- 不新增后端文件与迁移；`需求层级` 属性与 `split-children` 接口均已存在。调研创建 Epic 补写 L0 属性走现有自定义属性写入（`resolutionRequirementProperties` 扩展或创建后 `batchUpdateIssues`，需确认采用创建时写入以免二次请求）。

### 4.2 上游接缝（登记 `CUSTOMIZATIONS.md`）

| 文件 | 变更 | 风险 |
| --- | --- | --- |
| `packages/core/paths/paths.ts` | 新增 `cockpitRequirements()` 路径构造 | 低，仅路径登记 |
| `apps/web/app/[workspaceSlug]/(dashboard)/cockpit/requirements/page.tsx` | 薄路由，渲染 `RequirementManagementPage` | 低，自有路由 |
| `apps/desktop/src/renderer/src/routes.tsx` | 增加 `cockpit/requirements` 子路由 | 低，薄路由 |
| `apps/desktop/src/renderer/src/stores/tab-store.ts`（及测试） | `sanitizeTabPath` 放行 `cockpit/requirements` 并保留需求管理查询参数 | **中**，已持久化 tab 路径会经过该归一化（当前会把未知 `cockpit/*` 归到 `/cockpit/research`） |
| `packages/views/search/use-root-model.ts`（可选） | `cockpit` 搜索别名补充「需求管理 / 需求列表 / Epic / Feature / Story」 | 低，搜索别名 |

- `cockpit-page.tsx` 头部增加「需求管理」入口、调研 / 文档工作台内「查看全部需求」链接均在定制包内，不新增接缝。
- 不改 `packages/views/layout/panels/work-panel.tsx`（既有测试断言 Work 面板不再出现「需求管理」，入口收敛在 FDE 工作台空间）。

## 五、界面细节与约束

- 视觉沿用 FDE 工作台浅色风格与共享原语：`Button`、`Badge`、`Input`、`Select`、`Switch`、`Sheet`、`Table`；语义 token，不写死色值；圆角 / transition / focus 满足 `scripts/check-ui-radius-tokens.mjs`、`check-ui-transition-properties.mjs`、`check-ui-focus-outlines.mjs`。
- 层级徽标：`Epic`（紫）、`Feature`（蓝）、`Story`（蓝绿）、研发 Issue（等宽编号 chip + 状态色点）；状态色点与 Badge 语义对应（进行中 / 等待 / 完成 / 阻塞）。
- 键盘与可访问性：表行 `tabIndex=0`、`aria-selected`；展开按钮 `aria-expanded` + 可读名称；页签使用 `aria-pressed` 或 tab 角色；详情面板 `aside` 带 `aria-label`；表单字段均有可见 label；错误 `role="alert"`、加载 `role="status"`。
- 响应式：≥1280px 三栏（需求管理为表格 + 372px 详情；文档工作台 290 / 1fr / 320；研发工作台 320 / 1fr / 340）；1200px 以下详情与侧栏折到下方；980px 以下单列。
- 空态 / 错误态文案与可恢复动作明确；任何无数据字段显示占位符「— / 未开始 / 尚未创建」，不编造。

## 六、验证与验收

### 6.1 测试

- 纯模型（`management/model.test.ts`，node）：
  - 层级构建：L0 根 + L1 子项挂载、历史无层级数据回退、孤儿父需求、多项目；
  - Epic `phase` / 子项 `devState` / 文档状态汇总矩阵（调研中、文档设计、待创建 Issue、研发中、阻塞、已交付、已终止）；
  - 研发 Issue 过滤（带「需求」标签的子 Issue 不计入研发 Issue）、多个研发 Issue、工作流阶段投影（`workflowStartStatus` 首列、`planLinearStage` 下一步）；
  - 筛选 / 搜索 / 页签计数 / URL 解析往返；
  - `sourceWorkbench`（调研工作台 / 手工输入 / 文档工作台 / 研发直接输入）与来源追溯解析。
- 页面与工作台组件（jsdom，参考 `cockpit-page.test.tsx` mock 风格）：
  - 需求管理：层级渲染与展开/收起、选中详情、页签/搜索/阻塞过滤、URL 同步、空/错/加载/筛选无结果、选中项被筛选隐藏；
  - 调研工作台：手工输入创建 Epic 携带 L0 层级、AI 草稿需确认才创建；
  - 文档工作台：只显示 Epic 作为根、Feature/Story 产出列表、未完成文档时不可进入研发队列、就绪后 `devState` 推导状态；
  - 研发工作台：仅列 Feature/Story；创建 Issue 表单带入标题/描述/项目/绑定工作流/初始阶段；创建成功出现关联 Issue 与阶段轨道；失败保留表单并提示；一个 Feature/Story 可多次创建；工程师直接输入入口保留并创建轻量需求；
  - 已有测试更新：`cockpit-page.test.tsx`、`docs-workbench.test.tsx`、`dev-workbench.test.tsx`（如涉及入口文案 / props）；`tab-store.test.ts`；`package.json` 新导出。
- 校验命令（根目录）：
  - `pnpm --filter @multica/custom-requirements exec vitest run management cockpit`
  - `pnpm --filter @multica/custom-requirements typecheck`、`lint`
  - `node scripts/check-ui-radius-tokens.mjs`、`node scripts/check-ui-transition-properties.mjs`、`node scripts/check-ui-focus-outlines.mjs`
  - 改动 Web/桌面路由时补 `pnpm --filter @multica/web typecheck` 与桌面相关测试。

### 6.2 验收口径

1. 需求管理能按 `Epic → Feature/Story → 研发 Issue` 展示全部需求：Epic 可展开看子需求与关联 Issue；指标、页签计数与列表一致；搜索与筛选生效且写入 URL。
2. 调研工作台创建的需求（手工或 AI 草稿确认）均显示为 Epic（L0）并带来源追溯；调研工作台不产生 Feature/Story。
3. 文档工作台只以 Epic 为输入，PRD/UED 设计完成后可产出并确认 Feature/Story；未完成 PRD/UED 确认的不能进入研发队列（`devState = needs_docs`）。
4. 研发工作台只消费 Feature/Story，并保留工程师直接输入轻量需求入口；创建 Multica Issue 时选择项目并展示其绑定工作流与初始阶段，创建成功后关联到该 Feature/Story 并展示阶段轨道；Issue 状态变化能在需求管理回显。
5. 不新增服务端接口 / 表 / 迁移；`CUSTOMIZATIONS.md` 已登记全部接缝；`typecheck`、`lint`、单元与 UI 约束检查通过。

## 七、已确认与待确认

### 7.1 已确认（2026-12-25 设计评审，已按此实现）

1. **研发 Issue 与 Feature/Story 的关联方式**：用 `parent_issue_id` 把研发 Issue 挂在 Feature/Story（带「需求」标签的 L1 Issue）下，研发 Issue 不带「需求」标签；一个 Feature/Story 可关联多个研发 Issue。不引入独立需求实体或多对多关联表。
2. **工作流可配置的粒度**：沿用「项目绑定工作流」（创建时选项目，展示其绑定工作流；调整去工作流设置），不支持单个 Issue 覆写工作流。
3. **手工输入 Epic 的入口**：保留需求管理页的「手工录入 Epic」入口（`manual-requirement-dialog.tsx`），与调研工作台的「手工输入 / AI 提炼草稿」并存。
4. **工程师直接输入**：研发工作台保留「工程师直接输入轻量需求」入口，不强制全部经 Feature/Story；直接输入创建轻量需求（`origin = direct_input`），在需求管理「来源」中显示为「研发直接输入」。
5. **推送研发的语义**：纯推导，不持久化（见「已确认口径」第 3 条）。
6. **研发 Issue 的判定**：Feature/Story 下不带「需求」标签的子 Issue 即研发 Issue，工程师直接新建的普通子 Issue 同样计入（见「已确认口径」第 4 条）。
7. **需求管理入口位置**（2026-12-25，VTX-434；2026-12-26，MULT-264）：曾于应用左侧 rail 新增与「FDE 工作台」并列的「需求管理」独立入口（rail 空间 `requirements`，路径沿用 `/cockpit/requirements`），不属于 FDE 工作台的三个工作台。**MULT-264 已移除该左侧 rail 独立入口**（rail 空间 `requirements` 删除，`/cockpit/requirements` 归回 `cockpit` 空间），入口收敛为 FDE 工作台顶部「需求管理」文字跳转；需求管理页头只保留「新建 Epic」主按钮与「手工录入 Epic」次级按钮，「进入文档工作台」只在选中 Epic 后的详情面板提供。

### 7.2 待确认

1. **研发 Issue 是否需要显式标记**：当前按「Feature/Story 下不带『需求』标签的子 Issue」判定，工程师在 Multica 直接新建的普通子 Issue 也计入（见「已确认口径」第 4 条）。若后续需要区分「由研发工作台创建」与「工程师手建的普通子 Issue」，备选方案与成本：
   - 自定义属性（如「交付项来源」单选，选项「研发工作台」）：需新增属性定义与初始化，创建入口写入，历史数据按 `parent_issue_id` + 不带「需求」标签回填；需求管理与研发工作台改为读属性过滤。成本：服务端属性定义 + 投影读取 + 回填。
   - 标签（如「研发 Issue」）：无需服务端变更，创建入口自动贴标签，历史数据批量补标签；缺点是标签可被手动改动，需要约定标签体系。
   - 当前不做，保持纯标签过滤。
