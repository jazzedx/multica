# API 契约：项目知识库目录与文档约定（MULT-91）

- **创建者**：BackendDev
- **时间**：2026-12-17
- **版本**：v2
- **状态**：v1 已实现；v2 补充服务端受约束写入、结构化字段、版本化 Diff 与治理约定，待 Leader 判门
- **Issue**：MULT-91（父 Epic：MULT-89）
- **上游设计**：《FDE 工作台 Level 1 设计方案》第 5 节（分支 `xuhaibo/fea_88`，`docs/wayfinder/fde-workbench-level1-design.md`，提交 `fa17a8f`）
- **分支**：`xuhaibo/fea_91`

## 1. 概述

本契约实现 FDE 工作台 Level 1 的项目知识库承载约定：

- 工作区知识库根 `项目知识库`，其下按项目建 `<项目名> (<projectId>)` 文件夹与四个固定子目录（`01 原始素材` / `02 业务知识` / `03 阶段文档` / `04 复盘归档`）。
- 明确原始素材（`MAT-NNN`）、6 类业务知识（`BP/BR/TM/RL/PN/OQ-NNN`）、阶段文档与来源追溯的 Markdown 约定，并提供只读解析与模板生成。
- 提供项目知识库的定位/解析、显式幂等创建（ensure）和追溯图派生接口；**不新增数据表、迁移、元数据存储或文档写入旁路**。
- 文档读写仍统一走现有文档 API/CLI（`base_revision` 乐观锁 / `doc edit` 局部替换 / 版本历史 / 选区评论），删除仍仅人类 UI 可操作。

## 2. 端点清单

| API-ID | 方法 | 路径 | 对应 AC / 说明 |
| --- | --- | --- | --- |
| KB-01 | GET | `/api/projects/{id}/knowledge-base` | 按约定定位项目文件夹与四类子目录，解析素材/知识/阶段文档，输出校验问题；只读 |
| KB-02 | POST | `/api/projects/{id}/knowledge-base` | 显式、幂等创建缺失的根目录、项目文件夹、四类子目录与 6 篇基础业务知识文档；不覆盖既有文档 |
| KB-03 | GET | `/api/projects/{id}/knowledge-base/trace` | 从稳定 ID + 链接派生双向追溯图（需求 ↔ 素材/知识/阶段文档）；无新元数据表 |
| KB-04 | POST | `/api/workbench/knowledge-entries` | 事务内受约束写入知识条目（upsert/confirm/unconfirm/deprecate/arbitrate）；已确认条目仅人类可改，记录确认人与来源版本，裁决不拼接正文 |
| KB-05 | GET | `/api/projects/{id}/knowledge-base/changes` | 基于 `doc_version` 上一篇快照计算条目级 added/revised/unchanged 与变更字段 |
| KB-06 | POST | `/api/projects/{id}/knowledge-base/confirmation-sheets` | 服务端生成并幂等写入调研确认单到 `04 复盘归档` |

### 鉴权与权限

- 项目知识库端点（KB-01/02/03/05/06）挂在工作区认证路由下，与 `/api/projects/{id}/*` 一致：请求需要工作区成员身份与工作区上下文（`X-Workspace-ID` / `X-Workspace-Slug` 或会话解析）。
- KB-04 为认证路由，由处理器自行校验工作区成员身份（非成员返回 `403`）与项目可见性（不可见或不存在返回 `404`）。
- 所有端点复用 `GetProjectInWorkspace` + `requireProjectVisible`：私有项目对非成员隐藏，返回 `404 project not found`（与不存在的项目不可区分）。
- 写入者身份由服务端判定：只有 `actorType == "member"` 且非机器凭据（PAT/daemon 等）的调用者视为「人」。非人类调用者只能新增/编辑 `待确认` 条目，不能确认、解除确认、废弃、裁决，也不能修改/覆盖/删除既有的 `已确认` 条目（`403`，`code: confirmed_locked`）。该约束同时覆盖通用文档写入 API（`PATCH /api/docs/{id}` 与 `POST /api/docs/{id}/edits`）。
- 知识库文档本身仍是工作区级可见（Level 1 已知约束：项目文件夹命名带 `projectId` 仅用于唯一定位，不作权限隔离；详见 4.6 私有项目权限评估）。

