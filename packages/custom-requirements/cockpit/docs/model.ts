import type { IssuePriority } from "@multica/core/types";
import type { AnalysisGateId } from "../../lifecycle";

/**
 * MULT-94 pure model for the docs workbench: projects the project
 * knowledge-base catalog JSON into a defensive shape and owns the document
 * conventions (`03 阶段文档` metadata header, `02 业务知识` entries,
 * analysis-gate artifact markers) that the workbench writes through the
 * existing doc/comment APIs.
 */

export const STAGE_DOC_CATEGORIES = [
  "PRD",
  "UED",
  "4A 架构",
  "契约与决策",
  "阶段交流材料",
  "业务沟通材料",
  "交付与培训",
  "其他",
] as const;
export type StageDocCategory = (typeof STAGE_DOC_CATEGORIES)[number];

export const KNOWLEDGE_ENTRY_STATUSES = ["待确认", "已确认", "已废弃"] as const;
export type KnowledgeEntryStatus = (typeof KNOWLEDGE_ENTRY_STATUSES)[number];

export const OPEN_QUESTION_PREFIX = "OQ";

export const ANALYSIS_ARTIFACT_KINDS = ["prd", "ued", "contract", "architecture"] as const;
export type AnalysisArtifactKind = (typeof ANALYSIS_ARTIFACT_KINDS)[number];

export interface AnalysisArtifactConfig {
  kind: AnalysisArtifactKind;
  label: string;
  category: StageDocCategory;
  /** `pipeline:artifact` step token; gates only key on `kind`. */
  stage: string;
  /** Gate that requires this artifact, if any. */
  gate: "gate_3" | "gate_4" | "gate_5" | null;
  hint: string;
}

export const ANALYSIS_ARTIFACT_CONFIGS: readonly AnalysisArtifactConfig[] = [
  {
    kind: "prd",
    label: "PRD",
    category: "PRD",
    stage: "station_3",
    gate: "gate_3",
    hint: "包含 REQ 规则矩阵与可验证验收标准，是 PRD 确认与契约确认的依据。",
  },
  {
    kind: "ued",
    label: "UED",
    category: "UED",
    stage: "station_4",
    gate: "gate_4",
    hint: "维护 UED 交互槽位，是设计确认与契约确认的依据。",
  },
  {
    kind: "contract",
    label: "契约与决策",
    category: "契约与决策",
    stage: "station_5",
    gate: "gate_5",
    hint: "API 契约、数据模型或 ADR，是契约确认的依据。",
  },
  {
    kind: "architecture",
    label: "4A 架构",
    category: "4A 架构",
    stage: "station_5",
    gate: "gate_5",
    hint: "项目级 4A 架构；架构变更时在契约确认引用或更新。",
  },
];

export function artifactConfig(kind: AnalysisArtifactKind): AnalysisArtifactConfig {
  return ANALYSIS_ARTIFACT_CONFIGS.find((entry) => entry.kind === kind)!;
}

export interface DocsFolderRef {
  id: string | null;
  title: string;
  parentId: string | null;
  exists: boolean;
}

export interface DocsDocSummary {
  id: string;
  title: string;
  revision: number;
  folderId: string | null;
}

export interface DocsTree {
  rootFolder: DocsFolderRef;
  projectFolder: DocsFolderRef;
  folders: {
    materials: DocsFolderRef;
    knowledge: DocsFolderRef;
    stages: DocsFolderRef;
    archive: DocsFolderRef;
  };
  indexDoc: DocsDocSummary | null;
}

export interface DocsMaterial {
  docId: string | null;
  docTitle: string;
  materialId: string;
  name: string;
  /** 处理状态：已处理 counts as confirmed; 待处理/处理中 are 待确认. */
  status?: string;
  materialType?: string;
  source?: string;
  searchableText?: string;
  relatedRequirements?: readonly string[];
}

export interface DocsKnowledgeEntry {
  id: string;
  title: string;
  content: string;
  condition: string;
  action: string;
  exception: string;
  flowSteps: string;
  flowException: string;
  constraintCategory: string;
  constraintImpact: string;
  source: string;
  relatedRequirements: readonly string[];
  status: string;
  sourceDocIds: readonly string[];
  sourceMaterialIds: readonly string[];
  line: number;
  issues: readonly string[];
}

