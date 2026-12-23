# MULT-232 方案设计：docs.spec 自由问答误用 PRD 草稿提示词导致「助手返回的内容无法解析」

> 工位：flow_design（方案设计） · 承办：FlowDesigner · 代表：XHB
> 目标：文档工作台对话中发送普通提问（`docs.spec` + 项目级、无 `issueId`）能正常得到 `reply` 回答，不再必现「助手返回的内容无法解析」；`intent: "spec_draft"` 的 PRD/UED 草稿能力不回归。
> 权威输入：MULT-232 Issue 描述与 5 条验收标准 + 附件截图 + 派发评论的 implementation 证据要求。
> 说明：本方案基于 `xuhaibo/fea_226` 检出的代码走查；行号与分支差异须由 FlowDeveloper 在 station_7 复核。设计工位不调用模型、不做端到端复现。

## 1. 范围边界

### 1.1 范围内（In scope）
- 服务端 `server/internal/custom/workbench/`：
  - `workshop.go`：`projectSystemPromptForStage` 的 `docs.spec` 提示词选择（核心修复点）。
  - `workshop_test.go`：修正与修复后口径冲突的断言；补充 `docs.spec` 问答回归断言。
  - `project_qa_test.go`（或 `assistant_test.go`）：新增「`docs.spec` 自由问答」提示词选择与 `reply` 解析回归测试。
- 仅调整「自由问答」链路的提示词选择，不改提示词正文、不改解析函数的容错语义、不改异步任务链。

### 1.2 范围外（Out of scope）
- `spec_draft` 草稿链路的提示词与解析：`spec.go` 的 `specPrdSystemPrompt` / `specUedSystemPrompt`、`prepareSpecDraftPlan`、`parseSpecDraftStep`、`spec_test.go`、`outdated_fallback_test.go` 均不改。
- 前端 `packages/custom-requirements/cockpit/docs/`：`askDocsAssistant` 的请求参数**默认不改**；仅在实现阶段确认需要显式澄清 intent 时作为可选项（见 3.4）。
- 门禁引擎、数据模型、权限、存储、i18n、`pipeline/workflow.yaml` 契约。
- 模型侧行为与提示词内容本身；超时/取消/离线等失败文案。

### 1.3 必须保留的红线
- PRD/UED 草稿仍使用专用草稿提示词与 `parseSpecDraftStep`，既有单测全绿。
- 真遇到非约定 JSON 时仍返回结构化「助手返回的内容无法解析 + 重试」；超时/取消/离线原因文案不变。
- intent 路由（gap / drafts / auto / spec_draft）、助手智能体选择器、真实计数与引用校验不回归。
- 证据链只追加、`stdout_hash = sha256(tail)`、`hash` 依 canonical JSON，可独立复核。
- 本工位保持 issue 在 `flow_design`，不推进状态、不派发 FlowDeveloper；`flow_design_review` 由 XHB 人工签认。

## 2. 根因复核（代码走查，逐环已核对）