## 3. 端点详情

### KB-01 `GET /api/projects/{id}/knowledge-base`

定位并解析项目知识库，不写入任何数据。

**路径参数**

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | UUID | 是 | 项目 ID |

**成功响应 `200`**（无项目文件夹时 `exists=false`，文件夹 `id` 为空、`exists=false`，数组为空）

```json
{
  "project_id": "11111111-1111-4111-8111-111111111111",
  "project_name": "支付中台",
  "root_folder_title": "项目知识库",
  "exists": true,
  "tree": {
    "root_folder": {"id": "f-root", "title": "项目知识库", "exists": true},
    "project_folder": {"id": "f-proj", "title": "支付中台 (11111111-1111-4111-8111-111111111111)", "parent_id": "f-root", "exists": true},
    "folders": {
      "materials": {"id": "f-mat", "title": "01 原始素材", "parent_id": "f-proj", "exists": true},
      "knowledge": {"id": "f-kn", "title": "02 业务知识", "parent_id": "f-proj", "exists": true},
      "stages": {"id": "f-st", "title": "03 阶段文档", "parent_id": "f-proj", "exists": true},
      "archive": {"id": "f-ar", "title": "04 复盘归档", "parent_id": "f-proj", "exists": true}
    },
    "index_doc": {"id": "d-idx", "title": "00 项目知识索引", "revision": 1, "folder_id": "f-proj"}
  },
  "materials": [
    {
      "doc_id": "d-mat-1",
      "doc_title": "MAT-001 客户访谈记录",
      "revision": 2,
      "material_id": "MAT-001",
      "name": "客户访谈记录",
      "material_type": "访谈记录",
      "source": "客户张三",
      "collected_at": "2026-12-17",
      "related_requirements": ["MULT-91"],
      "status": "待处理",
      "source_doc_ids": [],
      "searchable_text": "客户希望按项目沉淀素材。"
    }
  ],
  "knowledge": [
    {
      "key": "business_process",
      "title": "业务流程",
      "prefix": "BP",
      "documents": [{"id": "d-kn-bp", "title": "业务流程", "revision": 1, "folder_id": "f-kn"}],
      "entries": []
    }
  ],
  "stage_docs": [
    {
      "doc_id": "d-st-1",
      "doc_title": "PRD - MULT-91 项目知识库目录与文档约定",
      "revision": 3,
      "category": "PRD",
      "project": "支付中台",
      "related_requirements": ["MULT-91"],
      "version_note": "v1 草稿",
      "source_knowledge_ids": ["BR-001"]
    }
  ],
  "archive_docs": [
    {"id": "d-ar-1", "title": "业务知识归档 - MULT-91", "revision": 1, "folder_id": "f-ar"}
  ],
  "validation_issues": []
}
```

**字段说明**

- `knowledge` 固定按 `业务流程(BP)`、`业务规则(BR)`、`业务术语(TM)`、`角色与职责(RL)`、`业务痛点与目标(PN)`、`待确认问题(OQ)` 顺序返回 6 项；`documents` 含拆篇文档（如 `业务规则（2）`），`entries` 为各篇解析条目的聚合。
- 文档内校验问题同时保留在条目的 `issues` 字段，并汇总到顶层 `validation_issues`：`scope` ∈ `material` / `knowledge` / `knowledge_entry` / `stage_doc`，附带 `doc_id`、`doc_title`、`entry_id`、`message`。除必填字段/类型/前缀/重复 ID 外，还会标记悬空引用（知识条目的 `来源` 指向不存在的 `MAT-NNN`、阶段文档的 `来源知识条目` 指向不存在的知识条目 ID）。

### KB-02 `POST /api/projects/{id}/knowledge-base`