export interface EntryChangeInfo {
  change: "added" | "revised" | "unchanged";
  docId: string;
  revision: number;
  versionNumber: number;
  previousVersion: number;
  changedFields: readonly string[];
}

export interface DocsKnowledgeChanges {
  projectId: string;
  entries: Readonly<Record<string, EntryChangeInfo>>;
}

export interface DocsKnowledgeCategory {
  key: string;
  title: string;
  prefix: string;
  documents: readonly DocsDocSummary[];
  entries: readonly DocsKnowledgeEntry[];
}

export interface DocsStageDoc {
  docId: string | null;
  docTitle: string;
  revision: number | null;
  category: string;
  project: string;
  relatedRequirements: readonly string[];
  versionNote: string;
  sourceKnowledgeIds: readonly string[];
  parentRequirement?: string;
  splitItem?: string;
  issues: readonly string[];
}

export interface DocsCatalogIssue {
  scope: string;
  docId: string | null;
  docTitle: string | null;
  entryId: string | null;
  message: string;
}

export interface DocsCatalog {
  projectId: string;
  projectName: string;
  rootFolderTitle: string;
  exists: boolean;
  tree: DocsTree;
  materials: readonly DocsMaterial[];
  knowledge: readonly DocsKnowledgeCategory[];
  stageDocs: readonly DocsStageDoc[];
  /** Archive docs under `04 复盘归档`; read-only summaries for citation. */
  archiveDocs?: readonly DocsDocSummary[];
  validationIssues: readonly DocsCatalogIssue[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function parseFolderRef(value: unknown, fallbackTitle: string): DocsFolderRef {
  const record = asRecord(value) ?? {};
  const id = typeof record.id === "string" && record.id.trim() ? record.id : null;
  return {
    id,
    title: asString(record.title, fallbackTitle) || fallbackTitle,
    parentId: typeof record.parent_id === "string" && record.parent_id ? record.parent_id : null,
    exists: typeof record.exists === "boolean" ? record.exists : Boolean(id),
  };
}

function parseDocSummary(value: unknown): DocsDocSummary | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  if (!id) return null;
  return {
    id,
    title: asString(record.title),
    revision: asNumber(record.revision),
    folderId: typeof record.folder_id === "string" ? record.folder_id : null,
  };
}

function parseDocSummaries(value: unknown): DocsDocSummary[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(parseDocSummary)
    .filter((entry): entry is DocsDocSummary => entry !== null);
}

function parseMaterial(value: unknown): DocsMaterial | null {
  const record = asRecord(value);
  if (!record) return null;
  const materialId = asString(record.material_id);
  const docTitle = asString(record.doc_title);
  if (!materialId && !docTitle) return null;
  return {
    docId: typeof record.doc_id === "string" && record.doc_id ? record.doc_id : null,
    docTitle,
    materialId,
    name: asString(record.name),
    status: asString(record.status),
    materialType: asString(record.material_type),
    source: asString(record.source),
    searchableText: asString(record.searchable_text),
    relatedRequirements: asStringArray(record.related_requirements),
  };
}

function parseEntry(value: unknown): DocsKnowledgeEntry | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  if (!id) return null;
  return {
    id,
    title: asString(record.title),
    content: asString(record.content),
    condition: asString(record.condition),
    action: asString(record.action),
    exception: asString(record.exception),
    flowSteps: asString(record.flow_steps),
    flowException: asString(record.flow_exception),
    constraintCategory: asString(record.constraint_category),
    constraintImpact: asString(record.constraint_impact),
    source: asString(record.source),
    relatedRequirements: asStringArray(record.related_requirements),
    status: asString(record.status),
    sourceDocIds: asStringArray(record.source_doc_ids),
    sourceMaterialIds: asStringArray(record.source_material_ids),
    line: asNumber(record.line),
    issues: asStringArray(record.issues),
  };
}

function parseCategory(value: unknown): DocsKnowledgeCategory | null {
  const record = asRecord(value);
  if (!record) return null;
  const key = asString(record.key);
  const prefix = asString(record.prefix);
  if (!key && !prefix) return null;
  const entries = Array.isArray(record.entries)
    ? record.entries
        .map(parseEntry)
        .filter((entry): entry is DocsKnowledgeEntry => entry !== null)
    : [];
  return {
    key,
    title: asString(record.title),
    prefix,
    documents: parseDocSummaries(record.documents),
    entries,
  };
}

