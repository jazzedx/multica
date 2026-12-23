# MULT-230 方案设计：文档工作台底部自动推进条与「进行中」列表重叠遮挡

> 工位：flow_design（方案设计） · 承办：FlowDesigner · 代表：XHB
> 目标：让文档工作台底部「自动推进」条、说明文案/开关、示例提示语与「进行中」/对话流内容在任何滚动位置下互不遮挡，长列表最后一条完整可见可点击，覆盖 1440×900 / 1280×800 视口，且不回归 MULT-191 自动推进刹车与 MULT-226 使用引导。
> 权威输入：本 Issue 描述与 5 条验收标准 + 附件截图（底部红框区域）+ 派发评论的 implementation 证据要求。
> 方案基线：`origin/main` `b85f87516a`（代码走查已按该基线核对行号）；浏览器复现与精确布局层级核实属于实现阶段验收项，见第 7 节。

## 1. 范围边界

### 1.1 范围内（In scope）
- 仅前端定制包 `packages/custom-requirements/cockpit/`：
  - `cockpit-page.tsx`：文档工作台外层内容区滚动容器约束。
  - `docs/docs-workbench.tsx`：主滚动区、底部「自动推进」条、操作反馈、示例提示区、输入框的布局与层级。
  - `docs/guidance.tsx`：`ContextualComposer` 示例提示组件（稳定高度、背景与折叠态布局）。
  - `docs/copy.ts`：仅当布局调整需要新增/调整示例提示折叠态或可访问标签时改动，沿用既有 `DOCS_COPY` 结构；不改既有文案语义。
  - `docs/docs-workbench.test.tsx`、`docs/guidance.test.tsx`：回归测试。
- 只使用主题 token 与既有 UI 组件，不写硬编码色值；遵守 `scripts/check-ui-focus-outlines.mjs`、`check-ui-radius-tokens.mjs`、`check-ui-transition-properties.mjs`、`check-ui-wildcard-exports.mjs` 约束。

### 1.2 范围外（Out of scope）
- 服务端 Go API、存储、门禁引擎、数据模型、权限体系。
- i18n / 多语言。
- 自动推进刹车（MULT-191）的判定逻辑、门禁边界与更新写回逻辑；引导能力（MULT-226）的业务语义（起手式卡、术语解释、新手引导步骤内容）。
- 其他工作台（research / dev / retro）的业务逻辑与布局，除非共用组件改动引发必要回归修复。
- `scripts/check-ui-*.mjs` 脚本本身的规则调整。

### 1.3 必须保留的红线
- 自动推进开关、`暂停/恢复自动推进`、`中断生成`、`待你拍板` 入口的行为与可访问性不变。
- 示例提示点击只填入输入框、不发送、不冒充历史数据（MULT-226 既有约定）。
- 长列表滚动到底部时最后一条完整可见且可点击；列表很短或很长都不出现底部遮挡。
- `focusReview` 模式维持既有页脚隐藏行为，不因本次改动出现页脚或空白区。
- 证据链只追加、哈希可复核；本工位不自行推进 issue 状态、不派发 FlowDeveloper。

## 2. 现状走查与问题定位

### 2.1 关键代码落点（走查自 `origin/main` `b85f87516a`，实现阶段需在目标分支复核）