显式创建/补齐项目知识库目录与基础文档，幂等，不修改已有内容。

- 创建：缺失的 `项目知识库` 根目录、`<项目名> (<projectId>)` 项目文件夹、四个固定子目录，以及 `02 业务知识` 下缺失的 6 篇基础业务知识文档（`业务流程`、`业务规则`、`业务术语`、`角色与职责`、`业务痛点与目标`、`待确认问题`）。
- 不创建：`00 项目知识索引`（可选辅助文档，存在时由 KB-01 返回）、素材/阶段/归档文档。
- 不执行：不迁移、不改写、不重命名旧的 `需求池 / 调研 / PRD / 知识沉淀` 文档；已存在的知识文档即使内容被修改或拆篇（如 `业务规则（2）`）也视为该类已存在，不会覆盖或新建基础篇。
- 事务：在一个文档树事务中先 `LockDocTree` 再定位/创建，并同时写入首版 `doc_version` 与 `doc_revision`；文档创建者记为当次请求 actor（member 或 agent）。
- 无请求体；不发布事件，客户端以响应或重新拉取为准。

**成功响应 `200`**：与 KB-01 相同结构，并附加创建计数。

```json
{
  "project_id": "11111111-1111-4111-8111-111111111111",
  "project_name": "支付中台",
  "root_folder_title": "项目知识库",
  "exists": true,
  "tree": { "...": "同 KB-01" },
  "materials": [],
  "knowledge": [ "..." ],
  "stage_docs": [],
  "archive_docs": [],
  "validation_issues": [],
  "created_folders": 6,
  "created_docs": 6
}
```

重复调用返回 `created_folders: 0, created_docs: 0`，目录与文档不变。

### KB-03 `GET /api/projects/{id}/knowledge-base/trace`

读取 KB-01 的解析结果并派生双向追溯图；全部由稳定 ID 与 Markdown 链接即时计算，不落表。

**成功响应 `200`**

```json
{
  "requirements": [
    {
      "requirement_id": "MULT-91",
      "material_ids": ["MAT-001"],
      "knowledge_ids": ["BR-001", "OQ-001"],
      "stage_doc_titles": ["PRD - MULT-91 项目知识库目录与文档约定"]
    }
  ],
  "materials": [
    {
      "material_id": "MAT-001",
      "doc_id": "d-mat-1",
      "doc_title": "MAT-001 客户访谈记录",
      "related_requirements": ["MULT-91"],
      "referenced_by_knowledge_ids": ["BR-001"]
    }
  ],
  "knowledge": [
    {
      "entry_id": "BR-001",
      "category": "BR",
      "title": "退款需审批",
      "source_material_ids": ["MAT-001"],
      "source_doc_ids": ["d-mat-1"],
      "related_requirements": ["MULT-91"],
      "referenced_by_stage_doc_titles": ["PRD - MULT-91 项目知识库目录与文档约定"]
    }
  ]
}
```

### KB-04 `POST /api/workbench/knowledge-entries`

在一个文档树事务内校验并写入知识条目：先 `LockDocTree`，再按分类定位项目知识库 `02 业务知识` 下同前缀的文档（按 `业务规则`、`业务规则（2）`… 的拆篇序号排序），并对目标文档 `GetDocForUpdate`。每次实际变更通过现有 `doc_version` / `doc_revision` 落一篇新版本，不新增表或旁路存储。

**请求体**

```json
{
  "projectId": "11111111-1111-4111-8111-111111111111",
  "categoryKey": "business_rule",
  "docId": "d-kn-br",
  "baseRevision": 2,
  "action": "upsert",
  "entry": {
    "id": "BR-001",
    "title": "退款规则",
    "content": "7 天内可退款",
    "condition": "已支付且未发货",
    "action": "自动退款",
    "exception": "超期人工审核",
    "flowSteps": "",
    "flowException": "",
    "constraintCategory": "",
    "constraintImpact": "",
    "source": "MAT-001",
    "relatedRequirements": ["MULT-1"],
    "status": "已确认"
  },
  "entries": [],
  "entryId": "BR-001",
  "decision": "覆盖更新",
  "message": "更新项目知识条目"
}
```

