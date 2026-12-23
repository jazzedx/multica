# [MULT-233] 文档工作台首页布局收敛 — 方案设计

- Issue：MULT-233（`01a29bbe-6299-7cba-a3f8-8aacc86d02f4`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-22
- 代码基线：`origin/main` `225cf2a9f1f0f7b2812d0c7e1c1d514e8a9d3dab`；任务分支：`xuhaibo/fea_233`
- 主要代码：`packages/custom-requirements/cockpit/docs/{docs-workbench.tsx,copy.ts,guidance.tsx,guidance-model.ts,shell-model.ts}` 及对应测试 `docs-workbench.test.tsx`、`guidance.test.tsx`
- 只读复用：`packages/custom-omac/server/pipeline/{evidence-chain.ts,schemas.ts}`（证据链 schema/哈希）
- 相关 issue：MULT-226（使用引导，能力须保留）、MULT-191（自动推进刹车，须保留）；MULT-230（自动推进条遮挡）、MULT-231（拆分树状态）为并行问题，本方案不重复解决

## 一、范围边界

### 1.1 目标

把文档工作台首屏从「三层入口 + 机制说明 + 教学常驻 + 输入区错位」收敛为：**一句用户能懂的话 + 一个明确主操作 + 可展开的次级入口**；对话区去掉实现机制口吻的文案；底部输入区在 1440×900 / 1280×800 等视口下按钮对齐、建议提示不溢出裁切。

### 1.2 范围内（In scope）

1. `docs/copy.ts`：收口首屏文案——删除/改写 `shell.onlyArtifactsHint` 机制说明；新增单一主角的标题/主按钮/次级入口文案；`guidance.*` 教学文案保留但改为收纳区使用。
2. `docs/guidance.tsx`：`CockpitHomeGuidance` 拆分为「起手式动作组」与「教学收纳区」；`ContextualComposer` 建议提示改为响应式不溢出；保留 `TermHint` / 引导可重看入口的可达性。
3. `docs/docs-workbench.tsx`：首屏信息架构调整（hero 唯一主角、会话区与首页视觉分离、意图路由卡只在真实会话中出现且改为用户语言）、对话区机制说明移除、composer 布局与建议提示响应式修正、`data-home-more` 收纳教学内容。
4. `docs/guidance-model.ts`：如主按钮/空态动作需要按真实数据推导，扩展纯函数；不造假数据。
5. 测试：`docs-workbench.test.tsx`、`guidance.test.tsx` 更新首屏断言并补充「唯一主角 / 教学收纳 / 窄视口不溢出 / 输入区对齐」用例。
6. 本工位交付物：仅新增本设计文档；implementation 证据只追加到 `pipeline/state` 分支证据链。

### 1.3 范围外（Out of scope）

- 不改服务端 Go API、存储、门禁引擎、数据模型、权限；不新增接口。
- 不改 MULT-230（自动推进条遮挡）、MULT-231（拆分树状态）各自的问题域；仅保证整体布局不与之冲突。
- 不做 i18n / locale；不改 `pnpm-lock.yaml`；不引硬编码色值，沿用现有 UI 组件与主题 token；遵守 `scripts/check-ui-*.mjs`（focus outlines / radius tokens / transition properties / wildcard exports）。
- 不自行推进 issue 状态或改派；方案确认后等待 XHB 在 `flow_design_review` 签认。

### 1.4 验收口径（对应 Issue 6 条 AC）

1. 首屏不再同时出现「意图分流横条 + 想推进哪份文档 hero + 文档工作台大卡片」三层重复入口，有唯一清晰主操作。
2. 顶部对话区不再出现「折叠对话气泡为时间线摘要，突出产物卡片连续阅读。」这类机制说明文案，改为用户可理解的轻量控件。
3. 「这里怎么运作 / 术语 / 看 1 分钟新手引导」不常驻首屏，收纳到可展开 / 可跳过的引导中且可重看。
4. 底部发送按钮与输入框对齐不重叠；建议提示在 1440×900、1280×800 下不水平溢出、不被裁切。
5. MULT-226、MULT-191 已验收能力不回归；前端测试与构建通过，遵守 `scripts/check-ui-*` 约束。
6. 走查记录：改前 / 改后截图对照（空数据与有数据两种状态）。

## 二、根因（代码走查结论）

