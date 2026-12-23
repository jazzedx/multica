# [MULT-239] 文档工作台 L1 手动拆分来源录入与 G2 预检逐项定位 — 方案设计

- Issue：MULT-239（`01a29df2-f0ca-7555-a253-2ea4c7f2ea71`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-22
- 代码基线：`origin/main` `a49578e15751247aa38105334f5b0038dce5bb73`；任务分支：`xuhaibo/fea_239`
- 主要代码：
  - 文档工作台前端：`packages/custom-requirements/cockpit/docs/{analysis-session.tsx,split-model.ts,analysis-model.ts,requirement-analysis.tsx,copy.ts,api.ts}`
  - 预检面板前端：`packages/custom-requirements/cockpit/p3/{gate-precheck-panel.tsx,model.ts,copy.ts}`
  - 服务端预检/拆分：`server/internal/custom/requirementmgmt/{p3_precheck.go,p2_split_create.go,p2_level_split.go,analysis.go}`、`server/internal/handler/{requirement_split.go,requirement_p3.go,requirement_flow.go}`
- 来源：XHB 2026-12-22 对 MULT-236 的「文档工作台 → 研发工作台」完整走查结论（P0/P1 项）；MULT-236 已合并到 `origin/main`。
- 独立问题：分析助手接口网关 60s 超时另见独立任务，本方案不修复网关/模型链路，只解除手动拆分对 AI 建议的依赖；MULT-238（控制台签认面板）、MULT-241（控制台待我确认）不重复解决。

## 一、范围边界

### 1.1 目标

让文档工作台的 L0→L1 拆分与 G2 范围确认不再出现「手动补不进去、自动出不来、缺项看不出、报错看不懂」：

1. 手动添加/编辑 L1 拆分项时可以从项目素材/知识条目中选择来源（多选），填写过程可保存草稿、刷新不丢；
2. 所有拆分校验问题与 G2 预检缺项都**逐条、按字段**呈现，每条能直接「去补全」定位到对应控件，可单字段澄清的条目可直接「一键澄清并刷新」；
3. 409 类失败一律转换为中文可读原因 + 可执行动作（去补全 / 刷新最新 / 重试），不再直接显示 `API error: 409 Conflict` 或后端英文句子；
4. AI 拆分建议超时/失败时，手动拆分路径仍可独立走通「添加 L1 拆分项 → 确认拆分清单 → 一键创建 L1 子 Issue」。

### 1.2 范围内（In scope）

1. **拆分数据模型与结构化校验**（`split-model.ts`）：
   - 新增 `SplitDraftIssue`（`code` / `message` / `childIndex?` / `field?` / `target`），新增 `splitDraftIssues(scope, exclusions, children)`；`splitDraftProblems` 保留为 `splitDraftIssues(...).map((issue) => issue.message)` 的兼容包装；
   - 新增草稿快照序列化/解析（`analysisSplitDraftComment` / `parseLatestAnalysisSplitDraft`），以及来源选项构造（`buildSplitSourceOptions(pkg, catalog)`）；
   - 校验规则本身不变：仍要求至少 1 个 L1 子项、标题唯一、INVEST（可独立验收/交付）、禁止按技术层拆分、受影响质量属性必填、`sources` 非空。
2. **来源选择器与草稿保存 UI**（新增 `split-source-picker.tsx`、改 `analysis-session.tsx` / `requirement-analysis.tsx` / `copy.ts`）：
   - 每个 L1 拆分项展示「来源（素材/知识条目，可多选）」选择器，分组列出当前分析包/项目目录中真实存在的素材 `MAT-NNN`、知识条目（如 `BR-NNN`/`BP-NNN`/`OQ-NNN`），排除 `已废弃` 与 `found=false` 的无效引用；已保存但不在选项中的旧来源显示为可移除 chip，不静默丢弃；
   - `addSplitChild` 的初始 `sources` 保持 `[]`，但空来源时在条目内直接显示「请选择至少一个来源」并提供聚焦到选择器的入口；预检问题「L1「X」缺少可追溯来源」带「去选择来源」，点击展开并聚焦该条目的选择器；
   - 新增「保存草稿」动作：把当前 `scope / exclusions / children` 以 `/note` 评论 marker 写入需求 Issue 时间线（新增 `<!-- analysis:split-draft requirement=REQ-xxx state=draft -->` 及 JSON 快照）；刷新/重新进入时按「最新已确认快照 > 最新草稿 > AI 建议」恢复；确认拆分时同时写入原有 `analysis:split ... confirmed=true` 评论（服务端契约不变）与 `state=confirmed` 快照，使无 AI 建议时刷新后仍能继续创建子 Issue；草稿只作前端恢复，不参与门禁判定。
3. **G2 服务端预检逐项不折叠**（`p3_precheck.go`、`p2_split_create.go`、`requirement_split.go`）：
   - `GateRange` 清单拆成独立条目：`scope`（范围明确）、`exclusions`（排除项明确）、`trace`（来源可追溯/存在 `## 来源追溯`）、`split`（拆分清单已签认/已创建 L1）、`invest`（INVEST 检查结果已记录）、`nfr`（NFR 六项与受影响质量属性）、`oq`（未决 OQ 已有结论或显式豁免）、`knowledge`（待确认知识已有结论或显式豁免）；
   - 引入带目标 key 的 `GateFinding`，`G2RangeProblems` / `G2SplitPackageProblems` 改为「结构化 findings 为主 + 原字符串包装函数保持输出不变」；`BuildGatePrecheck` 按 `byKey` 把每条 finding 挂到对应检查项，禁止再按 `category` 选最后一个条目合并；一个检查项有多条 finding 时仅在该项内部用「；」连接；未知 key 生成独立 `extra` 项；
   - 不改门禁判定：`RequirementGateDecision` 仍调用原规则函数，`G2RangeProblems` / `G2SplitPackageProblems` / `SplitChildProposalProblems` 的校验条件与 409 拦截结果完全不变；
   - 拆分创建 409 响应在保留 `problems: string[]` 与 `error` 的基础上追加可选 `issues: [{code, childIndex?, field?, message}]`，前端可把服务端 409 直接定位到子项与字段（兼容旧消费者）。
