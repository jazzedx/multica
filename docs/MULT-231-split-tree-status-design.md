# [MULT-231] 文档工作台「L0→L1 拆分树」状态展示准确性 — 方案设计

- Issue：MULT-231（`01a29bb8-3425-7a1f-a2ac-817ca20dd703`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-22
- 代码基线：`main` `0701a4ac8`；任务分支：`xuhaibo/fea_231`
- 相关代码：`packages/custom-requirements/cockpit/docs/{split-tree-model.ts,split-tree.tsx,copy.ts,docs-workbench.tsx,split-tree-model.test.ts,docs-workbench.test.tsx}`
- 只读复用：`packages/custom-requirements/delivery-control/model.ts`（`requirementFromIssue`）、`packages/custom-requirements/lifecycle.ts`（`statusNeedsGateEvidence`、`ANALYSIS_GATE_TITLES`）、`packages/core/issues/queries.ts`（`childrenByParentsOptions`、`childIssueProgressOptions`）、`packages/core/api/client.ts`（`listChildrenByParents`）

## 一、范围边界

### 1.1 目标

让文档工作台左侧栏「L0→L1 拆分树」中的所有展示项（阶段、门禁、PRD/UED 缺失项、待确认数、状态标签、子需求列表与空态）都由真实数据按需求类型/工作流推导：适用的才显示，不适用不造假，状态文案统一为可读中文标签，真实父子关系与界面一致。

### 1.2 范围内（In scope）

1. `cockpit/docs/split-tree-model.ts`：扩展节点投影——新增适用性判定、可读中文阶段标签、门禁映射、真实子 Issue 合并，保留已有字段与纯函数签名向后兼容。
2. `cockpit/docs/docs-workbench.tsx`：通过现有批量接口 `childrenByParentsOptions` 读取 L0 的真实子 Issue，并接入 `childIssueProgressOptions` 做空态防误报；向 `buildSplitTrees` / `SplitTreeSection` 注入真实子 Issue 数据。
3. `cockpit/docs/split-tree.tsx`：按投影的适用性条件渲染门禁、PRD/UED 徽标、待确认数、状态标签、子 Issue 类型标记与空态；非适用场景不再渲染假缺失与假门禁。
4. `cockpit/docs/copy.ts`：集中维护中文阶段标签、子 Issue 类型/加载/失败文案、拆分树说明规则；组件不写死中文。
5. 测试：`cockpit/docs/split-tree-model.test.ts`、`cockpit/docs/docs-workbench.test.tsx` 新增覆盖 MULT-222/MULT-224（已完成调研 + 子 Issue）、MULT-228（线性研发流水线方案设计）等场景，并保留既有 MULT-160 用例。
6. 本工位交付物：仅新增本设计文档，implementation 证据只追加到 `pipeline/state` 分支证据链。

### 1.3 范围外（Out of scope）

- `server/`、`packages/core/`、`packages/custom-omac/server/pipeline/`、`packages/custom-requirements/lifecycle.ts`、`delivery-control/model.ts`：不修改服务端接口、门禁引擎、数据模型与权限。
- 不新增服务端接口：全部所需数据均可通过现有 `GET /api/issues/children?parent_ids=…`、`GET /api/issues/child-progress`、`api.listIssues`、`issue-statuses`、`issue-workflows` 获取，无需在 Issue 评论中申请服务端最小方案。
- 不做 i18n / locale，不改 `pnpm-lock.yaml`，不引硬编码色值，遵守 `scripts/check-ui-*.mjs`（focus outline、radius token、transition property、wildcard exports）。
- 不自行推进 issue 状态或改派；方案确认后等待 XHB 在 `flow_design_review` 签认。

### 1.4 验收口径

对应 Issue 5 项验收标准：
1. MULT-222 类已 `done` 调研需求：不显示「下一门禁：G2 范围确认」，不显示「PRD 缺失 / UED 缺失」。
2. MULT-228（线性研发流水线 `flow_design`）：展示「方案设计」阶段与真实下一步动作，不再套用 G2 范围确认。
3. MULT-222 下存在子 Issue MULT-224：按真实父子关系展示并明确标注「子 Issue（返工/修复）」，或与加载态区分，不再错误显示「暂无 L1 子需求」。
4. 状态文案统一为中文标签，节点内各信息项分块渲染，不出现「待确认 0 方案设计」「待确认 6 done」数值/状态键混排。
5. 所有展示项来自真实数据；无数据为明确空态；前端测试、typecheck、构建与 `scripts/check-ui-*` 通过。