function parseStageDoc(value: unknown): DocsStageDoc | null {
  const record = asRecord(value);
  if (!record) return null;
  const docTitle = asString(record.doc_title);
  const docId = typeof record.doc_id === "string" && record.doc_id ? record.doc_id : null;
  if (!docTitle && !docId) return null;
  const revision = record.revision;
  return {
    docId,
    docTitle,
    revision: typeof revision === "number" && Number.isFinite(revision) ? revision : null,
    category: asString(record.category),
    project: asString(record.project),
    relatedRequirements: asStringArray(record.related_requirements),
    versionNote: asString(record.version_note),
    sourceKnowledgeIds: asStringArray(record.source_knowledge_ids),
    parentRequirement: asString(record.parent_requirement),
    splitItem: asString(record.split_item),
    issues: asStringArray(record.issues),
  };
}

function parseIssue(value: unknown): DocsCatalogIssue | null {
  const record = asRecord(value);
  if (!record) return null;
  const message = asString(record.message);
  if (!message) return null;
  return {
    scope: asString(record.scope),
    docId: typeof record.doc_id === "string" ? record.doc_id : null,
    docTitle: typeof record.doc_title === "string" ? record.doc_title : null,
    entryId: typeof record.entry_id === "string" ? record.entry_id : null,
    message,
  };
}

function parseEntryChange(value: unknown): EntryChangeInfo | null {
  const record = asRecord(value);
  if (!record) return null;
  const change = asString(record.change);
  if (change !== "added" && change !== "revised" && change !== "unchanged") return null;
  return {
    change,
    docId: asString(record.doc_id),
    revision: asNumber(record.revision),
    versionNumber: asNumber(record.version_number),
    previousVersion: asNumber(record.previous_version),
    changedFields: asStringArray(record.changed_fields),
  };
}

/** Normalizes the server entry-change map used by the upstream ripple bar. */
export function parseDocsKnowledgeChanges(raw: unknown): DocsKnowledgeChanges | null {
  const record = asRecord(raw);
  if (!record) return null;
  const entriesRecord = asRecord(record.entries);
  const entries: Record<string, EntryChangeInfo> = {};
  if (entriesRecord) {
    for (const [id, value] of Object.entries(entriesRecord)) {
      const parsed = parseEntryChange(value);
      if (parsed) entries[id] = parsed;
    }
  }
  return { projectId: asString(record.project_id), entries };
}