4. **预检面板逐条展开、定位与澄清**（`gate-precheck-panel.tsx`、`p3/model.ts`、`requirement-analysis.tsx`）：
   - 每条缺项独立展示（检查项名称、状态徽标、该项自己的详情、证据链接），并显示「去补全」按钮；面板按 `GatePrecheckItem.key` 映射到定位目标：`scope` / `exclusions` / `knowledge` / `oq` 定位到 `G2ConfirmationCard` 对应输入或下拉控件，`split` / `invest` / `nfr` 定位到拆分清单（`split` 缺来源时进一步定位到对应子项来源选择器），`trace` 定位到该行展开的来源追溯补充输入；
   - 「去补全」通过 `requirement-analysis.tsx` 持有的 `g2FocusRequest`（`{ field, childIndex?, nonce }`）传给 `G2ConfirmationCard`，按 `data-g2-control` 聚焦并 `scrollIntoView`，同时保留 `aria-label` / 焦点环；
   - 「一键澄清并刷新」：可单字段澄清的条目（`scope` / `exclusions` / `trace` / `nfr`）优先预填当前 G2 卡片对应值（`scopeText` / `exclusionsText` 等），值非空即可直接点击发送 `clarification: { field, value }`；值为空时点击不清空/不静默失败，而是展开该行输入并聚焦、提示该字段应填什么；`split` / `invest` / `knowledge` / `oq` 等需要结构化编辑的条目只显示「去补全」，一键澄清按钮不出现，避免发送服务端不支持的字段；
   - 成功后以服务端返回的 `report` 刷新面板，把返回的 `description` 通过既有 `onApplyDescription` 写回 Issue 并刷新时间线；`G2ConfirmationCard` 同步被澄清字段，保留其他未保存编辑；AI 预检降级时保持「AI 预检已降级 + 重试」且不伪造预检结论，但 G2 卡片本地的确定性预检仍可用。
5. **409 可读错误与动作**（新增 `actionable-error.ts` + 测试，接入 `analysis-session.tsx` / `requirement-analysis.tsx`）：
   - `describeDocsActionError(error)` 按 `status` 与 `body.code` 分类，输出 `{ kind, title, detail, problems, actions }`；覆盖 `requirement_split_blocked`（拆分未通过校验）、`requirement_gate_blocked`（门禁未通过校验）、`revision_conflict`（版本过期）、`doc_merge_conflict`（并发编辑无法自动合并）、其他 409（操作与最新状态冲突）；
   - 版本类冲突文案明确说明「内容已被更新/版本过期」，并展示 `actual_revision`（如有）；门禁/拆分类冲突展示中文 `problems` 与可定位字段，不把英文 `error` 字段或 `API error: 409 Conflict` 原样当正文；
   - 动作：`去补全`（有字段映射时）、`刷新最新内容`（重新拉取 issue/时间线/目录）、`重试`（仅幂等操作：创建 L1 子 Issue 按标题幂等、澄清后重试；版本冲突必须先刷新，不盲目重试）。失败操作保留用户已填表单值。
6. **AI 不可用时手动路径独立**：
   - 拆分清单空态改为同时引导「手动添加 L1 拆分项（无需等待 AI 建议）」，手动添加按钮始终可用；
   - 助手超时/失败时保留已有草稿与分析会话输入，不自动覆盖 `splitDrafts`；错误提示说明可继续手动拆分；
   - `确认拆分清单`（写确认评论）与 `一键创建 L1 子 Issue` 不依赖助手请求成功；`通过范围确认` 也不依赖 AI 预检是否可用。
7. **测试**：`split-model.test.ts`、`analysis-model.test.ts`、`analysis-session.test.tsx`、`docs-workbench.test.tsx`、`p3/model.test.ts`、`p3/panels.test.tsx`、新增 `actionable-error.test.ts`；服务端 `p3_test.go`、`p2_split_create_test.go`（及拆分 handler 测试，如有）。
8. **本工位交付物**：仅新增本设计文档；implementation 证据只追加到 `pipeline/state` 分支证据链。

### 1.3 范围外（Out of scope）

- 不改变 G2 门禁的校验规则与通过门槛：`G2RangeProblems`、`G2SplitPackageProblems`、`SplitChildProposalProblems` 的校验结果不变，仍要求 `sources` 非空、INVEST、NFR 六项/受影响质量属性、拆分清单签认、OQ/知识处理结论；后端 `RequirementGateDecision` / `RequirementSplitChildren` 的拦截条件不变。
- 不修复分析助手网关 60s 超时、模型提示词、`splitSuggestions` 生成质量；不改 `/api/workbench/assistant` 契约；不做自动轮询/自动重试 AI 拆分。
- 不改变 `analysis:decision` / `analysis:split` marker 的服务端解析规则；新增的 `analysis:split-draft` 仅作前端草稿快照，不参与门禁。
- 不改 `pipeline/state` 证据格式/哈希链、流水线状态机、控制循环；不改 `CUSTOMIZATIONS.md`、locale/i18n 注册文件、`pnpm-lock.yaml`；不做 i18n。
- 不重做 MULT-236 的文档工作台首屏/会话/搜索，不改 G3/G4/G5 的业务校验逻辑（仅共用 `GatePrecheckPanel` 的逐条/定位能力，保持原有行为）。
- 不修复 MULT-238 / MULT-241；不自行推进 issue 状态或改派；完成后保持 `flow_design`，等待 XHB 在 `flow_design_review` 签认。

### 1.4 验收口径（对应 Issue 4 条验收标准）

1. **来源补全可确认**：手动添加带来源（素材/知识条目多选）的 L1 拆分项后，本地 `splitDraftIssues` 不再产生来源缺失问题，`确认拆分清单` 按钮点亮，点击后写入确认评论且 `onConfirmSplit` 被调用；不选来源时预检仍报缺失，且提示直接指向该条目的来源选择器。
2. **无 AI 走通全流程**：模拟助手超时/不可用（无 `splitSuggestions`）时，仅通过「添加 L1 拆分项 → 填标题/范围/质量属性/来源 → 确认拆分清单 → 一键创建 L1 子 Issue」完成，`createSplitChildren` 请求携带所选 `sources` 并成功返回；保存草稿后重新挂载可恢复草稿并继续确认/创建；有对应测试与命令记录。
3. **预检逐条可见可定位**：`BuildGatePrecheck` 对 G2 缺项逐条产出独立 `Items`/`SignoffItems`（scope/exclusions/trace/split/invest/nfr/oq/knowledge 各自独立，不再折叠进「排除项明确」或「NFR 六项」），`Missing` 与条目一致；前端每条缺项都在独立行展示详情且有「去补全」，点击后焦点落到对应 G2 控件或来源追溯输入；可澄清项使用当前表单值即可「一键澄清并刷新」并更新报告，非可澄清项只引导到结构化控件。
4. **409 可读可行动**：拆分确认/创建、范围确认、预检/文档版本写入遇到 409 时，分别以「校验未通过」「版本过期/并发编辑冲突」等中文标题、原因列表与「去补全 / 刷新最新内容 / 重试」动作呈现，不出现裸 `409` 或后端英文原文；表单编辑内容不丢。

