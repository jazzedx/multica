# MULT-223 方案设计（flow_design）

- Issue：[MULT-223] 线性研发流水线：方案设计环节增加人工门禁（并在开发前暂停等待签认）（`01a297df-e364-7390-8caf-eb9efb56f8d0`）
- 工位：FlowDesigner（方案设计）
- 分支：`xuhaibo/fea_223`（基于 `xuhaibo/fea_222`）

## 范围边界

### 目标

在 `flow_design`（方案设计）与 `station_7`（开发）之间新增人工门禁工位 `flow_design_review`（方案设计确认，handler = member XHB `30dc0192-201a-4ca2-8435-622c1fd8ae24`），使方案设计证据门禁通过后停在人工门禁等待 XHB 签认，不再自动派发 FlowDeveloper；并修复 MULT-221 暴露的「driver 自动门禁评论被当作人工签认」问题，使人工门禁只能由明确的人工签认评论放行。

### 范围内

1. 流水线代码 `packages/custom-omac/server/pipeline/`：`workflow.ts`、`driver.ts`、`engine.ts` 及对应 vitest 用例。
2. 平台工作流 `da89fee1-c56e-4bed-9268-c93983a65692`：插入 `flow_design_review` 步骤，更新 `flow_design` 的 next 与 instructions。
3. 控制台 `packages/custom-requirements/`：`pipeline-console/copy.ts` 的 `statusLabels`，`server/pipeline-console` 工位白名单/fixture。
4. 文档：`packages/custom-omac/server/pipeline/DRIVER.md` 人工门禁说明。
5. 部署：按 DRIVER.md rsync 变更文件到 dev-server，重启/触发 `flowpilot-driver.timer`，确认 `pipeline/workflow.yaml` 反映新工位。

### 范围外

- 不修改 `.env`、`.pipeline-state/.pipeline/config.yaml` 与任何运行配置凭据。
- 不覆盖、不删除既有 run（`run-m214-154`、`run-m1-196`、`run-mult-221`、`run-mult-222`）及其证据；证据链只追加、不回写、不强推。
- 不自动回滚 MULT-222 / MULT-220 / MULT-221 等既有 issue 状态。
- 不绕过平台权限：新建工作区状态需要管理员/所有者权限（`canEditIssueWorkflow` / `errStatusCreateForbidden`）；无权时不手改数据库，写入待执行命令由 XHB/管理员执行。
- 本工位只产出设计文档与 implementation 证据，不改运行代码、不自行改派或推进 issue 状态；issue 保持 `flow_design`，等待人工确认。

## 技术方案

### 1. workflow.ts（工位定义，单一事实来源）

- 在 `LINEAR_STATIONS` 中 `flow_design` 与 `station_7` 之间插入 `flow_design_review`：
  - `status_key: "flow_design_review"`；`station: "方案设计确认"`。
  - `handler: { type: "member", id: "30dc0192-201a-4ca2-8435-622c1fd8ae24" }`。
  - `next_status_key: "station_7"`；`back_status_key: "flow_design"`。
  - `manual_gate: true`；`skippable: false`（新门禁不可跳过）；`confirm_before_advance` 按既有人工门禁惯例取 `true` 或不设（人工门禁由 wakeup 控制，不走 `confirm_before_advance` 自动路径）。
  - `evidence_required: ["review", "gate"]`；`evidence_format` 含人工签认模板与 gate 报告说明。
  - `instructions`：含「确认后 next → station_7；退回 back → flow_design」、`REVIEW_COMMENT_TEMPLATE`（或新增 `DESIGN_REVIEW_COMMENT_TEMPLATE`）与 `multica issue wakeup` 说明。
- 修改 `flow_design`：`next_status_key` 由 `station_7` 改为 `flow_design_review`；instructions 的「完成后 next → station_7」改为「next → flow_design_review（方案设计确认）」。
- `workflowMapping()` 遍历 `LINEAR_STATIONS`，新状态会自动进入 `pipeline/workflow.yaml`（含 station、handler、next/back、manual_gate、evidence_required、evidence_format、instructions），无需额外映射；更新其 `review_comment_template` 与 `manual_gate_wait` 说明以覆盖两个人工门禁。
- 新增/复用签认模板常量：模板须含明确结论行 `- 结论：确认` 或 `- 结论：退回`、签认人、门禁条件勾选、证据引用；并在 instructions 中强调「流水线自动评论（如 `## 门禁通过 / Gate passed`、`## 流水线派发 / Pipeline dispatch`）不构成签认」。

### 2. driver.ts（去掉硬编码人工门禁集合）