| 编号 | 位置 | 根因 |
| --- | --- | --- |
| R1 | `docs-workbench.tsx:2105-2128` + `guidance.tsx:51-65` | 首屏同一纵向流里并列 `data-home-hero`（「想推进哪份文档？直接说。」+ `homeHint` 讲「AI 会按意图分流」）与 `CockpitHomeGuidance` 大卡片（`valueTitle`「文档工作台：一步步把需求写成文档」+ `valueHint` + `boundary`），同一件事重复三层表达，且 `homeHint` 与 `valueHint` 均为机制说明口吻。 |
| R2 | `docs-workbench.tsx:2942-2945` | `renderConversationTurns()` 与 `renderHome()` 在同一滚动容器内纵向堆叠，无分区；用户发出消息后会话与首屏引导混排，分不清「对话」与「入口」。 |
| R3 | `docs-workbench.tsx:2041-2059` + `shell-model.ts:141-147` | 路由卡 `data-route-card` 文案「按意图分流入规格流程」是内部术语，且随每条 turn 出现在会话流中，首屏视觉上成为第三个入口。 |
| R4 | `docs-workbench.tsx:1877-1885` + `copy.ts:41` | 对话区 toolbar 常驻 `onlyArtifactsHint`「折叠对话气泡为时间线摘要，突出产物卡片连续阅读。」——纯实现机制说明，与右侧「仅看产物」按钮关系不明。 |
| R5 | `guidance.tsx:67-114` + `docs-workbench.tsx:2148-2202` | `CockpitHomeGuidance` 把起手式卡、`howTitle`「这里怎么运作」三步、`data-guidance-terms` 术语条、`data-guidance-tour-entry` 新手引导常驻首屏；`data-home-more` 虽存在但教学主入口仍在常驻区，首屏信息密度过高。 |
| R6 | `docs-workbench.tsx:2746,2778,3061-3097` + `guidance.tsx:328-360` | 滚动容器 `overflow-hidden` + 输入区 `flex items-end` 使发送按钮与 textarea 底边对齐但视觉上压在输入框右端；建议提示 `ContextualComposer` / `data-home-suggestions` 虽用 `flex-wrap`，但子项未约束 `min-w-0`/`max-w-full`，长文案在窄视口被父容器横向裁切。 |

> 说明：以上为代码走查结论；实际像素错位与裁切须在 station_7 以浏览器复现（1440×900 / 1280×800 / 窄视口）并最终确认，不凭截图直接定实现细节。

## 三、技术方案

### 3.1 总体原则

**单一主角、对话与入口分区、教学可收纳、输入区响应式**。不新增接口、不改数据模型；所有文案集中在 `copy.ts`，布局改动集中在 `docs-workbench.tsx` / `guidance.tsx`，数据推导在 `guidance-model.ts` 保持纯函数。

### 3.2 首屏信息架构：唯一主角

**决策：保留并强化 hero 作为唯一主角，合并 `CockpitHomeGuidance` 大卡片，意图路由卡降级为会话内结果。**

1. `data-home-hero`（`docs-workbench.tsx:2110-2116`）：
   - 标题改为面向用户的一句话（沿用 `homeTitle`，但重写 `homeHint` 为明确下一步，不再解释「按意图分流」）。
   - 增加**唯一主按钮**：由真实数据推导——有可续接会话时「接着上次」，无需求时「新建候选需求」/「开始新需求」，其余为「直接描述你要写的文档」并聚焦输入框。主按钮落在 `guidance-model.ts` 的 `derivePrimaryAction(...)`，复用现有 `guidanceStarterCards` 的数据来源，不造假。
   - `data-home-suggestions` / `data-home-quick-actions` 从常驻主区移入 `data-home-more` 收纳区，避免并列主操作过多。
2. `CockpitHomeGuidance`（`guidance.tsx:51-116`）：
   - 移除 `valueTitle` / `valueHint` / `boundary` 的常驻展示（与 hero 重复），仅保留**起手式动作组**（3 张真实数据卡，保留 `data-starter` 与 `enabled` 逻辑）。
   - 新增 `variant?: "home" | "compact"`：home 用精简动作组；`compact` 用于 `data-home-more` 内承载教学区（how / terms / tour replay）。
3. `data-home-more`（`<details>`，保持可展开/可重看）：收纳 `howTitle` 三步、`data-guidance-terms`、新手引导入口（`data-guidance-tour-entry` 与 `tourReplay`），文案集中 `copy.ts`。新增 `data-guidance-teaching` 包裹，便于测试与采样。
4. 意图路由卡（`docs-workbench.tsx:2041-2059`）：
   - 文案由「按意图分流入规格流程」改为用户语言，如「已按你的描述找到入口：规格流程」；`nextStepAction` 保留。
   - **仅在真实会话 turn 中存在时渲染**，首屏无 turn 时不出现；在会话流与首页之间加一条轻量分隔（`data-home-divider` + 一句「对话记录」），解决 R2 的混排。
   - 不新增第三种首屏入口：route card 的视觉权重低于 hero（弱边框、caption 文案），不再用大横条样式。

### 3.3 对话区去机制说明

- 删除 `docs-workbench.tsx:1877-1885` 中常驻的 `onlyArtifactsHint` 段落；`onlyArtifacts` 为 false 时 toolbar 左侧不再显示解释文案，只保留右侧「仅看产物」轻量切换（`data-only-artifacts-toggle` 保留，`aria-pressed` 保留）。
- `copy.ts:41` 的 `onlyArtifactsHint` 删除或改为空串；`onlyArtifactsCollapsed(n)` 改为用户语言「已折叠 N 条对话，按产物排列。」，仅在折叠态显示简短状态，不解释实现机制。
- 不改变 `onlyArtifacts` 的状态逻辑与产物卡渲染，仅改文案呈现。