## 二、根因（基于 `origin/main` `a49578e157` 代码走查）

| 编号 | 位置 | 现状与缺口 |
| --- | --- | --- |
| R1 | `cockpit/docs/analysis-session.tsx:892-910,1240-1245,1287-1315` | 手动「添加 L1 拆分项」固定 `sources: []`；卡片只把 `sources` 拼成静态文字「来源：无」，没有录入控件；`splitDraftProblems`（`split-model.ts:173-205`）要求每个子项 `sources` 非空，导致新增条目永久无法通过预检，「确认拆分清单」永久禁用。 |
| R2 | `split-model.ts:135-165,173-205`；`server/internal/custom/workbench/analysis.go:29-33`；`p2_split_create.go:43-52` | 来源只能来自助手 `splitSuggestions[].sources`；服务端 `SplitChildProposalItemProblems` 同样要求来源非空（规则正确，但前端没有手动来源入口）；助手网关超时后形成「手动补不进去、自动出不来」死锁。 |
| R3 | `analysis-session.tsx:775-790,806-818`；`analysis-model.ts:450-520` | `splitDrafts` 是组件本地 `useState`，刷新/重新进入即回到 AI 建议；没有「保存草稿」与恢复路径，`requirement-analysis.tsx:1846-1875` 只写确认评论，没有草稿快照。 |
| R4 | `server/internal/custom/requirementmgmt/p3_precheck.go:106-114,496-545` | `GateRange` 6 项检查中 `scope`/`exclusions` 同属 `scope` 类目，`split`/`invest`/`nfr` 同属 `split` 类目；`BuildGatePrecheck` 用 `byCategory[def.category] = len(items)` 记录**同类别最后一个条目**的索引，`attach` 按类别把问题追加到该条目 `Detail`，于是范围/排除项折叠进「排除项明确」、拆分/INVEST/NFR 折叠进「NFR 六项」；`Missing` 只数折叠后的条目数，用户看不出到底缺几项、缺哪项。 |
| R5 | `cockpit/p3/gate-precheck-panel.tsx:250-305`；`cockpit/p3/model.ts:470-495` | 面板虽逐条渲染 `signoffItems`，但每行只有自由输入 + 「一键澄清并刷新」，输入为空时按钮 `disabled`；没有「去补全」到控件；`precheckClarificationField` 按 `category` 映射，折叠后的「NFR 六项」只能发 `nfr`，范围/排除项/拆分/INVEST 的缺项无法对应到正确字段；无服务端澄清字段的条目（拆分清单、INVEST、知识/OQ 结论）没有替代入口。 |
| R6 | `cockpit/docs/analysis-session.tsx:41-44,920-956,1341-1349`；`requirement-analysis.tsx:155-164,1935-1938,3063-3078` | `splitError` / `error` / `gateError` 直接拼接 `errorText(error)`；`ApiError.message` 无结构化 `error` 时是 `API error: 409 Conflict`（`core/api/client.ts:1445`），`writeRevisionConflict` 的英文句子 `resource changed since it was loaded`（`server/internal/handler/handler.go:675-683`）也会裸出；`requirement_split_blocked` 409 只有拼接文本，没有字段级定位/刷新/重试动作。 |
| R7 | `analysis-session.tsx:775-845`；`requirement-analysis.tsx:1805-1835` | 拆分清单空态文案只提示「可在分析会话中让 AI 将 L0 拆分为 L1」，助手超时/不可用时没有手动引导；`suggestions` 变化 effect 可能清空/覆盖手动状态（仅依赖 `splitDirty`，无草稿概念）；本地 `liveProblems` 是纯字符串列表，无字段 target，无法定位。 |

> 说明：以上为静态代码走查结论；实际交互（选择器、焦点定位、澄清刷新、409 文案）在 `station_7` 实现后以组件测试 + 文档工作台走查确认。

## 三、技术方案

### 3.1 总体原则

**前端补入口与定位、服务端只拆细报告不改判定、评论即草稿。** 校验规则仍只有一套：前端 `splitDraftIssues` 与服务端 `SplitChildProposalItemProblems` 保持同一组条件；服务端只把「问题 → 检查项」的映射改为显式 key 级别，并把结构化信息透传给前端；草稿复用现有 Issue 评论时间线，不新增表/接口。

### 3.2 拆分模型：来源选项、结构化问题与草稿

1. **结构化问题**（`split-model.ts`）：
   ```ts
   export type SplitDraftField =
     | "title" | "scope" | "exclusions" | "attributes" | "sources" | "acceptance" | "delivery";
   export interface SplitDraftIssue {
     code: string;            // e.g. "sources_missing" | "title_empty" | "technical_layer" | ...
     message: string;         // 保持现有中文提示文案（兼容既有断言）
     childIndex?: number;
     field?: SplitDraftField;
     target: string;          // "split-list" | "split-child-0-sources" | "g2-scope" | ...
   }
   ```
   - `splitDraftIssues(scope, exclusions, children)` 逐条产出：
     - `children.length === 0`：`至少需要 1 个 L1 子项`，`target: "split-list"`；
     - 沿用 `splitProblems` 的标题/层级/INVEST/技术层/质量属性/范围/排除项规则，并为每条问题带上 `childIndex` 与 `field`（如 `attributes`、`title`、`acceptance`）；重复标题挂在重复出现的子项上（`field: "title"`）；
     - `sources.length === 0`：保留 `L1「${title}」缺少可追溯来源（素材/知识条目 ID）`，附加 `code: "sources_missing"`、`field: "sources"`、`target: \`split-child-${index}-sources\``；
   - `splitDraftProblems` 改为调用后 map 出 message，保持现有导出与既有测试调用不变；新增 `splitDraftIssueTarget` 辅助供 UI 定位。