| 落点 | 现状 | 与症状的关系 |
| --- | --- | --- |
| `cockpit-page.tsx:322-328` | 工作台内容区 `section`：`flex min-h-0 flex-1 flex-col gap-3 p-4 sm:p-6`；`research` 用 `overflow-hidden`，其余（含 `docs`）用 `overflow-y-auto`（327 行） | docs 外层自身可滚动，与内层 `data-main-scroll` 形成双层滚动，边界不清，页脚可能随外层滚动进入/压住列表 |
| `docs-workbench.tsx:2821-2822` | 根容器 `flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card` | 高度链下游 |
| `docs-workbench.tsx:2852-2855` | `<main>` `flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden` | 页脚与滚动区同属该 flex 列 |
| `docs-workbench.tsx:2953-2954` | `data-main-scroll` `min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-6` | **无底部安全间距**；滚到底时最后一条紧贴页脚 |
| `docs-workbench.tsx:1737-1777` | `renderAutoAdvanceBar()` 的 `<section>` `shrink-0 border-t bg-muted/20 px-4 py-2 sm:px-6`（1777 行） | 页脚第一部分使用半透明 `bg-muted/20`，视觉上会透出被其覆盖的内容；且随 `phase`/`stopGate` 文案与「待你拍板」按钮变化高度 |
| `docs-workbench.tsx:3041-3042,3044-3054,3055-3070` | 页脚装配：`renderAutoAdvanceBar()` → `ActionToast` → 输入框 `<form>`（`shrink-0 border-t bg-background px-4 py-3 sm:px-6`） | 三段未包在统一 `shrink-0` 不透明页脚容器内，`ActionToast` 外层无 `shrink-0`；页脚高度随内容变化时挤压滚动区 |
| `docs-workbench.tsx:3138-3146` | `<form>` 内渲染 `<ContextualComposer>` | 示例提示位于输入框表单内，随表单一起占页脚高度 |
| `guidance.tsx:348-390` | `ContextualComposer` 外层 `data-guidance-composer` 仅 `grid min-w-0 max-w-full gap-1.5`；内部已是 `<details data-guidance-composer-more open>`（359 行）可折叠结构 | 折叠/展开会改变页脚高度；无固定最小高度与独立背景约束 |
| `guidance.tsx:470` | `GuideOverlay` 为 `pointer-events-none fixed inset-x-0 bottom-4 z-50` | 新手引导浮层，需确认不与页脚叠加、不阻挡点击 |
| `copy.ts:190 / 1820-1821` | `DOCS_COPY.autoAdvance` 文案块、`composerHint`、`composerMoreExamples` | 页脚文案来源；调整文案/aria 时必须落在对应对象 |

### 2.2 截图观察
- 红框区域自「进行中」→「标准需求」→ MULT-228 行下方开始：MULT-222 行仅显示标题一行，其摘要/状态被下方「自动推进」条覆盖截断。
- 底部条内容：`自动推进到下一门禁前停下 · 已关闭`（右侧 `已关闭` 徽标、`暂停自动推进` 按钮）、说明文案 `等待你推进要推进的文档：到达 G2-G5 门禁前会停下，等待你拍板。`；紧接示例提示 `点击示例只会填入输入框，不会发送。` 与三个示例按钮；再下方为输入框。
- 底部条使用半透明背景，覆盖区内容有透出感；符合 `bg-muted/20` 与「层叠覆盖」的视觉特征。

### 2.3 根因假设（实现阶段须浏览器复现确认）
1. **外层双层滚动**：`cockpit-page.tsx` 中 docs 分支用 `overflow-y-auto`，与工作台内部 `data-main-scroll` 的 `overflow-y-auto` 叠加，滚动边界与页脚定位基准不一致。
2. **滚动区无底部安全空间**：`data-main-scroll` 仅 `py-4`，未为页脚预留 `padding-bottom`；滚到底时最后一条紧贴页脚，叠加半透明页脚时表现为遮挡。
3. **页脚高度不稳定且半透明**：`renderAutoAdvanceBar` 随 `phase`/`stopGate` 切换文案与按钮数量，`ContextualComposer` 折叠/展开与窄视口换行都会改变页脚高度；页脚各段缺少统一 `shrink-0` 不透明容器，滚动区随高度变化抖动/错位。

三者共同作用时出现「底部区域压住 MULT-222 摘要」的症状。方案以「单一滚动边界 + 显式不透明页脚 + 主区底部安全间距 + 页脚高度稳定」一次性消除。

## 3. 技术方案

### 3.1 总体策略
采用**单轴 flex 列 + 唯一滚动区 + 显式不透明页脚**：
- 工作台外层 `section` 与 `<main>` 均保持 `min-h-0` + `overflow-hidden`，取消 docs 分支的 `overflow-y-auto`，使高度约束链完整、滚动只发生在 `data-main-scroll`。
- 页脚（自动推进条 + 操作反馈 + 示例提示 + 输入框）作为 `<main>` 的 `shrink-0` 尾部兄弟节点，由同一不透明容器包裹，占据确定高度；滚动区 `flex-1 min-h-0` 只在其上方滚动。
- 滚动区追加底部安全内边距，保证滚到底时最后一条与页脚之间有安全间距；短列表时页脚仍固定于底部，不随内容上移。
- 自动推进条与示例提示提供稳定的最小高度与不透明背景，切换开关/`phase` 或展开/收起时不产生布局跳动。

### 3.2 具体改动

**A. `cockpit-page.tsx`（322-328 行）**
- 将 docs 分支的 `overflow-y-auto` 统一改为 `overflow-hidden`（与 research 一致），使 `DocsWorkbench` 的 `flex-1` 在确定的高度内工作。
- 仅改 class 条件，不动状态、查询与业务逻辑。

