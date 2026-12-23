# [MULT-238] 流水线控制台签认面板：方案文档读取与签认人/负责人展示修复 — 方案设计

- Issue：MULT-238（`01a29df2-ea7a-71f0-9577-468594918ec8`）
- 工位：`flow_design`（方案设计）；作者：FlowDesigner；日期：2026-12-22
- 代码基线：`origin/main` `c5d57f2e84e53514e124af0915c7a0052b750c78`；任务分支：`xuhaibo/fea_238`
- 控制台文件：`packages/custom-requirements/pipeline-console/*`、`packages/custom-requirements/server/pipeline-console/*`、`apps/web/app/pipeline-console/{artifact,snapshot}/route.ts`
- 来源：XHB 2026-12-22 对 MULT-236 的「文档工作台 → 研发工作台」完整走查结论（P0 项）

## 一、范围边界

### 1.1 目标

修复流水线控制台「待我确认」签认面板的三类可用性问题：

1. **方案文档读取稳定**：对 MULT-236 的「方案设计确认」签认面板，方案文档正文可正常展示，不再只抛出 `not_found`；证据中的提交 hash 在产物仓库不可读时，自动回退到需求关联分支的最新版本，并明确展示文件路径与版本时间；读取失败时给出可操作的刷新说明。
2. **签认人默认带出当前登录成员**：打开签认面板时「签认人」预填当前登录成员显示名（仍可改选其他成员），无需手工输入即可满足按钮启用条件。
3. **负责人与当前节点执行人直接可见**：面板内直接展示需求负责人与当前节点执行人（成员 / Agent 的显示名与角色），不再只显示被截断的 UUID 或空白。
4. **按钮禁用原因就近可见**：`同意并继续` / `退回修改` 的禁用原因显示在各自按钮旁，不需要用户猜测或悬停。

### 1.2 范围内（In scope）

1. **产物读取接口与服务端逻辑**：`GET /pipeline-console/artifact` 的读取链路、证据提交定位、分支回退策略、响应契约与错误语义；仅扩展读取行为，不新增独立接口。
2. **签认面板前端**：`ArtifactCard` 的版本信息与刷新重试；`SignoffDetail` 的签认人默认值、负责人/执行人展示、按钮禁用原因与可访问性关联；相关文案集中在 `pipeline-console/copy.ts`。
3. **负责人 / 执行人解析**：快照归一化与 Issue 事实补充，将状态分支中的 `assignee_id`、工作流节点 `handler_id` 解析为可读显示名与角色；不改变状态存储结构。
4. **测试补充**：服务端 `artifact.test.ts`、`normalize.test.ts` / `requirements.test.ts`，前端 `artifact-model.test.ts`、`stage2-views.test.tsx` 或新增 `inbox-view.test.tsx`，覆盖回退、降级提示、默认签认人、负责人可见与按钮禁用原因。
5. **本工位交付物**：仅新增本设计文档，并把 implementation 证据只追加写入 `pipeline/state` 分支证据链；不改动业务代码。

### 1.3 范围外（Out of scope）

- **不改门禁签认判定规则**：`packages/custom-omac/server/pipeline/workflow.ts:47` 的 `parseManualSignoff` 约定保持不变（仍要求人工门禁签认评论由指定 member 发布、模板含「## 人工门禁签认」与「- 结论：确认/退回」、排除 `pipeline:` 系统评论）；不改 `workflow.yaml` 的 handler / 门禁配置。
- **不改决策写回契约**：`decision.ts` 的 `executeDecision`、`decision-model.ts` 的 `validateDecisionRequest` / `composeDecision`、`decisions/<id>.json` 记录格式保持不变；`actor` 仍是签认人显示名字符串。
- **不改 FlowPilot 控制循环、状态机、证据链格式与 `pipeline/state` 中既有 run 的证据**；不修改 MULT-236 等历史运行。
- **不重构文档工作台、研发工作台、调研工作台**（MULT-236 / MULT-237 范围）。
- **不新增数据表、外部服务、认证体系**；不引入网络代理或抓取接口。
- 不在本工位自行实现代码或推进 issue 状态；到达 `flow_design_review` 后等待 XHB 人工签认。

### 1.4 验收口径

对应 Issue 三条验收标准：

