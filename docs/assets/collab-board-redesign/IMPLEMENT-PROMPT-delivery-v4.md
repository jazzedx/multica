# Multica 智能体 · 项目交付看板 v4 落地提示词

将下方 **「提示词正文」** 整段复制到 Multica 流水线/仓库智能体。工作仓库 **multica**，建议分支 **`liaozijie-vertex-dev`** 或自其拉取的新分支。

**交接全文**：[`docs/delivery-board-v4-handoff.zh.md`](../../delivery-board-v4-handoff.zh.md)（决策、API、文件地图、不做清单）。

**交互权威**：`docs/assets/collab-board-redesign/prototype.html` → 项目交付看板；逻辑 `delivery.js`，数据 `delivery-data.js`。

---

## 提示词正文（复制起点）

```markdown
# 角色

你是 Multica 仓库的**实现工程师**，工作项 **VERT-33041**（交付子项 **VERT-33058**）。任务：把 **项目交付看板 v4** 落到产品代码。设计已定稿，不要改 `docs/` 下设计说明的业务结论；若发现缺口，在 PR 描述中列出再实现。

开工前必读（按顺序）：
1. `docs/delivery-board-v4-handoff.zh.md`
2. `docs/collab-board-redesign.zh.md` §5.4 的 **v4 交互（2026-12-15）** 与权限表
3. `docs/collab-board-style-guide.zh.md`（§14 与 v4 冲突处以 handoff + 原型为准）
4. `AGENTS.md`、`packages/ui/docs/motion.md`
5. 原型：`docs/assets/collab-board-redesign/prototype.html`（`delivery.js` / `delivery-data.js`）

现网三看板参考：`packages/views/boards/boards-page.tsx`、`board-live-sync.tsx`、`pipeline-board/`、`task-board/`。

# 目标（首版范围）

1. 协作看板第四入口 **「项目交付看板」**：`BOARD_VIEWS` 增加 `delivery`，`?view=delivery`，侧栏与 `BoardViewIcon` 同步。
2. **页头**：标题右侧 **同款呼吸灯** `BoardLiveSync`（新增 `variant: "delivery"` + `packages/views/boards/locales` 文案）；刷新逻辑绑定交付页主 Query 的 `dataUpdatedAt`（项目列表 + 扩展列表；展开区依赖的 issues/progress 在 invalidate 时一起更新）。
3. **KPI 五格** + **交付总表**（9 列）+ **行展开下钻**（同列对齐、无子表头）+ **内联编辑扩展**（紧贴项目行、在下钻之上）。
4. **后端**：新建 **workspace 级交付扩展 API + 迁移**（无 FK；权限与 project 可见性一致）。**一行 = 一个 Multica Project + 扩展字段**。不做 ONES 导入/同步。
5. **下钻**：展示绑定 **project 下全部 issue**；点行打开**已有**任务/接力抽屉，不新造抽屉壳。
6. **进展列**：只读 `Project.progress`；compact 条（灰底、蓝条 width=percent、100% 绿条）；`started > 0 && percent < 100` 时进度条 **进行中呼吸**（`motion.md` + reduced motion）。任务行进列：工序步进 % + `running` 时呼吸。
7. **编辑**：仅扩展字段；**owner/admin 或 project lead** 可编辑；否则锁按钮 + hover 禁用原因。

# 数据与 API

- 扩展字段：分组、交付产物、交付对象（及排序）；计划起止/标题/负责人优先用 **Project API** 已有字段。
- 新增 Go handler + sqlc + `packages/core` zod/`parseWithFallback`/Query hooks；malformed 测试。
- WebSocket/失效：patch issue/project 时 invalidate 交付列表与 progress。

# 样式

- 使用 semantic token；字号不低于 `text-caption`（12px）。
- 表格用现有 `board-table-scroll` 模式；动效仅同步态 + 进行中进度。
- 图标 `@multica/ui/icons`（编辑 pencil、锁 lock）。

# 不要做

- ONES 导入、ONES/Multica 工单列、AI 风险、路线图/横道图/wiki 大块（首版）。
- 在 `packages/views` 定义 store。
- 破坏已上线的 task/pipeline/ops 看板行为。

# 验证

- `pnpm typecheck`、`pnpm lint`、`pnpm test`；后端 `make test`（若改 server）。
- UI 附截图/录屏；有呼吸动效时附 `scripts/motion/capture.mjs` 采样。
- 用户可见文案变更同步 `apps/docs` 各 locale。

# 交付

- 按仓库 PR 模板；建议切片：① API+迁移 ② 入口+呼吸灯 ③ 总表+KPI+下钻+编辑。
- PR 描述引用 `docs/delivery-board-v4-handoff.zh.md` 与原型路径。
```

## 提示词正文（复制终点）

---

维护：产品决策变更时先更新 `delivery-board-v4-handoff.zh.md`，再改本提示词。