/** Normalizes one knowledge-base API response. Returns null for a non-object body. */
export function parseDocsCatalog(raw: unknown): DocsCatalog | null {
  const record = asRecord(raw);
  if (!record) return null;
  const treeRecord = asRecord(record.tree) ?? {};
  const foldersRecord = asRecord(treeRecord.folders) ?? {};

  const materials = Array.isArray(record.materials)
    ? record.materials
        .map(parseMaterial)
        .filter((entry): entry is DocsMaterial => entry !== null)
    : [];
  const knowledge = Array.isArray(record.knowledge)
    ? record.knowledge
        .map(parseCategory)
        .filter((entry): entry is DocsKnowledgeCategory => entry !== null)
    : [];
  const stageDocs = Array.isArray(record.stage_docs)
    ? record.stage_docs
        .map(parseStageDoc)
        .filter((entry): entry is DocsStageDoc => entry !== null)
    : [];
  const validationIssues = Array.isArray(record.validation_issues)
    ? record.validation_issues
        .map(parseIssue)
        .filter((entry): entry is DocsCatalogIssue => entry !== null)
    : [];

  return {
    projectId: asString(record.project_id),
    projectName: asString(record.project_name),
    rootFolderTitle: asString(record.root_folder_title, "项目知识库"),
    exists: record.exists === true,
    tree: {
      rootFolder: parseFolderRef(treeRecord.root_folder, "项目知识库"),
      projectFolder: parseFolderRef(treeRecord.project_folder, "项目知识库"),
      folders: {
        materials: parseFolderRef(foldersRecord.materials, "01 原始素材"),
        knowledge: parseFolderRef(foldersRecord.knowledge, "02 业务知识"),
        stages: parseFolderRef(foldersRecord.stages, "03 阶段文档"),
        archive: parseFolderRef(foldersRecord.archive, "04 复盘归档"),
      },
      indexDoc: parseDocSummary(treeRecord.index_doc),
    },
    materials,
    knowledge,
    stageDocs,
    archiveDocs: parseDocSummaries(record.archive_docs),
    validationIssues,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether a stage doc belongs to the given requirement identifier. */
export function stageDocMatchesRequirement(doc: DocsStageDoc, requirementId: string): boolean {
  const wanted = requirementId.trim().toUpperCase();
  if (!wanted) return false;
  if (doc.relatedRequirements.some((entry) => entry.trim().toUpperCase() === wanted)) return true;
  if ((doc.splitItem ?? "").trim().toUpperCase() === wanted) return true;
  if ((doc.parentRequirement ?? "").trim().toUpperCase() === wanted) return false;
  const title = doc.docTitle.toUpperCase();
  return new RegExp(`(?:^|[^A-Z0-9_-])${escapeRegExp(wanted)}(?=$|[^A-Z0-9_-])`).test(title);
}

export function stageDocsForCategory(
  stageDocs: readonly DocsStageDoc[],
  category: string,
): DocsStageDoc[] {
  return stageDocs.filter((doc) => doc.category.trim() === category.trim());
}

export function filterStageDocs(
  stageDocs: readonly DocsStageDoc[],
  category: StageDocCategory | "全部",
): DocsStageDoc[] {
  if (category === "全部") return [...stageDocs];
  return stageDocsForCategory(stageDocs, category);
}

/** The newest stage doc of a category related to the requirement. */
export function stageDocForRequirement(
  stageDocs: readonly DocsStageDoc[],
  requirementId: string,
  category: string,
): DocsStageDoc | null {
  const matches = stageDocsForCategory(stageDocs, category).filter((doc) =>
    stageDocMatchesRequirement(doc, requirementId),
  );
  if (matches.length === 0) return null;
  return [...matches].sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0))[0]!;
}

export function stageDocById(
  stageDocs: readonly DocsStageDoc[],
  docId: string | null | undefined,
): DocsStageDoc | null {
  if (!docId) return null;
  return stageDocs.find((doc) => doc.docId === docId) ?? null;
}

export interface StageCategoryCount {
  category: StageDocCategory;
  count: number;
}

export function stageCategoryCounts(stageDocs: readonly DocsStageDoc[]): StageCategoryCount[] {
  return STAGE_DOC_CATEGORIES.map((category) => ({
    category,
    count: stageDocsForCategory(stageDocs, category).length,
  }));
}

function joinIdList(values: readonly string[]): string {
  const cleaned = values.map((value) => value.trim()).filter(Boolean);
  return cleaned.length > 0 ? [...new Set(cleaned)].join("、") : "无";
}