| 环节 | 落点（基于 `xuhaibo/fea_226` 检出） | 现状与结论 |
| --- | --- | --- |
| 前端入口 | `docs/api.ts:76`、`docs/api.ts:82-95` | `DOCS_ASSISTANT_STAGE = "docs.spec"`；`askDocsAssistant` 发送 `{projectId, stageId:"docs.spec", message}`，不带 `issueId`、不带 `intent`。 |
| 对话分发 | `docs-workbench.tsx:1479` | 非工坊消息统一走 `askDocsAssistant`。 |
| intent 归一 | `assistant.go:432-442` | `""` 与 `"question"` 都归一为 `IntentQuestion`；未命中 gap/drafts/auto/spec_draft 的特殊分支。 |
| 项目问答分发 | `assistant.go:275-277` | `!request.issue.Valid` → `submitProjectQuestion`。 |
| 计划构造 | `async.go:382-390` | `stepPlan{Step: StepProjectQuestion, SystemPrompt: projectSystemPromptForStage("docs.spec"), StageID: "docs.spec"}`。 |
| 提示词选择 | `workshop.go:99-112` | MULT-161（提交 `541cbb8ff`，2026-12-20）新增 `case SpecStageID: return specPrdSystemPrompt`（109-110 行）；其余 stage 才回落到 `projectSystemPrompt`。 |
| 草稿提示词形状 | `spec.go:58-72` | `specPrdSystemPrompt` 要求输出 `{"requirements":[...],"citations":[...],"pending":[...]}`，**没有 `reply` 字段**。 |
| 解析失败 | `async.go:759-763`、`project.go:451-464` | `parseProjectReply` 要求非空 `reply`；按 PRD 草稿形状输出时 `reply == ""` → `false` → `reason = reasonBadModelOutput`。 |
| 错误文案 | `assistant.go:70` | `ReasonBadModelOutput = "助手返回的内容无法解析"`，与截图文案一致。 |
| 同步直问路径 | `outdated.go:147-155` | 同样使用 `projectSystemPromptForStage(request.StageID)` + `parseProjectReply`，`docs.spec` 下同样被误判；一并修复。 |

### 2.1 为什么这足以证明根因
1. **智能体 kind 与解析器本就按问答设计**：`kinds.go:103-117` 中 `stageAssistantKind("docs.spec")` 命中 `default → KindResearchQuestion`；`parseProjectReply` 也只认 `{"reply": ...}`。MULT-161 之前 `projectSystemPromptForStage("docs.spec")` 返回通用项目问答提示词 `projectSystemPrompt`（`project.go:18`，输出 `{"reply": ...}`），因此此前可用。
2. **草稿链路不经过被改的函数**：`assistant.go:260-263` 把 `IntentSpecDraft` 分流到 `replySpecDraft`；`spec.go:204-216` 的 `prepareSpecDraftPlan` 直接按 `DraftKind` 选 `specUedSystemPrompt` / `specPrdSystemPrompt`，步型为 `StepSpecDraft`，解析器为草稿专用解析。删除 `workshop.go` 里的 `SpecStageID` case **不会**影响草稿。
3. **唯一被冻结的错误断言**：`workshop_test.go:18-21` 把「docs.spec → PRD 草稿提示词」固化为预期，掩盖了与问答解析的冲突；必须同步修正。

## 3. 技术方案

### 3.1 总体策略：把「提示词选择」与「回复形状」重新对齐
`projectSystemPromptForStage` 的两个调用方（`async.go:389` 异步项目问答、`outdated.go:147` 同步直问）都是**问答链路**，都期望 `{"reply": ...}` 形状；`spec_draft` 草稿链路另有独立提示词选择。因此最小且正确的修复是：**让 `projectSystemPromptForStage` 不再为 `docs.spec` 返回草稿提示词**，使 `docs.spec` 回落到通用问答提示词 `projectSystemPrompt`。

### 3.2 具体改动 A（核心）——`server/internal/custom/workbench/workshop.go`
- 删除 `projectSystemPromptForStage` 中的：
  ```
  case SpecStageID:
      return specPrdSystemPrompt
  ```
- 让 `docs.spec` 走 `default → return projectSystemPrompt`。
- 在该函数注释中补充约束：本函数只服务于「`{"reply": ...}` 形状的问答链路」；PRD/UED 草稿提示词必须由 `prepareSpecDraftPlan` 按 `DraftKind` 选择，禁止在此按 `stageId` 返回草稿提示词。
- 保留 `WorkshopStageID` / `ArchitectureStageID` / `ResearchReportStageID` / `ResearchMeetingStageID` 四个既有 case 不动，避免其他工作台回归。

