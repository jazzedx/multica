# [MULT-236] 文档控制台易用性优化 — 方案设计

- Issue：MULT-236（`01a29dc3-42c1-7615-a8d9-8718463b972e`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-22
- 代码基线：`origin/main` `b85f87516a`；任务分支：`xuhaibo/fea_236`
- 范围假设：Issue 正文只有标题「优化文档控制台，提高易用性」与来源追溯（来源：内部；工程师直接输入：XHB）。按本工作区现有实现，将「文档控制台」理解为 `/[workspaceSlug]/cockpit/docs` 文档工作台（下称文档工作台）；若 XHB 指其他控制台，请在 `flow_design_review` 退回 `todo` 澄清后再实施。
- 主要代码：`packages/custom-requirements/cockpit/docs/{docs-workbench.tsx,global-search.tsx,copy.ts}` 及测试 `docs-workbench.test.tsx`；新增 `docs/session-model.ts`（+ `session-model.test.ts`）
- 相关 issue：MULT-226（使用引导）、MULT-233（首屏布局收敛）、MULT-231（拆分树状态）、MULT-230（自动推进条遮挡）、MULT-232（AI 助手问答解析）均已完成或另行处理；本方案不重复解决，只保证不回归
- 协调提示：工作区 `main` 上存在本地尚未推送的提交 `23564e30e`（`refactor(docs-workbench): 简化首屏信息层级并去除重复报错`，改 `copy.ts` / `docs-workbench.tsx` / `guidance.tsx` / 测试），本方案不重复做首屏信息层级与重复报错收敛，实施前先 rebase 该提交，避免冲突

## 一、范围边界

### 1.1 目标

围绕文档工作台最高频的四个动作——**说、找、恢复、不误触**——补齐「一次键盘完成发送、刷新不丢对话与草稿、误点新对话有确认、浮层焦点不逃逸」四点易用性缺口。全部为前端交互与本地状态改进，不新增接口、不改数据模型。

### 1.2 范围内（In scope）

1. `docs/copy.ts`：新增输入区快捷键提示、「新对话」二次确认、搜索快捷键说明等中文文案；保留既有 `DOCS_COPY` 结构与键名。
2. `docs/session-model.ts`（新增）：纯函数会话快照模型——按工作区 + 项目隔离的 `sessionStorage` 读写、版本/结构校验、轮次上限、异常降级。
3. `docs/docs-workbench.tsx`：
   - 输入区键盘发送（Enter 发送 / Shift+Enter 换行 / 输入法组合态不误发）与发送按钮禁用态；
   - 会话快照接入（对话 turns、输入草稿、引用来源、lastSession 恢复；「新对话」确认后清空缓存）；
   - 「新对话」二次确认；
   - 窄屏分类侧边栏 `Escape` 关闭与焦点归还；
   - 引用来源 chip 的移除按钮热区与完整名称提示。
4. `docs/global-search.tsx`：搜索弹窗 `Tab` 焦点圈定、关闭后焦点归还到打开前控件；保留既有 `Escape` / `↑↓` / `Enter` / 点击遮罩关闭。
5. 测试：更新/新增 `docs-workbench.test.tsx` 与 `docs/session-model.test.ts`，覆盖下述验收口径与回归。
6. 本工位交付物：仅新增本设计文档；implementation 证据只追加到 `pipeline/state` 分支证据链。

### 1.3 范围外（Out of scope）

- 不改服务端 Go API、`server/internal/custom/workbench/**`、存储、门禁引擎、数据模型、权限；不新增接口。
- 不改 `pipeline-console`、不重复解决 MULT-225/230/231/232/233 各自的问题域；不改自动推进刹车、专注审阅、门禁签认、拆分树、工坊草稿业务语义。
- 不重做首屏 hero / 起手式卡 / 教学收纳（由既有 MULT-233、MULT-226 与本地 `23564e30e` 负责）。
- 不做 i18n / locale；不改 `pnpm-lock.yaml`；不引硬编码色值，沿用现有 UI 组件、`focusRing()` 与主题 token；遵守 `scripts/check-ui-*.mjs`（focus outlines / radius tokens / transition properties / wildcard exports）。
- 不自行推进 issue 状态或改派；方案确认后等待 XHB 在 `flow_design_review` 签认。