| 验收标准 | 设计落点 | 验证方式 |
| --- | --- | --- |
| MULT-236 方案设计确认签认面板方案文档可展示，不再出现 `not_found`；证据读取失败的降级与提示有单测 / 用例覆盖 | §3.1 读取与回退链路；§3.2 响应契约与前端刷新 | 服务端回退单测、前端 ArtifactCard 降级 / 重试用例；对 MULT-236 场景回归读取 |
| 签认人默认带出当前登录成员，负责人 / 当前节点执行人可见 | §3.3 身份默认值与负责人解析 | 前端组件用例断言默认值、可编辑；快照 / Issue 事实用例断言可读姓名 |
| 按钮禁用原因直接可见，不需要用户猜测 | §3.4 禁用原因模型与就近展示 | 组件用例断言无签认人 / 条件未通过时的可见原因文本 |

## 二、根因分析（基于当前代码与运行证据）

### 2.1 方案文档 `not_found`

- `pipeline/state` 中 MULT-236 的 `evidence/run-mult-236/01a29dc3-42c1-7615-a8d9-8718463b972e/1.json` 声明：
  - `commit = 4d58d459e9bac404f23b293feed4abe649b4f5e6`
  - `changed_files = ["docs/MULT-236-docs-workbench-usability-design.md"]`
  - `commands[]` 含 `node scripts/check-branch-name.mjs xuhaibo/fea_236`，表明该提交来自 `xuhaibo/fea_236` 任务分支。
- 在当前仓库校验：`git show --stat 4d58d459` 可读到 `docs/MULT-236-docs-workbench-usability-design.md`，但 `git merge-base --is-ancestor 4d58d459 origin/main` 退出码为 1（未合并进 `origin/main`）。部署侧的产物仓库（`PIPELINE_CONSOLE_PRODUCT_REPO_PATH`，未配置时回退到状态仓库）只持有 `main` 或未同步该特性分支提交时，`git show 4d58d459:<path>` 找不到对象，返回 `not_found`。
- 服务端 `packages/custom-requirements/server/pipeline-console/artifact.ts:91-139` 的 `readArtifactAtCommit` 只执行一次 `git show <commit>:<path>`；失败时统一归一为 `{ available: false, code: "not_found", message: "无法读取 <短 sha> 中的 <path>：<git 首行>" }`，没有版本回退、没有版本时间、也没有可操作提示。
- `loadArtifactEnvelope`（`artifact.ts:152-183`）仅按 `findImplementationEvidenceCommit` 返回的 commit 读取；`InboxArtifactRef.commit` 也只记录最新实现证据的提交。
- 前端 `ArtifactCard`（`inbox-view.tsx:503-641`）在 `open` 时单次请求 `buildArtifactUrl(...)`；失败只展示 `message` 与 `code`（`606-616`），没有刷新重试入口，也不显示读取到的 ref 与版本时间。
- `artifact-model.ts` 的 `ArtifactAvailable` 只有 `path / commit / kind / content / truncated / size`，无法向界面传递 `ref`、`version_at`、`fallback` 等版本信息。
- 附带隐患：`resolveProductRepoPath`（`artifact.ts:18-29`）未配置产物仓库时回退到状态仓库；状态仓库只保存 `pipeline/state` 证据，不包含产品代码提交，因此文档读取必然失败。需要在该决策上给出显式错误说明，并在部署侧对 `PIPELINE_CONSOLE_PRODUCT_REPO_PATH` 给出运维提示（见 §五）。

### 2.2 签认人与负责人

- `SignoffDetail`（`inbox-view.tsx:1336-1569`）的 `defaultActor` 取 `run?.initiator`（`1352`），而 `initiator` 来自 `facts?.initiator || "—"`（`normalize.ts:1926`）；当前登录用户没有参与，导致默认值常为空。`ActorInput`（`153-175`）没有默认值，placeholder 仅为「成员姓名」。
- `TaskContext`（`inbox-view.tsx:449-455`）展示的 `assignee` 来自 `node?.assignee || run?.root_issue.assignee`；但 `issueRef` 与节点 `assignee`（`normalize.ts:357,694`）只在 `KNOWN_AGENTS` 中查名字，否则直接回退为原始 UUID。成员（如 XHB）或未列入已知表的新 Agent 会显示 UUID / 截断前缀，无法一眼看出是谁。
- `fetchInboxIssueFacts`（`requirements.ts:378-433`）只读取 Issue 的 `status / description / comments / task-runs`，没有读取实时 `assignee_id / assignee_type`。
- 当前节点执行人（`pipeline/workflow.yaml` 中 `handler_type` / `handler_id`）没有在签认面板展示；快照流程站点已解析了 `handler_type`、`handler_id`（`normalize.ts` station 解析），但面板未使用。

