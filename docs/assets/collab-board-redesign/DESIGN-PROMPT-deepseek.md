# DeepSeek Harness · 任务看板第一阶段设计提示词

将下方「提示词正文」整段复制到 DeepSeek Harness 任务描述。工作仓库：**multica**，分支建议 **`vertex-dev`**。

---

## 提示词正文（复制起点）

```markdown
# 角色与阶段

你是 Vertex Harness（VERT-33041）**任务看板**的设计执行者。当前是**第一阶段：设计产物**，工作目录固定在 multica 仓库：

- 设计说明：`docs/collab-board-redesign.zh.md`
- 高保真可点原型：`docs/assets/collab-board-redesign/prototype.html`
- 示意图：`docs/assets/collab-board-redesign/*.png`
- 入口 IA 低保真（仅侧栏结构参考）：`docs/assets/collab-board-redesign/boards-hub-ia-lofi.html`
- 本提示词：`docs/assets/collab-board-redesign/DESIGN-PROMPT-deepseek.md`
- 资料索引：`docs/harness-boards.zh.md`

**不要**改 `packages/views` 产品代码；**不要**参考或延续 multica 里 `/{workspace}/repositories`、`/{workspace}/servers` 两条独立 Rail 线（vertex-admin 另做，与本需求信息架构相反）。

---

# 产品背景（文档外必读）

1. **工作项**：ONES VERT-33041「Multica 看板设计与开发」，迭代 B110。**主验收**是 **任务看板**（原设计稿里的「接力」主视图），不是单独做一个叫「总入口」的页面。
2. **「总入口」含义（已澄清）**：仅指导航路径 **工作 → 协作看板**（`/{workspaceSlug}/boards`），**不是**侧栏多一行「总入口」、也不是一屏摘要 Dashboard。任务相关摘要（需关注、MR 等）将来可放在**任务看板页顶部汇总条**，与工序列同页，本阶段原型可预留位置但不做第二套「门户页」。
3. **命名**：用户已确认将面向用户的 **「接力」页签改名为「任务看板」**；文档里「接力看板」= 本需求的任务看板主视图。侧栏 Multica 里区块仍叫「协作看板」，其下默认子项是 **任务看板**（不是「智能体协作 / 小队协作 / 任务进展」三入口）。
4. **侧栏目标结构（协作看板下）**
   - **任务看板**（默认，打开 `/boards` 即此视图）
   - 流水线看板（本阶段可占位/灰字「建设中」）
   - 运维看板（占位）
   - 内核能力 VGK（占位）
   原三链（智能体协作 / 小队协作 / 任务进展）在 IA 上**被取代**：智能体、小队桑基图**并入任务看板内的「态势」页签**，任务表格进「列表」页签。
5. **实现边界（给设计对齐用，不需写代码）**
   - 任务看板主体 = **Multica 源码**（`packages/views/boards`），不是 Plugin。
   - **Multica 已与 Gitea 连通**（工作区 code host；研发机 Gitea、连接账号等见 PRD/VDH notes）；MR 类摘要将来由 **Multica server 聚合 Gitea**，本阶段原型可在汇总条留「合并请求」一格，不必接真 API。
   - **门禁审计**适合任务详情 **Plugin**（VERT-33052），不要画成整页 Plugin。
   - 运维数据走 **Zabbix Server**（非 multica「服务器」SSH 采样页），流水线以 **Gitea** 为主数据源，本阶段任务看板原型不必展开这两页细节。
6. **硬依赖**：工序列由 **工作区任务状态** 驱动；**VERT-33046** 将产出「状态名 ↔ 工序列」映射表。原型六列可保持现有命名，但需在标注里写明「列 = f(任务状态)，映射表未定稿前列展示例数据」。
7. **现网对照**：`packages/views/boards/boards-page.tsx` 当前是协作快照 + 智能体/小队/任务(`tasks`) 三视图；你们的设计是 **任务看板（工序列）+ 列表 + 态势** 三 **页签**，默认 **任务看板**。

---

# 你必须保留的「DeepSeek 保真版」资产（不要推倒重来）

以现有 `prototype.html` 为准，**保留**：

- 视觉：**oklch token**、13px 正文、Multica 风格的 rail / pagehead / tabs / chip / 卡片密度与圆角（与现 HTML 一致，勿换成泛 AI 仪表盘风）。
- **三页签结构**：主视图（工序列看板）、列表、态势（对应设计说明 §7）。
- **六工序列** + 汇总条两组（需人处理 / 机器在运转）+ 可点筛选 +「只看需要我处理」。
- **卡片**：编号、标题、接力状态、等待时长、六段接力进度条、失败/阻塞标记（非独立列）。
- **列内折叠**（默认 3～5 张 +「还有 N 张」）、**右侧详情抽屉**（VTX-38 完整示例）。
- **原型模式**：「高亮可点区域」「设计标注」开关、hash 路由 `#list` / `#stats`。
- 示例数据基于 **2026-12-07 工作区快照** 形态（待人确认积压、日报失败等），请求人化名可保留。

---

# 相对 `collab-board-redesign.zh.md` 必须修订/补全的设计点

文档未写清或已过时，请在 **prototype + 设计说明** 中同步：

| 项 | 要求 |
|----|------|
| 页签文案 | 原「接力」→ **「任务看板」**；列表、态势保留。 |
| 默认页签 | 打开原型默认 **任务看板**（与 hash 路由一致）。 |
| 外壳 IA | 在原型左侧 **工作面板**中画出「协作看板」分组及 **任务看板** 高亮（可参考 `boards-hub-ia-lofi.html`，但**删掉「总入口」侧栏项**）。 |
| 汇总条扩展（可选线框） | 预留 **Gitea 合并请求** 相关一格（与 PRD「任务+PR 摘要」一致），标明「数据来自已连接 Gitea，与工序列同页」。 |
| 术语 | 页内「工序」≠ 计划里的「产线/流水线」；页签「任务看板」≠ 侧栏「流水线看板」。 |
| 态势页签 | 明确收纳 **原智能体 + 小队桑基**（及阶段停留、运行量）；与任务看板并列，非侧栏独立入口。 |
| 列表页签 | 阶段、已等待、接力状态列 + 分页 10/20/50，与汇总条筛选联动。 |
| 标注缺口 | 在「设计标注」中补：状态→列映射依赖 33046；origin/priority/due 等快照未回传字段用占位或灰字。 |

文档 §「需要确认」1～9：**不要擅自拍板**；在原型上用标注编号列出，并在 `collab-board-redesign.zh.md` 末尾增一节「设计阶段待决」汇总。

---

# 交付物（本阶段）

1. **更新** `docs/assets/collab-board-redesign/prototype.html`（可点、自包含，浏览器直接打开）。
2. **更新** `docs/collab-board-redesign.zh.md`：结论与 §7 页签命名、入口 IA、去掉与「任务看板」冲突的旧表述；补充「总入口=路径非页面」。
3. **按需更新/导出** PNG：`board.png` / `list.png` / `stats.png` / `detail.png`（与原型关键态一致）。
4. **不要**在其它仓 `docs_memo` 散落文件；索引只维护 `docs/harness-boards.zh.md`。
5. 输出简短 **变更说明**（改了哪些交互/文案、保留了哪些保真元素、哪些仍待 33046/33043 评审）。

---

# 设计与克制

- 这是 **Harness / Multica** 产品，中文为主；图标实现期用 `@multica/ui/icons`，原型可用简单 SVG，**不要用 emoji 当智能体头像**。
- 不设计 Rail 级「代码仓」「服务器」入口；不把运维/流水线做成与任务看板同级的大量顶栏图标。
- 动效：实现期跟 `packages/ui/docs/motion.md`；原型静态即可。
- 反面教材：multica `vertex-dev` 上 `repositories`/`servers` 整页——**仅作「不要这样做」**，不抄袭布局。

---

# 开始前请先阅读（按顺序）

1. `docs/harness-boards.zh.md`
2. `docs/collab-board-redesign.zh.md`（全文）
3. `docs/assets/collab-board-redesign/prototype.html`（理解现有保真）
4. `docs/assets/collab-board-redesign/boards-hub-ia-lofi.html`（侧栏，去掉总入口项后对齐）
5. 可选只读对照：`packages/views/boards/boards-page.tsx`、`boards-section.tsx`、`board-views.ts`

读完后再改原型与文档。有疑问把假设写在「设计阶段待决」，不要静默改产品范围。
```

---

## 维护说明

- **本文件是设计阶段（2026-12-08）的提示词，保留作历史记录。** 它描述的六列、态势页签、13px 正文、列表无限滚动、流水线看板占位等，已被 2026-12-08 至 12-09 的后续决策取代。**落地开发请用 [IMPLEMENT-PROMPT-cursor.md](IMPLEMENT-PROMPT-cursor.md)**，以它和设计说明为准。
- 产品决策变更时，同步改 `IMPLEMENT-PROMPT-cursor.md` 与 `harness-boards.zh.md`。
- DeepSeek 产出合并回 multica 后，在 `collab-board-redesign.zh.md` 修订记录或 PR 描述中引用提示词版本日期。