## 二、根因（代码走查结论）

| 编号 | 位置 | 根因 |
| --- | --- | --- |
| R1 | `docs/model.ts:873-880` `nextGateForStatus` | 除 `gate_5`/`gate_2..gate_4`/`station_3..station_5` 外一律返回 `gate_2`；`done`、`flow_design`、`released`、`cancelled` 等全部被误判为「下一门禁：G2 范围确认」 |
| R2 | `docs/split-tree.tsx:25-51` `NodeMeta` | 无条件渲染门禁、`PRD 缺失`/`UED 缺失`、`待确认 N` 与 `node.requirement.status`；无任何适用性/需求类型判断 |
| R3 | `delivery-control/model.ts:249` `requirementFromIssue` | `status: statusName \|\| issue.status`；当 `status_name` 为空时回退原始状态键（如 `done`），造成中英文混排；`split-tree.tsx:49` 原样输出 |
| R4 | `docs/split-tree-model.ts:96-142` `buildSplitTrees` | 子节点仅从 `pool`（携带「需求」标签的 `useDeliveryRequirements` 结果）构造；返工/修复类子 Issue 通常无「需求」标签，故 `parentRequirementIdOf` 返回 `null`，`root.children` 为空 → 「暂无 L1 子需求」 |
| R5 | `docs/copy.ts:1600-1607` | `splitTreeGate(null)` 固定返回「G2–G5 已通过」，对已完成调研/非分析需求同样是假陈述；`splitTreeChildrenEmpty` 无加载/失败区分 |

## 三、技术方案

### 3.1 总体原则

**只读复用现有 API 与投影，扩展纯函数，条件渲染**。不引入新接口、不改数据模型与门禁引擎；所有新增判定集中在 `split-tree-model.ts`（数据）与 `copy.ts`（文案），`split-tree.tsx` 只做条件渲染。

### 3.2 数据投影：`docs/split-tree-model.ts`

在 `RequirementSplitNode` 上**追加**以下字段（保留 `requirement`/`level`/`parentId`/`children`/`prd`/`ued`/`nextGate`/`pendingCount` 以兼容既有测试与调用方）：

```ts
export type SplitNodeKind = "l1" | "child_issue";

export interface SplitNodePresentation {
  /** 可读中文阶段标签，来自 copy.ts 的 statusKey→中文映射 */
  stageLabel: string;
  /** 下一门禁或当前门禁；不适用时为 null，绝不伪造 G2 */
  gate: { title: string; kind: "next" | "current" } | null;
  /** 真实下一步动作（线性流水线），无下一步时为 null */
  nextActionLabel: string | null;
  /** 是否适用 PRD/UED 环节（不适用且无文档时不显示徽标） */
  prdApplicable: boolean;
  uedApplicable: boolean;
  /** 节点来源类型：需求池内 L1 vs 真实子 Issue */
  nodeKind: SplitNodeKind;
  /** child_issue 的类型标签，如「子 Issue（返工/修复）」 */
  childKindLabel: string | null;
}
```

**判定规则（全部基于真实字段）**：

1. **工作流/适用性判定**：
   - `statusNeedsGateEvidence(statusKey)` 为真，且 `requirementType !== "轻量"` → 属于九工位分析流水线，PRD/UED 适用；`nextGate` 沿用 `nextGateForStatus(statusKey)`（保留 MULT-160 的 G2/G3/G5 语义），`gate = { title: ANALYSIS_GATE_TITLES[nextGate], kind: "next" }`。
   - `statusKey` 属于线性研发流水线（`todo`/`flow_design`/`flow_design_review`/`station_7`/`stage_4`/`flow_review`/`flow_merge`）→ 不套用 G2–G5；`gate = null`，`nextActionLabel` 取 `copy.ts` 中该阶段的真实下一步（如 `flow_design` →「方案设计确认」）；PRD/UED 仅当 `prd`/`ued` 实际存在时显示「已有」。
   - `statusKey` 为 `done`/`released`/`archived`/`cancelled` 或 `child_issue` 节点 → `gate = null`、`nextActionLabel = null`；PRD/UED 仅在存在真实文档时显示「已有」，绝不显示「缺失」。
   - 其他未知状态 → `gate = null`，仅展示真实阶段标签，不臆造门禁。
