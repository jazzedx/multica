# VGK 通关页（VertexCAD · wb=vgkpass）访问与产品/UX 评审

**记录日期**：2026-12-09  
**关联**：VERT-33041 协作看板 · VGK 外链舱；Multica 侧约定见 [harness-boards.zh.md](../harness-boards.zh.md)、[collab-board-redesign.zh.md](../collab-board-redesign.zh.md)  
**评审样本 URL**（热备镜像）：

```text
http://124.71.140.19:8765/testhoops/vertexcad/?room=cadmxd8chqpkeh&wb=vgkpass&home=0&tab=overview
```

**精简深链建议**（去掉无关 `room`）：

```text
?wb=vgkpass&home=0&tab=overview
```

实时版（需登录，页脚与 `_mirror.json` 指向）：`http://115.120.212.195:8765/testhoops/vertexcad/?wb=vgkpass&home=0&tab=overview`

---

## 1. 可访问性（2026-12-09 本机 HTTP 探测）

| 检查项 | 结果 |
| --- | --- |
| HTML | HTTP **200**，约 20KB |
| 静态数据 | `/outputs/vcad_vgkpass/overview/home.json` 可拉（约 95KB；当日 `generated: 2026-12-09 10:54:02`） |
| 镜像元数据 | `/outputs/vcad_vgkpass/_mirror.json`：`synced_at` 每小时同步，`online` 指向 115 实时入口 |
| API / WS | `/api/auth/me` 在 **124 镜像** 返回 **404**（`vgk-entry readonly mirror`）；页脚说明无 `/api`、无 WS |
| 能力边界 | **「回放下钻」**（`tab=runs`）等依赖实时数据/回放的能力在镜像上不可用 |

结论：**124 适合只读浏览「版本发布」等静态 tab**；回放、席位留言、登录协作应使用 **115 实时环境**。

---

## 2. 页面是什么

- 宿主：**VertexCAD**（`testhoops/vertexcad`），`?wb=vgkpass` 时由 `vgkpass.mjs` 接管整页（`body.vgkpass`，隐藏零件工作台与 3D 视口）。
- `home=0`：跳过李工首屏。
- `tab=overview`：默认首页；UI 一级 tab 文案为 **「版本发布」**（历史上称总览/overview）。
- 数据根：`/outputs/vcad_vgkpass` 静态 JSON（发布器 / cron 写入），非 Multica BFF。

**首页信息架构**（`overview/home.json`，约每 2 分钟刷新）：

- **左栏**：当前版本成果（提交、内核增量、改动文件、多类质量指标及数据来源、版本历史）。
- **右栏**：Harness 平台实况（今日合入、任务库/队列、席位与花费、合入轮次、registry 活动流等）。

当日快照要点（`home.json` 左栏 `version` / `metrics`，仅供评审日对照）：

- 版本：**0.50**（`0.50.20261209+8045053`，构建 2026-12-09 08:00 CST）。
- 已实现函数：**562 / 897**（链 `tab=api`）。
- 基准测试通过用例：**46,524 / 48,156**（链 `tab=bench`）。
- 真实建模场景一致步数：**40,836 / 114,283**（回放数据生成于 2026-11-11；链 `tab=siratscore`）。

---

## 3. 产品定位（AI 产品经理视角）

**定位**：VGK 内核 **Harness 指挥舱**（发布 + 流水线 + 质量下钻），不是面向业务用户的 CAD 产品首页。

| 受众 | 价值 |
| --- | --- |
| 内核负责人 / 发布值班 / 19 席周边 | 高密度、可链接、带来源说明的单一事实源 |
| Multica 协作看板点击「VGK」的普通成员 | 当前信息面过宽、术语内网化，需 **摘要 + 深链 + 环境标签** |

与 **Multica VERT-33041** 的分工：

- Multica：**导航入口、权限、任务上下文、摘要 KPI、环境提示**。
- 本页：**全量 tab、下钻、调试**；不在 Multica 内复刻全部一级 tab。

---

## 4. 信息架构评价

**优点**

1. 默认 `tab=overview`（版本发布）优先回答「今日发了什么、流水线是否正常」，再进 APITruth / 求交 / 合入。
2. 一级 tab 收口（`SHOWN`），隐藏 tab 仍可通过 `?tab=` 直达，利于 URL 稳定。
3. URL 承载下钻状态（`tab` / `fn` / `run` / `model` / `key` 等），适合交接与自动化。
4. JSON 内 `schema`、`generated`、`src`、口径字段对审计与 AI 读取友好。

**痛点**

1. **外壳错位**：先加载 CATIA 式 VertexCAD 再隐藏，首屏易误解为「建模器」。
2. **一级 tab 仍多**（版本发布、基准、考题、Sirat、VMK、能力地图、求交、全景/结构图、看板、合入、eqsub、云端席位等），缺 **按角色聚合的入口**。
3. **命名不一致**：URL `overview`、UI「版本发布」、注释「总览」并存。
4. **北极星不突出**：多指标并列、分母口径不同；高管/客户需自行拼叙事。
5. **新鲜度不均**：部分指标（如 SIRAT 场景）与右侧 2 分钟级 hub 同框，缺统一的 **数据截至** 视觉标识。

---

## 5. 交互与 UX 评价

**亮点**

- `vgkpass` 跳过 3D 进房预热，避免与大型 `status.json` 抢带宽（LOADUX）。
- 加载态分层（骨架 + 卡片内说明/失败原因）。
- 热备页脚明确镜像边界与实时入口（诚实降误用）。
- `Esc` 逐级退出下钻，符合调试工具习惯。

**待改进**

- 镜像环境仍可能执行 auth 探针，与只读语义冲突；宜 **镜像/演示模式短路登录**。
- 右侧 registry 事件密度高，建议默认折叠为「阻塞 / 队列 / 合入 / 花费」摘要。
- 关键口径依赖 `title` tooltip，触摸屏与键盘可达性不足。
- 若 iframe 嵌入 Multica，需约定 `embed` 裁切顶栏与 tab（垂直空间）。

---

## 6. 与协作看板「VGK」衔接建议（实现 Multica 时参考）

1. 侧栏 **VGK** 默认深链：`?wb=vgkpass&home=0&tab=overview`，文案与线上 tab **「版本发布」** 对齐。
2. 任务/issue 外链带业务 `tab`/`fn`/`part` 等，避免只给建模器 `room=`。
3. UI 显式区分 **热备（124）/ 实时（115）** 与数据同步时间。
4. 预设角色链接（示例）：PM → overview；质量 → bench + api；攻关 → ssi / sirattopic；发布 → cloudmerge。

---

## 7. 参考实现位置（VertexCAD 仓，非 multica 源码）

- 入口：`app.mjs` 内 `?wb=vgkpass` → 动态加载 `vgkpass.mjs`。
- 首页模块：`vgkpass.home.mjs`（`overview/home.json`）。
- 镜像页脚：`/vgk_entry/footer.js`（由 serve 注入 vertexcad `index.html`）。

---

## 8. 修订记录

| 日期 | 说明 |
| --- | --- |
| 2026-12-09 | 初稿：基于 124 镜像 HTTP 探测、`home.json` / `_mirror.json` 与 `vgkpass.mjs` 结构的产品与 UX 评审，供 VERT-33041 VGK 外链与信息架构对齐 |