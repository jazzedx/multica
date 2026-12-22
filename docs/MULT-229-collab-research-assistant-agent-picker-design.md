# [MULT-229] 协同工作台「调研追问助手」聊天框支持选择智能体 — 方案设计

- Issue：MULT-229（`01a29ac2-0e58-79d9-b7b5-fbf34b653ac5`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-22
- 代码基线：`origin/main` `d151f8dfcf86fb1801de4616e15a78e0adcf5750`；任务分支：`xuhaibo/fea_229`
- 相关代码：`packages/custom-requirements/collab/{assistant.ts,workbench-effects.ts,requirement-workbench.tsx,workbench.tsx,research.tsx,side-panel.tsx}`；复用 `packages/custom-requirements/cockpit/{assistant-picker.tsx,assistant-picker-model.ts}`
- 服务端事实：`server/internal/custom/workbench/async.go` 的 `resolveAssistants(ctx, actor, kinds, agentID)` 已支持显式 `agentId` 并做归属 / 可见性 / 在线 / 成员可调用校验；本票不改服务端。

## 一、范围边界

### 1.1 目标

让协同工作台调研工位右侧的「调研追问助手」（`COLLAB_COPY.research.assistantTitle`，`collab/copy.ts:98`）聊天框输入区出现与 FDE 工作台「调研工作台」一致的智能体选择器，选择结果按 `(workspace, issueId, kind)` 持久化，并随每次追问以 `agentId` 传给 `POST /api/workbench/assistant`；默认 Mika，未主动选择时不传 `agentId` 由服务端回退。

### 1.2 范围内（In scope）

1. `collab/assistant.ts`：`askWorkbenchAssistant` 入参新增可选 `agentId?: string | null`，非空时写入 POST body；`parseAssistantReply` 与 `available:false` 降级逻辑不变。
2. `collab/workbench-effects.ts`：`askAssistant` 端口入参新增可选 `agentId`，在 `ports.askAssistant(...)` 调用处透传；评论留痕、`forbidden`/`refused`/`unavailable` 结果与 `chat_settled` 收口逻辑不变。
3. `collab/requirement-workbench.tsx`：挂载 `useAssistantAgent({ wsId, requirementKey: issueId, kind: "research_question", compact: true })`，以 ref 持有当前 `agentId` 注入 `askAssistant` 端口，并将 `picker` 经 `CollabWorkbench` → `ResearchWorkspace` → `ChatPanel` 逐层透传。
4. `collab/workbench.tsx`、`collab/research.tsx`、`collab/side-panel.tsx`：新增可选 `assistantPicker?: ReactNode` 插槽，仅调研工位传入；`ChatPanel` 在输入框上方渲染该插槽。其余调用方（协同工作台普通聊天、分析工位、Mika 工作台）不传该 prop，行为完全不变。
5. 测试：补充 `collab/assistant.test.ts`、`collab/workbench-effects.test.ts`、`collab/components.test.tsx`（或新增用例），覆盖默认 Mika、请求携带 / 不携带 `agentId`、插槽渲染、不可用提示与切回 Mika。
6. 本工位交付物：仅新增本设计文档，并把 implementation 证据只追加到 `pipeline/state` 分支证据链。

### 1.3 范围外（Out of scope）

- FDE 工作台「调研工作台」调研助手（MULT-164 / MULT-170 已实现）：仅只读复用 `cockpit/assistant-picker*`，不改这些文件。
- 协同工作台 Mika 对话窗口（`collab/use-mika-chat.ts`，创建会话时固定绑定 Mika）的智能体切换；如后续需要另行开票。
- 服务端接口、校验规则与平台工作流；远程部署。
- i18n / locale、`pnpm-lock.yaml`、上游文件与 `CUSTOMIZATIONS.md` 登记变更（无新增上游接缝）。
- 不自行推进 issue 状态或改派；方案确认后等待 XHB 签认。

### 1.4 验收口径

对照 Issue 5 项验收标准：选择器出现在调研工位输入区且默认 Mika、列表仅含已启用且当前成员可见的智能体并展示运行时状态；切换后请求携带 `agentId` 且刷新 / 续聊保持、切需求互不影响；停用 / 删除 / 离线时显示原因并可一键切回 Mika，`available:false` 沿用评论留痕与降级且无悬挂 loading；未选择时不带 `agentId` 且服务端回退 Mika 的校验不回归；相关前端测试实际执行并记录命令与结果，typecheck / lint 通过。

## 二、技术方案

### 2.1 总体原则：只读复用现成选择器，最小透传

智能体选择器的列表、持久化、不可用判定与「切回 Mika」已在 `cockpit/assistant-picker.tsx`（`useAssistantAgent` / `AssistantPickerView`）与 `assistant-picker-model.ts`（`assistantStorageKey` / `resolveAssistantChoice` / `findMikaAgent`）实现并覆盖测试。本票只做两件事：**把选择结果接到追问请求上**，**把 `picker` 渲染到调研工位输入区**。不复制选择器逻辑，不改服务端。

