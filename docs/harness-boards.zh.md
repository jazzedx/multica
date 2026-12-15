# VERT-33041 · Harness 协作看板 · 本仓资料索引

**工作项**：VERT-33041（Multica 看板设计与开发）  
**产品入口约定**：`工作 → 协作看板`（`/{workspaceSlug}/boards`），不在左侧 Rail 另开「代码仓 / 服务器」平行入口。

开发/评审用材料请优先读本目录下文件，勿散放在其他仓的 `docs_memo`。

| 资料 | 路径 | 说明 |
| --- | --- | --- |
| 任务看板设计说明 | [collab-board-redesign.zh.md](collab-board-redesign.zh.md) | 任务看板（2026-12-11 起单一视图：需要我处理、按工作流切分的统计）、流水线看板、运维看板、项目交付看板、入口；入口与页签见第 7 节 |
| VGK 通关页评审 | [collab-board-redesign/vgk-vertexcad-entry-review.zh.md](collab-board-redesign/vgk-vertexcad-entry-review.zh.md) | VertexCAD `wb=vgkpass` · `tab=overview`（版本发布）访问性、产品/UX 点评、124 镜像 vs 115 实时、Multica VGK 深链建议（2026-12-09） |
| 项目交付看板设计 | [collab-board-redesign.zh.md](collab-board-redesign.zh.md) 5.4 节（**v4 总表为准**）；原型 `delivery.js` | 计划层历史含路线图/横道图；**落地首版见** [delivery-board-v4-handoff.zh.md](delivery-board-v4-handoff.zh.md) |
| **项目交付看板 v4 落地交接** | [delivery-board-v4-handoff.zh.md](delivery-board-v4-handoff.zh.md) | API 契约、现网文件地图、权限、不做清单、PR 切片 |
| **Multica 智能体提示词（交付 v4）** | [assets/collab-board-redesign/IMPLEMENT-PROMPT-delivery-v4.md](assets/collab-board-redesign/IMPLEMENT-PROMPT-delivery-v4.md) | 复制给线上流水线编码智能体 |
| **任务看板样式与交互规范** | [collab-board-style-guide.zh.md](collab-board-style-guide.zh.md) | 写代码前必读：字号、颜色、间距、卡片、列、窗口宽度分档、汇总条、动效、文本截断、列表分页、文案、可访问性。数值以它为准 |
| **流水线看板数据字段** | [pipeline-board-data.zh.md](pipeline-board-data.zh.md) | 流水线看板能显示哪些数据、每个字段从哪里来、哪些现在拿不到；落地前要改的两项设置；Multica 与 ONES 编号的分工。原型设计的依据 |
| **运维看板数据字段** | [ops-board-data.zh.md](ops-board-data.zh.md) | 运维看板能显示哪些数据。核心结论：第一版不等 Zabbix，用平台已有的服务器采样（每 60 秒刷新，CPU、内存、磁盘、服务、端口）；只保留最新一次，趋势和告警列为后续；磁盘和服务要过滤 |
| 任务看板交互原型 | [assets/collab-board-redesign/prototype.html](assets/collab-board-redesign/prototype.html) | 浏览器直接打开这一个文件。侧栏「协作看板」下可切换任务看板、流水线看板、项目交付看板、运维看板；`#pipeline`、`#delivery`、`#ops` 直达，任务看板另有 `#mine`、`#all`、`#detail`。任务看板 2026-12-11 起是单一视图（没有页签）。样式、数据、逻辑拆在同目录的 `prototype.css`、`prototype-data.js`、`prototype.js`、`pipeline-data.js`、`pipeline.js`、`ops-data.js`、`ops.js` 里，看原型不用打开它们 |
| **DeepSeek 设计提示词** | [assets/collab-board-redesign/DESIGN-PROMPT-deepseek.md](assets/collab-board-redesign/DESIGN-PROMPT-deepseek.md) | 设计阶段（2026-12-08）的提示词，保留作历史记录。其中六列、态势页签、13px 正文、无限滚动、流水线看板占位已被后续决策取代，**落地不要以它为准** |
| **Cursor 落地开发提示词** | [assets/collab-board-redesign/IMPLEMENT-PROMPT-cursor.md](assets/collab-board-redesign/IMPLEMENT-PROMPT-cursor.md) | 任务/流水线/运维三看板（2026-12-09）。**项目交付 v4 用** [IMPLEMENT-PROMPT-delivery-v4.md](assets/collab-board-redesign/IMPLEMENT-PROMPT-delivery-v4.md) |
| 入口信息架构低保真 | [assets/collab-board-redesign/boards-hub-ia-lofi.html](assets/collab-board-redesign/boards-hub-ia-lofi.html) | 侧栏 IA v1，已去掉「总入口」行；默认项是「任务看板」 |
| 示意图 | [assets/collab-board-redesign/](assets/collab-board-redesign/) | board / detail / list / stats / pipeline / ops / ops-detail PNG |
| 需求 PRD（正文） | VDH `20261207-multica-boards/01-requirements.md` 或 ONES Wiki《01 需求 PRD》 | 版本以 v0.3.1 为准；VDH 目录在仓库外，路径见各 IDE 项目配置 |
| 技术备注（不进 PRD） | 同上工作项目录 `notes.md` | 仓库落点、Gitea、Zabbix |

**现网代码入口（实现时改这里）**：`packages/views/layout/panels/boards-section.tsx`、`packages/views/boards/*`。

**与本需求无关、勿当蓝本**：`/{workspace}/repositories`、`/{workspace}/servers`（vertex-dev 另线提交）。

**交给 Cursor（或其他编码智能体）落地时的阅读顺序**：

1. 本页（资料索引）→ 2. [collab-board-redesign.zh.md](collab-board-redesign.zh.md)（设计说明：工序列、页签、流水线看板的页面结构与决定）→ 3. [collab-board-style-guide.zh.md](collab-board-style-guide.zh.md)（样式数值：字号、颜色预算、间距、动效、文案、可访问性）→ 4. [pipeline-board-data.zh.md](pipeline-board-data.zh.md)（流水线看板的数据字段、同步机制、落地前要改的设置）→ 5. 原型文件（`prototype.html` 加同目录五个 js/css，行为以原型为准）。实现平台侧约定见 `AGENTS.md` 与 `packages/ui/docs/`（motion、button、dialog）。