### 1.4 验收口径

1. **键盘发送**：焦点在 `[data-ai-composer] textarea` 时，`Enter` 发送当前输入；`Shift+Enter` 换行不发送；输入法组合态（`isComposing` 或 `keyCode === 229`）按 `Enter` 不发送；发送中 `Enter` 不重复提交。
2. **发送按钮态**：输入为空或发送中时 `[data-composer-send]` 为 `disabled`；输入非空且空闲时可点击发送；既有 `composerEmpty` 校验（`submitTurn`）保留，用于兜底。
3. **不丢输入**：同一工作区 + 项目下刷新/重新挂载后，恢复最近对话 turns、输入草稿、引用来源与「继续上次」入口；切换项目恢复各自快照、互不串数据；恢复只读回放，不自动触发助手请求、不重新发送用户消息；快照损坏/版本不符时静默按空会话处理，不造假。
4. **新对话防误触**：存在对话、草稿或引用时，点击「新对话」不直接清空，显示行内二次确认；「取消」保留现状与焦点；「确认」清空 turns / 草稿 / 引用 / 快照并回到新对话首页；空会话仍一步新建，不弹确认。
5. **搜索浮层焦点**：`Tab` / `Shift+Tab` 在弹窗内循环，不落到背景；通过 `⌘K / Ctrl+K` 打开并关闭后，焦点回到打开前的元素；通过工具栏或侧栏按钮打开并关闭后，焦点回到对应按钮；`Esc`、遮罩点击、选中结果关闭行为不回归。
6. **窄屏侧栏**：视口 < 1100px 时，打开的分类侧边栏按 `Escape` 关闭并把焦点还给 `[data-sidebar-toggle]`；用点遮罩/关闭按钮关闭同样归还；通过选择分类/新建会话导致的关闭不强制抢焦点；宽屏下 `Escape` 不误关（侧栏常驻）。
7. **可达性细节**：引用来源移除按钮可点击热区至少 `size-6`（24×24px）且保留 `aria-label`；来源名称有 `title` 可查看全文；搜索入口按钮带 `aria-keyshortcuts` 与快捷键提示。
8. **回归**：MULT-183 / 226 / 231 / 232 / 233 既有文档工作台测试（含系统提示词以外的所有 shell 交互）通过；受影响模块测试、`typecheck` 与 `node scripts/check-ui-*.mjs` 全绿；操作钩子（`data-*`）除新增外不改名。

## 二、根因（代码走查结论）

以下行号基于 `origin/main` `b85f87516a`：

| 编号 | 位置 | 现状与缺口 |
| --- | --- | --- |
| R1 | `docs-workbench.tsx:3154-3185`、`submitTurn` `1618-1646` | `<Textarea>` 只有 `value/onChange`，没有 `onKeyDown`，按 Enter 只能换行，发送必须点击按钮或 Tab 到按钮；`[data-composer-send]` 仅 `disabled={sending}`，空输入仍可点，点击后才在输入区下方报「请输入你想推进的内容」。 |
| R2 | `docs-workbench.tsx:458-487`、`553-587` | 对话 `turns`、输入 `composerText`、引用 `references`、`lastSession` 全部是内存 `useState`（仅 `tour` 与 `autoAdvancePreference` 写 `localStorage`）；刷新或路由切换即丢失整段对话与未发送草稿，只剩空首页。 |
| R3 | `docs-workbench.tsx:1248-1262`、`3310-3321` | `startNewConversation` 直接 `setTurns([])` 等清空全部上下文，侧栏「新对话」按钮一次点击即执行，无确认、无恢复入口；误触即丢失当前会话与草稿。 |
| R4 | `global-search.tsx:54-60`、`78-122`；`docs-workbench.tsx:589-598` | 搜索弹窗打开时聚焦输入框，但 `handleKeyDown` 只处理 Escape/Arrow/Enter，没有 `Tab` 焦点圈定与打开前焦点记录/归还；按 Tab 可把焦点移到背景页面。全局 `⌘K / Ctrl+K` 只在 window 监听打开，不记录触发元素。 |
| R5 | `docs-workbench.tsx:2919-2930`、`3295-3309` | <1100px 时侧栏以 `fixed` 抽屉呈现（`hidden` / `flex` 切换），只有「打开分类」按钮、点遮罩与关闭按钮可关；没有 `Escape` 关闭处理、没有打开后焦点移入与关闭后焦点归还，键盘用户容易困在抽屉外或背景中。 |
| R6 | `docs-workbench.tsx:3079-3095` | 引用来源 chip 的移除 `×` 按钮只有 `px-1`（约 16px 热区），触屏/鼠标不易点中；来源名称没有 `title`，长名称折行后无法快速看全。 |