- `MANUAL_GATE_WAIT_STATUSES = new Set(["flow_review"])`：改为由工位定义推导的判定函数，例如
  `const isManualGateWaitStatus = (status: string) => { const s = stationForStatus(status); return Boolean(s?.manual_gate && s.handler.type === "member" && s.handler.id); }`。
  这样新增 `flow_design_review` 无需再改 driver，杜绝漏配。
- `SKIPPED_ISSUE_STATUSES = new Set(["flow_review", "blocked", "done", "cancelled"])`：移除 `flow_review`（已由上面的 manual-gate 判定先行拦截），保留终态；`skipped` 字段由写死的 `"flow_review"` 改为返回实际 `issue.status`（第 289 行）。
- `ensureManualGateWakeup`：逻辑已基于 `stationForStatus(status)?.manual_gate && handler.type === "member"`，通用生效；确认它对 `flow_design_review` 同样创建 member 过滤 wakeup（event=comment.created，filter-actor-type=member，filter-actor-id=XHB），并复用 `state.wakeups` 幂等键 `${issueId}:${status}` 保证跨 tick 不重复创建。
- 多个 driver tick 保持：`processRun` 在 manual-gate 状态直接 return 且 `actions: 0`，不进入 `gateReadyNodes`/`advanceState`，因此不会重复派发 FlowDeveloper。

### 3. engine.ts（gate 通过后的推进与 wakeup）

- `handleGateVerdict` 已通用：gate pass 后 `nextStatusFor(current)` 取工位定义的 next；当目标工位 `manual_gate && handler.type === member` 时创建 member wakeup 并写 `state.wakeups`，然后仍发布「门禁通过 / Gate passed」评论。
- 验证/补充：当 `flow_design` gate pass 时 next 为 `flow_design_review`（人工门禁），引擎只改状态 + 建 wakeup，不派发 `station_7` 的 FlowDeveloper；平台侧因 issue 进入新状态不会触发 `station_7` 的 handler。
- 退回（back → flow_design）后防旧证据自动过门禁：需保证退回时清除该节点 `handled_gate_hash`/`last_gate_verdict`，使 `gateReadyNodes` 在 `flow_design` 重新基于「新证据哈希」计算 gate（`gate.evidence_hashes` 与 implementation/review 哈希不一致时才重跑）。在 `advanceState` 的 back 路径显式重置这些字段；仅当新证据（新 commit/新 hash）写入且 gate 再次 pass 时才会重新进入 `flow_design_review`。

### 4. 人工签认防误触发（MULT-221 修复）

根因：wakeup 过滤条件为 `filter-actor-type=member`，而 driver 以 member XHB 身份调用 CLI 发布「门禁通过」评论，08:00:07Z 触发 wakeup，FlowMerger 将其当作签认。修复要点：

- 签认判定必须同时满足：① 评论作者为 member XHB；② 评论正文匹配签认模板（含 `## 人工门禁签认` 且 `- 结论：确认`/`- 结论：退回` 明确结论）；③ 评论不是流水线系统评论。
- 系统评论识别：driver/engine 生成的评论统一带 idempotency key 前缀 `pipeline:`（gate 评论已用 `pipeline:${run}:${node}:gate:${hash}`），且正文以 `## 门禁通过 / Gate passed` / `## 流水线派发 / Pipeline dispatch` 等系统标题开头；核验时按「模板 + 非系统评论」双重条件排除。
- 由于 driver 以 member 身份发系统评论，仅靠 wakeup 的 actor 过滤无法区分；在引擎/驱动或执行 Agent 指令的「核验签认」步骤增加上述内容判定。若平台 wakeup 支持按评论 idempotency key / metadata 过滤，则同时下发排除条件，使 driver 系统评论根本不触发 wakeup。
- 适用范围：`flow_design_review`（新增）与 `flow_review`（既有）均适用；两条门禁的签认模板与退回路径同步更新。
- 回归测试：driver 生成的 gate pass 评论不得触发/通过任何人门禁签认；只有人工模板「确认」可推进，「退回」回退。

### 5. 平台工作流 `da89fee1-c56e-4bed-9268-c93983a65692`

- 用 `multica workflow get` 读取现状，`multica workflow update <id> --steps-file <file> --dry-run` 先验证 steps-file：在 `flow_design` 与 `station_7` 之间插入 `flow_design_review`（handler member XHB、next `station_7`、back `flow_design`、instructions 同步），并把 `flow_design.next` 改为 `flow_design_review`。
- 若当前凭据无权创建状态（`errStatusCreateForbidden`），不绕过权限、不手改数据库；把需执行的命令与 steps-file 写入结论，由 XHB/管理员执行。

### 6. 控制台 `packages/custom-requirements/`

