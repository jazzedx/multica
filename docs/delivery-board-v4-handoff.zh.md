# 项目交付看板 v4 · 落地交接（Multica 智能体）

**工作项**：VERT-33041 / 交付子项 VERT-33058  
**分支**：`vertex-dev`（或自 `origin/vertex-dev` 切 `feat/*`，PR/MR 回 `vertex-dev`）  
**状态**：原型 v4 已定稿；产线代码尚未实现第四看板视图。  
**读者**：Multica 仓库上运行的编码智能体（Claude 等）。

---

## 1. 产品结论（先读）

| 议题 | 结论 |
| --- | --- |
| **范围（首版）** | **v4 交付总表 + KPI 五格 + 页头呼吸同步**；不含 ONES 导入、AI 风险评估、路线图/横道图/wiki 大块（见 `collab-board-redesign.zh.md` 5.4 历史说明，**以 v4 段落为准**）。 |
| **「业务项目」** | **只有 Multica Project 一种项目概念**（工作区会话/任务维度 = 业务交付维度）。不再做 ONES 底稿导入或 ONES 工单列。 |
| **总表一行** | **一行 = 一个可见的 Multica Project + 可选「交付扩展」记录**（分组、交付产物、交付对象）。计划起止**只读** `project.start_date` / `project.due_date`，扩展表不存日期，避免双写漂移。 |
| **项目进展** | 只读 **`GET /api/projects/{id}/progress`** / 列表里的 `Project.progress`（`percent`、`started`、`completed`、`scope`），**不是**工序均值。 |
| **下钻任务** | 展开后展示该 **`project_id` 下全部 issue**（排序策略与任务看板一致即可，如 `updated_at desc`）；列与总表 **同列对齐、无子表头**；点行打开 **已有任务/接力抽屉**（复用 `TaskBoardView` / `TaskDetailDrawer` 路径）。 |
| **编辑** | 仅 **交付扩展字段**；项目属性在 **项目详情** 维护。内联编辑行 **紧贴项目行、位于下钻之上**。 |
| **权限** | 见 `collab-board-redesign.zh.md` §5.4 权限表：`guest` 只读；编辑 = workspace **owner/admin** 或 **交付行负责人**（与 **`project.lead_id`** 对齐；扩展表**不存** `owner` 副本，负责人读时取项目自身字段；项目无负责人时仅 owner/admin 可写）。 |
| **页头** | 标题右侧 **同款呼吸灯**：复用 `BoardLiveSync`（流水线/运维/任务已有），新增 `delivery` variant + i18n。 |

---

## 2. 原型 = 交互权威（只读参考，勿改 `docs/` 设计稿逻辑）

| 文件 | 作用 |
| --- | --- |
| `docs/assets/collab-board-redesign/prototype.html` | 入口；侧栏 `#delivery` |
| `delivery.js` / `delivery-data.js` | v4 总表、KPI、筛选、下钻、内联编辑、进度条呼吸 |
| `prototype.css` | `.dlv-*` 样式（落地时 **映射到** `text-body`/`text-caption` 与 semantic token，勿抄小于 12px） |
| `shared-wf-dropdown.js` | 筛选下拉与任务看板同构（`wfDropdown`） |
| `docs/collab-board-redesign.zh.md` | §5.4 **v4 交互（2026-12-15）** + 权限规格 |

**本地验证**：浏览器打开 `prototype.html` → 项目交付看板 → 展开「Vertex 协作看板交付包」。

### v4 总表列（9 列）

展开 | 项目标题 | 负责人 | 计划起止 | 交付产物 | 交付对象 | 分组 | 项目进展 | 操作

### 任务下钻列映射（无子表头）

| 总表列 | 任务行 |
| --- | --- |
| 项目标题 | 任务号 + 标题；次行状态胶囊 |
| 负责人 | 处理人/智能体 |
| 计划起止 | 「已等」时长 |
| 产物/对象/分组 | `—` |
| 项目进展 | 当前工序名 + 工序步骤 % + 细进度条；`running` 时条 **呼吸动效** |
| 操作 | 空 |

### KPI 五格（首版要做）

交付行数、需关注（规则风险）、进展阻塞/失败、未关联任务、计划已逾期——逻辑见 `delivery.js` 的 `renderKpis`（去掉 ONES/评估依赖即可）。

### 进度条呼吸（项目行 + 任务行）

- **项目行**：`percent < 100` 且 `progress.started > 0` → compact 蓝条 `is-active`（灰底、满 100% 绿条）。
- **任务行**：`state === running` 且工序 % &lt; 100 → 同上。
- 遵守 `packages/ui/docs/motion.md` 与 `prefers-reduced-motion`（原型 CSS 关键字：`dlv-step-prog`、`is-active`、`dlv-mp--step-live`）。

### 编辑按钮