> 已有能力（保持不回归）：全局搜索 `⌘K / Ctrl+K` 打开（`docs-workbench.tsx:589-598`）、搜索弹窗 `Escape/↑↓/Enter`（`global-search.tsx:78-106`）、待拍板列表 `J/K/Enter`（`pending-cards.tsx:854-885`）、专注审阅 `Escape` 退出（`docs-workbench.tsx:1451-1461`）、自动推进刹车中断按钮（`docs-workbench.tsx:1838-1848`）。

## 三、技术方案

### 3.1 总体原则

**一次键盘能发、刷新不丢、误点可退、浮层不逃。** 新逻辑尽量下沉到纯函数模块（`session-model.ts`），组件只负责挂载与事件绑定；所有新增中文集中在 `copy.ts`；不负载新接口，不引入非必要的第三方依赖。

### 3.2 输入区键盘发送与按钮态（P0）

1. `docs-workbench.tsx:3154` 的 `<Textarea>` 增加 `onKeyDown`：
   - 当 `event.key === "Enter" && !event.shiftKey`，且 `!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229` 时，`event.preventDefault()` 并 `void submitTurn()`；
   - `Shift+Enter` 不拦截，保持换行；
   - `sending` 为真时 `submitTurn` 已直接 return，不重复提交，但仍在按键处理里提前返回，避免 `preventDefault` 吃掉用户换行意图（发送中允许编辑草稿）。
2. 发送按钮（`3166-3185`）：
   - `disabled={sending || !composerText.trim()}`；`aria-busy={sending}`，保留 `data-composer-send`、发送中/空闲的 `aria-label` 与 `LoaderCircle`。
   - `submitTurn` 的空值校验与 `composerError` 保留，供来自示例/引用等入口的兜底。
3. 输入框下方操作行（`3170` 后的 flex 行）在 `DOCS_COPY.shell.dropHint` 旁新增快捷键提示 `data-composer-shortcut`，文案 `Enter 发送 · Shift+Enter 换行`（`copy.ts` 新增 `composerShortcutHint`）；窄屏可 `hidden sm:inline`，避免挤压「添加来源」。
4. 不改变 `data-ai-composer`、`data-composer-send`、`data-add-source`、拖拽引用与 `composerError` 的展示位置；不新增“发送中禁用输入框”行为。

### 3.3 会话快照与草稿恢复（P0）

新增 `packages/custom-requirements/cockpit/docs/session-model.ts`（纯模块，无 React 依赖）：