2. **阶段标签**：`splitTreeStageLabels[statusKey]`（覆盖工作区状态目录全部 key，`done`→「已完成」、`flow_design`→「方案设计」等）；若 statusKey 未命中但 `status` 为中文则取 `status`，否则回退 `status` 原值（不再把英文 key 与中文混排成一句话）。
3. **待确认数**：`pendingCount` 语义不变，但仅当 `> 0` 才渲染「待确认 N」；为 0 时不显示，避免「待确认 0 方案设计」。
4. **真实子 Issue 合并**：`buildSplitTrees(requirements, catalog, childIssuesByParentId?)` 新增可选第三参，键为父 Issue UUID（与 `parentIssueId` 精确匹配，规范化大小写）。
   - 先把 `pool` 内 L1 需求按原逻辑挂载（`nodeKind = "l1"`）。
   - 再遍历 `childIssuesByParentId.get(root.issueId ?? root.id)`，对未在 `pool` 中出现的子 Issue，用 `requirementFromIssue(issue, { statusNames })`（只读导入 `delivery-control/model.ts`）转成 `WorkbenchRequirement`，生成 `nodeKind = "child_issue"` 节点；按 `id`/`issueId` 去重，避免与需求池 L1 重复。
   - `childKindLabel`：标题/状态命中 `/修复|返工|fix|bug/i` →「子 Issue（返工/修复）」，否则「子 Issue」；规则写入 `splitTreeHint`，明确其非 L1 子需求语义。
   - 深度保持两层：仅挂 L0 的直接子 Issue，孙级不展开，避免树结构膨胀。

### 3.3 数据获取：`docs/workbench.tsx` → `docs/docs-workbench.tsx`

- `DocsWorkbench` 已有 `wsId` prop（`:270`）与 `useQueries`（`:4`）。新增 `useQueryClient()` 与 `useQuery()`。
- 计算 L0 根节点的 `issueId` 列表（排序去重，保证 cache key 稳定），调用 `@multica/core/issues/queries` 的 `childrenByParentsOptions(wsId, parentIds, qc)`：
  - 内部走 `GET /api/issues/children?parent_ids=…`，单次批量（>200 自动分块），并顺带填充 `issueKeys.children` 缓存，与 Issue 详情子 Issue 面板共享。
  - 将返回的 `Issue[]` 按 `parent_issue_id` 分组为 `Map<string, Issue[]>` 传给 `buildSplitTrees`。
- 空态防误报：读取 `childIssueProgressOptions(wsId)`（已由 `useDeliveryRequirements` 预热，缓存命中无额外请求）。若某 L0 的 `progress.total > 0` 而子 Issue 查询仍在加载/失败，则显示「子 Issue 加载中 / 子 Issue 加载失败，请重试」，**不显示「暂无 L1 子需求」**。
- 加载/错误降级：子 Issue 查询失败时仍渲染需求池内 L1 与 L0 本体，不抛错、不阻塞主界面。

### 3.4 展示层：`docs/split-tree.tsx` 与 `docs/copy.ts`

| 元素 | 现行为 | 改造后 |
| --- | --- | --- |
| 门禁 `data-split-gate` | 无条件下「下一门禁：G2 范围确认」或「G2–G5 已通过」 | `presentation.gate === null` 时不渲染；非 null 时渲染真实门禁标题 |
| PRD/UED 徽标 | 恒成立，缺失显示「PRD 缺失 / UED 缺失」 | 仅当 `prdApplicable/uedApplicable` 或真实文档存在时渲染；不适用且无文档不渲染 |
| 待确认 `data-split-pending` | 恒显示「待确认 0」 | `pendingCount > 0` 才渲染，独立 Badge |
| 状态 `data-split-status` | 原样输出 `node.requirement.status` | 输出 `presentation.stageLabel`（中文），独立 Badge，与待确认数分块 |
| 下一步动作 | 无 | 线性流水线阶段在 `data-split-next-action` 显示真实下一步 |
| 子 Issue 标记 | 无 | `nodeKind === "child_issue"` 显示层级 Badge「子 Issue（返工/修复）」/「子 Issue」，与 L1 区分 |
| 空态 `splitTreeChildrenEmpty` | 恒「暂无 L1 子需求」 | 仅当需求池子节点与真实子 Issue 均为空且查询已完成时显示；加载/失败显示对应文案 |
| 操作按钮 | 所有节点都有 PRD/UED 生成 | `child_issue` 或 PRD/UED 不适用节点隐藏「生成 PRD/UED」，保留「进入规格工作室」「查看追溯」 |