### 2.3 按钮禁用原因

- `SignoffDetail`（`inbox-view.tsx:1368-1375`）的 `hint` 只在「缺少签认人」或「存在未通过条件」时生成，并渲染在操作区左侧（`1544-1545`）；`submitting` 等禁用原因没有提示，且提示不绑定到具体按钮，用户无法判断 `同意并继续` 还是 `退回修改` 被禁用及原因。

## 三、技术方案

### 3.1 方案文档读取与分支回退

#### 3.1.1 总体原则

- 保持现有安全边界：只允许预览该节点 `implementation` 证据 `changed_files[]` 中声明、扩展名在白名单内的文件；路径规范化拒绝绝对路径、`..`、空段和 NUL（沿用 `normalizeArtifactPath` / `artifactKindForPath`）。
- 不新增网络抓取；回退只在产物仓库已有的本地 ref（`refs/heads/*`、`refs/remotes/origin/*`）中解析。部署前需确保产物仓库包含任务分支（§五运维提示）。
- 不改 `GET /pipeline-console/artifact` 的必填查询参数（`mode`、`run`、`node`、`path`）；版本回退由服务端自动完成，客户端无需感知 ref 解析细节。

#### 3.1.2 读取流程

在 `artifact.ts` 中新增纯函数与读取辅助，`loadArtifactEnvelope` 编排：

1. 读取并校验快照：沿用 `loadConsoleEnvelope` + `snapshot.runs.some(run.id === runId)`；用 `findImplementationEvidenceCommit` 拿到证据声明提交 `requestedCommit`（保留 `evidence_missing` / `path_not_allowed` / `invalid_path` / `invalid_commit` 错误语义）。
2. **主路径**：按证据声明提交读取：`git show <requestedCommit>:<path>`。
   - 成功：返回 `ref = requestedCommit`、`commit = requestedCommit`、`fallback = false`；
   - `version_at` = `git log -1 --format=%cI <requestedCommit> -- <path>` 的 trim 结果；若为空则回退 `git show -s --format=%cI <requestedCommit>`。
3. **回退路径**（仅当主路径为 `not_found`，且错误原因是提交对象不可读或该提交下无此路径）：调用新增 `resolveArtifactFallback({ repoPath, issueIdentifier, evidence, path })`：
   - 收集候选 ref（去重、限制最多 20 个，按优先级排序）：
     1. **证据命令中的显式分支**：扫描该节点最近实现证据的 `commands[].cmd`，提取形如 `check-branch-name.mjs <branch>` 后的分支名，以及独立 token 中匹配分支命名规则（`^[A-Za-z0-9._-]+/[A-Za-z0-9._/-]+$`）且与仓库实际 ref 精确匹配的分支；不直接采用未经校验的字符串。
     2. **需求编号匹配分支**：从节点 / Issue 标识（如 `MULT-236`）取数字段 `236`，在仓库 refs 的短分支名中匹配编号边界（`(?:^|[-_/])236(?:$|[-_/])`），优先 `xuhaibo/fea_236`、`xuhaibo/fix_236` 等常见命名；排除 `pipeline/state`、`main`、`master`。
     3. **其余产品分支**：`git for-each-ref --sort=-committerdate --format=%(refname) %(committerdate:iso-strict) refs/heads refs/remotes/origin` 按提交时间倒序，取前 20 个（排除状态分支与 `HEAD`）。
     4. **主干兜底**：`refs/remotes/origin/main`、`refs/heads/main` 放在最后，仅当该路径在 main 中存在时采用。
   - 逐候选解析：`git rev-parse --verify --quiet <ref>^{commit}` → `git show <tip>:<path>`；首个成功者返回：
     - `commit = tip`、`ref = <规范化 ref>`、`fallback = true`；
     - `version_at` = `git log -1 --format=%cI <tip> -- <path>`（空则取该提交 `%cI`）；
     - `content / kind / truncated / size` 与主路径一致（`ARTIFACT_MAX_CHARS = 60000`）。
   - 所有候选均失败：返回 `available: false`，`code: "not_found"`（兼容既有错误码），并补充 `reason`（`commit_missing` / `path_missing` / `no_candidate`）、`hint: "分支可能已更新，点击刷新重新读取"`、`retryable: true`，`message` 明确写出原提交短 sha、文件路径与已尝试的关联分支范围；不暴露绝对路径或内部堆栈。
   - 所有 `execFile` 调用保持参数数组（不拼 shell）、`windowsHide: true`、`maxBuffer` 复用，新增 `timeout: 5000` 防止个别坏仓库拖挂；回退只读不写索引、不执行 `git fetch`。