**动作**

| `action` | 含义 | 写入者 |
| --- | --- | --- |
| `upsert` | 新增或替换一个/多个条目；支持 `entry` 与批量 `entries` | 人可写任意允许状态；非人类仅可写 `待确认` |
| `confirm` | 将 `entryId` 置为 `已确认`，记录确认人/时间/来源版本 | 仅人 |
| `unconfirm` | 解除确认，回到 `待确认` 并清空确认元数据 | 仅人 |
| `deprecate` | 置为 `已废弃` | 仅人 |
| `arbitrate` | 写入结构化 `裁决`/`裁决时间`，置为 `已确认` 并记录确认元数据；**不改写 `内容`** | 仅人 |

**服务端约束**

- 已有条目写入必须携带匹配的 `baseRevision`（等于目标文档当前 `revision`），否则返回 `409`：`{"error":"知识文档已被更新，请刷新后重试","code":"revision_conflict","doc_id":"...","current_revision":3}`。
- 非人类写入既有的 `已确认` 条目返回 `403`（`code: confirmed_locked`）；非人类把条目设为 `已确认`/`已废弃` 或执行确认类动作返回 `403`（`code: forbidden`）。
- `upsert` 新条目时由服务端选择目标文档：放入第一份未超过 60,000 字符阈值（`SplitThresholdChars`）的分类文档；放不下则新建下一篇 `业务规则（N）` 拆篇文档并写入首版。客户端提供的 `docId` 仅用于已有条目的版本校验。
- 确认类写入记录 `确认人`（人类显示名，无名字时退化为 actor ID）、`确认时间`（RFC3339）、`确认版本`（写入前的源文档 `revision` 或新拆篇的 `1`）；解除确认/废弃会清空这三项；裁决额外记录 `裁决` 与 `裁决时间`。
- 结构化字段按分类持久化：规则/待确认问题为 `条件`/`动作`/`例外`；流程为 `流程步骤`/`流程异常分支`；痛点为 `约束类别`/`影响`。非法枚举值在写入前返回 `400`。
- 若一次动作没有实际变更（例如重复确认已确认条目），不产生新版本，响应中的 `documents`/`entries` 为空数组。

**成功响应 `200`**

```json
{
  "documents": [
    {"id": "d-kn-br", "title": "业务规则", "revision": 3, "folder_id": "f-kn"}
  ],
  "entries": [
    {
      "id": "BR-001",
      "title": "退款规则",
      "content": "7 天内可退款",
      "condition": "已支付且未发货",
      "action": "自动退款",
      "exception": "超期人工审核",
      "source": "MAT-001",
      "related_requirements": ["MULT-1"],
      "status": "已确认",
      "confirmed_by": "张三",
      "confirmed_at": "2026-12-17T10:00:00Z",
      "confirmed_revision": 2,
      "issues": []
    }
  ]
}
```

### KB-05 `GET /api/projects/{id}/knowledge-base/changes`

读取当前知识条目并与所在文档的上一篇 `doc_version` 快照比较，输出条目级变更，不再由前端按正文/状态猜测 Diff。

**成功响应 `200`**

```json
{
  "project_id": "11111111-1111-4111-8111-111111111111",
  "entries": {
    "BR-001": {
      "change": "revised",
      "doc_id": "d-kn-br",
      "revision": 3,
      "version_number": 3,
      "previous_version": 2,
      "changed_fields": ["content", "status"]
    }
  }
}
```

- `change` ∈ `added` / `revised` / `unchanged`；文档只有首版、或无法读取上一篇快照时条目视为 `added`（`previous_version` 为 `0`）。
- `changed_fields` 覆盖标题、内容、结构化字段、裁决、来源、关联需求与状态。

### KB-06 `POST /api/projects/{id}/knowledge-base/confirmation-sheets`