- `pipeline-console/copy.ts` 的 `statusLabels` 增加 `flow_design_review: "方案设计确认"`。
- `server/pipeline-console` 的 `normalize.ts` / `fixture.ts` / `decision.ts` 等若含工位白名单，同步加入 `flow_design_review`，确保 `/multica-cus/cockpit/pipeline` 能展示新人工门禁工位与中文名。

### 7. 文档与部署

- `DRIVER.md`：人工门禁章节补充 `flow_design_review` 与 `flow_review` 均为人工门禁、签认模板与退回路径、wakeup 过滤与系统评论排除说明。
- 部署：按 DRIVER.md，rsync 仅变更文件到 dev-server `/data/ps_harness/ps-harness-platform/`，触发 `flowpilot-driver.timer`，确认 `pipeline/workflow.yaml` 反映新工位；不覆盖或改动 `.pipeline-state/.pipeline/config.yaml` 与 `.env`，不要 `rsync --delete`。平台侧 workflow 变更即时生效（无部署）。

## 影响面

| 面 | 影响 | 风险与缓解 |
| --- | --- | --- |
| 流水线代码 | `workflow.ts` 新增工位并改 `flow_design.next`；`driver.ts` 去硬编码；`engine.ts` 通用门禁 + back 重置 | 以工位定义推导人工门禁集合，避免新增门禁漏配；补 vitest 覆盖四场景 |
| 平台工作流 | 新增 `flow_design_review` 状态、改 `flow_design.next` | 创建状态需管理员权限；无权限则 dry-run + 待执行命令交付，不强推 |
| 控制台 | 新状态标签与白名单 | 仅展示层，需同步 normalize/fixture 白名单 |
| 既有 run / issue | 只追加证据，不改历史 | 证据链只追加、不回写、不强推；既有 issue 状态不回滚 |
| 人工门禁正确性 | 修复自动评论误签认 | 双重条件（模板 + 非系统评论）排除 driver 评论；回归测试覆盖 |
| 配置与凭据 | 无 | 不修改 `.env`、`.pipeline/config.yaml`，不提交 token |

## 实施步骤（供 station_7 / FlowDeveloper 执行）

1. `workflow.ts`：插入 `flow_design_review` 工位定义与签认模板常量，改 `flow_design.next_status_key` 与 instructions，更新 `workflowMapping()` 模板说明。
2. `driver.ts`：将人工门禁集合改为基于 `stationForStatus(...).manual_gate && handler.type==="member"` 推导；`skipped` 返回实际 status；确认 wakeup 幂等与跨 tick 保持。
3. `engine.ts`：确认 gate pass → 人工门禁只改状态 + 建 wakeup、不派发 downstream；back 路径重置 `handled_gate_hash`/`last_gate_verdict` 防旧证据过门禁；签认核验增加「模板 + 非系统评论」判定。
4. 测试：新增/更新 vitest 覆盖——(a) flow_design 证据门禁通过 → 进入 `flow_design_review` 且不派发 FlowDeveloper；(b) 多 tick 保持并建 wakeup；(c) member 模板「确认」→ `station_7` 且只派发一次；(d)「退回」→ `flow_design` 且旧证据不再过门禁；(e) driver gate pass 评论不能触发/通过签认；(f) `workflowMapping()` 输出含新状态。
5. 平台工作流：读取现状、`--dry-run` 验证 steps-file；有权限则应用，无权限则把命令与 steps-file 写入结论交 XHB/管理员。
6. 控制台：`statusLabels` 与 normalize/fixture 白名单同步加入 `flow_design_review`。
7. 文档：`DRIVER.md` 更新人工门禁说明。
8. 校验：`pnpm --filter @multica/custom-omac exec vitest run server/pipeline`、typecheck、lint、相关控制台测试通过；记录命令与结果。
9. 部署：rsync 变更文件到 dev-server，触发 `flowpilot-driver.timer`，确认 `pipeline/workflow.yaml` 与平台 workflow 反映新工位；核对 `.env`、`.pipeline/config.yaml` 与既有 run/证据未变。

## 附：证据与门禁

- 本工位 implementation 证据：`evidence/run-mult-223/01a297df-e364-7390-8caf-eb9efb56f8d0/1.json`（`pipeline/state` 分支，只追加，带 `prev_hash`/`hash` 哈希链）。
- 哈希规则：`hash = sha256(canonical_json(record 除 hash 外所有字段))`，canonical_json 递归按键排序；`stdout_hash = sha256(tail)`（UTF-8）；该节点首条证据 `prev_hash = 0`×64。
- 门禁：schema、hash 链、必需证据、commands（exit_code 全 0 且 stdout_hash 可复核）、changed_files 白名单逐项校验。