- 常量：`DOCS_SESSION_VERSION = 1`、`DOCS_SESSION_MAX_TURNS = 50`；
- 键名：`docsSessionStorageKey(wsId, projectId)` → `` `multica.docs.session.v1:${wsId}:${projectId}` ``；
- 类型：`DocsSessionSnapshot = { version: 1; composerText: string; references: string[]; turns: DocsShellTurn[]; lastSession: LastSession | null }`；
- 函数：
  - `readDocsSession(storage: Storage | null, key: string): DocsSessionSnapshot | null`：`storage.getItem` 异常/非 JSON/版本不符返回 `null`；校验 `composerText` 为字符串、`references` 为字符串数组、`turns` 为数组，逐项只保留会话需要的可序列化字段（`id/role/text/references/boundary/route/unavailable/retryText/artifactQuery/intent`，丢弃未知字段），超过 50 条只保留最后 50 条；`lastSession` 只接受 `studio`（带非空 `requirementId`）/`workshop`/`library` 三种形状，否则置 `null`；
  - `writeDocsSession(storage, key, snapshot)`：`try/catch` 包裹，配额/隐私模式失败时静默跳过，不抛错；
  - `clearDocsSession(storage, key)`：`try/catch` 包裹。
- `DocsWorkbench` 接入：
  - 计算 `sessionKey = useMemo(() => docsSessionStorageKey(wsId, project.id), [wsId, project.id])`；挂载或 `sessionKey` 变化时读取快照并一次性回填 `turns` / `composerText` / `references` / `lastSession`（`composerError`、`sending`、`sourcePickerOpen`、`dragActive` 等瞬态一律重置，不恢复）；用 `hydratedKeyRef` 避免回填过程反向写回旧项目数据。
  - 用一个 `useEffect` 在 `sessionKey / turns / composerText / references / lastSession` 变化且已回填时写入快照（上限 50 条）。`sessionStorage` 访问通过 `typeof window === "undefined" ? null : window.sessionStorage` 守卫，和现有 `localStorage` 用法一致（`docs-workbench.tsx:468-470`）。
  - 发送路径：`submitTurn` 在 `overrideText === undefined` 时清空 `composerText` 与 `references`（沿用现状），效果自然把快照中的草稿清空、保留 `turns`；点击示例（`overrideText !== undefined`）保持现有「只填入/发送示例，不清已输入草稿」的行为；失败后用户消息仍在 turns 中，快照同样保留，重试入口不变。
  - 恢复的 turns 只做只读回放：渲染现有 `data-turn`、`route` 卡与 `InlineArtifactStream`（其自身只读取产物），不得在挂载时调用 `submitTurn` / `requestAssistant` / `retryAssistant`；`sending` 恒为 `false`。
  - 「继续上次」恢复：若 `lastSession` 指向的需求在当前真实需求列表中存在，`continueData` 仍按现有逻辑基于真实 catalog 数据计算；若需求已不存在则保持现有空态，不显示假数据。
- 测试要点：
  - `session-model.test.ts`：往返序列化、非法 JSON/版本/字段降级、turns 截断 50 条、`storage` 抛错不炸；
  - `docs-workbench.test.tsx`：同一项目卸载后重新渲染恢复对话/草稿/引用/lastSession，且 `mocks.assistantRequests` 不增长；两个 `project.id` 的快照互不影响；`sessionStorage` 清空后回到首页空会话。

### 3.4 「新对话」二次确认（P0）

1. 新增本地状态 `newConversationConfirmOpen`；统一入口 `requestNewConversation()`：
   - 若 `sending` 或（`turns.length === 0 && !composerText.trim() && references.length === 0 && !focusReview`）→ 直接调用 `startNewConversation()`，不弹确认；
   - 否则 `setNewConversationConfirmOpen(true)`，不改变现有会话/草稿/视图。
2. `DocsCategorySidebar` 新增 props：`confirmNewConversation`、`onRequestNewConversation`、`onConfirmNewConversation`、`onCancelNewConversation`：
   - 原按钮保留 `data-new-conversation`，点击改调 `onRequestNewConversation`；
   - `confirmNewConversation` 为真时，在「新对话」按钮下方渲染行内确认区 `data-new-conversation-confirm-region`（`role="alertdialog"`、`aria-labelledby` 指向标题）：标题 `清空当前对话？`、说明 `当前对话与未发送草稿会被清空，且无法恢复。`、`[data-new-conversation-confirm]`「清空并新对话」与 `[data-new-conversation-cancel]`「取消」；
   - 确认区出现时焦点移到确认按钮；`Escape` 或「取消」关闭确认并把焦点还原到 `[data-new-conversation]`；点击确认执行清空。