由服务端根据当前知识库目录生成调研确认单，并幂等写入 `04 复盘归档` 下的固定文档。

**请求体**（可省略）

```json
{"lockedOnly": false, "message": "导出调研确认单"}
```

- 仅人类可调用（非人类返回 `403`）。
- 文档标题稳定、不含日期：普通导出为 `<项目名> 调研确认单`，`lockedOnly=true` 为 `<项目名> 已锁定调研确认单`；同一归档文档内容未变化时再次调用为 no-op（`created=false, updated=false`），内容变化时追加新版本。
- `lockedOnly=true` 且没有已确认条目时返回 `400`；确认单正文完全由服务端拼装，不接受客户端注入正文。

**成功响应 `200`**

```json
{
  "doc": {"id": "d-ar-sheet", "title": "支付中台 调研确认单", "revision": 2, "folder_id": "f-ar"},
  "created": false,
  "updated": true,
  "entry_count": 7
}
```

### 错误码

| HTTP 状态 | 场景 | 响应 |
| --- | --- | --- |
| `400` | `id` 不是合法 UUID | `{"error":"invalid project id"}`（现有 `parseUUIDOrBadRequest` 约定） |
| `400` | 未知分类/动作、缺少 `entryId`/`decision`、非法枚举或空 `baseRevision` | `{"error":"...","code":"invalid_request"}` |
| `404` | 项目不存在、不在当前工作区，或私有项目对调用者不可见 | `{"error":"project not found"}` |
| `404` | 知识库未初始化或条目不存在 | `{"error":"..."}`（`code: not_found`） |
| `401` / `403` | 未认证 / 非工作区成员 | 沿用现有认证与工作区中间件；KB-04 非成员由处理器返回 `403` |
| `403` | 非人类写已确认条目/执行确认类动作/导出确认单，或非人类通过通用文档 API 修改、删除、改名已确认条目 | `{"error":"...","code":"confirmed_locked"}` 或 `{"error":"...","code":"forbidden"}` |
| `409` | `baseRevision` 与目标文档当前版本不一致 | `{"error":"知识文档已被更新，请刷新后重试","code":"revision_conflict","doc_id":"...","current_revision":3}` |
| `500` | 读取/创建目录或文档失败 | 通用错误信息，不暴露 SQL 细节 |

## 4. 文档约定（第 5 节落地口径）

### 4.1 目录树

```text
项目知识库/
└── <项目名> (<projectId>)
    ├── 00 项目知识索引        （可选辅助文档，不强制创建）
    ├── 01 原始素材
    ├── 02 业务知识
    ├── 03 阶段文档
    └── 04 复盘归档
```

- 项目文件夹标题格式固定为 `<项目名> (<projectId>)`，`projectId` 为 UUID；定位时解析标题末尾的 UUID，因此项目改名后仍能命中旧文件夹（不会自动重命名，重命名留待 Level 2）。
- 同名项目通过 `projectId` 唯一定位；不提供权限隔离。

### 4.2 原始素材（`01 原始素材`）

- 文档标题：`MAT-NNN <素材标题>`（`MAT-` + 至少 3 位数字 + 空格 + 标题）。
- 正文头部最少字段（`- 字段：值`）：`素材类型`、`来源`（兼容别名 `来源/提供人`）、`采集时间`、`关联需求`、`处理状态`；正文含 `## 可检索文本` 小节承载摘要/转写/表格文本等。
- `关联需求` 写 `MULT-n`（多个用 `、` 分隔，无则写 `无`）；原始文件以 `## 附件` 下的 `- [文件名](url)` 形式登记，解析结果进入 `attachments[]`（`name`/`url`），并进入助手事实与草稿提示词的素材元信息。
- 附件转写/索引策略：附件内容本身需转写后写入 `## 可检索文本` 才参与检索与引用；存在 `## 附件` 但 `## 可检索文本` 缺失或为空时，解析结果标记 `附件尚未转写：请在 ## 可检索文本 中补充正文后再检索`。Level 1 仍不自动 OCR/转写/Office 解析（见 4.6）。
- 单篇正文超过 65,536 字符（Unicode 码点）时须按主题拆多篇，解析结果标记 `正文超过 65,536 字符，请按主题拆篇`。
- 模板与下一编号由 `knowledgebase.BuildMaterialDoc` / `knowledgebase.NextMaterialID` 生成。