**B. `docs/docs-workbench.tsx`**
- `data-main-scroll`（2953-2954 行）在 `px-4 py-4 sm:px-6` 基础上增加 `pb-6 sm:pb-8`（或等价底部安全间距），保证最后一条完整可见可点击。
- 将页脚装配段（3041-3210 行附近：`renderAutoAdvanceBar()` + `ActionToast` + `<form>`）包入一个 `shrink-0` 容器，统一不透明背景（`bg-background`）与顶部边框，避免任一子块无 `shrink-0` 或被压缩；`bg-muted/20` 仅可用于自动推进条内部装饰，不承载遮罩作用。
- `renderAutoAdvanceBar()`（1737-1868 行）：保留既有 `data-auto-advance-*` 属性与交互；为标题/状态/详情行设置稳定的 `min-h-*`（覆盖有/无 `stopGate` 与各 `phase` 高度差异），避免状态切换导致页脚高度突变；必要时使用不透明 `bg-background`/`bg-muted` 替代半透明 `bg-muted/20`（按主题 token）。
- `ContextualComposer` 调用处（3138-3146 行）保持只传 `examples`、`disabled`、`onPick`，新增样式/高度约束由组件内部收敛；不改 `submitTurn`、`pauseAutoAdvance` 等行为。
- 保持 `focusReview` 分支不渲染页脚的现状。

**C. `docs/guidance.tsx`**
- `ContextualComposer`（348-390 行）外层改为稳定布局容器（如 `shrink-0 bg-background`，按需补内边距/边框衔接页脚视觉），保留已有 `<details data-guidance-composer-more open>` 折叠能力（359 行），不重复造折叠逻辑。
- 为 `<summary>` 与示例按钮区域提供稳定的最小高度/换行规则（沿用 `flex-wrap` 与 `break-words`），折叠态与展开态切换只改变自身高度且不改变滚动区宽度或定位基准；确认折叠态仍有可见的展开入口，键盘可达。
- 按钮样式只用主题 token（`rounded-md`、`bg-card`、`hover:bg-muted/40`），过渡用 `transition-colors duration-150 motion-reduce:transition-none`；沿用 `focusRing()`。
- 点击示例仍只调用 `onPick(text)` 填入输入框，不发送。

**D. `docs/copy.ts`（按需）**
- 若折叠态需要区分展开/收起文案或 aria，在 `DOCS_COPY.guidance`/既有对象内新增字段（参考 `composerMoreExamples` 1821 行、`composerHint` 1820 行），不修改既有 `autoAdvance` 与 `composerHint` 文案语义；避免与同名对象字段冲突。

**E. 测试**
- `guidance.test.tsx`：示例提示默认展开/收起态、点击仅填入、`aria-expanded`/`open` 状态正确、类名含稳定高度与主题 token。
- `docs-workbench.test.tsx`（既有断言 `5744`、`8628`、`9421-9423` 附近）：
  - 页脚与 `data-main-scroll` 为兄弟节点，页脚容器含 `shrink-0` 与不透明背景 token；`data-main-scroll` 含底部安全间距类名且只保留自身 `overflow-y-auto`。
  - 长列表滚到底时最后一条（模拟 MULT-222 行）保持可见/可点击结构。
  - 切换自动推进开关/`phase`、展开/收起示例后滚动区类名与页脚 `shrink-0` 不变。
  - 1440×900 与 1280×800 视口下的布局类名/溢出约束断言（如测试环境支持，追加浏览器走查见实施步骤）。

### 3.3 不回归约束
- MULT-191：`data-auto-advance-*` 选择器与 `phase` 文案、开关/暂停/恢复/中断行为不变；既有刹车用例全绿。
- MULT-226：起手式卡、术语解释、新手引导、示例填入行为不变；相关用例全绿。
- `focusReview`：专注审阅模式不渲染页脚，滚动区与布局正常。
- `check-ui-*`：focus ring、圆角 token、transition 属性、wildcard exports 全部通过。
- 前端测试与构建通过；实际命令与结果由 FlowDeveloper 记录。

## 4. 影响面