### 3.4 输入区与建议提示响应式

1. composer（`docs-workbench.tsx:3061-3097`）：把 `flex items-end` 改为 `grid grid-cols-[minmax(0,1fr)_auto] items-center`，textarea 加 `min-w-0`，发送按钮加 `shrink-0`，确保两者不重叠且按钮始终可见；保留 `data-composer-send` / `data-ai-composer` 及所有提交/拖拽逻辑。
2. 建议提示：`ContextualComposer`（`guidance.tsx:338-360`）与 `data-home-suggestions`（`docs-workbench.tsx:2155-2178`）的子项统一加 `min-w-0 max-w-full whitespace-normal break-words`，过长文案 `title` 保留全文；在 1280px 以下视口把提示行折叠为「更多示例」`<details>`（可展开），避免横向溢出被 `overflow-hidden` 裁切。
3. 外层容器（`docs-workbench.tsx:2746,2778`）保持 `overflow-hidden`，但内部滚动区改为 `overflow-x-hidden overflow-y-auto`，并给直接子项 `min-w-0`，从根因上避免横向裁切。
4. 保留 `MULT-230` 自动推进条与错误条现状（不在本方案范围），但确认新布局不再叠加新的遮挡层。

### 3.5 数据真实性与能力保留

- 主按钮、起手式卡、空态、下一步、术语解释、新手引导均来自现有真实数据/状态（`guidanceStarterCards`、`guidanceState`、`homeEmptyState`、`autoAdvanceRequirement`），不造假。
- MULT-226 已验收能力（起手式真实数据、术语解释、新手引导可跳过可重看、空态、自动推进刹车）与 MULT-191 刹车逻辑不回归；仅调整呈现位置与文案，不改状态机。
- 所有新增/修改文案写入 `DOCS_COPY`；组件不写死中文；沿用 `focusRing()`、`Badge`、`text-caption` 等 token，满足 `scripts/check-ui-*.mjs`。

## 四、影响面与风险

| 维度 | 说明 |
| --- | --- |
| 改动文件 | 仅 `packages/custom-requirements/cockpit/docs/` 下约 5 个源码 + 2 个测试文件 |
| 接口影响 | 无；全部复用现有状态与数据 |
| 现有功能 | 保留 `data-starter` / `data-guidance-*` / `data-route-card` / `data-only-artifacts-toggle` / `data-composer-send` / `data-home-suggestions` 等关键测试钩子；会话、路由、产物、签认、刹车逻辑不变 |
| 风险与缓解 | ① 收纳后教学入口可达性 → 在 `data-home-more` 内保留 `data-guidance-tour-entry` 与 replay 入口并加测试；② 路由卡降级影响既有断言 → 更新 `docs-workbench.test.tsx` 中 route 相关断言；③ 窄视口裁切 → 加 `min-w-0/max-w-full` 与 1440×900 / 1280×800 / 窄视口走查；④ 主按钮数据来源变化 → 复用 `deriveGuidanceState`，不引入新数据源 |
| 约束检查 | `node scripts/check-ui-*.mjs` 四项全绿；不触碰服务端/门禁/数据模型/权限/i18n |

## 五、实施步骤（station_7 待执行）

1. `copy.ts`：删除 `onlyArtifactsHint`，改写 `onlyArtifactsCollapsed`，新增 hero 主按钮/收纳区文案，保留 `guidance.*` 教学文案。
2. `guidance-model.ts`：新增 `derivePrimaryAction(...)`（复用真实数据），保持纯函数与现有测试兼容。
3. `guidance.tsx`：`CockpitHomeGuidance` 拆分为起手式动作组 + 教学收纳区；`ContextualComposer` 建议提示响应式。
4. `docs-workbench.tsx`：hero 唯一主角 + 主按钮；会话/首页分区；route card 降级与用户语言；对话区去机制说明；composer 布局与建议提示响应式；`data-home-more` 收纳教学。
5. 测试：更新 `docs-workbench.test.tsx` / `guidance.test.tsx`，覆盖唯一主角、教学收纳可重看、无机制说明文案、输入区对齐、建议提示不溢出、MULT-226 能力回归。
6. 走查：浏览器复现空数据 / 有数据两种状态，留存改前 / 改后截图对照（1440×900、1280×800）。
7. 验证：执行 cockpit 相关 vitest、`typecheck`、`build` 与 `node scripts/check-ui-*.mjs`，记录命令、exit_code、输出摘要；提交代码并在 station_7 写 implementation + review 证据。

## 六、追溯

- Issue：`[MULT-233](mention://issue/01a29bbe-6299-7cba-a3f8-8aacc86d02f4)`
- 现场反馈：XHB 2026-12-22 文档工作台首屏截图（三个红框：顶部对话区 / 中部主内容区 / 右下发送按钮）
- 证据链引擎 / schema：`packages/custom-omac/server/pipeline/{evidence-chain.ts,schemas.ts}`
- 先例：MULT-231 方案设计文档与 implementation 证据（同一工位、同一证据链格式）