3. `startNewConversation()` 增加调用 `clearDocsSession(storage, sessionKey)` 并 `setNewConversationConfirmOpen(false)`；其余视图/专注审阅/引用重置保持现状。
4. 文案全部新增到 `DOCS_COPY.shell`：`newConversationConfirmTitle`、`newConversationConfirmHint`、`newConversationConfirmAction`、`newConversationCancel`。
5. 测试影响：既有测试中在已有对话时直接点 `[data-new-conversation]` 的用例（如 `docs-workbench.test.tsx:5615、5660、5677` 及全文件搜索到的其余位置）需改为先点确认按钮；新增「取消保留、确认清空并清快照、空会话不弹确认、Esc 取消」用例。

### 3.5 浮层焦点管理与窄屏侧栏（P1）

**全局搜索（`global-search.tsx`）**

- 组件内新增 `triggerRef`：`open` 变为 true 时记录 `document.activeElement as HTMLElement | null`；弹窗卸载或 `open` 变 false 的清理阶段，若该元素仍 `isConnected` 则 `focus()`（通过 `queueMicrotask`/`requestAnimationFrame` 放到关闭动作之后，避免与结果跳转打架）。通过 `⌘K / Ctrl+K` 打开时，activeElement 即原焦点元素（如 composer textarea），关闭后回到它；通过按钮打开则回到按钮。
- `handleKeyDown` 增加 `Tab` 分支：查询弹窗内可聚焦元素（`button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])`，过滤 `hidden`/不可见），在最后一项按 `Tab` 回到第一项、第一项按 `Shift+Tab` 回到最后一项；无焦点元素时阻止默认行为；保留 `Escape` / `ArrowUp` / `ArrowDown` / `Enter` 现有逻辑与 `inputRef` 初始聚焦。
- 入口按钮：`data-open-search`（`docs-workbench.tsx:2939-2948`）与 `data-open-search-sidebar`（`3320-3333`）增加 `aria-keyshortcuts="Control+K Meta+K"` 与 `title`（`${quickSearch}（${quickSearchShortcut}）`，新增 `copy.ts` 的 `quickSearchHint`）；侧栏已有可见快捷键提示保留。

**窄屏侧栏（`docs-workbench.tsx`）**

- 给关闭按钮加 `data-sidebar-close`，给 `<aside>` 加 `id="docs-category-sidebar"`，`[data-sidebar-toggle]` 增加 `aria-controls="docs-category-sidebar"`。
- 侧栏 `open` 为真时：在 window 上监听 `keydown`，`Escape` 且未被 `preventDefault` 时关闭侧栏（调用带「归还焦点」的关法）；打开时把焦点移到 `[data-sidebar-close]`；关闭后焦点回到 `[data-sidebar-toggle]`（用 ref 保存，避免误还给遮罩）。
- 区分关闭来源：`closeSidebar({ restoreFocus: true })` 用于关闭按钮、Escape、遮罩；`selectCategory` / `startNewConversation` / 选择需求等业务动作仍直接 `setSidebarOpen(false)`，不抢焦点。宽屏（≥1100px）侧栏常驻、`sidebarOpen` 通常为 false，因此不会触发该监听；若极端 resize 场景 `sidebarOpen` 为真亦可正常关闭，无副作用。
- 保持 `min-[1100px]:flex` 断点与现有布局 class 测试（`docs-workbench.test.tsx:5728-5745`）兼容，不改变 className 中的 `hidden` / `min-[1100px]:flex`。

### 3.6 引用来源 chip 可达性与文案（P1）