export function splitIdList(value: string): string[] {
  return value
    .split(/[、,，\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export interface StageDocInput {
  title: string;
  project: string;
  relatedRequirements: readonly string[];
  category: StageDocCategory;
  versionNote: string;
  sourceKnowledgeIds: readonly string[];
  body?: string;
  /** Optional parent L0 requirement identifier recorded for an L1 stage doc. */
  parentRequirement?: string;
  /** Optional split-item (L1 requirement) identifier recorded for an L1 stage doc. */
  splitItem?: string;
  /** Optional upstream PRD REQ identifiers recorded in the metadata header. */
  sourceRequirementIds?: readonly string[];
  /** Optional generation method recorded in the metadata header (e.g. AI 草稿). */
  generationMethod?: string;
  /** Optional draft source recorded in the metadata header (模板拼装 / AI 模型生成). */
  draftSource?: string;
  /** Optional upstream revision trail recorded in the metadata header. */
  upstreamRevision?: string;
}

/**
 * Renders the metadata header and body of a `03 阶段文档` doc, matching
 * `knowledgebase.BuildStageDoc` on the server.
 */
export function buildStageDocContent(input: StageDocInput): string {
  const version = input.versionNote.trim() || "v1";
  const body = (input.body ?? "").trim() || "<!-- 填写本阶段产物正文 -->";
  const lines = [
    `- 项目：${input.project.trim()}`,
    `- 关联需求：${joinIdList(input.relatedRequirements)}`,
  ];
  if (input.parentRequirement?.trim()) {
    lines.push(`- 父需求：${input.parentRequirement.trim()}`);
  }
  if (input.splitItem?.trim()) {
    lines.push(`- 拆分项：${input.splitItem.trim()}`);
  }
  lines.push(
    `- 文档类型：${input.category}`,
    `- 状态/版本说明：${version}`,
    `- 来源知识条目：${joinIdList(input.sourceKnowledgeIds)}`,
  );
  if (input.sourceRequirementIds && input.sourceRequirementIds.length > 0) {
    lines.push(`- 来源 REQ：${joinIdList(input.sourceRequirementIds)}`);
  }
  if (input.upstreamRevision?.trim()) {
    lines.push(`- 上游 revision：${input.upstreamRevision.trim()}`);
  }
  if (input.generationMethod?.trim()) {
    lines.push(`- 生成方式：${input.generationMethod.trim()}`);
  }
  if (input.draftSource?.trim()) {
    lines.push(`- 草稿来源：${input.draftSource.trim()}`);
  }
  lines.push("", "## 正文", "", body, "");
  return lines.join("\n");
}

function replaceHeaderField(content: string, field: string, value: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const prefix = new RegExp(`^\\s*-\\s*${field}\\s*[：:]`);
  const index = lines.findIndex((line) => prefix.test(line));
  const nextLine = `- ${field}：${value}`;
  if (index >= 0) {
    lines[index] = nextLine;
    return lines.join("\n");
  }
  return `${nextLine}\n${normalized}`;
}

/** Adds knowledge-entry IDs to a stage doc's `来源知识条目` header field. */
export function appendStageDocSourceKnowledgeIds(
  content: string,
  entryIds: readonly string[],
): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const match = /^\s*-\s*来源知识条目\s*[：:]\s*(.*)$/m.exec(normalized);
  const existing = match ? splitIdList(match[1] ?? "") : [];
  const merged = [...existing];
  for (const id of entryIds) {
    const trimmed = id.trim();
    if (trimmed && !merged.includes(trimmed)) merged.push(trimmed);
  }
  return replaceHeaderField(content, "来源知识条目", joinIdList(merged));
}

/** Append-only reference of a knowledge entry ID to a stage doc content. */
export function withStageDocSourceKnowledgeRef(content: string, entryId: string): string {
  return appendStageDocSourceKnowledgeIds(content, [entryId]);
}

export interface ArtifactDocRef {
  id: string;
  title: string;
}

/**
 * Registers one analysis artifact on the root requirement issue. The
 * `pipeline:artifact` marker plus doc mention is what the server
 * `requirementmgmt.ReadFlowMarkers` reads for gate artifact checks.
 */
export function artifactRegistrationComment(
  kind: AnalysisArtifactKind,
  doc: ArtifactDocRef,
): string {
  const config = artifactConfig(kind);
  return [
    "/note",
    `<!-- pipeline:artifact stage=${config.stage} kind=${kind} -->`,
    "",
    `${config.label}：[${doc.title.trim() || config.label}](mention://doc/${doc.id})`,
  ].join("\n");
}

export function isOpenQuestion(entry: Pick<DocsKnowledgeEntry, "id">): boolean {
  return entry.id.toUpperCase().startsWith(`${OPEN_QUESTION_PREFIX}-`);
}

export function allKnowledgeEntries(catalog: DocsCatalog | null): DocsKnowledgeEntry[] {
  if (!catalog) return [];
  return catalog.knowledge.flatMap((category) => category.entries);
}

export function openQuestions(catalog: DocsCatalog | null): DocsKnowledgeEntry[] {
  return allKnowledgeEntries(catalog)
    .filter((entry) => isOpenQuestion(entry) && entry.status !== "已废弃")
    .sort((left, right) => {
      if (left.status === right.status) return left.id.localeCompare(right.id);
      if (left.status === "待确认") return -1;
      if (right.status === "待确认") return 1;
      return left.id.localeCompare(right.id);
    });
}

export function categoryForEntry(
  catalog: DocsCatalog | null,
  entryId: string,
): DocsKnowledgeCategory | null {
  if (!catalog) return null;
  for (const category of catalog.knowledge) {
    if (category.entries.some((entry) => entry.id === entryId)) return category;
  }
  const prefix = entryId.split("-")[0]?.toUpperCase() ?? "";
  return catalog.knowledge.find((category) => category.prefix.toUpperCase() === prefix) ?? null;
}

export function knowledgeLinkedToRequirement(
  catalog: DocsCatalog | null,
  requirementId: string,
): DocsKnowledgeEntry[] {
  const wanted = requirementId.trim().toUpperCase();
  if (!catalog || !wanted) return [];
  const sourcePattern = new RegExp(`(?:^|[^A-Z0-9_-])${escapeRegExp(wanted)}(?=$|[^A-Z0-9_-])`);
  return allKnowledgeEntries(catalog).filter(
    (entry) =>
      entry.relatedRequirements.some((id) => id.trim().toUpperCase() === wanted) ||
      sourcePattern.test(entry.source.toUpperCase()),
  );
}

function maxNumericSuffix(ids: readonly string[], prefix: string): number {
  const upper = prefix.toUpperCase();
  const head = `${upper}-`;
  let max = 0;
  for (const raw of ids) {
    const id = raw.trim().toUpperCase();
    if (!id.startsWith(head)) continue;
    const suffix = id.slice(head.length);
    if (!/^\d{3,}$/.test(suffix)) continue;
    const value = Number.parseInt(suffix, 10);
    if (Number.isFinite(value) && value > max) max = value;
  }
  return max;
}

export function nextKnowledgeId(prefix: string, existingIds: readonly string[]): string {
  const upper = prefix.trim().toUpperCase();
  return `${upper}-${String(maxNumericSuffix(existingIds, upper) + 1).padStart(3, "0")}`;
}

export function nextEntryIdForCategory(
  catalog: DocsCatalog | null,
  category: DocsKnowledgeCategory,
): string {
  const existing = catalog
    ? catalog.knowledge.flatMap((entry) => entry.entries.map((item) => item.id))
    : [];
  return nextKnowledgeId(category.prefix, existing);
}

export interface KnowledgeEntryDraft {
  id: string;
  title: string;
  content: string;
  source: string;
  relatedRequirements: readonly string[];
  status: string;
}

export function renderKnowledgeEntry(entry: KnowledgeEntryDraft): string {
  return [
    `### ${entry.id.trim()} ${entry.title.trim()}`,
    `- 标题：${entry.title.trim()}`,
    `- 内容：${entry.content.trim()}`,
    `- 来源：${entry.source.trim()}`,
    `- 关联需求：${joinIdList(entry.relatedRequirements)}`,
    `- 状态：${entry.status.trim() || "待确认"}`,
  ].join("\n");
}

const ENTRY_HEADING = /^###\s+(\S+)(?:\s+.*)?$/;

export function hasKnowledgeEntry(content: string, entryId: string): boolean {
  const wanted = entryId.trim();
  return content
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .some((line) => {
      const match = ENTRY_HEADING.exec(line.trim());
      return match?.[1] === wanted;
    });
}

/**
 * Replaces the `### <id> ...` block in a knowledge doc, or appends the entry.
 * Text outside entry blocks (the doc title and prose) is preserved.
 */
export function upsertKnowledgeEntry(content: string, entry: KnowledgeEntryDraft): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const rendered = renderKnowledgeEntry(entry).split("\n");
  const wanted = entry.id.trim();
  const start = lines.findIndex((line) => {
    const match = ENTRY_HEADING.exec(line.trim());
    return match?.[1] === wanted;
  });
  if (start >= 0) {
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      const trimmed = lines[index]!.trim();
      if (!trimmed || /^[-*+]\s+/.test(trimmed)) continue;
      end = index;
      break;
    }
    const before = lines.slice(0, start);
    const after = lines.slice(end);
    const merged = after.length > 0 ? [...before, ...rendered, "", ...after] : [...before, ...rendered];
    return `${merged.join("\n").trimEnd()}\n`;
  }
  const base = normalized.trimEnd();
  return base ? `${base}\n\n${rendered.join("\n")}\n` : `${rendered.join("\n")}\n`;
}