4. `loadArtifactEnvelope` 可顺带解析节点标识用于候选匹配：从已加载 `snapshot.nodes` 找到 `id === nodeId` 的节点取 `identifier`（无则用 `nodeId` 关联的 `state` 信息），不新增前端参数。
5. `artifact-model.ts` 中 `buildArtifactUrl` 不变；`parseArtifactEnvelope` 对新增字段做同版本兼容解析：老服务端响应缺省 `ref` 取 `commit`、`version_at` 取 `""`、`fallback` 取 `false`；不可用响应保留 `code/message`，新增 `reason/hint/retryable` 可选解析。

#### 3.1.3 响应契约（`ArtifactEnvelope`）

```ts
export interface ArtifactAvailable {
  available: true;
  path: string;
  /** 实际读取到的提交完整 sha（可能是回退后的分支提交） */
  commit: string;
  /** 实际读取的 ref：证据提交 sha 或分支 ref（如 refs/remotes/origin/xuhaibo/fea_236） */
  ref: string;
  kind: "markdown" | "text";
  content: string;
  truncated: boolean;
  size: number;
  /** 该文件在读取版本下的最后修改时间（ISO 8601），无法获取时为空字符串 */
  version_at: string;
  /** 是否由失效提交回退到分支最新版本 */
  fallback: boolean;
  /** 证据声明的原始提交（仅回退时为原 commit，便于界面注明来源） */
  requested_commit?: string;
}

export interface ArtifactUnavailable {
  available: false;
  code: string; // 保留现有枚举：invalid_request/invalid_path/invalid_commit/evidence_missing/path_not_allowed/unsupported/demo_unsupported/run_not_found/not_found/...
  message: string;
  reason?: "commit_missing" | "path_missing" | "no_candidate" | "git_error";
  hint?: string;
  retryable?: boolean;
}
```

#### 3.1.4 前端 ArtifactCard

- 头部元信息展示：`{artifact.path}` + `提交版本 <resolved short sha>` + `<version_at 本地化时间>`；回退时追加徽标 `关联分支最新版本 <branch>`（从 `ref` 去掉 `refs/remotes/origin/` / `refs/heads/` 前缀），`title` 保留完整 commit/ref。
- 错误态：当 `!envelope.available` 时展示 `message`；若有 `hint` 单独展示可操作说明；`code` 保留为弱化副标；当 `retryable` 为 true（或 `not_found`）时显示 `刷新重新读取` 按钮，点击将状态重置为 `loading` 并重新请求（可复用 `load`，避免重复请求并发：加载中禁用按钮）。若捕获请求异常，同样展示可重试文案。
- 保留现有「方案文档 / Markdown 文档 / 文本文件」标签与默认展开首份 Markdown 文档的行为。

### 3.2 签认人默认值与负责人/执行人展示

#### 3.2.1 签认人默认当前登录成员

- 在 `SignoffDetail` 引入 `@multica/core/auth` 的 `useAuthStore`（现有登录态 store，字段 `user: { id, name, email } | null`）：
  - 默认签认人 `defaultActor = currentUser?.name?.trim() || currentUser?.email?.trim() || ""`；
  - 仅在无登录用户（如演示模式 / 鉴权跳过模式）时回退到 `run?.initiator`（排除 `"—"`）。
- 采用「未被用户编辑前跟随登录态」的策略：
  - `useState` 初始化默认值；用 `actorTouchedRef`（或 `actorEdited` 状态）标记用户是否手工改过；
  - `useEffect` 在 `!actorEdited` 且登录用户变为可用时填充最新默认值；用户输入后不再覆盖，刷新快照也不覆盖手工改选值。
- 输入框仍可编辑（保留现有字符串 `actor` 提交契约，不改后端决策校验）；可选补充 `<datalist>` 提供成员姓名候选（见 §3.2.3 `snapshot.directory`），当前登录成员在候选中置顶/默认选中。
- 提交逻辑不变：`actor.trim()` 写入 `DecisionRequest.actor`；后端 `parseManualSignoff` 仅校验评论作者与模板，不受影响。

#### 3.2.2 负责人 / 当前节点执行人直接展示

统一在服务端解析并随 `InboxSignoff` / 快照下发「已解析的人员」：