- `docs-workbench.tsx:3087-3094` 的移除按钮由 `px-1` 改为 `inline-flex size-6 items-center justify-center rounded-md text-muted-foreground`（保留 `focusRing()` 与 `aria-label={removeReference(label)}`）；chip 内来源名外层加 `title={DOCS_COPY.shell.attachmentChip(label)}` 与 `min-w-0 truncate max-w-[18rem]`，长来源名不撑破行。
- 新增 `copy.ts` 键：`composerShortcutHint`、`newConversationConfirmTitle`、`newConversationConfirmHint`、`newConversationConfirmAction`、`newConversationCancel`、`quickSearchHint`；不删除既有键，避免其他测试/组件引用断裂。
- 新样式继续使用现有 token（`rounded-md` 在 radius 白名单内、`size-6`、`focusRing()`），不新增 transition 属性或自定义颜色，满足 `scripts/check-ui-*.mjs`。

### 3.7 数据真实性与能力保留

- 快照只存用户在本机真实产生的 turns、草稿与引用；不从示例/模板伪造历史；解析失败按空会话，不显示假数据；恢复的 lastSession 仍以真实需求/文档目录为准。
- 保留关键测试钩子与行为：`data-docs-workbench`、`data-ai-composer`、`data-composer-send`、`data-add-source`、`data-material-option`、`data-turn`、`data-route-card`、`data-route-action`、`data-new-conversation`、`data-category`、`data-category-count`、`data-open-search`、`data-open-search-sidebar`、`data-global-search-*`、`data-guidance-*`、`data-auto-advance-*`、`data-focus-review-*`；`⌘K/Ctrl+K`、待拍板 `J/K/Enter`、专注审阅 `Escape`、自动推进中断/圈定逻辑均不改。

## 四、影响面与风险

| 维度 | 说明 |
| --- | --- |
| 变更文件 | 预计 5 个源码文件：`cockpit/docs/{copy.ts,session-model.ts(新增),docs-workbench.tsx,global-search.tsx}`；2 个测试：`docs-workbench.test.tsx`、`session-model.test.ts(新增)`；均位于 `packages/custom-requirements/cockpit/docs/` |
| 接口影响 | 无；不新增/修改后端与网络请求 |
| 状态影响 | 新增按 `wsId:projectId` 隔离的 `sessionStorage` 键 `multica.docs.session.v1:<wsId>:<projectId>`；关闭标签页即清，不涉及服务端与跨用户数据 |
| 现有功能 | 对话路由、源码引用、工坊、文档库、专注审阅、自动推进刹车、签认逻辑不变；首屏 hero/starter 与 `23564e30e` 不重叠 |
| 风险 1：快照损坏/配额异常 | `readDocsSession/writeDocsSession/clearDocsSession` 全程校验 + `try/catch`，失败降级为当前内存行为，不阻塞主流程 |
| 风险 2：恢复 turns 误触发助手/写操作 | 恢复只做只读回放；测试断言恢复后 `assistantRequests` 不增长；`sending` 不恢复 |
| 风险 3：既有测试点「新对话」直接清空 | 更新对应点击确认；搜索全文件 `[data-new-conversation]` 调用点并同步测试辅助函数；空会话仍一步新建以保留 `continue last` 等既有场景 |
| 风险 4：IME 组合态误发 | 判定 `nativeEvent.isComposing || keyCode === 229`；补充组合态单测（`fireEvent.keyDown` 传 `isComposing` 或构造 KeyboardEvent） |
| 风险 5：焦点管理影响其它浮层/测试 | 焦点陷阱仅作用 `[data-global-search-dialog]`；侧栏 Esc 仅 `sidebarOpen` 为真时注册；保持现有 `Escape` 处理互不吞事件（检查 `event.defaultPrevented`） |
| 风险 6：与本地未推送提交 `23564e30e` 冲突 | 实施前先 rebase 最新 `main`/`origin/main` 并核对 `docs-workbench.tsx` / `copy.ts` 行号；本方案不触碰 hero、起手式卡与自动推进说明区 |
| 约束检查 | `pnpm --filter @multica/custom-requirements typecheck`、相关 vitest、`node scripts/check-ui-focus-outlines.mjs`、`check-ui-radius-tokens.mjs`、`check-ui-transition-properties.mjs`、`check-ui-wildcard-exports.mjs` 全绿 |