2. **来源选项**（`analysis-model.ts` 或独立 `split-source.ts`，纯函数）：
   ```ts
   export interface SplitSourceOption {
     id: string;
     kind: "material" | "knowledge";
     label: string;          // 例如 "MAT-001 访谈纪要" / "BR-001 退款规则"
     status: string;         // 素材处理状态 / 知识状态
     hint?: string;
   }
   export function buildSplitSourceOptions(pkg: AnalysisPackage, catalog: DocsCatalog | null): SplitSourceOption[]
   ```
   - 素材：取 `pkg.materials` 中 `found` 的条目，并与 `catalog.materials` 中 `materialId` 非空的素材合并，label 使用现有 `name || docTitle || id`；
   - 知识：取 `pkg.knowledge` 与 `pkg.openQuestions` 中 `found` 的条目，并结合 `allKnowledgeEntries(catalog)` 的标题/状态（`knowledgeLinkedToRequirement` 已在 `buildAnalysisPackage` 中并入 `pkg.knowledge`）；
   - 过滤 `已废弃` 与空 ID，按大写 ID 去重；不把 `found=false` 的悬空引用放进选项；已存在于 `child.sources` 但不在选项中的旧值由选择器单独显示为「历史来源（不可再选，可移除）」。
   - 服务端校验建议（`workbench/analysis_split.go:knownSourceIDs`）认可的正是素材/知识/未决问题 ID；手动 `split-children` 仍只校验来源非空，选项层保证录入的 ID 可追溯。
3. **草稿快照**（`analysis-model.ts`）：
   ```ts
   export interface AnalysisSplitDraftSnapshot {
     state: "draft" | "confirmed";
     scope: string[];
     exclusions: string[];
     children: SplitDraftChild[];
   }
   export function analysisSplitDraftComment(requirementId: string, snapshot: AnalysisSplitDraftSnapshot): string
   export function parseLatestAnalysisSplitDraft(comments: readonly AnalysisComment[], requirementId: string): AnalysisSplitDraftSnapshot | null
   ```
   - 评论形如：
     ```
     /note
     <!-- analysis:split-draft requirement=REQ-0241 state=draft -->
     {"scope":[...],"exclusions":[...],"children":[...]}
     ```
     JSON 放在 marker 下一行；解析时只接受 `requirement` 匹配、`state ∈ {draft, confirmed}` 且结构校验通过的记录，坏数据忽略并可按无草稿处理。
   - 恢复优先级：按评论时间顺序取最新一条 `analysis:split-draft`；若其为 `confirmed` 直接恢复并标记已确认；若为 `draft`，恢复表单并置 `splitDirty=false`、未确认（除非其后没有更新草稿且存在确认 marker —— 确认时同时写 `confirmed` 快照，故最新快照状态即真实状态）；没有快照时回退 `splitDraftFromSuggestions(suggestions?.splitSuggestions ?? [])`；已有用户本地编辑（`splitDirty` 或未保存修改）时不被新到达的 AI 建议/重新拉取覆盖；
   - 现有 `analysisSplitComment` 文本不改（服务端 `RequirementSplitChildren` 仍通过 `<!-- analysis:split ` + `confirmed=true` 识别），确认时由 `requirement-analysis` 额外写一条 `state=confirmed` 快照评论；服务端不读取草稿快照，不影响 G2 门禁。

### 3.3 UI：来源选择器与草稿保存（`split-source-picker.tsx`、`analysis-session.tsx`）

1. 每个 `data-g2-split-child={index}` 条目增加：
   - `data-g2-control="split-sources-{index}"` 的字段区：标题「来源（素材/知识条目，可多选）」；用分组 chip/checkbox 列表渲染 `buildSplitSourceOptions`，选中即 `updateSplitChild(index, { sources: [...] })`；每项 checkbox 的 `aria-label` 形如 `L1 拆分项 1 来源 MAT-001 访谈纪要`，选中状态来自 `child.sources`；
   - 已选来源摘要与空态提示（「尚未选择来源：确认拆分清单前至少选择 1 个来源」）；空来源且尝试确认时 `splitDraftIssues` 的 `sources_missing` 显示在条目内部并带 `去选择来源` 按钮（`focusSplitIssue(target)` 聚焦到对应选择器第一个 checkbox）；
   - 移除逻辑只移除当前 child 的 sources，不影响 AI 建议的其他字段。
2. 结构化预检展示：
   - `G2ConfirmationCard` 把 `splitProblems` 改为 `splitIssues = splitDraftIssues(...)`；消息列表仍用 `<ul>` 渲染，每条带 `data-split-issue-code` / `data-split-issue-target`，点击「去补全」按 `target` 聚焦对应控件（`split-child-N-sources` → 选择器；`split-child-N-title` → 标题输入；`split-child-N-attributes` → 质量属性输入；列表级 → 添加按钮/清单）；
   - `liveProblems` 改为结构化 `g2LocalIssues`：`{ code, field: "scope"|"exclusions"|"knowledge"|"oq"|"split"|"nfr"|"trace", message, target  }`，覆盖来源追溯缺失、范围缺失、排除项缺失、待确认知识未处理、OQ 未处理、拆分清单问题；每个控件加 `data-g2-control="scope|exclusions|knowledge-<id>|oq-<id>|split-list|split-sources-<index>"` 与 `id`/`aria-label`，`G2ConfirmationCard` 接收 `focusRequest` prop 并在 `useEffect` 中按 `target` `querySelector` + `scrollIntoView({ block: "center" })` + `focus({ preventScroll: true })`；保留现有 `aria-label` 文本，不破坏测试 getByLabelText；
   - 条目内显示「去补全」按钮（`aria-label` 含字段名），`data-g2-issue-target` 暴露目标，便于测试断言焦点落点。
