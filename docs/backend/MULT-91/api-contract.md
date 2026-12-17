# API 契约：项目知识库目录与文档约定（MULT-91）

- **创建者**：BackendDev
- **时间**：2026-12-17
- **版本**：v1
- **状态**：已实现，待 Leader 判门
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

### 鉴权与权限

- 三个端点都挂在工作区认证路由下，与 `/api/projects/{id}/*` 一致：请求需要工作区成员身份与工作区上下文（`X-Workspace-ID` / `X-Workspace-Slug` 或会话解析）。
- 复用 `GetProjectInWorkspace` + `requireProjectVisible`：私有项目对非成员隐藏，返回 `404 project not found`（与不存在的项目不可区分）。
- 知识库文档本身仍是工作区级可见（Level 1 已知约束：项目文件夹命名带 `projectId` 仅用于唯一定位，不作权限隔离）。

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

### 错误码

| HTTP 状态 | 场景 | 响应 |
| --- | --- | --- |
| `400` | `id` 不是合法 UUID | `{"error":"invalid project id"}`（现有 `parseUUIDOrBadRequest` 约定） |
| `404` | 项目不存在、不在当前工作区，或私有项目对调用者不可见 | `{"error":"project not found"}` |
| `401` / `403` | 未认证 / 非工作区成员 | 沿用现有认证与工作区中间件 |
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
- `关联需求` 写 `MULT-n`（多个用 `、` 分隔，无则写 `无`）；原始文件作为附件上传（Level 1 不自动 OCR/转写/Office 解析）。
- 单篇正文超过 65,536 字符（Unicode 码点）时须按主题拆多篇，解析结果标记 `正文超过 65,536 字符，请按主题拆篇`。
- 模板与下一编号由 `knowledgebase.BuildMaterialDoc` / `knowledgebase.NextMaterialID` 生成。

### 4.3 业务知识（`02 业务知识`）

- 6 类各一篇项目文档：`业务流程`（`BP-`）、`业务规则`（`BR-`）、`业务术语`（`TM-`）、`角色与职责`（`RL-`）、`业务痛点与目标`（`PN-`）、`待确认问题`（`OQ-`）；接近上限可拆篇为 `业务规则（1）` / `业务规则（2）`。
- 条目格式：`### <ID> <标题>`，ID 为 `<前缀>-NNN`（至少 3 位数字，大写前缀）。
- 每条必填字段：`标题`（须与 `###` 标题一致）、`内容`（兼容别名 `规则描述`）、`来源`（素材文档链接或说明）、`关联需求`（`MULT-n` 或 `无`）、`状态`（`待确认` / `已确认` / `已废弃`）。
- `OQ-` 条目只能出现在 `待确认问题` 文档中；其他文档出现 `OQ-` 条目或跨类型前缀会被标记为校验问题；重复条目 ID 也会被标记。
- 模板/条目渲染：`knowledgebase.KnowledgeDocSkeleton` / `RenderKnowledgeEntry` / `NextKnowledgeID`。
- 只有人类可以把状态改为 `已确认`；智能体/工作台只写 `待确认`（约定层面，由工作台写入侧遵守）。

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

## 5. 数据模型

无变更。复用现有 `doc_folder` / `doc` / `doc_version` / `doc_revision` 表与现有文档 API/CLI；目录与项目归属通过命名约定表达。

## 6. TDD / 测试映射

测试文件：`server/internal/custom/knowledgebase/parse_test.go`、`server/internal/custom/knowledgebase/catalog_test.go`（纯 Go 单元测试，使用内存 fake store，无数据库依赖）。

| API-ID / AC | 覆盖测试 |
| --- | --- |
| 目录约定：项目文件夹带 projectId、改名后可定位 | `TestProjectFolderTitleCarriesProjectIDAndParses`、`TestLoadCatalogParsesConventionsAndBuildsTrace` |
| KB-02 创建/定位四类子目录与 6 篇知识文档，幂等，不覆盖人工编辑 | `TestEnsureCreatesTreeAndKnowledgeDocsWithoutTouchingLegacy` |
| 旧 `需求池 / 调研 / PRD / 知识沉淀` 不改写 | `TestEnsureCreatesTreeAndKnowledgeDocsWithoutTouchingLegacy` |
| `MAT-` 文档格式、字段、超限拆篇、下一编号 | `TestParseMaterialDocAndTemplateRoundTrip`、`TestParseMaterialDocReportsMissingFieldsAndLimit` |
| 6 类知识条目解析、字段、别名、前缀、`OQ-` 唯一位置 | `TestParseKnowledgeDocEntriesAndOpenQuestionUniqueness` |
| 阶段文档分类与头部字段 | `TestParseStageDocAndTemplateRoundTrip` |
| 需求来源追溯小节解析、门禁 revision 留痕标记 | `TestParseRequirementTraceAndGateRevisionMarkers` |
| 双向追溯：需求 ↔ 素材/知识/阶段文档 | `TestLoadCatalogParsesConventionsAndBuildsTrace` |
| 校验问题汇总 | `TestLoadCatalogReportsConventionViolations` |
| 读接口不产生写入 | `TestLoadCatalogOnMissingTreeDoesNotCreate` |

## 7. 已知限制（本票不解决）

- 知识库工作区级可见，不随私有项目隔离（KB 接口自身按项目可见性校验，但文档 API 仍按工作区权限可读）。
- 无自动 OCR / 转写 / 图片 / PDF / Office 解析；附件不归属文档、不可检索。
- `doc` 无 `project_id`；目录自动创建（如创建项目时自动建树）与 `project_resource` 增补类型留待 Level 2；本票提供显式 POST ensure 与只读定位。
- 项目文件夹改名/重命名不同步旧标题（定位靠 UUID 后缀，仍可用）。
- `00 项目知识索引` 不会被 ensure 自动创建，仅当已存在时在 KB-01 的 `tree.index_doc` 返回。

## 8. 修订记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1 | 2026-12-17 | 首版：KB-01/02/03、目录与文档约定、追溯与门禁 revision 留痕、测试映射 |