## 五、实施步骤（station_7 待执行）

1. 同步基线并新建开发分支：`git fetch origin`、`git rebase origin/main`（如本地 `23564e30e` 已合入则一并 rebase）；确认未改动本方案范围外文件。
2. `copy.ts`：追加 3.6 列出的 6 个文案键；不删除旧键。
3. 新增 `session-model.ts` 与 `session-model.test.ts`：按 3.3 定义实现纯函数并先跑新单测。
4. `docs-workbench.tsx`：
   - 按 3.2 接入 `Textarea.onKeyDown`、发送按钮禁用态、快捷键提示；
   - 按 3.3 接入快照读写与 `sessionKey` 切换回填，确认 `submitTurn` / 示例点击 / 失败重试行为不变；
   - 按 3.4 接入 `requestNewConversation` 与侧栏二次确认区；
   - 按 3.5 为窄屏侧栏加 `Escape` 关闭、焦点移入与归还、`data-sidebar-close` / `aria-controls`；搜索入口按钮加 `aria-keyshortcuts` / `title`；
   - 按 3.6 调整引用 chip 热区与 `title`。
5. `global-search.tsx`：按 3.5 加 `Tab` 焦点圈定与打开前焦点记录/归还；保留全部现有键盘与点击行为。
6. 更新/新增测试：
   - 更新 `docs-workbench.test.tsx` 中已有对话后点击 `[data-new-conversation]` 的场景（改为确认流程）并在测试初始化清理 `sessionStorage`；
   - 新增：Enter 发送 / Shift+Enter 换行 / IME 组合态不发送 / 空输入按钮禁用 / 恢复会话与草稿且不触发助手请求 / 项目隔离 / 新对话取消保留与确认清空 / 搜索弹窗 Tab 圈定与焦点归还 / 窄屏侧栏 Esc 关闭与焦点归还 / 引用移除按钮热区类名与 title。
7. 验证并记录实际命令与输出摘要：
   - `pnpm --filter @multica/custom-requirements exec vitest run cockpit/docs/docs-workbench.test.tsx cockpit/docs/session-model.test.ts cockpit/docs/guidance.test.tsx`
   - `pnpm --filter @multica/custom-requirements typecheck`
   - `node scripts/check-ui-focus-outlines.mjs`
   - `node scripts/check-ui-radius-tokens.mjs`
   - `node scripts/check-ui-transition-properties.mjs`
   - `node scripts/check-ui-wildcard-exports.mjs`
   - `node scripts/check-branch-name.mjs <开发分支名>`
8. 视觉走查：在 1440×900、1280×800 与窄屏（约 390×844）检查输入区快捷键提示不溢出、引用 chip 移除按钮易点、新对话确认区不遮挡、窄屏抽屉 Esc/关闭/焦点归还、搜索弹窗 Tab 循环；留存改前/改后截图对照。完成后提交代码并在 `station_7` 写 implementation + review 证据。

## 六、追溯

- Issue：`[MULT-236](mention://issue/01a29dc3-42c1-7615-a8d9-8718463b972e)` —「优化文档控制台，提高易用性」，来源：内部，工程师直接输入：XHB
- 方案基线：`origin/main` `b85f87516a`；本地未推送协调提交：`23564e30e`（简化首屏信息层级并去除重复报错）
- 证据链引擎 / schema：`packages/custom-omac/server/pipeline/{evidence-chain.ts,schemas.ts}`
- 先例：`docs/MULT-233-doc-workbench-home-layout-design.md`、`docs/MULT-232-docs-spec-qa-prompt-design.md`、`docs/MULT-231-split-tree-status-design.md`（同一工位、同一证据链格式）