3. 保存草稿：
   - `G2ConfirmationCard` 新增 props：`initialSplitDraft: AnalysisSplitDraftSnapshot | null`（由 `requirement-analysis` 的 `parseLatestAnalysisSplitDraft(comments, requirement.id)` 计算）、`onSaveSplitDraft: (snapshot) => Promise<void>`；`requirement-analysis` 实现为 `createComment.mutateAsync({ content: analysisSplitDraftComment(...) })` + `timeline.refetch()`；
   - 拆分区头部增加「保存草稿」按钮：`splitDirty` 时可用，点击后写 `state=draft` 快照并提示「草稿已保存到需求时间线」；失败走 3.5 可读错误，不清空本地草稿；保存不影响 `splitConfirmedLocal`；
   - `confirmSplit` 成功后：除现有 `onConfirmSplit` 写确认评论外，调用 `onSaveSplitDraft({ state: "confirmed", scope, exclusions, children })` 写确认快照；任一失败回显可读错误并保持本地状态可重试；`createSplitChildren` 仍要求 `splitConfirmedLocal && splitDrafts.length > 0`，刷新后由确认快照恢复同样满足。

### 3.4 服务端预检：按 key 逐项挂载，不折叠（`p3_precheck.go` 等）

1. **清单扩展**（`gateChecklists[GateRange]`）：
   ```go
   GateRange: {
       {"scope", "需求范围明确", MissingCategoryScope},
       {"exclusions", "排除项明确", MissingCategoryScope},
       {"trace", "来源可追溯（需求正文包含「## 来源追溯」）", MissingCategoryTrace},
       {"split", "L0 拆分清单已签认（L1 子 Issue 可独立验收与交付，禁止按技术层拆分）", MissingCategorySplit},
       {"invest", "INVEST 检查结果已记录", MissingCategorySplit},
       {"nfr", "NFR 六项已记录并在 L1 标注受影响质量属性", MissingCategorySplit},
       {"oq", "未决问题（OQ）已有处理结论或显式豁免", MissingCategoryKnowledge},
       {"knowledge", "待确认知识已有结论或显式豁免", MissingCategoryKnowledge},
   },
   ```
   校验规则未变：只是把原本藏在 `G2RangeProblems` / `G2SplitPackageProblems` 文本中的维度拆成独立展示项；不新增任何必须满足的条件。
2. **结构化 findings**（`p3_precheck.go` 或新文件 `p2_gate_findings.go`）：
   ```go
   type GateFinding struct {
       Key     string
       Message string
   }
   ```
   - `G2RangeFindings(description, comments, knowledge) []GateFinding`：逐条对应 `trace` / `scope` / `exclusions` / `knowledge`（非 OQ 的待确认知识）/ `oq`（`OQ-` 前缀或未决 OQ），消息文案与当前 `G2RangeProblems` 完全一致；
   - `G2SplitPackageFindings(description, timeline, childCount) []GateFinding`：逐条对应 `split`（无子 Issue/拆分清单为空）、`invest`（缺少 INVEST）、`nfr`（缺 NFR 项/受影响质量属性）；
   - `G2RangeProblems` / `G2SplitPackageProblems` 保留，实现改为 `findingMessages(G2RangeFindings(...))`，保证 `RequirementGateDecision`（`requirement_flow.go:292-293`）收到的 409 `problems` 文本与顺序不变；
   - `collectGateProblems` 内部改为产出/保留结构化 findings（`collectGateFindings(input) []GateFinding` + 风险标记）；对非 G2 门禁，先从既有规则文本按门禁专属映射表找目标 key（如 G3 `acceptance`/`artifact`/`knowledge`、G5 `contract`/`architecture`），映射不到的归入独立 `extra-*` 条目，不再合并到类目代表的条目。
3. **报告组装**（`BuildGatePrecheck`）：
   - 构建 `byKey := map[string]int`（key → `Items` 下标），不再使用 `byCategory`；
   - 对每条 finding：找到 `byKey[finding.Key]`，更新该条 `Status`（pass→missing/risk，missing+risk→risk）、仅向该条 `Detail` 追加 `finding.Message`（首条不加分隔，后续「；」）；找不到 key 时新建 `ID: gateID+"-extra-"+key` 的独立条目；
   - `Disputed` 仍按类目新建争议条目；`Missing/Risks/Disputed` 按条目计数；`SignoffItems` 只包含非 pass 条目；`Items` 保持完整清单顺序；`Evidence` 复制逻辑不变；
   - `GateClarificationPrompts` 自动逐条输出（每条只包含自身 detail），无需改签名。
   - 仅 `GateRange` 的 `trace`/`oq` 为新拆出条目；现有 G2 全通过样例 `p3_test.go:TestGatePrecheckG2ReportsPassAndClarificationRefresh` 仍通过（`g2Description` 已包含来源追溯/范围/NFR/INVEST 等文本），需补充缺项逐条拆分断言并更新新旧条目数断言（如有）。
4. **拆分创建 409 结构化**（`p2_split_create.go`、`requirement_split.go`）：
   - 新增 `SplitChildIssue{Code, Message string; ChildIndex int; Field string}` 与 `SplitChildProposalIssues(children) []SplitChildIssue`；`SplitChildProposalProblems` 改为 map message，保持现有输出与 handler 校验分支不变；
   - `RequirementSplitChildren` 校验失败时 409 响应在现有 `code/error/problems` 基础上增加 `issues` 数组（`childIndex` 从 0 开始，`field` 取 `title`/`scope`/`attributes`/`sources`/`acceptance`/`delivery` 等）；其他工作区配置类 409 保持原样或补单条 issue；前端 `actionable-error.ts` 解析该字段用于定位。

### 3.5 预检面板逐条、去补全与一键澄清（`cockpit/p3/*`、`requirement-analysis.tsx`）

1. **模型**（`p3/model.ts`）：
   - 新增 `precheckLocateTarget(item, gateId): string`：返回 `"scope"|"exclusions"|"knowledge:id"|"oq:id"|"trace"|"split-list"|"split-sources"|"nfr"` 等目标；G2 之外返回 `"detail"`（面板自身展开输入）；
   - 新增 `precheckClarificationSpec(item, gateId): { field: string; placeholder: string; prefillFrom?: "scope"|"exclusions" } | null`：`scope`→`scope`、`exclusions`→`exclusions`、`trace`→`trace`、`nfr`→`nfr`；`split/invest/knowledge/oq` 返回 `null`；不再使用按 `category` 猜测的 `precheckClarificationField`（可保留导出兼容旧调用，内部委托新函数）；
   - 可选说明 enrich 现有 `GatePrecheckItemView` 保持字段不变，只在前端计算。