- 目录来源：快照路由已调用 `fetchAssigneeDirectory`（`workspace.ts:542-572`）获取 `/api/workspaces/<id>/members` 与 `/api/agents` 的 id→name 映射；在此基础上返回结构化目录并继续传 `assigneeNames` 给 `loadConsoleEnvelope`。
- 修正状态分支负责人标签：
  - `normalize.ts` 中 `ConsoleNode.assignee` 与 `IssueRef.assignee` 不再只查 `KNOWN_AGENTS`，改为优先 `assigneeNames[assignee_id]` → `KNOWN_AGENTS[id]` → 按 `assignee_type` 输出 `成员 xxxx…` / `Agent xxxx…`；同步补充 `assignee_id` 与 `assignee_type` 字段，供界面悬浮显示完整编号，不把 UUID 作为主文案。
- 需求负责人（`owner`）：
  - 扩展 `fetchInboxIssueFacts` 解析 `/api/issues/<id>` 的 `assignee_id` / `assignee_type`（与 `workspace.ts` 现有字段口径一致），经 `nameDirectory` 解析显示名，写入 `InboxIssueFact.owner`；`attachInboxRequirements` 在拼装签认项时附到 `InboxSignoff.owner`。
  - 若实时 Issue 事实不可用，回退到状态分支 `state.issues[issue_id]` 的负责人；仍无则展示「未分配」。
- 当前节点执行人（`executor`）：
  - 由归一化阶段按签认项 `status_key` 在 `workflow.stations` 查找站点，读取 `handler_type`（`member` / `agent` / `squad`）与 `handler_id`，通过目录映射为显示名与角色；例如方案设计确认门禁为 `XHB（成员）`，开发工位为对应 Agent 名。
  - 若 `handler_id` 无法解析，回退节点的 `assignee` 显示名；缺失时展示「未知」并保留 ID 悬浮提示。
- 契约扩展（均可选字段，演示模式 / 旧服务端缺省不渲染占位错误）：

```ts
export interface ConsolePerson {
  id: string | null;
  type: "member" | "agent" | "squad" | "unassigned";
  label: string; // 解析后的显示名，如 "XHB" / "FlowDesigner"
}

// InboxSignoff 新增
owner?: ConsolePerson;     // 需求负责人（Issue 当前指派人）
executor?: ConsolePerson;  // 当前节点执行人（工位 handler，或回退节点负责人）

// ConsoleSnapshot 新增可选字段，供签认人改选候选与解析兜底
directory?: {
  members: Array<{ id: string; name: string }>;
  agents: Array<{ id: string; name: string }>;
};
```

- 前端展示位置：
  - 在 `TaskContext` 或签认表单顶部新增「负责人 / 当前节点执行人」信息行，分别展示 `owner` 与 `executor` 的 `label` 与角色徽标（成员 / Agent）；与现有 `负责执行` 项去重，优先显示新字段。
  - 签认面板签认人输入框旁提示「默认当前登录成员，可修改」，并显示当前登录成员名与角色（如 `XHB（成员）`）。

#### 3.2.3 快照路由与目录

- `apps/web/app/pipeline-console/snapshot/route.ts` 继续调用 `fetchAssigneeDirectory`，扩展为同时返回 `{ names, members, agents }`（或新增轻量 `fetchConsoleDirectory`），在 `loadConsoleEnvelope` 结果中附加不可用时的空目录 / 可选目录；demo 模式不请求接口、不填充真实成员。
- 该字段只读、随快照下发给已鉴权控制台会话，不新增写接口；若 API 不可用，目录为空，前端退回现有显示逻辑并标注「目录不可用」。

### 3.3 按钮禁用原因就近可见

在 `SignoffDetail` 中把禁用条件收敛为显式函数，UI 与 `disabled` 共用同一来源，避免文案与行为不一致：

```ts
export function signoffActionBlockedReason(
  choice: "approve" | "reject",
  state: { hasActor: boolean; failedCount: number; submitting: boolean },
): string | null {
  if (state.submitting) return "正在提交，请稍候";
  if (!state.hasActor) return "请先确认签认人";
  if (choice === "approve" && state.failedCount > 0) {
    return `存在 ${state.failedCount} 项未通过检查，只能退回修改`;
  }
  return null;
}
```