### 2.2 请求链路：`agentId` 端到端透传

| 层 | 文件 | 改动 |
| --- | --- | --- |
| API 客户端 | `collab/assistant.ts:48` | `askWorkbenchAssistant` 入参加 `agentId?: string \| null`；`body` 中条件写入 `agentId`（`input.agentId ? input.agentId : undefined`），空值不序列化该键 |
| 端口契约 | `collab/workbench-effects.ts:41` | `askAssistant` 入参加 `agentId?: string \| null`；`:183` 调用处把 `effect` 携带的值原样传入 |
| 端口注入 | `collab/requirement-workbench.tsx:980` | `askAssistant: (input) => askWorkbenchAssistant({ ...input, agentId: assistantAgentIdRef.current ?? undefined })` |

**避免 effect runner 反复重建**：`runWorkbenchEffect` 的 `useCallback` 依赖较多，直接把 `assistant.agentId` 放进依赖会让每次切换都重建 runner。沿用现有 `snapshotRef`（`:970`）的写法，新增 `assistantAgentIdRef`，在渲染期同步 `assistantAgentIdRef.current = assistant.agentId`，端口包装函数从 ref 读取，依赖保持稳定。

**不携带的默认路径**：未选择时 `useAssistantAgent` 返回 `agentId: null`（`assistant-picker.tsx:419`），包装函数传 `undefined`，POST body 不含 `agentId`，服务端 `resolveAssistants` 按「显式 → 工作区默认 → Mika」顺序回退，安全校验路径不变。

### 2.3 选择器挂载与会话内持久化

在 `RequirementWorkbench`（`wsId` 来自 `useWorkspaceId()`，`:123`；`issueId` 来自 props，`:113`）挂载：

```
useAssistantAgent({
  wsId,
  requirementKey: issueId,
  kind: "research_question",
  compact: true,
})
```

- 存储键由 `assistantStorageKey(wsId, issueId, "research_question")` 生成，即 `multica:workbench:assistant:agent:v1:<wsId>:<issueId>:research_question`，天然满足「工作区 + 需求 + 助手」三维隔离；不同需求 / 助手互不影响，同需求刷新经 `readStoredAssistantSelection` 恢复，新会话无存储则默认 Mika。
- 之所以挂在 `RequirementWorkbench` 而非 `ResearchWorkspace`：前者同时持有 `wsId`、`issueId` 与 effect runner，可使 `agentId` 与 `picker` 同源，避免跨层反向传值；对 issue 描述的落点做了这一处收敛，行为不变。
- 列表数据来自 `GET /api/workbench/assistant/config`（`ASSISTANT_AGENTS_ENDPOINT`），已由复用组件过滤为「当前工作区已启用且当前成员可见」并展示 `runtimeStatus`；不可用项 `disabled` 并标注原因，加载失败显示「重试」。
- 非调研工位也会发起一次轻量配置 GET（选择器只在调研工位渲染）；如需极致惰性可按 `researchMode` 再挂载，作为后续优化，不列入本票。

### 2.4 插槽渲染：`ChatPanel` 增加可选 `assistantPicker`

- `collab/side-panel.tsx:251` `ChatPanel`  props 增加 `assistantPicker?: ReactNode`；在右侧输入列（`textarea` 所在 `div`，`:376`）的 `<Textarea>` 之前渲染 `{assistantPicker}`，与 cockpit `analysis-session.tsx:661` 的输入区插槽位置一致。
- `collab/research.tsx:315` `ResearchWorkspace` props 增加 `assistantPicker?: ReactNode`，在 `:403` 的 `<ChatPanel>` 上透传。
- `collab/workbench.tsx:185` `CollabWorkbenchProps` 增加 `assistantPicker?: ReactNode`，在 `:335` 的 `<ResearchWorkspace>` 上透传；`RequirementWorkbench` 的 `<CollabWorkbench>` 调用处传入 `assistant.picker`。
- 兼容：`mika-workbench.tsx:1774` 与 `workbench.tsx:421` 的普通聊天均未传该 prop，插槽为 `undefined`，渲染结果不变；`components.test.tsx` 现有 `ChatPanel` 用例不传 prop，无需改断言。
- 样式：选择器用 `compact` 形态（头像 + 名称 + 箭头），跟随现有 Tailwind 类；`packages/custom-requirements` 已在样式扫描名单内，无需改 `globals.css`。

### 2.5 不可用与降级语义