### 3.3 具体改动 B（测试）
- `workshop_test.go:18-21`：断言由 `spec == specPrdSystemPrompt` 改为 `spec == projectSystemPrompt`，并注明「docs.spec 自由问答使用问答提示词；草稿提示词由 spec_draft 链路独立选择」。其余 stage 的断言保留。
- 新增回归测试（建议放 `project_qa_test.go`，与 `parseProjectReply` 既有测试同处）：
  1. `projectSystemPromptForStage(SpecStageID) == projectSystemPrompt`，且该提示词包含 `reply` 字段约定（如 `"reply"` / `"suggestedQuestions"`），**不**包含 PRD 草稿结构标记（如 `"requirements"`、`"Given-When-Then"`）。
  2. 构造 `{"reply":"上次你完成了 MULT-226 的方案设计","grounded":false,"citations":[],"suggestedQuestions":[]}` 调用 `parseProjectReply`，断言返回 `ok == true` 且 `Reply` 非空。
  3. 构造 MULT-161 实际会产生的 PRD 草稿形状 `{"requirements":[...],"citations":[],"pending":[]}`，断言 `parseProjectReply` 返回 `ok == false`（即真遇到非约定 JSON 仍判不可用），从而守住验收标准第 4 条。
  4. 断言 `specPrdSystemPrompt` 仍被草稿链路选中（保留 `spec_test.go:117-121`、`outdated_fallback_test.go:263` 不动即可，不重复造测试）。
- 实现阶段如能低成本构造 `stepPlan`，可加一条 `StepProjectQuestion` 解析断言：reply 形状 → `available=true`；PRD 形状 → `reasonBadModelOutput`。非强制，按测试基建成本决定。

### 3.4 前端（默认不改，可选防御）
- `decodeRequest` 已把 `""` / `"question"` 都归一为 `IntentQuestion`（`assistant.go:432-434`），因此「intent 缺省或为 question」两种调用都能落到修复后的问答链路，无需前端改动。
- 可选：在 `askDocsAssistant` 请求体中显式加 `intent: "question"`，让两类请求在抓包/日志中可区分。此项**不是修复必要条件**，且会改变所有调用方契约，须在实现阶段评估后再决定；本方案默认不纳入 station_7 改动。

### 3.5 备选方案与否决理由
| 备选 | 做法 | 否决理由 |
| --- | --- | --- |
| B1 改前端 stageId | 把 `DOCS_ASSISTANT_STAGE` 改成通用值或去掉 `stageId` | `stageId` 同时影响 `loadProjectFacts` 的上下文与 `stageAssistantKind`，改动面更大；服务端仍留「docs.spec 问答必失败」的隐患，其他调用方仍会踩坑。 |
| B2 放宽 `parseProjectReply` | 无 `reply` 时从 `requirements` 拼一段文本 | 混淆问答与草稿两种能力，且会把真实畸形输出误判为成功，违反验收标准第 4 条。 |
| B3 让草稿提示词也输出 `reply` | 修改 `specPrdSystemPrompt` 形状 | 草稿解析器与 G3/G4 门禁依赖现有形状，回归风险高；且本次故障是问答链路，不应改草稿契约。 |

## 4. 影响面

- **改动文件（预期）**：`server/internal/custom/workbench/workshop.go`、`server/internal/custom/workbench/workshop_test.go`，以及新增/扩充一个问答解析测试文件。均为 Go 服务端单测范围。
- **行为变化**：仅 `docs.spec` 且无 `issueId` 的自由问答（含 `outdated.go` 同步直问）从 PRD 草稿提示词切换为通用问答提示词；其他 stage 行为不变。
- **不受影响**：spec_draft 草稿生成与解析、intent 路由、智能体选择器、异步任务链/取消/超时、引用与计数校验、门禁引擎、数据模型、权限、前端交互、i18n。
- **回归风险**：`workshop_test.go` 旧断言必须同步修正，否则单测红；`docs.spec` 同时被草稿请求携带，需靠 spec_draft 独立链路的既有单-tests 证明不回归。
- **证据缺口**：行号基于 `xuhaibo/fea_226` 检出；station_7 须在目标分支复核，差异先在 Issue 评论说明，不静默降级。设计工位未运行 `go test`，实际命令与结果由 FlowDeveloper 记录。