- **改动文件**：`cockpit/cockpit-page.tsx`、`cockpit/docs/docs-workbench.tsx`、`cockpit/docs/guidance.tsx`、`cockpit/docs/copy.ts`（按需）、`cockpit/docs/docs-workbench.test.tsx`、`cockpit/docs/guidance.test.tsx`。
- **回归风险**：外层滚动边界变化可能影响其他工作台视图；页脚统一容器与 `min-h-0`/`shrink-0` 交互；窄视口示例换行；`focusReview` 模式；`GuideOverlay` 浮层与页脚叠加；自动推进状态切换的样式分支；新增/调整 copy 字段的类型推导；既有测试对类名/结构的断言。
- **无影响面**：服务端 Go API、存储、门禁引擎、数据模型、权限、i18n、其他业务工作台业务逻辑。
- **证据缺口**：设计工位未做浏览器复现；行号基于 `origin/main` `b85f87516a` 检出，实现阶段须在目标分支复核；差异先评论说明，不静默降级。

## 5. 实施步骤（供 FlowDeveloper，须在 XHB 确认本方案后执行）

1. **复核与复现**：在目标分支走查上述落点，用 1440×900 与 1280×800 复现重叠；确认根因假设 1/2/3 的命中情况，差异评论说明。
2. **收敛滚动边界**：`cockpit-page.tsx` docs 分支改 `overflow-hidden`，确认 only-one-scroll（仅 `data-main-scroll` 滚动）。
3. **预留安全空间**：`data-main-scroll` 增加 `pb-6 sm:pb-8`；确认长列表滚到底最后一条完整可见可点击。
4. **固化页脚**：页脚装配段包 `shrink-0` 不透明容器；自动推进条加稳定 `min-h-*` 并以不透明背景消除透出；`ContextualComposer` 稳定高度与背景。
5. **折叠态校验**：确认既有 `<details>` 示例折叠/展开、`aria` 与键盘可达；按需在 `copy.ts` 补文案。
6. **回归测试**：补/改 `guidance.test.tsx`、`docs-workbench.test.tsx` 的结构与视口断言，跑相关用例。
7. **质量门禁**：跑 `scripts/check-ui-*.mjs`、前端测试与构建，记录实际命令、`exit_code`、`tail` 与 `stdout_hash`。
8. **证据与门禁**：按 `pipeline/workflow.yaml` 将 implementation 证据写入 `pipeline/state` 分支 `evidence/run-mult-230/...`，评论贴出路径与哈希；等待 XHB 在 `flow_design_review` 签认后再进入开发。

## 6. 验收标准映射

| 验收标准 | 设计落点 | 验证方式 |
| --- | --- | --- |
| 底部条/说明/开关/示例提示不与「进行中」列表重叠，MULT-222 完整可见 | 3.1、3.2-A/B/C | 浏览器复现 + `data-main-scroll` 结构/间距断言 |
| 长列表滚到底最后一条不被遮挡且可点击 | 3.2-B（`pb-6 sm:pb-8`） | 测试 + 浏览器复现 |
| 1440×900 / 1280×800 无重叠错位；展开/收起与开关切换无跳动 | 3.2-B/C（稳定高度、`min-h-*`） | 双视口截图 + 交互断言 |
| 自动推进开关/暂停按钮/示例点击不回归 | 3.3 | MULT-191/MULT-226 既有用例全绿 |
| 遵守 `check-ui-*`、前端测试与构建通过 | 3.2-C/3.3、步骤 7 | 脚本 + test + build 命令记录 |

## 7. 风险与待确认

- **浏览器复现缺失**：设计工位无浏览器与可运行页面，根因与视口表现须由 FlowDeveloper 在实现阶段确认；若与假设不符，以最小改动修正并先在 Issue 评论说明。
- **代码分支差异**：方案按 `origin/main` `b85f87516a` 走查；实现开始前若 main 已前进，须复核行号与结构。
- **契约约束**：若需改 `pipeline/workflow.yaml` 或跨越定制包边界，须走人工确认并回流 `flow_design`，不在本 run 直接改契约。
- **证据链**：`hash` 依 canonical JSON（键排序、无多余空白、`prev_hash` 为 64 个 `0` 的创世哈希），`stdout_hash = sha256(tail)`；实现与门禁复核须固定该约定。

## 8. 结论

方案设计完成：单一滚动边界 + 显式不透明页脚 + 主区底部安全间距 + 页脚高度稳定，覆盖范围边界、技术方案、影响面与实施步骤，并产出 implementation 证据写入控制台状态仓库 `pipeline/state` 分支证据链（seq 1，带 `prev_hash`/`hash`）。保持 issue 状态 `flow_design`，等待 XHB 在 `flow_design_review` 人工签认后再进入开发；本工位不推进状态、不派发 FlowDeveloper。