- 所有文案集中在 `DOCS_COPY.splitTree*`（`copy.ts:1591+`）：新增 `splitTreeStageLabels`、`splitTreeGateNext`、`splitTreeNextAction`、`splitTreeChildKindLabels`、`splitTreeChildrenLoading`、`splitTreeChildrenError`、`splitTreeHint` 更新。
- 样式沿用现有 `Badge`、`text-caption`、`text-muted-foreground`、`focusRing()` 与 `motion-reduce:transition-none`，不新增硬编码色值或 radius/transition，满足 `scripts/check-ui-*.mjs`。

### 3.5 文案示例（MULT-222 / MULT-228 修复后）

- **MULT-222**（`done`，调研类，存在子 Issue MULT-224）：
  - 门禁：无；PRD/UED：无；待确认：仅 >0 时显示；状态：`已完成`；展开显示 `子 Issue（返工/修复） MULT-224 修复 MULT-222 门禁失败 #1`。
- **MULT-228**（`flow_design`，线性研发流水线）：
  - 门禁：无 G2；状态：`方案设计`；下一步：`方案设计确认`；PRD/UED：无（未生成则不显示「缺失」）。

## 四、影响面与风险

| 维度 | 说明 |
| --- | --- |
| 改动文件 | 仅 `packages/custom-requirements/cockpit/docs/` 下 4 个源码 + 2 个测试文件 |
| 接口影响 | 新增 1 次批量 `GET /api/issues/children?parent_ids=…`（按项目切换触发，≤200/批），复用现有端点；`child-progress` 缓存命中 |
| 现有功能 | 保留所有 `data-split-*` 属性与 MULT-160 分析流水线用例语义；分析阶段节点的 G2/G3/G5、PRD/UED、待确认仍按真实数据展示 |
| 风险与缓解 | ① 子 Issue 查询失败 → 降级为需求池子节点 + 状态提示，不显示假空态；② 子 Issue 与需求池 L1 重叠 → 按 `id`/`issueId` 去重；③ 深层子 Issue → 仅展开两层；④ 状态目录扩展 → 映射表兜底回退真实 `status`，不臆造门禁 |
| 约束检查 | `node scripts/check-ui-*.mjs` 四项全绿；不触碰服务端/门禁/数据模型/权限/i18n |

## 五、实施步骤（station_7 待执行）

1. `docs/copy.ts`：新增中文阶段标签表与子 Issue/加载/失败文案，更新 `splitTreeHint`。
2. `docs/split-tree-model.ts`：扩展 `RequirementSplitNode` 投影、适用性/门禁/阶段标签推导、真实子 Issue 合并与去重。
3. `docs/docs-workbench.tsx`：接入 `childrenByParentsOptions` + `childIssueProgressOptions`，向投影与组件注入真实子 Issue 与查询状态。
4. `docs/split-tree.tsx`：按投影条件渲染，区分 L1 与子 Issue、区分空态与加载/失败态。
5. 测试：补充 `split-tree-model.test.ts` 与 `docs-workbench.test.tsx` 用例，覆盖 MULT-222/MULT-224、MULT-228、空态/加载/失败、去重与既有分析场景回归。
6. 验证：执行 cockpit 相关 vitest、`typecheck`、`build` 与 `node scripts/check-ui-*.mjs`，记录命令、exit_code、输出摘要；提交代码并在 station_7 写 implementation + review 证据。

## 六、追溯

- Issue：`[MULT-231](mention://issue/01a29bb8-3425-7a1f-a2ac-817ca20dd703)`
- 现场反馈：XHB 2026-12-22 文档工作台左侧栏截图（MULT-228 / MULT-222 / MULT-224）
- 证据链引擎 / schema：`packages/custom-omac/server/pipeline/{evidence-chain.ts,schemas.ts}`
- 现有类似实现：`packages/custom-requirements/cockpit/docs/split-tree-model.test.ts`、MULT-160 拆分树、MULT-225 流水线控制台状态标签