2. **面板**（`gate-precheck-panel.tsx`）：
   - Props 增加 `onLocate?: (item: GatePrecheckItemView) => void`、`onClarifyApplied?: (field: string, value: string, description: string) => void`（可选，保持 `dev-workbench` 旧用法兼容）；
   - 每条 `signoffItems` 行：
     - 头部显示状态徽标、`item.checklist`、该项 `item.detail`（仅本项原因）、证据链接；
     - 操作行显示「去补全」按钮：有 `onLocate` 时先回调；否则聚焦本行补充输入（或滚动到可见）。
     - 对 `precheckClarificationSpec(item)` 非空的项显示输入框 + 「一键澄清并刷新」：输入框初值取当前 G2 表单值（由调用方通过 `clarificationValues?: Record<string,string>` 传入，如 `{scope: scopeText, exclusions: exclusionsText}`）或用户键入值；按钮不再因空值永久禁用——空值时点击展开/聚焦输入并显示占位提示「请填写{字段}后澄清」，非空时发送 `clarification: {field, value}`；发送中禁用防重复；成功后清空该行/更新为最新值、调用 `onApplyDescription(description)` 与 `onClarifyApplied(field, value, description)`，以返回的 `report` 重绘列表，失败展示可读错误；
     - 对非可澄清项（`split`/`invest`/`knowledge`/`oq`）只展示「去补全」，不发送 `clarification`；
   - 面板顶部显示逐项汇总（如「缺项 N 项」），仍不提供任何签认/通过按钮；AI 降级时保持原行为并新增一句「可继续使用下方范围确认卡手动补全与提交」；
   - G2 之外的既有测试（gate_3/gate_6/gate_8）保持文案/行为；新增按 `item.key` 逐条断言与 `onLocate` 调用断言。
3. **接线**（`requirement-analysis.tsx`）：
   - 状态 `const [g2FocusRequest, setG2FocusRequest] = useState<{ target: string; nonce: number } | null>(null);`（或 `useRef` 计数），传给 `G2ConfirmationCard focusRequest={...}`；`GatePrecheckPanel` 传 `onLocate={(item)=>setG2FocusRequest({ target: precheckLocateTarget(item, "gate_2"), nonce: Date.now() })}`；
   - 传 `clarificationValues={{ scope: g2ScopeValue, exclusions: g2ExclusionsValue }}` 时由 `G2ConfirmationCard` 通过 ref / 回调上报当前文本（或用共享受控 state 提升 scope/exclusions 到 `requirement-analysis` 持有；优先不改变现有卡片内部接口，用 `onDraftValuesChange` 回调上报）；`onClarifyApplied` 把服务器返回的新 `description` 应用到卡片字段并保留其他本地编辑（`dirty` 逻辑与 `buildG2Draft` effect 加 guard，避免刷新覆盖正在编辑的其他字段）；
   - 拆分明细的本地问题由 `G2ConfirmationCard` 内部 `focusSplitIssue` 处理，不绕回父组件。

### 3.6 409 可读错误与动作（新增 `actionable-error.ts`）

```ts
export type DocsErrorAction = "relocate" | "refresh" | "retry" | "reload_latest";
export interface DocsActionableError {
  kind:
    | "split_blocked" | "gate_blocked" | "revision_conflict" | "doc_merge_conflict"
    | "conflict" | "forbidden" | "timeout" | "unknown";
  title: string;
  detail: string;
  problems: string[];
  issues?: { code?: string; message: string; childIndex?: number; field?: string; target?: string }[];
  actions: DocsErrorAction[];
  actualRevision?: number;
}
export function describeDocsActionError(error: unknown): DocsActionableError;
```

| 条件 | 展示标题 | 说明 | 动作 |
| --- | --- | --- | --- |
| `status === 409` + `body.code === "requirement_split_blocked"` | 拆分创建未通过校验（409 冲突） | 展示 `problems`（中文）与 `issues` 定位；不要显示 `body.error` 英文/原始拼接 | 刷新最新、去补全（字段级）、修正后重试（创建按标题幂等） |
| `409` + `requirement_gate_blocked` | 范围确认未通过校验（409 冲突） | 展示 `problems` 逐条；指明「数据可能已被他人更新，也可能是缺项」 | 刷新最新、去补全、修正后重新提交 |
| `409` + `revision_conflict` | 内容版本已过期（409 版本冲突） | 说明本地基于旧 revision，已被他人更新；展示 `actual_revision`（如有） | 刷新最新内容（重新加载文档/问题/时间线），不直接重试写入 |
| `409` + `doc_merge_conflict` | 并发编辑冲突（409） | 说明保存期间他人修改了同一段内容，服务端无法自动合并 | 刷新最新内容后对照差异重新应用 |
| 其他 `409` | 操作与最新状态冲突（409） | 数据已变化或被其他操作占用；保留用户输入 | 刷新最新、重试（仅幂等动作） |
| 超时/网络错误 | 请求超时/网络异常 | 说明可重试，AI 助手不可用时继续手动拆分 | 重试/继续手动 |
| 其他未知错误 | 操作失败 | 通用中文提示（`copy.ts`），不回显原始英文堆栈/状态文本 | 重试 |

- 解析工具复用 `ApiError` 的 `status/body` 结构（不依赖 message 文本），`gateProblemsFromError` 保持导出供既有调用方，实现可委托 `describeDocsActionError` 的 `problems`；
- 渲染组件 `DocsActionableErrorNotice`（新文件或 `actionable-error.tsx`）统一 `role="alert"`，展示标题、详情、问题列表、动作按钮；`onRefresh` 重新拉取 `timeline/issueDetail/catalog`，`onRetry` 重新执行原动作（仅幂等），`onRelocate` 按 `issue.target` 聚焦对应控件；调用方保存原错误对象而不是提前渲染成字符串；
- 接入：`G2ConfirmationCard` 的 `splitError` / 卡片 `error`（确认/创建/保存草稿）、`requirement-analysis.tsx` 的 `gateError`（范围确认失败）与 PRD/UED/契约修订 409（已有 `isRevisionConflict` 分支补充可读标题与刷新动作），以及 `GatePrecheckPanel` 的澄清失败提示（保持 `clarificationProblems` 中文展示）。

### 3.7 AI 不可用时的手动路径