- 渲染：在 `退回修改` 与 `同意并继续` 各自按钮旁（同一行右侧、按钮前）展示对应原因文本；仅当禁用原因非空时显示，颜色使用警示色并保证对比度；窄屏允许换行不遮挡按钮。原左侧单一 `hint` 合并或移除，避免重复。
- 可访问性：原因元素带稳定 `id`（如 `signoff-reject-blocked` / `signoff-approve-blocked`），按钮设置 `aria-describedby` 指向当前原因；按钮仍使用原生 `disabled`；错误与提交中状态通过 `aria-live="polite"` 区域提示。
- 语义不变：`同意并继续` 仍在 `failedCount === 0` 且 `hasActor` 时可用；`退回修改` 仅需 `hasActor`；`submitting` 时两者禁用；不改变任何条件计算（`gateConditionState` 不变）。

### 3.4 影响面

| 文件 | 变更内容 | 风险 / 兼容性 |
| --- | --- | --- |
| `packages/custom-requirements/server/pipeline-console/artifact.ts` | 新增回退候选解析、`version_at` 计算、超时与结果元数据；`readArtifactAtCommit` 保持主路径行为并返回扩展字段 | 只读、不写仓库；仍受 `changed_files` 白名单约束；错误码 `not_found` 兼容旧断言 |
| `packages/custom-requirements/pipeline-console/artifact-model.ts` | `ArtifactEnvelope` 新增可选字段与容错解析 | 旧服务端响应仍可解析（默认值兜底） |
| `packages/custom-requirements/server/pipeline-console/requirements.ts` | `InboxIssueFact` 增加实时负责人解析；`attachInboxRequirements` 附带 `owner` | 接口失败时不阻塞快照（沿用 `fetchOptionalJson` 宽容策略） |
| `packages/custom-requirements/server/pipeline-console/normalize.ts` | 使用目录解析节点 / Issue 负责人；计算签认项 `executor`；保留原始 id/type 供展示 | 不改状态数据结构与门禁判定；仅派生展示字段 |
| `packages/custom-requirements/server/pipeline-console/workspace.ts`、`apps/web/app/pipeline-console/snapshot/route.ts` | 结构化成员 / Agent 目录，随快照下发 | 仅已鉴权会话；API 失败返回空目录 |
| `packages/custom-requirements/pipeline-console/model.ts` | 扩展 `InboxSignoff`、`ConsoleSnapshot` 可选字段及解析 | 全部可选字段，缺省保持旧渲染 |
| `packages/custom-requirements/pipeline-console/copy.ts` | 新增版本时间、回退徽标、刷新重试、默认签认人、禁用原因等中文文案常量 | 遵循定制包不做 i18n 的约定 |
| `packages/custom-requirements/pipeline-console/inbox-view.tsx` | `ArtifactCard` 版本 / 回退 / 重试；`SignoffDetail` 默认登录成员、禁用原因与 `aria-describedby`；`TaskContext` 展示负责人 / 执行人；`ActorInput` 支持默认值与候选 | 纯前端交互；不改提交 payload 结构 |
| 测试文件 | `artifact.test.ts`、`artifact-model.test.ts`、`normalize.test.ts` / `requirements.test.ts`、`stage2-views.test.tsx`（或新增 `inbox-view.test.tsx`） | 仅补充受影响用例，不跨包全量回归 |

- **不触及**：`packages/custom-omac/server/pipeline/workflow.ts`（`parseManualSignoff` 及门禁规则）、`decision.ts`、`decision-model.ts`、`pipeline/workflow.yaml`、`pipeline/state` 既有记录、数据库 schema、依赖与 lockfile。
- **部署配置影响**：产物仓库路径 `PIPELINE_CONSOLE_PRODUCT_REPO_PATH` 必须指向包含产品提交的仓库且包含任务分支 refs；未配置时回退状态仓库仅为兜底，无法读取产品分支时应返回可操作错误（§3.1 的 `hint`）而不是静默空白。

## 四、测试与用例设计

### 4.1 服务端 `artifact.test.ts`

1. **主路径成功**：既有 `loadArtifactEnvelope` 用例补充断言 `ref === commit`、`fallback === false`、`version_at` 为 ISO 时间。
2. **提交失效回退关联分支**：构造产品仓库，存在 `main` 与特征分支（如 `xuhaibo/fea_236`）及 `docs/design.md`；证据声明 `commit` 为仓库中不存在的合法 40 位 sha（或仅存在于另一仓库的提交），`changed_files` 声明该路径，节点标识 `MULT-236`；断言返回 `available: true`、`fallback: true`、`ref` 指向特征分支 ref、`commit` 为分支 tip、正文为分支最新内容、`version_at` 非空。
3. **证据命令分支优先**：同时存在多个分支时，`commands` 中 `check-branch-name.mjs xuhaibo/fea_236` 指定分支优先于仅按时间排序的其他分支。
4. **回退仍拒绝未声明路径**：路径不在 `changed_files` 时返回 `path_not_allowed`（不回退）。
5. **回退失败可操作错误**：所有候选分支均无该文件时返回 `available: false, code: "not_found"`，带 `reason`、`hint` 与 `retryable: true`，`message` 包含原提交短 sha 与路径，不泄露服务器绝对路径。
6. **边界与安全**：非法路径 `../secret.md` 仍为 `invalid_path`；非白名单扩展名仍 `unsupported`；`execFile` 参数数组不受分支名 shell 注入影响（分支名须匹配实际 ref）。