### 4.3 业务知识（`02 业务知识`）

- 6 类各一篇项目文档：`业务流程`（`BP-`）、`业务规则`（`BR-`）、`业务术语`（`TM-`）、`角色与职责`（`RL-`）、`业务痛点与目标`（`PN-`）、`待确认问题`（`OQ-`）；接近上限可拆篇为 `业务规则（1）` / `业务规则（2）`。
- 条目格式：`### <ID> <标题>`，ID 为 `<前缀>-NNN`（至少 3 位数字，大写前缀）。
- 每条必填字段：`标题`（须与 `###` 标题一致）、`内容`（兼容别名 `规则描述`）、`来源`（素材文档链接或说明）、`关联需求`（`MULT-n` 或 `无`）、`状态`（`待确认` / `已确认` / `已废弃`）。
- 可选结构化字段（服务端持久化与解析，前端直接读取，不再用正则猜测）：
  - 规则/待确认问题：`条件`、`动作`、`例外`。
  - 业务流程：`流程步骤`、`流程异常分支`。
  - 业务与系统约束：`约束类别`（`合规` / `接口` / `性能` / `排期` / `业务约束` / `其他`）、`影响`（`高` / `中` / `低`）；非法值标记校验问题。
- 确认与裁决元数据：`确认人`、`确认时间`、`确认版本`、`裁决`、`裁决时间`；由服务端写入，确认类字段在解除确认/废弃时清空。
- `OQ-` 条目只能出现在 `待确认问题` 文档中；其他文档出现 `OQ-` 条目或跨类型前缀会被标记为校验问题；重复条目 ID 也会被标记。
- 模板/条目渲染：`knowledgebase.KnowledgeDocSkeleton` / `RenderKnowledgeEntry` / `NextKnowledgeID`。
- 只有人类可以把状态改为 `已确认`，且由服务端强制（KB-04 与通用文档 API 的已确认保护）；智能体/工作台只能写 `待确认`，已确认条目不能被非人类覆盖、改名、重复插入或删除。
- 拆篇：写入使分类文档超过 60,000 字符时由服务端新建 `业务规则（N）` 拆篇文档；读取仍按前缀聚合所有拆篇文档的条目。

### 4.4 阶段文档（`03 阶段文档`）

- 最小分类（`文档类型` 字段取值）：`PRD`、`UED`、`4A 架构`、`契约与决策`、`阶段交流材料`、`业务沟通材料`、`其他`；一篇文档一类产物。
- 标题可读（如 `PRD - MULT-xx <需求标题>`）；正文头部最少字段：`项目`、`关联需求`、`文档类型`、`状态/版本说明`（兼容 `版本` / `版本说明`）、`来源知识条目`。
- 模板/解析：`knowledgebase.BuildStageDoc` / `ParseStageDoc`。

### 4.5 追溯与门禁留痕

- 追溯不新增登记表：素材 `MAT-NNN`、知识 `BP/BR/TM/RL/PN/OQ-NNN`、需求 `MULT-n`、文档使用标题与 `mention://doc/<id>` 链接。
- 需求正文固定使用 `## 来源追溯` 小节记录素材 ID / 知识条目 ID / 文档链接；`knowledgebase.ParseRequirementTrace` 只读解析该小节。
- 门禁沿用现有 Issue 流程门禁与 `<!-- pipeline:gate gate=... -->` 标记；放行评论额外附带文档版本留痕标记，与现有门禁标记并存、不改变旧语法：