- 可编辑：主色 + `i-pencil` +「编辑」/「编辑中」。
- 不可编辑：锁 +「编辑」置灰；**禁用原因仅 hover tooltip**（`aria-label` 保留）。

---

## 3. 现网代码地图（要实现的位置）

| 层级 | 路径 | 说明 |
| --- | --- | --- |
| 路由/壳 | `packages/views/boards/boards-page.tsx` | `PageHeader` + `BoardLiveSync`；今日仅 `task \| pipeline \| ops` |
| 视图注册 | `packages/views/boards/board-views.ts` | 增加 `delivery`、`?view=delivery` |
| 侧栏 | `packages/views/layout/panels/boards-section.tsx` | `CollabBoardLinks` 随 `BOARD_VIEWS` 扩展 |
| 呼吸灯 | `packages/views/boards/board-live-sync.tsx` | 增加 `variant: "delivery"` |
| 同步状态 | `board-header-sync.ts`、`board-auto-refresh.ts` | 60s 周期与 pipeline 一致 |
| 项目进展（详情参考） | `packages/views/projects/components/project-progress-section.tsx` | **不要**直接搬三段色条到表格；做 **compact 单行 percent 条** |
| 任务抽屉 | `packages/views/boards/task-board/task-detail-drawer.tsx` 等 | 下钻点击复用 |
| 协作数据 | `packages/core/collaboration/`、`boards-model.ts` | 工序/运行态可选用于任务行状态 |
| API 已有 | `GET /api/projects/:id/progress` | `packages/core/projects/queries.ts` |

**尚无**：`packages/views/boards/delivery-board/`、交付扩展 **REST API**、DB 表。

---

## 4. 后端契约（首版必做，已拍板）

### 4.1 新建 workspace 级「交付扩展」

- **不要** ONES 同步表。
- 建议资源：`/api/workspaces/{workspaceId}/delivery-packages`（名称可微调，前后端一致即可）。
- 每条记录至少：`project_id`（UUID）、`category_id` 或分组枚举、`delivery_artifact`、`delivery_target`、排序 `position`、审计时间戳。
- **不建外键**；handler 内校验 project 属于 workspace 且调用方可见（与 `requireProjectVisible` 一致）。
- 列表接口：返回 **可见 project** 与扩展记录 **left join**（无扩展则默认空字段仍出一行）。
- PATCH：仅扩展字段；校验编辑权限（owner/admin 或 project lead）。

### 4.2 迁移

- 独立 migration 文件；索引 `CREATE INDEX CONCURRENTLY` 按 `AGENTS.md` 登记 `server/cmd/migrate/main.go`。
- sqlc 更新后 `make sqlc`；malformed response 测试。

### 4.3 实时

- issue/project 变更时 invalidate 交付列表 query + `projectProgress`（参考 `invalidateProjectProgress`）。

---

## 5. 前端实施顺序（建议 PR 切片）

1. **契约**：Go handler + zod schema + 权限测试（可单独 PR）。
2. **入口**：`BOARD_VIEWS`、侧栏、i18n、`BoardLiveSync` delivery。
3. **主界面**：`DeliveryBoardView`、筛选、表格、展开/编辑/下钻、抽屉接线。
4. **组件**：`BoardCompactProgress`（含呼吸）、`DeliveryKpiStrip`。
5. **文档**：`apps/docs` 第四看板入口与中英文说明（行为变更同步各 locale）。
6. **验证**：`pnpm typecheck`、`pnpm lint`、`pnpm test`；UI 改动截图/录屏；动效用 `scripts/motion/capture.mjs`。

---

## 6. 明确不做（首版）

- ONES 导入 / ONES 列 / Multica 工单列 / AI 风险列与评估弹窗。
- `collab-board-redesign.zh.md` 5.4 中 wiki 期路线图、横道图、候选池（除非单独立项）。
- 在 `packages/views` 定义 Zustand store（筛选可 URL + Query；持久草稿再用 core store）。
- 参考 `/{workspace}/repositories` 独立 Rail 线。

---

## 7. 平台纪律（与三看板一致）

- 读 `AGENTS.md`、`docs/collab-board-style-guide.zh.md`（§14 计划层规则中 **与 v4 冲突处以 v4/原型为准**）。
- `packages/ui/docs/motion.md`、`button.md`、`dialog.md`。
- 图标 `@multica/ui/icons`（缺则 multica-icons skill）。
- TanStack Query 带 `wsId`；mutation 注意 unmount 回调规范（`AGENTS.md` State Rules）。

---

## 8. 智能体提示词

复制整段见：**[assets/collab-board-redesign/IMPLEMENT-PROMPT-delivery-v4.md](assets/collab-board-redesign/IMPLEMENT-PROMPT-delivery-v4.md)**。

---

## 9. 变更记录

| 日期 | 说明 |
| --- | --- |
| 2026-12-15 | v4 原型定稿；交接文档；拍板：v4+KPI、新 API、下钻=项目下全部 issue、无 ONES |