### 4.2 服务端 `normalize.test.ts` / `requirements.test.ts`

1. 传入成员 / Agent 目录时，`ConsoleNode.assignee` 与 `IssueRef.assignee` 显示姓名而非原始 UUID；未解析 UUID 按角色输出 `成员 xxxx…` / `Agent xxxx…`。
2. `fetchInboxIssueFacts` 解析实时 Issue 的 `assignee_id / assignee_type` 并映射姓名；接口失败时不影响 status / requirements。
3. `attachInboxRequirements` / 归一化产出 `InboxSignoff.owner`（实时 Issue 负责人，回退状态分支）与 `executor`（按当前站点 handler 解析，如 `XHB` 成员）；缺 handler_id 时回退节点负责人，不抛错。

### 4.3 前端 `artifact-model.test.ts` 与 `stage2-views.test.tsx`

1. `parseArtifactEnvelope` 解析新增 `ref / version_at / fallback / requested_commit / hint / retryable`；缺失新增字段的旧响应仍可解析；`available:true` 缺 `path/commit/kind/content` 仍返回 `null`。
2. **ArtifactCard 展示**：可用响应展示路径、短 commit、版本时间；回退响应显示关联分支徽标。
3. **降级与重试**：首次返回 `not_found` + `hint` + `retryable` 时显示可操作说明与「刷新重新读取」按钮；点击后再次请求并成功渲染正文（mock `api.request` 两次不同响应）。
4. **签认人默认值**：在 mock `useAuthStore` 返回当前用户（如 `XHB`）时，`SignoffDetail` 的签认人输入框初始值为 `XHB`，无需手工输入即可满足 `canReject`；手工改为其他成员后刷新快照不覆盖用户输入。
5. **负责人 / 执行人可见**：签名项数据带 `owner: FlowDesigner（Agent）`、`executor: XHB（成员）` 时，面板直接展示两者显示名与角色，不出现截断 UUID 作为主文案。
6. **禁用原因可见**：签认人为空时，`退回修改` 与 `同意并继续` 旁均显示「请先确认签认人」；`failedCount > 0` 且签认人存在时，`同意并继续` 旁显示「存在 N 项未通过检查，只能退回修改」且 `退回修改` 可用；提交中两按钮旁显示「正在提交，请稍候」；检查 `aria-describedby` 指向对应原因元素。

## 五、实施步骤（station_7 开发工位）

1. 从最新 `origin/main`（基线 `c5d57f2e8`）建立隔离分支 `xuhaibo/fea_238`；确认 `node_modules` 可用，复用既有依赖，不新增包。
2. **服务端读取回退**：改造 `artifact.ts`：
   - 提取 `readArtifactAtRef` / `resolveArtifactFallback` / `collectCandidateRefs`（纯函数便于单测）；
   - 增加 `version_at`、`ref`、`fallback`、`requested_commit` 与失败 `reason/hint/retryable`；
   - 补全 `artifact.test.ts` 用例并先跑该文件单测。
3. **契约与前端产物卡**：扩展 `artifact-model.ts` 类型与容错解析；更新 `copy.ts` 文案；`ArtifactCard` 增加版本信息、回退徽标与刷新重试；补 `artifact-model.test.ts` 与组件用例。
4. **身份与负责人解析**：
   - `workspace.ts` / `snapshot/route.ts` 输出结构化目录；
   - `requirements.ts` 读取实时 Issue 负责人；`normalize.ts` 解析节点 / Issue 负责人、计算 `InboxSignoff.owner/executor`；
   - `model.ts` 增加可选字段解析；`inbox-view.tsx` 接入登录态默认签认人、候选列表、负责人 / 执行人展示。