```html
<!-- pipeline:doc-revision gate=gate_3 doc=<docId> revision=4 -->
```

  - 生成：`knowledgebase.DocumentRevisionMarker(gate, docID, revision)`。
  - 解析：`knowledgebase.ParseGateDocumentRevisions(comments)`；跳过包含 `pipeline:instruction` 的示例评论，忽略非法/非正 revision。
- 读写、评审与冲突：继续使用现有文档 API/CLI（`PATCH /api/docs/{id}` 的 `base_revision` 乐观锁返回 `409 revision_conflict`，或 `POST /api/docs/{id}/edits` 局部替换；冲突以 `GET /api/docs/{id}/versions` 版本历史为准）；评审使用现有文档选区评论；删除仅人类 UI（现有 `RequireHumanActor` 守卫）。
- 未新增任何表、迁移或字段；数据库 `doc` / `doc_folder` 仍无 `project_id`。

### 4.6 治理约定

- **知识文档拆篇策略**：6 类业务知识各以基础篇承载；写入侧（KB-04）在追加条目会使正文超过 60,000 字符（`SplitThresholdChars`，低于 65,536 上限留出余量）时自动创建 `业务规则（2）` 等拆篇，新条目写入新篇；`LoadCatalog` 按稳定前缀聚合所有拆篇的条目，`documents[]` 暴露拆篇列表与各自 `revision`。读取侧仍对超 65,536 字符的文档标记校验问题。
- **确认单落位与幂等**：调研确认单固定写入 `04 复盘归档`（缺失时自动创建），标题稳定为 `<项目名> 调研确认单` / `<项目名> 已锁定调研确认单`（不含日期）；重复导出仅在内容变化时追加版本，避免污染 `02 业务知识` 或每天产生新文档。正文由服务端根据目录拼装，非人类不可调用。
- **附件转写与索引**：素材的原件以 `## 附件` 链接登记并在 `attachments[]` 暴露；只有 `## 可检索文本` 中的正文参与检索、引用与助手回答，未转写时由解析校验问题提示补充。当前不提供自动 OCR/转写；附件元信息进入助手事实与草稿提示词。
- **私有项目权限评估**：项目知识库的读、写、变更与确认单端点均经过 `GetProjectInWorkspace` + `requireProjectVisible`，隐藏私有项目对不可见成员统一返回 `404`；KB-04 另行校验工作区成员身份。但底层 `doc` / `doc_folder` 没有 `project_id` 或项目级 ACL，知识库文档对工作区成员仍可通过通用文档 API 读取/检索；通用文档写入已有已确认条目保护，但无法禁止工作区成员读取私有项目下的文档正文。完整的项目级文档隔离需要 Level 2 引入文档项目归属或访问控制，本票不新增表/迁移，维持并显式记录该已知约束。

## 5. 数据模型

无变更。复用现有 `doc_folder` / `doc` / `doc_version` / `doc_revision` 表与现有文档 API/CLI；目录与项目归属通过命名约定表达。结构化知识字段、确认/裁决元数据持久化在 `doc.content` 的条目正文中；条目级 Diff 从 `doc_version` 上一篇快照派生；确认单作为 `04 复盘归档` 下的普通文档存在；均不新增表、迁移或旁路元数据存储。

## 6. TDD / 测试映射

测试文件：`server/internal/custom/knowledgebase/parse_test.go`、`catalog_test.go`、`write_test.go`、`changes_test.go`（纯 Go 单元测试，使用内存 fake store，无数据库依赖）；前端 `packages/custom-requirements/cockpit/research/model.test.ts`、`research-workbench.test.tsx`。