/** One-line source trail for an analysis write-back: requirement + PRD link. */
export function analysisSourceRefs(
  requirementId: string,
  prd: ArtifactDocRef | null,
): string[] {
  const refs = [`需求：${requirementId.trim()}`];
  if (prd) {
    refs.push(`PRD：[${(prd.title || "PRD").trim()}](mention://doc/${prd.id})`);
  }
  return refs;
}

/**
 * Merges new source links into an existing entry's 来源 without dropping the
 * links it already carried (materials, knowledge docs, earlier requirements).
 */
export function mergeKnowledgeSource(existing: string, additions: readonly string[]): string {
  const current = existing.trim();
  const parts = current ? current.split(/[；;]/).map((part) => part.trim()).filter(Boolean) : [];
  for (const raw of additions) {
    const addition = raw.trim();
    if (!addition) continue;
    if (parts.some((part) => part === addition || part.includes(addition))) continue;
    parts.push(addition);
  }
  return parts.join("；");
}

export function categoryDocForWriteback(category: DocsKnowledgeCategory): DocsDocSummary | null {
  return category.documents.find((doc) => doc.id) ?? null;
}

/** Parses UED slot headings and their bullet items from a UED doc body. */
export interface UedSlot {
  heading: string;
  items: readonly string[];
}