## 5. 实施步骤（供 FlowDeveloper，须在 XHB 签认本方案后执行）

1. **复核**：在目标分支确认 `projectSystemPromptForStage`、`prepareSpecDraftPlan`、`parseProjectReply` 与 `routeProjectQuestion` 的现状，确认 MULT-161 diff 与本文引用一致。
2. **核心修复**：删除 `workshop.go` 的 `case SpecStageID` 分支，补充函数注释约束（3.2）。
3. **修正/补测试**：按 3.3 更新 `workshop_test.go`，新增 `docs.spec` 问答提示词与 `reply` 解析回归测试，保留草稿链路既有单测。
4. **质量门禁**：在 `server/` 目录执行 `go test ./internal/custom/workbench/...`（必要时加 `go vet`），记录命令、`exit_code`、`tail`、`stdout_hash`；lint/格式按仓库约束执行。
5. **提交与证据**：在 `agent/flowdesigner/mult-232`（或 station_7 指定分支）提交代码；按 `pipeline/workflow.yaml` 将 implementation + review 证据追加到 `pipeline/state` 分支 `evidence/run-mult-232/01a29bbe-4da3-7edd-80cf-93817fec6713/`，评论贴路径与哈希。
6. **人工门禁**：等待 XHB 在 `flow_design_review` 签认后再进入开发；本工位不推进状态、不派发 FlowDeveloper。

## 6. 验收标准映射

| 验收标准（Issue） | 设计落点 | 验证方式 |
| --- | --- | --- |
| docs.spec 项目级普通提问返回回答，不再「无法解析」 | 3.2（提示词回落 `projectSystemPrompt`）、3.3-2 | `parseProjectReply` 对 reply 形状返回 ok；station_7 记录 `go test` 与（如可行）真实请求 |
| `intent:"spec_draft"` 仍用专用草稿提示词并正确解析 | 1.2、2.1-2、3.3-4 | `spec_test.go` / `outdated_fallback_test.go` 既有断言全绿 |
| 新增/更新 Go 单测覆盖 docs.spec 提示词与 reply 解析，`go test ./internal/custom/workbench/...` 通过 | 3.3 | station_7 记录命令与结果 |
| 真遇非约定 JSON 仍返回结构化「无法解析 + 重试」，超时/取消/离线文案不回归 | 3.3-3、1.3 | PRD 形状输入仍 `ok=false`；既有原因文案测试全绿 |
| 记录实际执行的测试命令与结果 | 5-4、5-5 | implementation 证据 `commands[]` |

## 7. 风险与待确认

- **无端到端复现**：设计工位不调用模型、无浏览器复现环境；根因基于逐环代码走查。若 station_7 复现与假设不符，先评论说明，再以最小改动回流 `flow_design`。
- **分支差异**：行号取自 `xuhaibo/fea_226`；目标分支若已变化，以实现阶段复核结果为准。
- **契约边界**：不修改 `pipeline/workflow.yaml`；证据哈希约定固定为 `stdout_hash = sha256(tail)`、`hash = sha256(canonical_json_without_hash_field)`，`prev_hash` 为链上一条记录哈希（首条为 64 个 0）。
- **方案变更**：若决定纳入 3.4 前端显式 intent，须回流 `flow_design` 重新确认，不在 station_7 静默扩大范围。

## 8. 结论
方案设计完成：以「删除 docs.spec 的草稿提示词特例 + 修正冻结断言 + 补 reply 解析回归」消除自由问答必现解析失败，同时保持 spec_draft 草稿链路独立不变；覆盖范围边界、技术方案、影响面与实施步骤。implementation 证据写入 `pipeline/state` 分支 `evidence/run-mult-232/01a29bbe-4da3-7edd-80cf-93817fec6713/1.json`（含 `prev_hash`/`hash`）。保持 issue 状态 `flow_design`，等待 XHB 在 `flow_design_review` 人工签认后再进入开发。