| API-ID / AC | 覆盖测试 |
| --- | --- |
| 目录约定：项目文件夹带 projectId、改名后可定位 | `TestProjectFolderTitleCarriesProjectIDAndParses`、`TestLoadCatalogParsesConventionsAndBuildsTrace` |
| KB-02 创建/定位四类子目录与 6 篇知识文档，幂等，不覆盖人工编辑 | `TestEnsureCreatesTreeAndKnowledgeDocsWithoutTouchingLegacy` |
| 旧 `需求池 / 调研 / PRD / 知识沉淀` 不改写 | `TestEnsureCreatesTreeAndKnowledgeDocsWithoutTouchingLegacy` |
| `MAT-` 文档格式、字段、超限拆篇、下一编号、附件与未转写标记 | `TestParseMaterialDocAndTemplateRoundTrip`、`TestParseMaterialDocReportsMissingFieldsAndLimit`、`TestParseMaterialDocAttachmentsAndStructuredKnowledgeFields` |
| 6 类知识条目解析、字段、别名、前缀、`OQ-` 唯一位置、结构化字段 | `TestParseKnowledgeDocEntriesAndOpenQuestionUniqueness`、`TestParseMaterialDocAttachmentsAndStructuredKnowledgeFields` |
| 阶段文档分类与头部字段 | `TestParseStageDocAndTemplateRoundTrip` |
| 需求来源追溯小节解析、门禁 revision 留痕标记 | `TestParseRequirementTraceAndGateRevisionMarkers` |
| 双向追溯：需求 ↔ 素材/知识/阶段文档 | `TestLoadCatalogParsesConventionsAndBuildsTrace` |
| 校验问题汇总 | `TestLoadCatalogReportsConventionViolations` |
| 读接口不产生写入 | `TestLoadCatalogOnMissingTreeDoesNotCreate` |
| KB-04 人类确认记录确认人/时间/版本并生成新版本 | `TestWriteEntriesHumanConfirmRecordsMetadataAndNewRevision` |
| KB-04 非人类不可覆盖已确认条目、不可写确认/废弃 | `TestWriteEntriesBlocksNonHumanConfirmedWrites`、`TestConfirmedEntriesPreserved` |
| KB-04 裁决记录结构化字段、不拼接正文、生成新版本 | `TestWriteEntriesArbitrationRecordsStructuredDecisionWithoutAppendingContent` |
| KB-04 超阈值拆篇 `业务规则（2）` | `TestWriteEntriesSplitsKnowledgeDocAtThreshold` |
| KB-06 确认单落在 `04 复盘归档` 且重复导出幂等 | `TestWriteConfirmationSheetIsIdempotentInArchiveFolder` |
| KB-05 基于上一篇 `doc_version` 快照报告 added/revised 与变更字段 | `TestLoadChangesComparesEntryAgainstPreviousDocVersion` |
| 前端结构化渲染、版本化 Diff、确认单/写入端点请求 | `model.test.ts`、`research-workbench.test.tsx` |

## 7. 已知限制（本票不解决）

- 知识库工作区级可见，不随私有项目隔离（KB 接口自身按项目可见性校验，但文档 API 仍按工作区权限可读；详见 4.6 权限评估）。
- 无自动 OCR / 转写 / 图片 / PDF / Office 解析；附件只能登记为 `## 附件` 链接并提示补写 `## 可检索文本`，未转写内容不可检索。
- `doc` 无 `project_id`；目录自动创建（如创建项目时自动建树）与 `project_resource` 增补类型留待 Level 2；本票提供显式 POST ensure 与只读定位。
- 项目文件夹改名/重命名不同步旧标题（定位靠 UUID 后缀，仍可用）。
- `00 项目知识索引` 不会被 ensure 自动创建，仅当已存在时在 KB-01 的 `tree.index_doc` 返回。
- 非人类通过通用文档 API 修改已确认条目的保护按文档正文解析比对；不改变 `doc` 表结构或文档写接口的其余语义。

## 8. 修订记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1 | 2026-12-17 | 首版：KB-01/02/03、目录与文档约定、追溯与门禁 revision 留痕、测试映射 |
| v2 | 2026-12-17 | 增加 KB-04 受约束写入（确认元数据/仅人类/裁决不改正文）、KB-05 版本化 Diff、KB-06 幂等确认单；结构化知识字段、附件元信息与未转写提示、拆篇/确认单落位/附件索引/私有项目权限治理约定 |