- 所选智能体被停用 / 删除 / 运行时离线：`resolveAssistantChoice` 标记 `available:false` 并给出原因，`AssistantPickerView` 显示不可用工提示与「切回 Mika」按钮（`onUseMika` 在 Mika 可用时切回，否则清空选择回到默认）。
- 本票**不阻断发送**：仍带回该 `agentId`，由服务端校验并返回结构化 `available:false`；`workbench-effects.ts:202` 的既有分支把结果落到 `chat_settled` 的 `unavailable` outcome，用户提问已先写入评论（`:176`），回复不落空、loading 必然收口，符合「沿用现有降级与评论留痕逻辑，不出现悬挂 loading」。
- 请求异常（403 / 拒绝 / 网络错误）沿用 `:194` 的 `isPermissionDenied` / `isRequestRefused` 分支，安全约束不回归。

## 三、影响面

- **代码仓库**：改动收敛在 `packages/custom-requirements/collab/`，涉及 `assistant.ts`、`workbench-effects.ts`、`requirement-workbench.tsx`、`workbench.tsx`、`research.tsx`、`side-panel.tsx` 及对应测试；对 `cockpit/assistant-picker*` 为只读导入，无修改。
- **依赖 / 配置 / 环境**：不新增依赖，不改 `pnpm-lock.yaml`、i18n / locale、`.env`；文案全部为内置中文常量（复用 `ASSISTANT_PICKER_COPY` 与 `COLLAB_COPY`）。
- **服务端**：零改动；`/api/workbench/assistant` 与 `/api/workbench/assistant/config` 契约不变。
- **证据链**：`pipeline/state` 分支仅新增本工位 implementation 证据 `1.json`，只追加、不 force，不影响历史 run。
- **测试**：`assistant.test.ts`（请求体有无 `agentId`）、`workbench-effects.test.ts`（端口透传）、`components.test.tsx`（插槽渲染与默认行为）；`assistant-picker.test.tsx` 已覆盖默认 Mika / 列表 / 持久化 / 不可用 / 重试，本票不重复实现。
- **验证边界**：本工位为纯文档交付，未运行代码测试；lint / typecheck / test 与业务场景验收由 station_7 / stage_4 在真实代码改动后执行并记录。

## 四、实施步骤

1. 基于 `origin/main` 使用隔离 worktree 创建分支 `xuhaibo/fea_229`。
2. 新增本文档 `docs/MULT-229-collab-research-assistant-agent-picker-design.md`，`git diff --cached --check` 校验无空白错误。
3. 以 `MULT-229 docs(collab): ...` 前缀提交并推送 origin，记录短 sha；保留 `git show HEAD:<file> | tail -8` 作为命令证据（`stdout_hash = sha256(tail)`）。
4. 在 `pipeline/state` 分支追加 `evidence/run-mult-229/01a29ac2-0e58-79d9-b7b5-fbf34b653ac5/1.json`（首条 `prev_hash` 全零，`hash` 为去 `hash` 后 canonical JSON 的 sha256），复核链后推送，绝不 force。
5. 归档技术方案到知识库并在 Issue 评论回执；评论给出方案结论、证据路径与 hash；保持 issue 状态 `flow_design`，等待 XHB 签认后再进入下一阶段。

## 五、已知风险与数据缺口

- **effect runner 闭包**：`agentId` 必须经 ref 读取，否则切换智能体会重建 runner 并可能重放副作用；实施时以 `snapshotRef` 模式为模板。
- **跨包导入**：`collab` 导入 `../cockpit/assistant-picker` 为同包内相对路径（均属 `packages/custom-requirements`），需在 typecheck 中确认无循环依赖；cockpit 选择器的既有测试已保证其行为。
- **不可用仍发送**：选择离线智能体时请求仍会发出并由服务端降级，聊天框会短暂出现 loading 后收口为 `unavailable`；这是复用现有降级路径的代价，符合验收口径，不另做前置拦截。
- **非调研工位配置 GET**：`useAssistantAgent` 挂载即请求配置，若后续关注请求数可按 `researchMode` 惰性挂载。
- **本工位无运行时验证**：纯文档交付，lint / typecheck / test 与业务场景验收由后续 station_7 / stage_4 完成，本设计不声称已执行。

## 六、追溯

- Issue：`[MULT-229](mention://issue/01a29ac2-0e58-79d9-b7b5-fbf34b653ac5)`
- 同类已实现：MULT-164 / MULT-170（FDE 工作台调研助手智能体选择）
- 选择器实现：`packages/custom-requirements/cockpit/assistant-picker.tsx`、`packages/custom-requirements/cockpit/assistant-picker-model.ts`
- 服务端契约：`server/internal/custom/workbench/async.go`（`resolveAssistants`）
- 流水线契约：`pipeline/workflow.yaml`（`flow_design` 工位 implementation 证据要求）；证据链引擎 `packages/custom-omac/server/pipeline/{evidence-chain.ts,schemas.ts}`