1. `analysis-session.tsx` 拆分区空态与状态：
   - `suggestions?.splitSuggestions` 为空或未配置助手时显示：「暂无 AI 拆分建议，可直接点击「添加 L1 拆分项」手动拆分并确认。」`analysisSplitAdd` 始终可点击；
   - AI 建议到达/刷新时仅当 `!splitDirty` 且无草稿/确认快照时更新 `splitDrafts`；助手超时错误只影响会话提示（`chatError` 使用 `describeDocsActionError` 识别超时→可读文案 + 重试），不清空 `splitDrafts`、不重置 `splitConfirmedLocal`；
   - 确认拆分与创建子 Issue 的处理函数不包含任何 `askAnalysisAssistant` / `suggestions` 前置条件；`onConfirmSplit` 只依赖本地 `splitDrafts` 通过 `splitDraftIssues`；`onCreateSplitChildren` 只依赖已确认状态与本地草稿。
2. `GatePrecheckPanel` 降级时继续显示降级态和重试，不阻止下方 `G2ConfirmationCard`；`G2ConfirmationCard` 的本地 `g2LocalIssues` 不依赖 AI 预检报告，手动补齐后 `通过范围确认` 仍可提交（服务端 409 仅按真实规则校验）。
3. 测试显式覆盖：`suggestions = null` + 助手请求 reject（`API error: 504` / timeout 文案）后，手动添加含来源 L1、确认、创建；不出现伪造 AI 预检通过/建议内容。

## 四、影响面与风险

| 维度 | 说明 |
| --- | --- |
| 变更文件（预计） | 修改 `cockpit/docs/{split-model.ts,analysis-model.ts,analysis-session.tsx,requirement-analysis.tsx,api.ts,copy.ts}`、`cockpit/p3/{model.ts,gate-precheck-panel.tsx,copy.ts}`；新增 `cockpit/docs/{split-source-picker.tsx,actionable-error.ts,actionable-error.tsx}`（名称实施时可合并）；服务端 `server/internal/custom/requirementmgmt/{p3_precheck.go,p2_split_create.go}`、`server/internal/handler/requirement_split.go`（仅扩展可选 `issues`）；对应测试文件 |
| 接口影响 | 无新增/删除接口；`POST /api/requirements/gate-precheck` 请求/响应结构不变（`items`/`signoffItems` 语义修正为逐项、`signoffItems` 仍只含异常项）；`POST /api/requirements/split-children` 409 响应新增可选 `issues` 字段，向后兼容；`analysis:split` / `analysis:decision` 解析不变；新增 `analysis:split-draft` 评论只被前端读取 |
| 数据影响 | 仅新增 Issue 评论草稿/确认快照（不含敏感信息、无新表、无迁移）；不在服务端保存草稿；清理/删除仍由评论原有机制处理；不影响 `pipeline/state` |
| 兼容性 | 保留 `splitDraftProblems`、`gateProblemsFromError`、`precheckClarificationField`、`G2RangeProblems`、`G2SplitPackageProblems`、`SplitChildProposalProblems` 的导出/返回结构；旧 AI 拆分建议与已确认评论继续可用；无 AI 建议的历史需求可恢复/手动补齐 |
| 风险 1：预检条目数变化 | 原 G2 报告 `Items` 由 6 项变 8 项、`Missing` 按独立项计数；已有 `p3_test.go` 只断言 `Missing==0` 的 pass 场景则无需改，新增缺项测试明确逐项；若控制台/报表依赖旧 `gate_2-*` id，保留稳定 id 规则（`gate_2-scope` 等）并新增 `trace`/`oq` id |
| 风险 2：非 G2 门禁挂载回归 | `BuildGatePrecheck` 改造按 key 挂载时保留既有 G3–G9 结论与文案；映射不到的问题创建独立 extra 项而非丢弃/误挂；由 `p3_test.go` 现有 G3/G5/G8/轻量/降级用例回归 |
| 风险 3：澄清写 description 与表单状态 | `/api/requirements/gate-precheck` 的 `clarification` 返回更新后的 `description`，既有 `onApplyDescription` 会更新 Issue 描述；需防止时间线刷新用陈旧 `buildG2Draft` 覆盖卡片其他未保存字段（保持 `dirty` guard + 仅同步被澄清字段），并在单测模拟更新后重新渲染 |
| 风险 4：来源选项范围 | 仅展示真实存在的素材/知识条目；若需求没有任何可选来源（分析包未关联素材/知识），空选择器提示「请先在来源追溯关联素材或知识条目」并阻止确认（保持来源可追溯要求），不生成假来源 |
| 风险 5：草稿评论增长 | 每次点击保存/确认追加一条 `/note` 草稿快照；仅显式操作触发，不自动保存；解析取最新，旧快照不影响功能；草稿内容只包含拆分字段，不含用户输入之外的隐私数据 |
| 风险 6：409 误判 | 以 `status === 409` + `body.code` 结构化判定，不靠 message 正则；无 code 的旧端点回退通用中文冲突文案，不暴露原始文本；动作上版本冲突禁止自动重试写入 |
| 验证边界 | 本工位只写方案文档；实际表单/焦点/移动端表现、真实网关 60s 超时与范围确认 409 由 `station_7` 实现后以组件测试 + 文档工作台实测验证 |

## 五、实施步骤（`station_7` 待执行）

1. 同步基线：`git fetch origin`，确认 `xuhaibo/fea_239` 基于最新 `origin/main` 且本设计文档引用行号未漂移；先跑受影响现有测试建立基线（仅相关文件）。
2. 模型层：
   - `split-model.ts`：新增 `SplitDraftIssue` / `splitDraftIssues`，`splitDraftProblems` 改兼容包装；为来源/标题/质量属性等问题补 `code/field/target`；
   - `analysis-model.ts`：新增 `analysisSplitDraftComment` / `parseLatestAnalysisSplitDraft`（含结构校验/坏数据忽略），`buildSplitSourceOptions(pkg, catalog)`；
   - 更新 `split-model.test.ts`、`analysis-model.test.ts`：空来源问题 target、来源选项去重/过滤、草稿往返与优先级、确认快照。