5. **按钮禁用原因**：实现 `signoffActionBlockedReason` 或等价共享逻辑，按钮旁展示原因并绑定 `aria-describedby`；补组件用例。
6. **验证**：
   - 受影响单测：`pnpm --filter @multica/custom-requirements exec vitest run packages/custom-requirements/server/pipeline-console/artifact.test.ts packages/custom-requirements/server/pipeline-console/normalize.test.ts packages/custom-requirements/server/pipeline-console/requirements.test.ts packages/custom-requirements/pipeline-console/artifact-model.test.ts packages/custom-requirements/pipeline-console/stage2-views.test.tsx`（必要时补 `inbox-view.test.tsx`）；
   - `pnpm --filter @multica/custom-requirements typecheck`、`pnpm --filter @multica/custom-requirements lint`；若改动触及 `apps/web` 路由/类型，再加 `pnpm --filter @multica/web typecheck`；
   - 手工 / 集成核对 MULT-236：产物仓库包含 `xuhaibo/fea_236` 后，打开其方案设计确认签认面板可展示 `docs/MULT-236-docs-workbench-usability-design.md`，显示版本时间；移除该提交对象时展示回退分支版本；两者均不可读时展示 hint + 刷新按钮并重试生效。
   - 确认 `parseManualSignoff` 相关测试全部通过且无改动。
7. **提交与证据**：Conventional Commit `MULT-238 fix(pipeline-console): ...`，push 到 `xuhaibo/fea_238`（按需带 GitLab push options 建 MR，标题含 `[MULT-238]`）；在 `station_7` 写入 implementation + review 证据到 `pipeline/state`，评论附变更文件、测试命令与结果。
8. **运维核对**：确认部署环境 `PIPELINE_CONSOLE_PRODUCT_REPO_PATH` 指向产品仓库且 `git remote set-branches origin '*'`（或等价配置）已拉取 `xuhaibo/fea_*` 等任务分支；否则回退候选集合为空，只能返回可操作错误提示。该配置项不写入代码与仓库密钥。

## 六、已知风险与数据缺口

- **部署仓库无任务分支**：若产物仓库是浅克隆或只 fetch `main`，分支回退无法命中；方案在错误提示中明确说明并给出刷新入口，同时需要运维侧补齐 ref。设计不自动 `git fetch`，避免请求路径引入网络阻塞与写仓库副作用。
- **实时 Issue 接口字段差异**：`/api/issues/<id>` 的负责人字段按现有 `workspace.ts` 的 `assignee_id / assignee_type` 口径解析；若上游缺失，回退状态分支负责人并显示「未分配 / 未知」，不阻塞签认面板。
- **成员 / Agent 目录接口失败**：`fetchAssigneeDirectory` 失败时目录为空，签认人仍以登录态姓名默认，负责人 / 执行人退回 ID 或「目录不可用」提示，不影响提交。
- **登录态 store 初始化时机**：`useAuthStore.user` 可能异步加载；前端使用「未编辑前跟随」策略避免空白或覆盖手工修改，组件用例需覆盖加载后自动补默认值。
- **本工位未执行代码测试**：本工位为纯文档 + 证据交付，上述测试由 `station_7` 开发工位在代码改动后实际执行并记录结果；本设计不声称已完成代码验证。
- **既有证据不可改写**：MULT-236 历史证据中的 `commit` 保持原值，回退仅在读取时按版本解析，不修改证据链与哈希。

## 七、追溯

- Issue：`[MULT-238](mention://issue/01a29df2-ea7a-71f0-9577-468594918ec8)`
- 同工位先例：`docs/MULT-225-pipeline-console-research-view-design.md`；来源走查：MULT-236（`01a29dc3-42c1-7615-a8d9-8718463b972e`）
- 证据链：`pipeline/state` 分支 `evidence/run-mult-236/01a29dc3-42c1-7615-a8d9-8718463b972e/1.json`、`evidence/run-mult-238/01a29df2-ea7a-71f0-9577-468594918ec8/1.json`
- 签认判定（保持不变）：`packages/custom-omac/server/pipeline/workflow.ts:47` `parseManualSignoff`
- 产物读取与契约：`packages/custom-requirements/server/pipeline-console/artifact.ts`、`packages/custom-requirements/pipeline-console/artifact-model.ts`、`apps/web/app/pipeline-console/artifact/route.ts`
- 签认面板与快照：`packages/custom-requirements/pipeline-console/inbox-view.tsx`、`packages/custom-requirements/server/pipeline-console/{normalize.ts,requirements.ts,workspace.ts}`、`apps/web/app/pipeline-console/snapshot/route.ts`