export function uedSlotsFromContent(content: string | null | undefined): UedSlot[] {
  const text = content?.replace(/\r\n?/g, "\n") ?? "";
  const slots: { heading: string; items: string[] }[] = [];
  let current: { heading: string; items: string[] } | null = null;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    const heading = /^##\s+(.*)$/.exec(line);
    if (heading) {
      const title = heading[1]!.trim();
      if (title === "正文") {
        current = null;
        continue;
      }
      current = { heading: title, items: [] };
      slots.push(current);
      continue;
    }
    if (!current) continue;
    if (!line) continue;
    const bullet = /^(?:[-*+]|\d+[.)、])\s+(.+)$/.exec(line);
    const item = (bullet?.[1] ?? line).trim();
    if (item && !item.startsWith("<!--")) current.items.push(item);
  }
  return slots.map((slot) => ({ heading: slot.heading, items: slot.items }));
}

export interface DocsCatalogSummary {
  stageDocs: number;
  knowledgeEntries: number;
  openQuestions: number;
  pendingOpenQuestions: number;
}

export function docsCatalogSummary(catalog: DocsCatalog | null): DocsCatalogSummary {
  if (!catalog) {
    return { stageDocs: 0, knowledgeEntries: 0, openQuestions: 0, pendingOpenQuestions: 0 };
  }
  const entries = allKnowledgeEntries(catalog);
  const open = entries.filter((entry) => isOpenQuestion(entry) && entry.status !== "已废弃");
  return {
    stageDocs: catalog.stageDocs.length,
    knowledgeEntries: entries.length,
    openQuestions: open.length,
    pendingOpenQuestions: open.filter((entry) => entry.status !== "已确认").length,
  };
}

export const PRIORITY_OPTIONS: readonly { value: IssuePriority; label: string }[] = [
  { value: "urgent", label: "紧急" },
  { value: "high", label: "高" },
  { value: "medium", label: "中" },
  { value: "low", label: "低" },
  { value: "none", label: "无" },
];

/**
 * Initial column for a new candidate requirement. Lifecycle only classifies
 * `station_1` / `todo` / `backlog` as candidate, so workflows without
 * `station_1` start in `todo` instead of a custom middle column that would
 * make the candidate vanish from the research slice. When the workflow lists
 * the parking column, the candidate waits in the pool (backlog) instead of
 * starting an agent on 待办.
 */
export function candidateInitialStatus(
  middleKeys: readonly string[],
  hasBacklog = false,
): string {
  if (middleKeys.includes("station_1")) return "station_1";
  if (hasBacklog) return "backlog";
  if (middleKeys.length > 0) return "todo";
  return "backlog";
}

/**
 * Approximate next analysis gate from the requirement's workflow column.
 * Gate approvals advance the issue to the gate column (gate_2 … gate_5); the
 * seeded stations before each gate map to that gate.
 */
export function nextGateForStatus(statusKey: string | null | undefined): AnalysisGateId | null {
  const key = (statusKey ?? "").trim();
  if (key === "gate_5") return null;
  if (key === "gate_2" || key === "station_3") return "gate_3";
  if (key === "gate_3" || key === "station_4") return "gate_4";
  if (key === "gate_4" || key === "station_5") return "gate_5";
  return "gate_2";
}