3. 前端拆分与预检：
   - 新增 `split-source-picker.tsx`（分组多选、历史来源可移除、空态提示、`data-g2-control="split-sources-N"` 与可访问 label）；
   - `analysis-session.tsx`：接入选择器与草稿 props/「保存草稿」、确认时写 confirmed 快照、结构化问题列表与「去补全」、接收 `focusRequest` 聚焦相应控件、空态手动引导；`requirement-analysis.tsx` 计算 `initialSplitDraft`、传入 `onSaveSplitDraft` / `onClarifyApplied` / `focusRequest`、透传 `onLocate` 与澄清当前值；
   - 更新 `copy.ts` 新中文文案（集中在 `DOCS_COPY` / `P3_COPY`，不新增 locale）。
4. 服务端预检/拆分：
   - `p3_precheck.go`：拆分 GateRange 清单；新增 `GateFinding` 与 `G2RangeFindings` / `G2SplitPackageFindings`，旧 `G2RangeProblems` / `G2SplitPackageProblems` 改为包装保持输出；`BuildGatePrecheck` 改 `byKey` 挂载，移除 `byCategory` 折叠；更新 `collectGateProblems` 为非 G2 提供 key 映射/extra 兜底；
   - `p2_split_create.go` / `requirement_split.go`：新增 `SplitChildProposalIssues` 与 409 `issues`（保留旧字段与校验）；
   - 更新/新增 `p3_test.go`（G2 缺项逐项：scope/exclusions/trace/oq/knowledge/split/invest/nfr 各自独立并带正确 detail；全通过回归；G3/G5 回归）、`p2_split_create_test.go`（结构化 issues 与旧 problems 一致）。
5. 预检面板与错误模型：
   - `p3/model.ts`：`precheckLocateTarget`、`precheckClarificationSpec`；`gate-precheck-panel.tsx`：逐条渲染 + 「去补全」+ 预填/可点击的一键澄清 + 空值引导 + 降级说明；保持非 G2 断言兼容；
   - 新增 `actionable-error.ts` / `.tsx`：`describeDocsActionError`、`DocsActionableErrorNotice`，接入 G2 卡片、范围确认与版本冲突提示、拆分创建/确认错误；更新 `api.ts` 的 `gateProblemsFromError` 实现；
   - `requirement-analysis.tsx` 补齐 `onLocate` / `clarificationValues` / `onClarifyApplied` 接线，确保澄清后刷新报告与字段同步且不丢其他编辑。
6. 测试补齐：
   - `analysis-session.test.tsx`：手动添加带来源 L1 可确认并提交；来源选择多选/移除；无来源提示定位选择器；保存草稿与恢复；无 `suggestions` + 助手失败仍完成确认/创建；409 可读文案与动作；`focusRequest` 焦点落点；
   - `docs-workbench.test.tsx`：G2 预检逐条（集成 mock `gate-precheck` 报告）、入口点击「去补全」定位 G2 控件、澄清刷新并保留编辑、拆分创建 409 可读动作、AI 不可用手动路径；
   - `p3/panels.test.tsx` / `model.test.ts`：逐条 signoff、`onLocate`、`clarificationValues` 预填与空值引导、非可澄清项无按钮、旧 G3/G6/G8 回归；`actionable-error.test.ts` 覆盖全部 409 code、无 code 409、超时/未知错误不泄漏原文。
7. 验证命令（在 `xuhaibo/fea_239` 分支记录实际退出码与输出摘要）：
   - 前端单测（工作目录 `packages/custom-requirements` 或 pnpm filter）：
     `pnpm --filter @multica/custom-requirements exec vitest run cockpit/docs/split-model.test.ts cockpit/docs/analysis-model.test.ts cockpit/docs/analysis-session.test.tsx cockpit/docs/actionable-error.test.ts cockpit/docs/docs-workbench.test.tsx cockpit/p3/model.test.ts cockpit/p3/panels.test.tsx`
   - 类型检查：`pnpm --filter @multica/custom-requirements typecheck`
   - Go 测试：`cd server && go test ./internal/custom/requirementmgmt/... ./internal/handler/...`（或仅受影响包/用例）
   - UI 守卫：`node scripts/check-ui-focus-outlines.mjs`、`node scripts/check-ui-radius-tokens.mjs`、`node scripts/check-ui-transition-properties.mjs`、`node scripts/check-ui-wildcard-exports.mjs`、`node scripts/check-branch-name.mjs xuhaibo/fea_239`
8. 交付与走查：在文档工作台以无 AI 建议场景手动添加带来源 L1 → 保存草稿 → 刷新恢复 → 确认拆分 → 创建子 Issue；另用 G2 缺项场景验证逐条预检、去补全焦点、逐项澄清刷新与 409 文案/动作；提交代码并在 `station_7` 写 implementation + review 证据，不改动本工位证据。

## 六、追溯

- Issue：`[MULT-239](mention://issue/01a29df2-f0ca-7555-a253-2ea4c7f2ea71)` —「文档工作台 L1 手动拆分缺少来源录入导致「确认拆分清单」永久禁用；G2 预检缺项折叠难以定位」，来源：XHB 2026-12-22 对 MULT-236 的「文档工作台 → 研发工作台」完整走查结论
- 方案基线：`origin/main` `a49578e15751247aa38105334f5b0038dce5bb73`
- 先例设计：`docs/MULT-236-docs-workbench-usability-design.md`（文档工作台易用性）、`docs/MULT-231-split-tree-status-design.md`（拆分树状态）、`docs/MULT-238-console-signoff-panel-design.md`、`docs/MULT-241-inbox-run-process-last-stop-design.md`（同工位证据链格式）
- 关键代码锚点：`packages/custom-requirements/cockpit/docs/analysis-session.tsx:850-956,1240-1349`、`split-model.ts:135-205`、`analysis-model.ts:450-520,766-820`；`cockpit/p3/gate-precheck-panel.tsx:116-155,250-305`、`p3/model.ts:465-495`；`server/internal/custom/requirementmgmt/p3_precheck.go:106-114,201-280,451-587`、`p2_split_create.go:43-78`、`p2_level_split.go:178-206`、`analysis.go:268-310`；`server/internal/handler/requirement_split.go:101-108`、`requirement_flow.go:512-518`、`handler.go:675-683`
- 证据链引擎 / schema：`packages/custom-omac/server/pipeline/{evidence-chain.ts,schemas.ts}`；`pipeline/state` 分支 `evidence/run-mult-239/01a29df2-f0ca-7555-a253-2ea4c7f2ea71/1.json`
