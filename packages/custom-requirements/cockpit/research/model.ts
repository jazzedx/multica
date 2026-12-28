import type { IssuePriority } from "@multica/core/types";
import {
  attachmentDownloadPath,
  attachmentIdFromDownloadURL,
  attachmentIdFromLocalUploadURL,
} from "@multica/core/types/attachment-url";
import { RESEARCH_COPY } from "./copy";

/**
 * MULT-93 pure model for the research workbench: projects the server's
 * knowledge-base catalog JSON into a defensive shape and owns the document
 * conventions (`01 原始素材`, `02 业务知识`, `MAT-NNN`, `<PREFIX>-NNN`) that
 * the workbench writes through the existing doc API.
 */

export const MATERIAL_TYPES = [
  "访谈纪要",
  "截图或图片",
  "音视频",
  "PDF",
  "规则表或表格",
  "项目背景",
  "其他",
] as const;
export type MaterialType = (typeof MATERIAL_TYPES)[number];

export const MATERIAL_STATUSES = ["待处理", "处理中", "已处理"] as const;

export const KNOWLEDGE_ENTRY_STATUSES = ["待确认", "已确认", "已废弃"] as const;
export type KnowledgeEntryStatus = (typeof KNOWLEDGE_ENTRY_STATUSES)[number];

export const OPEN_QUESTION_PREFIX = "OQ";

/** Stage-doc category and title prefix of the research follow-up list (VTX-352). */
export const FOLLOW_UP_DOC_CATEGORY = "追问清单";
export const FOLLOW_UP_DOC_TITLE_PREFIX = "追问清单 - ";

export interface KnowledgeFolderRef {
  id: string | null;
  title: string;
  parentId: string | null;
  exists: boolean;
}

export interface KnowledgeDocSummary {
  id: string;
  title: string;
  revision: number;
  folderId: string | null;
}

/** One `03 阶段文档` entry parsed from the project knowledge-base catalog. */
export interface ResearchStageDoc {
  docId: string | null;
  docTitle: string;
  revision: number | null;
  category: string;
  project: string;
  relatedRequirements: readonly string[];
  versionNote: string;
  sourceKnowledgeIds: readonly string[];
  issues: readonly string[];
}

export interface KnowledgeBaseTree {
  rootFolder: KnowledgeFolderRef;
  projectFolder: KnowledgeFolderRef;
  folders: {
    materials: KnowledgeFolderRef;
    knowledge: KnowledgeFolderRef;
    stages: KnowledgeFolderRef;
    archive: KnowledgeFolderRef;
  };
  indexDoc: KnowledgeDocSummary | null;
}

export interface MaterialAttachment {
  name: string;
  url: string;
}

/**
 * Resolve a persisted material attachment link for the browser. New uploads
 * persist the durable attachment download path; historical `/uploads/...`
 * storage links are rewritten to the authenticated endpoint by attachment id.
 */
export function materialAttachmentHref(url: string): string {
  const id = attachmentIdFromLocalUploadURL(url);
  return id ? attachmentDownloadPath(id) : url;
}

const WORKSPACE_STORAGE_ATTACHMENT_RE =
  /^(?:\/uploads)?\/workspaces\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.[a-z0-9]+)?$/i;

/** Resolves a persisted material attachment link to its downloadable attachment id. */
export function materialAttachmentId(url: string): string | undefined {
  const direct = attachmentIdFromLocalUploadURL(url) ?? attachmentIdFromDownloadURL(url);
  if (direct) return direct;
  let path = url.split(/[?#]/, 1)[0] ?? "";
  if (/^https?:\/\//i.test(url)) {
    try {
      path = new URL(url).pathname;
    } catch {
      return undefined;
    }
  }
  return WORKSPACE_STORAGE_ATTACHMENT_RE.exec(path)?.[1];
}

export interface KnowledgeBaseMaterial {
  docId: string | null;
  docTitle: string;
  revision: number | null;
  materialId: string;
  name: string;
  materialType: string;
  source: string;
  collectedAt: string;
  relatedRequirements: readonly string[];
  status: string;
  sourceDocIds: readonly string[];
  searchableText: string;
  attachments: readonly MaterialAttachment[];
  issues: readonly string[];
  /** Server-derived extraction flag; null when an older server omits it. */
  extracted: boolean | null;
  extractedEntryIds: readonly string[];
  /** Evidence-layer parse state (导入中 / 解析中 / 已解析 / 解析失败); "" means legacy parsed. */
  parseStatus?: string;
  parseProgress?: number;
  parseError?: string;
  parseMethod?: string;
  parseUpdatedAt?: string;
  topics?: readonly string[];
  speaker?: string;
  originalSource?: string;
  /** Optional paragraph-level evidence metadata stored in the material header. */
  paragraphMeta?: readonly MaterialParagraphMeta[];
  /** Original text is immutable; old servers omit this and default to readonly. */
  originalReadonly?: boolean;
}

export const MATERIAL_READONLY_LABEL = "原文只读";
export const MATERIAL_READONLY_VALUE = "是";

export interface MaterialParagraphMeta {
  anchor: string;
  source?: string;
  collectedAt?: string;
  speaker?: string;
  role?: string;
  position?: string;
}

const PARAGRAPH_ANCHOR_RE = /^p-\d{2,}$/;
const PARAGRAPH_META_DELIMITERS = /[；;\r\n]+/g;

/** Server-parsed values are already clean; only trim and keep their content intact. */
function parseParagraphMetaValue(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim();
}

/** Written values must not break the `；` / newline separators; keep `=` inside values. */
function sanitizeParagraphMetaWriteValue(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(PARAGRAPH_META_DELIMITERS, "，").trim();
}

/** Tolerant parser for persisted paragraph metadata entries; malformed items are dropped. */
export function parseMaterialParagraphMeta(value: unknown): MaterialParagraphMeta[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: MaterialParagraphMeta[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const anchor = asString(record.anchor).trim().toLowerCase();
    if (!PARAGRAPH_ANCHOR_RE.test(anchor) || seen.has(anchor)) continue;
    const entry: MaterialParagraphMeta = { anchor };
    const source = parseParagraphMetaValue(record.source);
    const collectedAt = parseParagraphMetaValue(
      record.collected_at ?? record.collectedAt,
    );
    const speaker = parseParagraphMetaValue(record.speaker);
    const role = parseParagraphMetaValue(record.role);
    const position = parseParagraphMetaValue(record.position);
    if (source) entry.source = source;
    if (collectedAt) entry.collectedAt = collectedAt;
    if (speaker) entry.speaker = speaker;
    if (role) entry.role = role;
    if (position) entry.position = position;
    seen.add(anchor);
    result.push(entry);
  }
  return result;
}

/** Render one `段落元信息` front-matter line; returns "" when nothing is set. */
export function formatMaterialParagraphMetaLine(meta: MaterialParagraphMeta): string {
  const anchor = meta.anchor.trim().toLowerCase();
  if (!PARAGRAPH_ANCHOR_RE.test(anchor)) return "";
  const parts: string[] = [];
  const push = (label: string, value: string | undefined) => {
    const clean = sanitizeParagraphMetaWriteValue(value);
    if (clean) parts.push(`${label}=${clean}`);
  };
  push("来源", meta.source);
  push("时间", meta.collectedAt);
  push("发言人", meta.speaker);
  push("角色", meta.role);
  push("位置", meta.position);
  if (parts.length === 0) return "";
  return `- 段落元信息：${anchor} ${parts.join("；")}`;
}

/**
 * Rewrite `段落元信息` header lines without touching the body below the first
 * `## ` heading. An empty list removes any existing lines.
 */
export function applyMaterialParagraphMeta(
  content: string,
  entries: readonly MaterialParagraphMeta[],
): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let bodyStart = lines.findIndex((line) => /^##\s+/.test(line.trim()));
  if (bodyStart < 0) bodyStart = lines.length;
  const header = lines
    .slice(0, bodyStart)
    .filter((line) => !/^(?:[-*]\s+)?段落元信息\s*[：:]/.test(line.trim()));
  const body = lines.slice(bodyStart);
  const seen = new Set<string>();
  const metaLines: string[] = [];
  const sorted = [...entries]
    .map((entry) => ({ ...entry, anchor: entry.anchor.trim().toLowerCase() }))
    .filter((entry) => PARAGRAPH_ANCHOR_RE.test(entry.anchor))
    .sort((a, b) => a.anchor.localeCompare(b.anchor));
  for (const entry of sorted) {
    if (seen.has(entry.anchor)) continue;
    const line = formatMaterialParagraphMetaLine(entry);
    if (!line) continue;
    seen.add(entry.anchor);
    metaLines.push(line);
  }
  if (metaLines.length > 0) {
    let insertAt = header.length;
    while (insertAt > 0 && header[insertAt - 1]!.trim() === "") insertAt -= 1;
    header.splice(insertAt, 0, ...metaLines);
  }
  return [...header, ...body].join("\n");
}

/** One line of a knowledge page's 变更记录. */
export interface KnowledgeChangeRecord {
  at: string;
  actor: string;
  action: string;
  summary: string;
}

export interface KnowledgeBaseEntry {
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
  arbitration: string;
  arbitratedAt: string;
  /** Optional conflict note (set by mark_conflict); absent when unset. */
  conflict?: string;
  confirmedBy: string;
  confirmedAt: string;
  confirmedRevision: number;
  /** 二级类型 (系统 / 数据对象 on 业务流程, 风险 on 痛点与目标); "" when unset. */
  secondaryType: string;
  /** 流程阶段 (AS-IS / TO-BE) on business-process pages; "" when unset. */
  flowStage: string;
  keyPoints: readonly string[];
  details: string;
  evidenceRefs: readonly string[];
  owner: string;
  updatedAt: string;
  changeLog: readonly KnowledgeChangeRecord[];
  source: string;
  relatedRequirements: readonly string[];
  status: string;
  sourceDocIds: readonly string[];
  sourceMaterialIds: readonly string[];
  line: number;
  issues: readonly string[];
}

export interface EntryChangeInfo {
  change: "added" | "revised" | "unchanged" | "conflict";
  docId: string;
  revision: number;
  versionNumber: number;
  previousVersion: number;
  changedFields: readonly string[];
  /**
   * Explicit server conflict signal. Either `change === "conflict"` or
   * `conflict: true` means a real conflict; a revision alone never does.
   */
  conflict?: boolean;
  conflictReason?: string;
  /** Previous-version entry snapshot for revised/conflict entries (absent on old servers). */
  previous?: KnowledgeBaseEntry | null;
}

export interface KnowledgeBaseChanges {
  projectId: string;
  entries: Readonly<Record<string, EntryChangeInfo>>;
}

export type KnowledgeEntryAction = "upsert" | "confirm" | "unconfirm" | "deprecate" | "arbitrate" | "mark_conflict";

export interface ConfirmationSheetResult {
  docId: string;
  docTitle: string;
  created: boolean;
  updated: boolean;
  entryCount: number;
}

export interface KnowledgeBaseCategory {
  key: string;
  title: string;
  prefix: string;
  documents: readonly KnowledgeDocSummary[];
  entries: readonly KnowledgeBaseEntry[];
}

export interface KnowledgeBaseCatalogIssue {
  scope: string;
  docId: string | null;
  docTitle: string | null;
  entryId: string | null;
  message: string;
}

export interface ProjectKnowledgeBase {
  projectId: string;
  projectName: string;
  rootFolderTitle: string;
  exists: boolean;
  tree: KnowledgeBaseTree;
  materials: readonly KnowledgeBaseMaterial[];
  knowledge: readonly KnowledgeBaseCategory[];
  /** Dual-sign archive docs in `04 复盘归档` (business + engineering). */
  archiveDocs: readonly KnowledgeDocSummary[];
  /** Parsed docs under `03 阶段文档`, including research-owned outputs. */
  stageDocs: readonly ResearchStageDoc[];
  validationIssues: readonly KnowledgeBaseCatalogIssue[];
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

function parseFolderRef(value: unknown, fallbackTitle: string): KnowledgeFolderRef {
  const record = asRecord(value) ?? {};
  const id = typeof record.id === "string" && record.id.trim() ? record.id : null;
  return {
    id,
    title: asString(record.title, fallbackTitle) || fallbackTitle,
    parentId: typeof record.parent_id === "string" && record.parent_id ? record.parent_id : null,
    exists: typeof record.exists === "boolean" ? record.exists : Boolean(id),
  };
}

function parseDocSummary(value: unknown): KnowledgeDocSummary | null {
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

function parseDocSummaries(value: unknown): KnowledgeDocSummary[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(parseDocSummary)
    .filter((entry): entry is KnowledgeDocSummary => entry !== null);
}

function parseAttachments(value: unknown): MaterialAttachment[] {
  if (!Array.isArray(value)) return [];
  const result: MaterialAttachment[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const name = asString(record.name).trim();
    const url = asString(record.url).trim();
    if (name && url) result.push({ name, url });
  }
  return result;
}

function parseMaterial(value: unknown): KnowledgeBaseMaterial | null {
  const record = asRecord(value);
  if (!record) return null;
  const materialId = asString(record.material_id);
  const docTitle = asString(record.doc_title);
  if (!materialId && !docTitle) return null;
  const revision = record.revision;
  return {
    docId: typeof record.doc_id === "string" && record.doc_id ? record.doc_id : null,
    docTitle,
    revision: typeof revision === "number" && Number.isFinite(revision) ? revision : null,
    materialId,
    name: asString(record.name),
    materialType: asString(record.material_type),
    source: asString(record.source),
    collectedAt: asString(record.collected_at),
    relatedRequirements: asStringArray(record.related_requirements),
    status: asString(record.status),
    sourceDocIds: asStringArray(record.source_doc_ids),
    searchableText: asString(record.searchable_text).replace(/<!--[\s\S]*?-->/g, "").trim(),
    attachments: parseAttachments(record.attachments),
    issues: asStringArray(record.issues),
    extracted: typeof record.extracted === "boolean" ? record.extracted : null,
    extractedEntryIds: asStringArray(record.extracted_entry_ids),
    parseStatus: asString(record.parse_status),
    parseProgress: asNumber(record.parse_progress),
    parseError: asString(record.parse_error),
    parseMethod: asString(record.parse_method),
    parseUpdatedAt: asString(record.parse_updated_at),
    topics: asStringArray(record.topics),
    speaker: asString(record.speaker),
    originalSource: asString(record.original_source),
    paragraphMeta: parseMaterialParagraphMeta(record.paragraph_meta),
    originalReadonly:
      typeof record.original_readonly === "boolean" ? record.original_readonly : true,
  };
}

function parseEntry(value: unknown): KnowledgeBaseEntry | null {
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
    arbitration: asString(record.arbitration),
    arbitratedAt: asString(record.arbitrated_at),
    conflict: asString(record.conflict),
    confirmedBy: asString(record.confirmed_by),
    confirmedAt: asString(record.confirmed_at),
    confirmedRevision: asNumber(record.confirmed_revision),
    secondaryType: asString(record.secondary_type),
    flowStage: asString(record.flow_stage),
    keyPoints: asStringArray(record.key_points),
    details: asString(record.details),
    evidenceRefs: asStringArray(record.evidence_refs),
    owner: asString(record.owner),
    updatedAt: asString(record.updated_at),
    changeLog: parseKnowledgeChangeLog(record.change_log),
    source: asString(record.source),
    relatedRequirements: asStringArray(record.related_requirements),
    status: asString(record.status),
    sourceDocIds: asStringArray(record.source_doc_ids),
    sourceMaterialIds: asStringArray(record.source_material_ids),
    line: asNumber(record.line),
    issues: asStringArray(record.issues),
  };
}

/** Reads a `change_log` list, skipping malformed records. */
function parseKnowledgeChangeLog(value: unknown): KnowledgeChangeRecord[] {
  if (!Array.isArray(value)) return [];
  const records: KnowledgeChangeRecord[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const at = asString(record.at).trim();
    const actor = asString(record.actor).trim();
    const action = asString(record.action).trim();
    const summary = asString(record.summary).trim();
    if (!at && !actor && !action && !summary) continue;
    records.push({ at, actor, action, summary });
  }
  return records;
}

export function parseKnowledgeBaseChanges(raw: unknown): KnowledgeBaseChanges | null {
  const record = asRecord(raw);
  if (!record) return null;
  const entries: Record<string, EntryChangeInfo> = {};
  const rawEntries = asRecord(record.entries);
  if (rawEntries) {
    for (const [id, value] of Object.entries(rawEntries)) {
      const item = asRecord(value);
      if (!item || !id) continue;
      const change = asString(item.change);
      if (change !== "added" && change !== "revised" && change !== "unchanged" && change !== "conflict") continue;
      const previousRecord = asRecord(item.previous);
      const previous = previousRecord
        ? parseEntry({ ...previousRecord, id: asString(previousRecord.id, id) })
        : null;
      const conflict = change === "conflict" || item.conflict === true;
      const info: EntryChangeInfo = {
        change,
        docId: asString(item.doc_id),
        revision: asNumber(item.revision),
        versionNumber: asNumber(item.version_number),
        previousVersion: asNumber(item.previous_version),
        changedFields: asStringArray(item.changed_fields),
      };
      if (conflict) {
        info.conflict = true;
        const reason = (asString(item.conflict_reason) || asString(item.conflictReason)).trim();
        if (reason) info.conflictReason = reason;
      }
      if (previous) info.previous = previous;
      entries[id] = info;
    }
  }
  return { projectId: asString(record.project_id), entries };
}

export function parseConfirmationSheetResult(raw: unknown): ConfirmationSheetResult | null {
  const record = asRecord(raw);
  if (!record) return null;
  const doc = asRecord(record.doc) ?? {};
  const docId = asString(doc.id);
  const docTitle = asString(doc.title);
  if (!docId && !docTitle) return null;
  return {
    docId,
    docTitle,
    created: record.created === true,
    updated: record.updated === true,
    entryCount: asNumber(record.entry_count),
  };
}

function parseCategory(value: unknown): KnowledgeBaseCategory | null {
  const record = asRecord(value);
  if (!record) return null;
  const key = asString(record.key);
  const prefix = asString(record.prefix);
  if (!key && !prefix) return null;
  const entries = Array.isArray(record.entries)
    ? record.entries
        .map(parseEntry)
        .filter((entry): entry is KnowledgeBaseEntry => entry !== null)
    : [];
  return {
    key,
    title: asString(record.title),
    prefix,
    documents: parseDocSummaries(record.documents),
    entries,
  };
}

function parseIssue(value: unknown): KnowledgeBaseCatalogIssue | null {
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

/** Normalizes one knowledge-base API response. Returns null for a non-object body. */
function parseStageDoc(value: unknown): ResearchStageDoc | null {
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
    issues: asStringArray(record.issues),
  };
}

export function parseKnowledgeBase(raw: unknown): ProjectKnowledgeBase | null {
  const record = asRecord(raw);
  if (!record) return null;
  const treeRecord = asRecord(record.tree) ?? {};
  const foldersRecord = asRecord(treeRecord.folders) ?? {};

  const materials = Array.isArray(record.materials)
    ? record.materials
        .map(parseMaterial)
        .filter((entry): entry is KnowledgeBaseMaterial => entry !== null)
    : [];
  const knowledge = Array.isArray(record.knowledge)
    ? record.knowledge
        .map(parseCategory)
        .filter((entry): entry is KnowledgeBaseCategory => entry !== null)
    : [];
  const validationIssues = Array.isArray(record.validation_issues)
    ? record.validation_issues
        .map(parseIssue)
        .filter((entry): entry is KnowledgeBaseCatalogIssue => entry !== null)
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
    archiveDocs: parseDocSummaries(record.archive_docs),
    stageDocs: Array.isArray(record.stage_docs)
      ? record.stage_docs
          .map(parseStageDoc)
          .filter((entry): entry is ResearchStageDoc => entry !== null)
      : [],
    validationIssues,
  };
}

export interface KnowledgeBaseSummary {
  materials: number;
  knowledgeEntries: number;
  pendingOpenQuestions: number;
  openQuestions: number;
}

export function knowledgeBaseSummary(catalog: ProjectKnowledgeBase | null): KnowledgeBaseSummary {
  if (!catalog) {
    return { materials: 0, knowledgeEntries: 0, pendingOpenQuestions: 0, openQuestions: 0 };
  }
  let knowledgeEntries = 0;
  let pendingOpenQuestions = 0;
  let openQuestions = 0;
  for (const category of catalog.knowledge) {
    knowledgeEntries += category.entries.length;
    for (const entry of category.entries) {
      if (isOpenQuestion(entry) && entry.status !== "已废弃") {
        openQuestions += 1;
        if (entry.status !== "已确认") pendingOpenQuestions += 1;
      }
    }
  }
  return {
    materials: catalog.materials.length,
    knowledgeEntries,
    pendingOpenQuestions,
    openQuestions,
  };
}

export function isOpenQuestion(entry: Pick<KnowledgeBaseEntry, "id">): boolean {
  return entry.id.toUpperCase().startsWith(`${OPEN_QUESTION_PREFIX}-`);
}

/** All non-deprecated `OQ-` entries, pending first. */
export function openQuestions(catalog: ProjectKnowledgeBase | null): KnowledgeBaseEntry[] {
  if (!catalog) return [];
  const entries = catalog.knowledge.flatMap((category) => category.entries);
  return entries
    .filter((entry) => isOpenQuestion(entry) && entry.status !== "已废弃")
    .sort((left, right) => {
      if (left.status === right.status) return left.id.localeCompare(right.id);
      if (left.status === "待确认") return -1;
      if (right.status === "待确认") return 1;
      return left.id.localeCompare(right.id);
    });
}

/** Knowledge entries whose 来源 names the material, or that cite it as a source or evidence backlink. */
export function knowledgeLinkedToMaterial(
  catalog: ProjectKnowledgeBase | null,
  materialId: string,
): KnowledgeBaseEntry[] {
  if (!catalog || !materialId) return [];
  const wanted = materialId.trim().toUpperCase();
  if (!wanted) return [];
  const refPrefix = `${wanted}#`;
  const linked: KnowledgeBaseEntry[] = [];
  for (const category of catalog.knowledge) {
    for (const entry of category.entries) {
      const named =
        entry.sourceMaterialIds.some((id) => id.trim().toUpperCase() === wanted) ||
        entry.source.toUpperCase().includes(wanted);
      const cited = entry.evidenceRefs.some((ref) =>
        ref.trim().replace(/\s+/g, "").toUpperCase().startsWith(refPrefix),
      );
      if (named || cited) {
        linked.push(entry);
      }
    }
  }
  return linked;
}

export function categoryForEntry(
  catalog: ProjectKnowledgeBase | null,
  entryId: string,
): KnowledgeBaseCategory | null {
  if (!catalog) return null;
  for (const category of catalog.knowledge) {
    if (category.entries.some((entry) => entry.id === entryId)) return category;
  }
  const prefix = entryId.split("-")[0]?.toUpperCase() ?? "";
  return catalog.knowledge.find((category) => category.prefix.toUpperCase() === prefix) ?? null;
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

export function nextMaterialId(materials: readonly Pick<KnowledgeBaseMaterial, "materialId" | "docTitle">[]): string {
  const ids: string[] = [];
  for (const material of materials) {
    if (material.materialId) ids.push(material.materialId);
    const match = /^(MAT-\d{3,})\s+/.exec(material.docTitle.trim());
    if (match?.[1]) ids.push(match[1]);
  }
  return `MAT-${String(maxNumericSuffix(ids, "MAT") + 1).padStart(3, "0")}`;
}

export function nextKnowledgeId(prefix: string, existingIds: readonly string[]): string {
  const upper = prefix.trim().toUpperCase();
  return `${upper}-${String(maxNumericSuffix(existingIds, upper) + 1).padStart(3, "0")}`;
}

export function materialDocTitle(materialId: string, name: string): string {
  return `${materialId.trim()} ${name.trim()}`;
}

export const MATERIAL_UNTITLED_NAME = "未命名素材";

/**
 * User-facing material name. Legacy docs whose title/name still carries the
 * placeholder fall back to the material id instead of showing 未命名素材.
 */
export function materialDisplayName(
  material: Pick<KnowledgeBaseMaterial, "materialId" | "name" | "docTitle">,
): string {
  const name = material.name?.trim() ?? "";
  if (name && name !== MATERIAL_UNTITLED_NAME) return name;
  const fromTitle = (material.docTitle ?? "").trim().replace(/^MAT-\d{3,}\s*/, "").trim();
  if (fromTitle && fromTitle !== MATERIAL_UNTITLED_NAME) return fromTitle;
  return material.materialId.trim() || "素材";
}

/** Derives a recognizable material name from an optional title, note or file. */
export function deriveMaterialName(input: {
  title?: string;
  note?: string;
  fileNames?: readonly string[];
  materialId: string;
  preferFileName?: boolean;
}): string {
  const explicit = input.title?.trim();
  if (explicit) return explicit;
  const fileName = input.fileNames?.[0]?.trim() ?? "";
  const fileBase = fileName.replace(/\.[^.]+$/, "").trim();
  if (input.preferFileName && fileBase) return fileBase;
  const note = input.note?.trim() ?? "";
  if (note) {
    const firstLine = note.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
    const firstSentence = firstLine.split(/[。！？!?；;]/)[0]?.trim() || firstLine;
    const clipped = Array.from(firstSentence).slice(0, 24).join("").trim();
    if (clipped) return clipped;
  }
  if (fileBase) return fileBase;
  return `随手记 ${input.materialId}`;
}

function joinIdField(values: readonly string[]): string {
  const cleaned = values.map((value) => value.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned.join("、") : "无";
}

export function splitIdField(value: string): string[] {
  return value
    .split(/[、,，\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export interface MaterialDocInput {
  materialId: string;
  name: string;
  materialType: string;
  source: string;
  collectedAt: string;
  relatedRequirements: readonly string[];
  status: string;
  searchableText: string;
  parseStatus?: string;
  parseProgress?: number;
  parseError?: string;
  parseMethod?: string;
  parseUpdatedAt?: string;
  topics?: readonly string[];
  speaker?: string;
  originalSource?: string;
  paragraphMeta?: readonly MaterialParagraphMeta[];
  originalReadonly?: boolean;
}

export function renderMaterialDoc(input: MaterialDocInput): string {
  const status = input.status.trim() || "待处理";
  const text = input.searchableText.trim();
  const lines = [
    `- 素材类型：${input.materialType.trim()}`,
    `- 来源：${input.source.trim()}`,
    `- 采集时间：${input.collectedAt.trim()}`,
    `- 关联需求：${joinIdField(input.relatedRequirements)}`,
    `- 处理状态：${status}`,
  ];
  if (input.originalReadonly !== false) {
    lines.push(`- ${MATERIAL_READONLY_LABEL}：${MATERIAL_READONLY_VALUE}`);
  }
  if (input.paragraphMeta && input.paragraphMeta.length > 0) {
    const seen = new Set<string>();
    const entries = [...input.paragraphMeta]
      .map((entry) => ({ ...entry, anchor: entry.anchor.trim().toLowerCase() }))
      .filter((entry) => PARAGRAPH_ANCHOR_RE.test(entry.anchor))
      .sort((a, b) => a.anchor.localeCompare(b.anchor));
    for (const entry of entries) {
      if (seen.has(entry.anchor)) continue;
      const line = formatMaterialParagraphMetaLine(entry);
      if (!line) continue;
      seen.add(entry.anchor);
      lines.push(line);
    }
  }
  const evidence = materialMetaLines({
    parseStatus: input.parseStatus,
    parseProgress: input.parseProgress,
    parseError: input.parseError,
    parseMethod: input.parseMethod,
    parseUpdatedAt: input.parseUpdatedAt,
    topics: input.topics,
    speaker: input.speaker,
    originalSource: input.originalSource,
  });
  lines.push(
    ...evidence,
    "",
    "## 可检索文本",
    "",
    text || "<!-- 补充人或智能体提炼的可检索文本（摘要、转写、表格文本等）；原始文件作为附件上传 -->",
  );
  return `${lines.join("\n")}\n`;
}

export interface MaterialMetaPatch {
  parseStatus?: string;
  parseProgress?: number;
  parseError?: string;
  parseMethod?: string;
  parseUpdatedAt?: string;
  topics?: readonly string[];
  speaker?: string;
  originalSource?: string;
  originalReadonly?: boolean;
}

const MATERIAL_META_KEYS: readonly [keyof MaterialMetaPatch, string][] = [
  ["parseStatus", "解析状态"],
  ["parseProgress", "解析进度"],
  ["parseError", "解析错误"],
  ["parseMethod", "解析方式"],
  ["parseUpdatedAt", "解析更新于"],
  ["topics", "主题"],
  ["speaker", "发言人"],
  ["originalSource", "原文来源"],
  ["originalReadonly", MATERIAL_READONLY_LABEL],
];

function materialMetaValue(key: keyof MaterialMetaPatch, patch: MaterialMetaPatch): string | null {
  const value = patch[key];
  if (value === undefined) return null;
  if (key === "originalReadonly") return value === true ? MATERIAL_READONLY_VALUE : "";
  if (key === "topics") return Array.isArray(value) ? value.join("、") : "";
  if (key === "parseProgress") return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  return typeof value === "string" ? value.trim() : "";
}

/** Render the evidence-layer front-matter lines that are present in the patch. */
export function materialMetaLines(patch: MaterialMetaPatch): string[] {
  const lines: string[] = [];
  for (const [key, label] of MATERIAL_META_KEYS) {
    if (patch[key] === undefined) continue;
    const rendered = materialMetaValue(key, patch);
    if (rendered === null) continue;
    if (key === "parseProgress") {
      if (rendered !== "") lines.push(`- ${label}：${rendered}`);
      continue;
    }
    if (key === "parseError" || key === "topics" || key === "speaker") {
      // Optional keys: an empty value removes the line instead of blanking it.
      if (rendered !== "") lines.push(`- ${label}：${rendered}`);
      continue;
    }
    if (rendered !== "") lines.push(`- ${label}：${rendered}`);
  }
  return lines;
}

/**
 * Patch the evidence-layer front-matter keys of a material doc without touching
 * the body below the first `## ` heading. Unknown keys are ignored.
 */
export function applyMaterialMeta(content: string, patch: MaterialMetaPatch): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let bodyStart = lines.findIndex((line) => /^##\s+/.test(line.trim()));
  if (bodyStart < 0) bodyStart = lines.length;
  const header = lines.slice(0, bodyStart);
  const body = lines.slice(bodyStart);
  const wanted = new Map<string, string | null>();
  for (const [key, label] of MATERIAL_META_KEYS) {
    if (patch[key] === undefined) continue;
    const rendered = materialMetaValue(key, patch);
    wanted.set(label, rendered ? rendered : key === "parseProgress" || key === "parseStatus" ? null : null);
  }
  const seen = new Set<string>();
  const nextHeader: string[] = [];
  for (const line of header) {
    const match = /^(?:[-*]\s+)([^：:]{1,24}?)\s*[：:]\s*(.*)$/.exec(line.trim());
    const label = match?.[1]?.trim();
    if (label && wanted.has(label)) {
      seen.add(label);
      const value = wanted.get(label);
      if (value !== null && value !== undefined) nextHeader.push(`- ${label}：${value}`);
      continue;
    }
    nextHeader.push(line);
  }
  const appended: string[] = [];
  for (const [label, value] of wanted.entries()) {
    if (seen.has(label)) continue;
    if (value !== null && value !== undefined) appended.push(`- ${label}：${value}`);
  }
  if (appended.length > 0) {
    // Insert after the last header field line so the header block stays contiguous.
    let insertAt = nextHeader.length;
    for (let index = nextHeader.length - 1; index >= 0; index -= 1) {
      const trimmed = nextHeader[index]!.trim();
      if (trimmed && !/^[-*]\s+/.test(trimmed)) break;
      if (/^[-*]\s+/.test(trimmed)) {
        insertAt = index + 1;
        break;
      }
      insertAt = index;
    }
    nextHeader.splice(insertAt, 0, ...appended);
  }
  return [...nextHeader, ...body].join("\n");
}

export interface KnowledgeEntryDraft {
  id: string;
  title: string;
  content: string;
  condition?: string;
  action?: string;
  exception?: string;
  flowSteps?: string;
  flowException?: string;
  constraintCategory?: string;
  constraintImpact?: string;
  arbitration?: string;
  arbitratedAt?: string;
  conflict?: string;
  confirmedBy?: string;
  confirmedAt?: string;
  confirmedRevision?: number;
  secondaryType?: string;
  flowStage?: string;
  keyPoints?: readonly string[];
  details?: string;
  evidenceRefs?: readonly string[];
  owner?: string;
  updatedAt?: string;
  changeLog?: readonly KnowledgeChangeRecord[];
  source: string;
  relatedRequirements: readonly string[];
  status: string;
}

export function renderKnowledgeEntry(entry: KnowledgeEntryDraft): string {
  const lines = [
    `### ${entry.id.trim()} ${entry.title.trim()}`,
    `- 标题：${entry.title.trim()}`,
    `- 内容：${entry.content.trim()}`,
  ];
  const secondaryType = entry.secondaryType?.trim();
  if (secondaryType) lines.push(`- 二级类型：${secondaryType}`);
  const flowStage = entry.flowStage?.trim();
  if (flowStage) lines.push(`- 流程阶段：${flowStage.toUpperCase()}`);
  const keyPoints = (entry.keyPoints ?? []).map((point) => point.trim()).filter(Boolean);
  if (keyPoints.length > 0) lines.push(`- 要点：${keyPoints.join("；")}`);
  const details = entry.details?.trim();
  if (details) {
    details.split(/\r?\n/).forEach((line, index) => {
      if (index === 0) lines.push(`- 详细说明：${line}`);
      else lines.push(line === "" ? "  " : `  ${line}`);
    });
  }
  const evidenceRefs = (entry.evidenceRefs ?? []).map((ref) => ref.trim()).filter(Boolean);
  if (evidenceRefs.length > 0) lines.push(`- 证据引用：${evidenceRefs.join("；")}`);
  const owner = entry.owner?.trim();
  if (owner) lines.push(`- 负责人：${owner}`);
  const updatedAt = entry.updatedAt?.trim();
  if (updatedAt) lines.push(`- 更新时间：${updatedAt}`);
  const optional: [string, string | undefined][] = [
    ["条件", entry.condition],
    ["动作", entry.action],
    ["例外", entry.exception],
    ["流程步骤", entry.flowSteps],
    ["流程异常分支", entry.flowException],
    ["约束类别", entry.constraintCategory],
    ["影响", entry.constraintImpact],
    ["裁决", entry.arbitration],
    ["裁决时间", entry.arbitratedAt],
    ["冲突", entry.conflict?.trim().slice(0, 200)],
    ["确认人", entry.confirmedBy],
    ["确认时间", entry.confirmedAt],
  ];
  for (const [label, value] of optional) {
    const trimmed = value?.trim();
    if (trimmed) lines.push(`- ${label}：${trimmed}`);
  }
  if (entry.confirmedRevision && entry.confirmedRevision > 0) {
    lines.push(`- 确认版本：${entry.confirmedRevision}`);
  }
  lines.push(
    `- 来源：${entry.source.trim()}`,
    `- 关联需求：${joinIdField(entry.relatedRequirements)}`,
    `- 状态：${entry.status.trim() || "待确认"}`,
  );
  const changeLog = (entry.changeLog ?? []).filter(
    (record) => record.at.trim() || record.actor.trim() || record.action.trim() || record.summary.trim(),
  );
  if (changeLog.length > 0) {
    lines.push("- 变更记录：");
    for (const record of changeLog) {
      lines.push(`  - ${record.at.trim()} · ${record.actor.trim()} · ${record.action.trim()} · ${record.summary.trim()}`);
    }
  }
  return lines.join("\n");
}

const ENTRY_HEADING = /^###\s+(\S+)(?:\s+.*)?$/;
const SECTION_OR_ENTRY_HEADING = /^#{2,3}\s+/;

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
      if (SECTION_OR_ENTRY_HEADING.test(lines[index]!.trim())) {
        end = index;
        break;
      }
    }
    const before = lines.slice(0, start);
    const after = lines.slice(end);
    const merged = after.length > 0 ? [...before, ...rendered, "", ...after] : [...before, ...rendered];
    return `${merged.join("\n").trimEnd()}\n`;
  }
  const base = normalized.trimEnd();
  return base ? `${base}\n\n${rendered.join("\n")}\n` : `${rendered.join("\n")}\n`;
}

export function replaceMaterialSearchableText(content: string, text: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const start = lines.findIndex((line) => /^##\s+可检索文本\s*$/.test(line.trim()));
  const body = text.trim();
  if (start < 0) {
    const base = normalized.trimEnd();
    return `${base}\n\n## 可检索文本\n\n${body}\n`;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index]!.trim())) {
      end = index;
      break;
    }
  }
  const tail = lines.slice(end);
  const headingBlock = [lines[start]!, "", body];
  const merged = tail.length > 0 ? [...lines.slice(0, start), ...headingBlock, "", ...tail] : [...lines.slice(0, start), ...headingBlock];
  return `${merged.join("\n").trimEnd()}\n`;
}

export function parseMaterialAttachments(content: string): MaterialAttachment[] {
  const attachments: MaterialAttachment[] = [];
  let inSection = false;
  for (const rawLine of content.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (/^##\s+/.test(line)) {
      inSection = /^##\s+附件\s*$/.test(line);
      continue;
    }
    if (!inSection) continue;
    const match = /^[-*]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*$/.exec(line);
    if (match?.[1] && match[2]) attachments.push({ name: match[1], url: match[2] });
  }
  return attachments;
}

export function appendMaterialAttachment(content: string, attachment: MaterialAttachment): string {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const link = `- [${attachment.name.trim()}](${attachment.url.trim()})`;
  const headingIndex = lines.findIndex((line) => /^##\s+附件\s*$/.test(line.trim()));
  if (headingIndex < 0) {
    const base = normalized.trimEnd();
    const block = ["## 附件", "", link];
    return base ? `${base}\n\n${block.join("\n")}\n` : `${block.join("\n")}\n`;
  }
  let end = lines.length;
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index]!.trim())) {
      end = index;
      break;
    }
  }
  const section = lines.slice(headingIndex + 1, end);
  while (section.length > 0 && section[section.length - 1]!.trim() === "") section.pop();
  const rebuilt = [...section, link];
  const merged = [...lines.slice(0, headingIndex), lines[headingIndex]!, ...rebuilt, "", ...lines.slice(end)];
  return `${merged.join("\n").trimEnd()}\n`;
}

export const MAX_AUTO_ATTACHMENT_TEXT_CHARS = 12000;

const PLAIN_TEXT_ATTACHMENT_EXTENSIONS = [
  "md",
  "markdown",
  "txt",
  "text",
  "csv",
  "tsv",
  "json",
  "yaml",
  "yml",
  "xml",
  "html",
  "htm",
  "log",
] as const;

/** Whether an attachment is plain text the browser can read into 可检索文本. */
export function isPlainTextAttachment(filename: string): boolean {
  const trimmed = filename.trim();
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0 || dot === trimmed.length - 1) return false;
  const ext = trimmed.slice(dot + 1).toLowerCase();
  return (PLAIN_TEXT_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext);
}

const SERVER_DOCUMENT_ATTACHMENT_EXTENSIONS = ["docx", "xlsx", "pptx", "pdf"] as const;
const IMAGE_ATTACHMENT_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"] as const;
const AUDIO_ATTACHMENT_EXTENSIONS = ["m4a", "mp3", "wav", "ogg", "flac", "aac", "webm"] as const;

/** Whether an attachment is a document parsed by the server extractor. */
export function isOfficeDocumentAttachment(filename: string): boolean {
  const trimmed = filename.trim();
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0 || dot === trimmed.length - 1) return false;
  const ext = trimmed.slice(dot + 1).toLowerCase();
  return (SERVER_DOCUMENT_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext);
}

export type AttachmentMediaKind = "document" | "image" | "audio" | "text" | "other";

/** Classification used to route uploads, status copy and extraction prompts. */
export function attachmentMediaKind(filename: string): AttachmentMediaKind {
  const trimmed = filename.trim();
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0 || dot === trimmed.length - 1) return "other";
  const ext = trimmed.slice(dot + 1).toLowerCase();
  if ((IMAGE_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext)) return "image";
  if ((AUDIO_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext)) return "audio";
  if ((SERVER_DOCUMENT_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext)) return "document";
  if ((PLAIN_TEXT_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext)) return "text";
  return "other";
}

/** Whether an attachment's text can be filled into 可检索文本 automatically. */
export function isAutoExtractableAttachment(filename: string): boolean {
  return attachmentMediaKind(filename) !== "other";
}

/** Whether at least one persisted attachment can be resolved for server-side parsing. */
export function hasResolvableMaterialAttachment(
  attachments: readonly MaterialAttachment[],
): boolean {
  return attachments.some((attachment) => Boolean(materialAttachmentId(attachment.url)));
}

/**
 * Whether a material can go through knowledge extraction: it either has
 * searchable text already or carries a resolvable attachment the server can
 * parse (PDF text layer) or forward directly to an attachment-capable model.
 */
export function materialHasExtractionSource(
  material: Pick<KnowledgeBaseMaterial, "searchableText"> & {
    attachments?: readonly MaterialAttachment[];
  },
): boolean {
  return (
    material.searchableText.trim().length > 0 ||
    hasResolvableMaterialAttachment(material.attachments ?? [])
  );
}

/** Parses the `{ text }` reply of the attachment text extraction endpoint. */
export function parseAttachmentTextResult(raw: unknown): { text: string } | null {
  const record = asRecord(raw);
  if (!record || typeof record.text !== "string") return null;
  return { text: record.text };
}

/** Reads the `## 可检索文本` section out of a material document body. */
export function parseMaterialSearchableText(content: string): string {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  let inSection = false;
  const collected: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^##\s+/.test(line)) {
      if (inSection) break;
      inSection = /^##\s+可检索文本\s*$/.test(line);
      continue;
    }
    if (inSection) collected.push(rawLine);
  }
  return collected.join("\n").replace(/<!--[\s\S]*?-->/g, "").trim();
}

/** Appends newly read attachment text to an existing material body once. */
export function appendSearchableText(current: string, addition: string): string {
  const base = current.trim();
  const extra = addition.trim();
  if (!extra) return base;
  if (!base) return extra;
  if (base.includes(extra)) return base;
  return `${base}\n\n${extra}`;
}

export function materialTypeForFile(filename: string): MaterialType {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (["mp3", "wav", "m4a", "aac", "ogg", "flac", "webm"].includes(ext)) return "音视频";
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(ext)) return "截图或图片";
  if (["xlsx", "xls", "csv"].includes(ext)) return "规则表或表格";
  if (ext === "pdf") return "PDF";
  if (["md", "txt", "doc", "docx", "rtf"].includes(ext)) return "访谈纪要";
  return "其他";
}

export function todayISO(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Trace comment written to the selected doc when a question is asked. */
export function assistantTraceComment(question: string, answer: string): string {
  return `【调研追问助手】\n问：${question.trim()}\n答：${answer.trim()}`;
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

export interface CandidateDestinationWorkflow {
  steps: readonly {
    status_key: string;
    handler?: { type?: string } | null;
  }[];
}

export interface CandidateDestinationOption {
  /** Status submitted directly as `createIssue.status`. */
  status: string;
  label: string;
  hint: string;
}

export interface CandidateDestinationSpec {
  /** At least one option; more than one renders the form selector. */
  options: readonly CandidateDestinationOption[];
  /** Status submitted when the user made no choice. */
  defaultStatus: string;
  selectable: boolean;
  /** Whether the `todo` step hands off to a non-`none` handler. */
  todoHandsOff: boolean;
}

const CANDIDATE_DESTINATION_FIXED_STATUSES = new Set([
  "backlog",
  "todo",
  "blocked",
  "done",
  "cancelled",
]);

function candidateDestinationOption(
  status: string,
  todoHandsOff: boolean,
): CandidateDestinationOption {
  if (status === "station_1") {
    return {
      status,
      label: RESEARCH_COPY.candidateDestinationStation1Label,
      hint: RESEARCH_COPY.candidateDestinationStation1Hint,
    };
  }
  if (status === "todo") {
    return {
      status,
      label: RESEARCH_COPY.candidateDestinationTodoLabel,
      hint: todoHandsOff
        ? RESEARCH_COPY.candidateDestinationTodoHint
        : RESEARCH_COPY.candidateDestinationTodoNoHandoffHint,
    };
  }
  return {
    status,
    label: RESEARCH_COPY.candidateDestinationBacklogLabel,
    hint: RESEARCH_COPY.candidateDestinationBacklogHint,
  };
}

/**
 * Creation destination for a new candidate requirement derived from the bound
 * workflow. Keeps the baseline `backlog` default when the workflow parks
 * candidates, and exposes `todo` as an explicit option so the workspace norm
 * can be followed without surprising workflow handoff runs.
 */
export function candidateDestination(
  workflow: CandidateDestinationWorkflow | null,
): CandidateDestinationSpec {
  if (!workflow) {
    return {
      options: [candidateDestinationOption("backlog", false)],
      defaultStatus: "backlog",
      selectable: false,
      todoHandsOff: false,
    };
  }
  const keys = workflow.steps.map((step) => step.status_key);
  const middleKeys = keys.filter((key) => !CANDIDATE_DESTINATION_FIXED_STATUSES.has(key));
  const todoStep = workflow.steps.find((step) => step.status_key === "todo");
  const todoHandsOff = Boolean(
    todoStep && todoStep.handler?.type && todoStep.handler.type !== "none",
  );
  if (keys.includes("station_1")) {
    return {
      options: [candidateDestinationOption("station_1", todoHandsOff)],
      defaultStatus: "station_1",
      selectable: false,
      todoHandsOff,
    };
  }
  if (keys.includes("backlog") && keys.includes("todo")) {
    return {
      options: [
        candidateDestinationOption("backlog", todoHandsOff),
        candidateDestinationOption("todo", todoHandsOff),
      ],
      defaultStatus: "backlog",
      selectable: true,
      todoHandsOff,
    };
  }
  if (keys.includes("backlog")) {
    return {
      options: [candidateDestinationOption("backlog", todoHandsOff)],
      defaultStatus: "backlog",
      selectable: false,
      todoHandsOff,
    };
  }
  const base = candidateInitialStatus(middleKeys, false);
  return {
    options: [candidateDestinationOption(base, todoHandsOff)],
    defaultStatus: base,
    selectable: false,
    todoHandsOff,
  };
}

// ---------------------------------------------------------------------------
// Presentation groupings for the three-column research workbench. These are
// view-only lenses over the existing six knowledge categories; no new server
// categories or document conventions are introduced.
// ---------------------------------------------------------------------------

export type ResearchDomainKey = "mod" | "flow" | "rule" | "const" | "other";

export interface ResearchDomain {
  key: ResearchDomainKey;
  code: string;
  title: string;
  categoryKeys: readonly string[];
}

export const RESEARCH_DOMAINS: readonly ResearchDomain[] = [
  { key: "mod", code: "MOD", title: "业务功能模块", categoryKeys: ["business_term", "role_responsibility"] },
  { key: "flow", code: "FLOW", title: "核心业务流程", categoryKeys: ["business_process"] },
  { key: "rule", code: "RULE", title: "业务规则手册", categoryKeys: ["business_rule"] },
  { key: "const", code: "CONST", title: "业务与系统约束", categoryKeys: ["pain_goal"] },
  { key: "other", code: "OTHER", title: "其他", categoryKeys: [] },
];

export function domainForCategoryKey(categoryKey: string): ResearchDomainKey {
  return (
    RESEARCH_DOMAINS.find(
      (domain) => domain.key !== "other" && domain.categoryKeys.includes(categoryKey),
    )?.key ?? "other"
  );
}

export interface DomainEntry {
  entry: KnowledgeBaseEntry;
  category: KnowledgeBaseCategory;
}

export function domainEntries(catalog: ProjectKnowledgeBase | null, key: ResearchDomainKey): DomainEntry[] {
  if (!catalog) return [];
  const domain = RESEARCH_DOMAINS.find((item) => item.key === key);
  if (!domain) return [];
  const mappedCategoryKeys =
    key === "other"
      ? new Set(RESEARCH_DOMAINS.filter((item) => item.key !== "other").flatMap((item) => item.categoryKeys))
      : null;
  const result: DomainEntry[] = [];
  for (const category of catalog.knowledge) {
    if (mappedCategoryKeys ? mappedCategoryKeys.has(category.key) : !domain.categoryKeys.includes(category.key)) {
      continue;
    }
    for (const entry of category.entries) result.push({ entry, category });
  }
  return result;
}

export interface ResearchStats {
  modules: number;
  flows: number;
  rules: number;
  conflicts: number;
  materials: number;
  locked: number;
}

/** Capsule counts for the workbench header. Conflicts are entries with an explicit conflict signal. */
export function researchStats(
  catalog: ProjectKnowledgeBase | null,
  changes?: Readonly<Record<string, EntryChangeInfo>>,
): ResearchStats {
  if (!catalog) {
    return { modules: 0, flows: 0, rules: 0, conflicts: 0, materials: 0, locked: 0 };
  }
  const locked = catalog.knowledge.reduce(
    (total, category) =>
      total + category.entries.filter((entry) => isLockedEntry(entry)).length,
    0,
  );
  const conflicts = catalog.knowledge.reduce(
    (total, category) =>
      total +
      category.entries.filter(
        (entry) => researchEntryChangeKind(entry, changes?.[entry.id] ?? null) === "conflict",
      ).length,
    0,
  );
  return {
    modules: domainEntries(catalog, "mod").length,
    flows: domainEntries(catalog, "flow").length,
    rules: domainEntries(catalog, "rule").length,
    conflicts,
    materials: catalog.materials.length,
    locked,
  };
}

/** A knowledge entry is "locked" once a human has confirmed it. */
export function isLockedEntry(entry: KnowledgeBaseEntry): boolean {
  return entry.status === "已确认";
}

export interface RuleTriple {
  condition: string[];
  action: string[];
  exception: string[];
  structured: boolean;
}

function splitStructuredValue(value: string): string[] {
  return value
    .replace(/\r\n?/g, "\n")
    .split(/\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Reads the persisted 条件/动作/例外 fields. Entries without those fields are
 * rendered as plain prose (`structured: false`) instead of guessing structure
 * from the content text.
 */
export function ruleTripleForEntry(
  entry: Pick<KnowledgeBaseEntry, "condition" | "action" | "exception">,
): RuleTriple {
  const condition = splitStructuredValue(entry.condition);
  const action = splitStructuredValue(entry.action);
  const exception = splitStructuredValue(entry.exception);
  return { condition, action, exception, structured: condition.length > 0 || action.length > 0 || exception.length > 0 };
}

export interface FlowSteps {
  main: string[];
  exception: string[];
}

function splitFlowValue(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];
  const rawLines = trimmed
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const parts = rawLines.length > 1 ? rawLines : (rawLines[0] ?? "").split(/→|->|=>|；|;/);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Reads the persisted 流程步骤 / 流程异常分支 fields. */
export function flowStepsForEntry(
  entry: Pick<KnowledgeBaseEntry, "flowSteps" | "flowException">,
): FlowSteps {
  return { main: splitFlowValue(entry.flowSteps), exception: splitFlowValue(entry.flowException) };
}

/**
 * Materials that back a knowledge entry, by cited id or by name in 来源.
 */
export function evidenceForEntry(
  catalog: ProjectKnowledgeBase | null,
  entry: KnowledgeBaseEntry,
): KnowledgeBaseMaterial[] {
  if (!catalog) return [];
  return catalog.materials.filter(
    (material) =>
      entry.sourceMaterialIds.includes(material.materialId) ||
      Boolean(material.materialId && entry.source.includes(material.materialId)),
  );
}

/**
 * Finds a verbatim excerpt from an entry inside its source materials so the
 * evidence drawer only highlights when there is a real match.
 */
export function entryEvidenceQuote(
  catalog: ProjectKnowledgeBase | null,
  entry: KnowledgeBaseEntry,
): { materialId: string; quote: string } | null {
  if (!catalog) return null;
  const content = entry.content.trim();
  if (!content) return null;
  const pieces = content
    .split(/[。！？!?；;，,\n]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .sort((left, right) => right.length - left.length);
  const candidates = [content, ...pieces].filter(
    (value, index, list) => value.length >= 2 && list.indexOf(value) === index,
  );
  for (const material of evidenceForEntry(catalog, entry)) {
    const body = material.searchableText;
    if (!body) continue;
    for (const candidate of candidates) {
      if (body.includes(candidate)) {
        return { materialId: material.materialId, quote: candidate };
      }
    }
  }
  return null;
}

export type ResearchChangeKind = "added" | "revised" | "conflict" | "locked" | "stable";

/**
 * An entry still waiting for a human decision: not confirmed and not
 * deprecated. Open questions count as pending too; the filter buckets below
 * assign every entry to exactly one category.
 */
export function isPendingEntry(entry: KnowledgeBaseEntry): boolean {
  if (isLockedEntry(entry)) return false;
  return entry.status !== "已废弃";
}

const MATERIAL_PENDING_STATUSES = new Set(["", "待处理", "处理中"]);

/**
 * A material still waiting to be processed/classified; shown as 待归类, never hidden.
 * Once its server-derived extraction flag is true, or any knowledge entry (even a
 * deprecated one) cites it, or an unconfirmed draft targets it, it is no longer
 * 待归类.
 */
export function isPendingMaterial(
  material: Pick<KnowledgeBaseMaterial, "status"> &
    Partial<Pick<KnowledgeBaseMaterial, "materialId" | "extracted">>,
  catalog: ProjectKnowledgeBase | null = null,
  draftMaterialIds: readonly string[] = [],
): boolean {
  if (!MATERIAL_PENDING_STATUSES.has(material.status.trim())) return false;
  const materialId = material.materialId?.trim() ?? "";
  if (typeof material.extracted === "boolean" && material.extracted) return false;
  if (materialId && isMaterialExtracted(
    { materialId, status: material.status, extracted: material.extracted ?? null },
    catalog,
  )) {
    return false;
  }
  if (materialId && catalog) {
    const wanted = materialId.toUpperCase();
    const cited = catalog.knowledge.some((category) =>
      category.entries.some(
        (entry) =>
          entry.sourceMaterialIds.some((id) => id.trim().toUpperCase() === wanted) ||
          entry.source.toUpperCase().includes(wanted),
      ),
    );
    if (cited) return false;
  }
  if (materialId) {
    const wanted = materialId.toUpperCase();
    if (draftMaterialIds.some((id) => id.trim().toUpperCase() === wanted)) return false;
  }
  return true;
}

export type ResearchMaterialFilter = "all" | "pending";

/**
 * Materials visible for the current sidebar filter and search query.
 */
export function filterResearchMaterials(
  materials: readonly KnowledgeBaseMaterial[],
  filter: ResearchMaterialFilter,
  query: string,
  catalog: ProjectKnowledgeBase | null = null,
  draftMaterialIds: readonly string[] = [],
): KnowledgeBaseMaterial[] {
  const needle = query.trim().toLowerCase();
  return materials.filter((material) => {
    if (
      filter === "pending" &&
      !isPendingMaterial(material, catalog, draftMaterialIds)
    ) {
      return false;
    }
    if (!needle) return true;
    return [
      material.materialId,
      material.name,
      material.materialType,
      material.source,
      material.speaker,
      ...(material.topics ?? []),
    ]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  });
}

/**
 * Whether a material's knowledge drafts already exist. Uses the server-derived
 * flag when present, then falls back to the legacy status and non-deprecated
 * entries citing the material id (same reference shape as evidenceForEntry).
 */
export function isMaterialExtracted(
  material: Pick<KnowledgeBaseMaterial, "materialId" | "status" | "extracted">,
  catalog: ProjectKnowledgeBase | null = null,
): boolean {
  if (typeof material.extracted === "boolean") return material.extracted;
  if (material.status.trim() === "已处理") return true;
  const materialId = material.materialId.trim();
  if (!catalog || !materialId) return false;
  return catalog.knowledge.some((category) =>
    category.entries.some(
      (entry) =>
        entry.status !== "已废弃" &&
        (entry.sourceMaterialIds.includes(materialId) ||
          entry.source.includes(materialId)),
    ),
  );
}

/** Add or remove one material id from the selection set without duplicates. */
export function toggleMaterialSelection(
  selected: readonly string[],
  materialId: string,
  checked: boolean,
): string[] {
  const id = materialId.trim();
  if (!id) return [...selected];
  const exists = selected.includes(id);
  if (checked && !exists) return [...selected, id];
  if (!checked && exists) return selected.filter((item) => item !== id);
  return [...selected];
}

/** Add or remove every listed material id while preserving the rest. */
export function applyMaterialSelection(
  selected: readonly string[],
  materialIds: readonly string[],
  checked: boolean,
): string[] {
  const ids = materialIds.map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0) return [...selected];
  if (checked) {
    const next = [...selected];
    for (const id of ids) {
      if (!next.includes(id)) next.push(id);
    }
    return next;
  }
  const remove = new Set(ids);
  return selected.filter((id) => !remove.has(id));
}

/** Stable pending-first order within a group:待确认 entries surface without hiding the rest. */
export function orderEntriesPendingFirst<T extends { entry: KnowledgeBaseEntry }>(
  rows: readonly T[],
): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const pendingDelta =
        Number(isPendingEntry(right.row.entry)) - Number(isPendingEntry(left.row.entry));
      return pendingDelta !== 0 ? pendingDelta : left.index - right.index;
    })
    .map((item) => item.row);
}

const MODULE_LIST_MARKER = /^(?:[-*•·]|\d+\s*[.、)）]|[（(]\s*\d+\s*[)）]|[①-⑳])\s*/;
const MODULE_ITEM_PREFIX = /^(?:子?模块|功能模块)\s*[一二三四五六七八九十百\d]+\s*[：:、.\-—\s]+/;

function stripModuleItemMarker(value: string): string {
  return value.replace(MODULE_LIST_MARKER, "").trim();
}

function splitTopLevelList(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  const openers = "（(【[「";
  const closers = "）)】]」";
  const separators = "、,，;；";
  for (const char of value) {
    if (openers.includes(char)) depth += 1;
    if (closers.includes(char)) depth = Math.max(0, depth - 1);
    if (depth === 0 && separators.includes(char)) {
      const part = current.trim();
      if (part) parts.push(part);
      current = "";
      continue;
    }
    current += char;
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function cleanModuleItems(items: readonly string[]): string[] {
  const cleaned = items
    .map((item) => stripModuleItemMarker(item).replace(/[。；;]+$/g, "").trim())
    .filter(Boolean);
  if (cleaned.length < 2) return cleaned;
  if (cleaned.every((item) => MODULE_ITEM_PREFIX.test(item))) {
    return cleaned.map((item) => item.replace(MODULE_ITEM_PREFIX, "").trim()).filter(Boolean);
  }
  return cleaned;
}

export interface ModuleContent {
  summary: string;
  items: string[];
}

/**
 * Splits a module asset body into its background summary and parallel module
 * items so the card renders an introductory sentence once plus a numbered
 * chip list instead of repeating the same enumeration as prose and tags.
 */
export function parseModuleContent(content: string): ModuleContent {
  const normalized = content.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return { summary: "", items: [] };
  const lines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length > 1) {
    const itemLines = lines.filter((line) => MODULE_LIST_MARKER.test(line));
    if (itemLines.length >= 2) {
      const summaryLines = lines.filter((line) => !MODULE_LIST_MARKER.test(line));
      return {
        summary: summaryLines.join(" "),
        items: cleanModuleItems(itemLines),
      };
    }
  }

  const colon = Math.max(normalized.lastIndexOf("："), normalized.lastIndexOf(":"));
  if (colon >= 0) {
    const head = normalized.slice(0, colon).trim();
    const tail = normalized.slice(colon + 1).trim();
    if (tail) {
      const parts = splitTopLevelList(tail);
      if (parts.length >= 2) {
        return { summary: head, items: cleanModuleItems(parts) };
      }
    }
  }

  const repeatedLabels = normalized.match(/(?:子?模块|功能模块)\s*[一二三四五六七八九十百\d]+/g) ?? [];
  if (repeatedLabels.length >= 2) {
    const parts = normalized
      .split(/(?=(?:子?模块|功能模块)\s*[一二三四五六七八九十百\d]+)/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length >= 2) return { summary: "", items: cleanModuleItems(parts) };
  }

  const parts = splitTopLevelList(normalized);
  if (
    parts.length >= 2 &&
    parts.every((part) => part.length <= 32) &&
    !/[。！？!?]/.test(normalized)
  ) {
    return { summary: "", items: cleanModuleItems(parts) };
  }

  return { summary: normalized, items: [] };
}

export const ENTRY_BODY_COLLAPSE_THRESHOLD = 160;

/** The long-form body a card may fold, depending on its domain's structured fields. */
export function entryBodyText(entry: KnowledgeBaseEntry, domainKey: ResearchDomainKey): string {
  if (domainKey === "rule") {
    const structured = [entry.condition, entry.action, entry.exception]
      .map((value) => value.trim())
      .filter(Boolean)
      .join("\n");
    return structured || entry.content;
  }
  if (domainKey === "flow") {
    const structured = [entry.flowSteps, entry.flowException]
      .map((value) => value.trim())
      .filter(Boolean)
      .join("\n");
    return structured || entry.content;
  }
  return entry.content;
}

/**
 * Long bodies start collapsed so card density stays low; the title, status
 * and evidence count always remain on screen.
 */
export function shouldCollapseEntryBody(
  entry: KnowledgeBaseEntry,
  domainKey: ResearchDomainKey,
): boolean {
  return entryBodyText(entry, domainKey).trim().length > ENTRY_BODY_COLLAPSE_THRESHOLD;
}

function hasConflictSignal(change?: EntryChangeInfo | null): boolean {
  return Boolean(change && (change.change === "conflict" || change.conflict === true));
}

/**
 * View classification for the Diff lens. A conflict is only reported when the
 * server sends an explicit conflict signal (`change === "conflict"` or
 * `conflict: true`); pending open questions otherwise follow their normal
 * added/revised/stable state. added/revised come from the doc-version
 * comparison (`GET /api/projects/{id}/knowledge-base/changes`), never from
 * guessed evidence counts. Missing change history is treated as stable.
 */
export function researchEntryChangeKind(
  entry: KnowledgeBaseEntry,
  change?: EntryChangeInfo | null,
): ResearchChangeKind {
  if (entry.status === "已废弃") return "stable";
  const conflict = hasConflictSignal(change);
  const arbitration = (entry.arbitration ?? "").trim();
  const deferred = arbitration === "待客户确认";
  if (conflict && (!arbitration || deferred)) return "conflict";
  if (isLockedEntry(entry)) return "locked";
  if (change?.change === "revised") return "revised";
  if (change?.change === "added") return "added";
  return "stable";
}

/**
 * Review state shown on the structured card header: conflict wins over
 * pending/confirmed, then the doc-version change signal, then entry status.
 */
export type EntryReviewState = "conflict" | "added" | "revised" | "pending" | "confirmed" | "deprecated";

export function entryReviewState(
  entry: KnowledgeBaseEntry,
  change?: EntryChangeInfo | null,
): EntryReviewState {
  const kind = researchEntryChangeKind(entry, change);
  if (kind === "conflict") return "conflict";
  if (kind === "locked") return "confirmed";
  if (entry.status === "已废弃") return "deprecated";
  if (kind === "added") return "added";
  if (kind === "revised") return "revised";
  return "pending";
}

export interface MaterialSourceAnchor {
  materialId: string;
  display: string;
  meta: string;
  label: string;
}

/**
 * Builds a source anchor only from persisted material metadata (attachment
 * name, material name, source, collectedAt). Never fabricates timestamps.
 */
export function materialSourceAnchor(
  material: Pick<
    KnowledgeBaseMaterial,
    "materialId" | "name" | "source" | "collectedAt" | "attachments"
  > & { docTitle?: string },
): MaterialSourceAnchor {
  const attachment = material.attachments?.[0];
  const display =
    materialDisplayName({
      materialId: material.materialId,
      name: material.name,
      docTitle: material.docTitle ?? "",
    }) ||
    attachment?.name?.trim() ||
    material.docTitle?.trim() ||
    material.materialId.trim();
  const source = material.source.trim();
  const meta = source || material.collectedAt.trim() || material.materialId.trim();
  return {
    materialId: material.materialId,
    display,
    meta,
    label: meta ? `来源: ${display} · ${meta}` : `来源: ${display}`,
  };
}

export interface EntrySourceAnchor {
  materialId: string | null;
  label: string;
}

export interface EntrySourceCapsule {
  materialId: string | null;
  display: string;
  meta: string;
  evidenceCount: number;
  label: string;
}

/**
 * Single provenance capsule for a card: resolves the backing material and
 * folds the evidence count into one clickable label (e.g. `final.v2 · 随手记`)
 * instead of showing entry.source and the evidence count as separate rows.
 */
export function entrySourceCapsule(
  catalog: ProjectKnowledgeBase | null,
  entry: KnowledgeBaseEntry,
): EntrySourceCapsule {
  const evidence = catalog ? evidenceForEntry(catalog, entry) : [];
  const material = evidence[0];
  if (material) {
    const anchor = materialSourceAnchor(material);
    const label = anchor.meta ? `${anchor.display} · ${anchor.meta}` : anchor.display;
    return {
      materialId: anchor.materialId,
      display: anchor.display,
      meta: anchor.meta,
      evidenceCount: evidence.length,
      label,
    };
  }
  const raw = entry.source.trim();
  return {
    materialId: null,
    display: raw || "未登记",
    meta: "",
    evidenceCount: 0,
    label: raw || "未登记",
  };
}

/** The card's fixed bottom anchor, sourced from real material metadata or entry.source. */
export function entrySourceAnchor(
  catalog: ProjectKnowledgeBase | null,
  entry: KnowledgeBaseEntry,
): EntrySourceAnchor {
  const capsule = entrySourceCapsule(catalog, entry);
  return { materialId: capsule.materialId, label: `来源: ${capsule.label}` };
}

export interface ConflictFieldSnapshot {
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
  status: string;
}

export function conflictSnapshotForEntry(entry: KnowledgeBaseEntry): ConflictFieldSnapshot {
  return {
    title: entry.title,
    content: entry.content,
    condition: entry.condition,
    action: entry.action,
    exception: entry.exception,
    flowSteps: entry.flowSteps,
    flowException: entry.flowException,
    constraintCategory: entry.constraintCategory,
    constraintImpact: entry.constraintImpact,
    source: entry.source,
    status: entry.status,
  };
}

export interface EntryConflictDiff {
  /** Existing knowledge-base side; current entry snapshot when no previous value exists. */
  existing: ConflictFieldSnapshot;
  /** Incoming extracted side represented by the conflict entry/draft. */
  incoming: ConflictFieldSnapshot;
  degraded: boolean;
  existingId: string | null;
}

/**
 * Left/right conflict comparison. Uses the previous-version snapshot when
 * available; otherwise degrades to the current entry snapshot on the left
 * (stage 1 fallback) and flags `degraded` so the UI can say so honestly.
 */
export function buildEntryConflictDiff(
  entry: KnowledgeBaseEntry,
  change?: EntryChangeInfo | null,
): EntryConflictDiff {
  const incoming = conflictSnapshotForEntry(entry);
  const previous = change?.previous ?? null;
  if (previous) {
    return {
      existing: conflictSnapshotForEntry(previous),
      incoming,
      degraded: false,
      existingId: previous.id || entry.id,
    };
  }
  return {
    existing: conflictSnapshotForEntry(entry),
    incoming,
    degraded: true,
    existingId: entry.id,
  };
}

export function buildDraftConflictDiff(
  existing: KnowledgeBaseEntry | null,
  draft: Pick<KnowledgeDraft, "title" | "content" | "source">,
): EntryConflictDiff {
  const incoming: ConflictFieldSnapshot = {
    title: draft.title,
    content: draft.content,
    condition: "",
    action: "",
    exception: "",
    flowSteps: "",
    flowException: "",
    constraintCategory: "",
    constraintImpact: "",
    source: draft.source,
    status: "待确认",
  };
  if (existing) {
    return {
      existing: conflictSnapshotForEntry(existing),
      incoming,
      degraded: false,
      existingId: existing.id,
    };
  }
  return {
    existing: { ...incoming },
    incoming,
    degraded: true,
    existingId: draft.source || null,
  };
}

export interface ConstraintMeta {
  category: string;
  impact: "高" | "中" | "低";
}

/** Reads the persisted 约束类别 / 影响 fields instead of guessing from prose. */
export function constraintMetaForEntry(
  entry: Pick<KnowledgeBaseEntry, "constraintCategory" | "constraintImpact">,
): ConstraintMeta {
  const category = entry.constraintCategory.trim() || "未分类";
  const rawImpact = entry.constraintImpact.trim();
  const impact: "高" | "中" | "低" =
    rawImpact === "高" || rawImpact === "中" || rawImpact === "低" ? rawImpact : "中";
  return { category, impact };
}

export interface ConfirmationBuildOptions {
  lockedOnly?: boolean;
}

/** Builds the sign-off Markdown sheet with per-entry evidence anchors. */
export function buildConfirmationMarkdown(
  catalog: ProjectKnowledgeBase | null,
  options: ConfirmationBuildOptions = {},
): string {
  if (!catalog) return "";
  const lines: string[] = [
    `# 调研确认单：${catalog.projectName || "未命名项目"}`,
    "",
    `导出时间：${todayISO()}`,
    "",
  ];
  for (const domain of RESEARCH_DOMAINS) {
    if (domain.key === "other") continue;
    const rows = domainEntries(catalog, domain.key).filter(
      (row) => !options.lockedOnly || isLockedEntry(row.entry),
    );
    if (rows.length === 0) continue;
    lines.push(`## ${domain.code} ${domain.title}`, "");
    for (const { entry } of rows) {
      const anchor = entry.sourceMaterialIds.length > 0 ? `（溯源：${entry.sourceMaterialIds.join("、")}）` : "";
      lines.push(`### ${entry.id} ${entry.title} ${anchor}`.trim());
      if (entry.content) lines.push("", entry.content);
      if (entry.source) lines.push("", `- 来源：${entry.source}`);
      lines.push(`- 状态：${entry.status || "待确认"}`, "");
    }
  }
  const conflicts = openQuestions(catalog).filter((entry) => !options.lockedOnly || isLockedEntry(entry));
  if (conflicts.length > 0) {
    lines.push("## 冲突待决", "");
    for (const entry of conflicts) {
      lines.push(`- ${entry.id} ${entry.title}：${entry.content || "待补充"}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

// ---------------------------------------------------------------------------
// Material -> knowledge draft extraction (MULT-93 follow-up). The server owns
// the prompt and returns candidate entries; the workbench assigns stable IDs,
// keeps the source tied to the material, and writes them as 待确认 entries.
// ---------------------------------------------------------------------------

export const KNOWLEDGE_DRAFT_CATEGORY_KEYS = [
  "business_process",
  "business_rule",
  "business_term",
  "role_responsibility",
  "pain_goal",
  "open_question",
] as const;
export type KnowledgeDraftCategoryKey = (typeof KNOWLEDGE_DRAFT_CATEGORY_KEYS)[number];

export type ReviewConfidence = "高" | "中" | "低";

export interface KnowledgeDraft {
  category: KnowledgeDraftCategoryKey;
  title: string;
  content: string;
  source: string;
  /** Verbatim excerpt of the source material (server-validated, ≤ 200 chars). */
  quote?: string;
  confidence?: ReviewConfidence;
  secondaryType?: string;
  flowStage?: string;
  /** Existing entry id this draft conflicts with (server-validated). */
  conflictWith?: string;
  conflictReason?: string;
}

export type KnowledgeDraftReply =
  | { available: true; entries: KnowledgeDraft[] }
  | { available: false; reason: string; retryable: boolean };

function isKnowledgeDraftCategoryKey(value: string): value is KnowledgeDraftCategoryKey {
  return (KNOWLEDGE_DRAFT_CATEGORY_KEYS as readonly string[]).includes(value);
}

/** Normalizes one knowledge-draft extraction response. Returns null for a non-object body. */
export function parseKnowledgeDraftReply(raw: unknown): KnowledgeDraftReply | null {
  const record = asRecord(raw);
  if (!record || typeof record.available !== "boolean") return null;
  if (!record.available) {
    return {
      available: false,
      reason: asString(record.reason) || "知识草稿助手暂时不可用",
      retryable: record.retryable === true,
    };
  }
  const entries: KnowledgeDraft[] = [];
  if (Array.isArray(record.entries)) {
    for (const value of record.entries) {
      const item = asRecord(value);
      if (!item) continue;
      const category = asString(item.category).trim().toLowerCase();
      const title = asString(item.title).trim();
      const content = asString(item.content).trim();
      if (!isKnowledgeDraftCategoryKey(category) || !title || !content) continue;
      const draft: KnowledgeDraft = {
        category,
        title,
        content,
        source: asString(item.source).trim(),
      };
      const quote = asString(item.quote).trim().slice(0, 200);
      if (quote) draft.quote = quote;
      const rawConfidence = asString(item.confidence).trim();
      draft.confidence =
        rawConfidence === "高" || rawConfidence === "中" || rawConfidence === "低" ? rawConfidence : "中";
      const secondaryType = asString(item.secondaryType).trim();
      if (secondaryType) draft.secondaryType = secondaryType;
      const flowStage = asString(item.flowStage).trim();
      if (flowStage) draft.flowStage = flowStage;
      const conflictWith = asString(item.conflictWith).trim();
      if (conflictWith) {
        draft.conflictWith = conflictWith;
        draft.conflictReason = asString(item.conflictReason).trim();
      }
      entries.push(draft);
    }
  }
  return { available: true, entries };
}

export type DraftMaterialInput = Pick<
  KnowledgeBaseMaterial,
  "materialId" | "searchableText" | "relatedRequirements"
> & { attachments?: readonly MaterialAttachment[] };

export interface DraftKnowledgeEntry {
  categoryKey: string;
  id: string;
  title: string;
  content: string;
  source: string;
  relatedRequirements: string[];
  status: string;
  conflictWith?: string;
  conflictReason?: string;
}

export const RESEARCH_DRAFTS_STORAGE_PREFIX = "multica.custom-requirements.research.drafts";

/** Per-workspace, per-project storage key so drafts never leak across projects. */
export function researchDraftStorageKey(wsId: string, projectId: string): string {
  return `${RESEARCH_DRAFTS_STORAGE_PREFIX}:${wsId.trim()}:${projectId.trim()}`;
}

/** Serializes only the pending draft shape; outcomes are never persisted. */
export function serializeDraftEntries(drafts: readonly DraftKnowledgeEntry[]): string {
  return JSON.stringify(
    drafts.map((draft) => ({
      categoryKey: draft.categoryKey,
      id: draft.id,
      title: draft.title,
      content: draft.content,
      source: draft.source,
      relatedRequirements: [...draft.relatedRequirements],
      status: draft.status,
      ...(draft.conflictWith ? { conflictWith: draft.conflictWith } : {}),
      ...(draft.conflictReason ? { conflictReason: draft.conflictReason } : {}),
    })),
  );
}

/** Defensively reads persisted pending drafts; malformed entries are dropped. */
export function parseStoredDraftEntries(raw: string | null | undefined): DraftKnowledgeEntry[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const drafts: DraftKnowledgeEntry[] = [];
  for (const value of parsed) {
    const record = asRecord(value);
    if (!record) continue;
    const categoryKey = asString(record.categoryKey).trim();
    const id = asString(record.id).trim();
    const title = asString(record.title).trim();
    const content = asString(record.content).trim();
    if (!categoryKey || !id || !title || !content) continue;
    const key = id.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const conflictWith = asString(record.conflictWith).trim();
    const conflictReason = asString(record.conflictReason).trim();
    drafts.push({
      categoryKey,
      id,
      title,
      content,
      source: asString(record.source).trim(),
      relatedRequirements: asStringArray(record.relatedRequirements),
      status: asString(record.status).trim() || "待确认",
      ...(conflictWith ? { conflictWith } : {}),
      ...(conflictWith && conflictReason ? { conflictReason } : {}),
    });
  }
  return drafts;
}

/**
 * True when a knowledge-entry write failed because the caller's baseRevision
 * is stale (HTTP 409). The caller should refresh the catalog and retry while
 * keeping the draft in place.
 */
export function isRevisionConflict(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const status = (error as { status?: unknown }).status;
    if (status === 409) return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /\b409\b/.test(message) || /revision|版本冲突|版本已更新/i.test(message);
}

/**
 * Turns extracted drafts into 待确认 entry drafts for one or more material
 * inputs: resolves the category prefix, allocates the next stable ID, skips
 * drafts whose title already exists in the category, repeats in the same
 * batch or is reserved by already pending drafts, and keeps every source on a
 * real provided material (falling back to the first provided material when the
 * server/model source is not in scope).
 */
export function allocateDraftEntriesForMaterials(
  catalog: ProjectKnowledgeBase,
  materials: readonly DraftMaterialInput[],
  drafts: readonly KnowledgeDraft[],
  reserved: readonly Pick<DraftKnowledgeEntry, "id" | "categoryKey" | "title">[] = [],
): DraftKnowledgeEntry[] {
  const materialByKey = new Map<string, DraftMaterialInput>();
  for (const material of materials) {
    const key = material.materialId.trim().toUpperCase();
    if (key && !materialByKey.has(key)) materialByKey.set(key, material);
  }
  const orderedMaterials = materials.filter((material) => material.materialId.trim());
  const fallbackMaterial = materialByKey.get(orderedMaterials[0]?.materialId.trim().toUpperCase() ?? "") ?? null;
  const categoryByKey = new Map(catalog.knowledge.map((category) => [category.key, category]));
  const existingIds = catalog.knowledge.flatMap((category) =>
    category.entries.map((entry) => entry.id),
  );
  const existingTitles = new Set(
    catalog.knowledge.flatMap((category) =>
      category.entries.map((entry) => `${category.key}:${entry.title.trim().toLowerCase()}`),
    ),
  );
  for (const item of reserved) {
    if (!existingIds.includes(item.id)) existingIds.push(item.id);
    const title = item.title.trim().toLowerCase();
    if (title) existingTitles.add(`${item.categoryKey}:${title}`);
  }
  const allocated: DraftKnowledgeEntry[] = [];
  for (const draft of drafts) {
    const category = categoryByKey.get(draft.category);
    if (!category) continue;
    const title = draft.title.trim();
    const content = draft.content.trim();
    if (!title || !content) continue;
    const dedupeKey = `${category.key}:${title.toLowerCase()}`;
    if (existingTitles.has(dedupeKey)) continue;
    const requestedSource = draft.source.trim().toUpperCase();
    const material = (requestedSource ? materialByKey.get(requestedSource) : undefined) ?? fallbackMaterial;
    if (!material) continue;
    const source = material.materialId.trim();
    if (!source) continue;
    const id = nextKnowledgeId(category.prefix, existingIds);
    existingIds.push(id);
    existingTitles.add(dedupeKey);
    allocated.push({
      categoryKey: category.key,
      id,
      title,
      content,
      source,
      relatedRequirements: [...material.relatedRequirements],
      status: "待确认",
      ...(draft.conflictWith ? { conflictWith: draft.conflictWith } : {}),
      ...(draft.conflictWith && draft.conflictReason ? { conflictReason: draft.conflictReason } : {}),
    });
  }
  return allocated;
}

/**
 * Single-material wrapper retained for the existing material-card flow; the
 * source is always the material being extracted.
 */
export function allocateDraftEntries(
  catalog: ProjectKnowledgeBase,
  material: DraftMaterialInput,
  drafts: readonly KnowledgeDraft[],
): DraftKnowledgeEntry[] {
  return allocateDraftEntriesForMaterials(
    catalog,
    [material],
    drafts.map((draft) => ({ ...draft, source: material.materialId })),
  );
}

// ---------------------------------------------------------------------------
// Assistant proactive gap questions (MULT-111). The server projects the
// project materials and six-category knowledge entries and returns structured
// 待追问 questions; the workbench writes them through the existing
// knowledge-entries endpoint as 待确认 OQ entries, never a second store.
// ---------------------------------------------------------------------------

export const GAP_QUESTION_TYPES = [
  "missing_rule",
  "missing_process",
  "missing_role",
  "ambiguous_term",
  "missing_boundary",
  "unresolved_conflict",
] as const;
export type GapQuestionType = (typeof GAP_QUESTION_TYPES)[number];

export const GAP_QUESTION_PRIORITIES = ["high", "medium", "low"] as const;
export type GapQuestionPriority = (typeof GAP_QUESTION_PRIORITIES)[number];

export interface GapQuestion {
  title: string;
  content: string;
  gapType: GapQuestionType;
  reason: string;
  sources: string[];
  priority: GapQuestionPriority;
  existingOqId: string | null;
  updateable: boolean;
}

export type GapQuestionsReply =
  | { available: true; questions: GapQuestion[] }
  | { available: false; reason: string };

function isGapQuestionType(value: string): value is GapQuestionType {
  return (GAP_QUESTION_TYPES as readonly string[]).includes(value);
}

const MAX_GAP_QUESTIONS = 8;
const MAX_GAP_SOURCES = 5;

/** Normalizes one proactive gap-questions response. Returns null for a non-object body. */
export function parseGapQuestionsReply(raw: unknown): GapQuestionsReply | null {
  const record = asRecord(raw);
  if (!record || typeof record.available !== "boolean") return null;
  if (!record.available) {
    return {
      available: false,
      reason: asString(record.reason).trim() || "主动追问助手暂时不可用",
    };
  }
  const questions: GapQuestion[] = [];
  if (Array.isArray(record.questions)) {
    for (const value of record.questions) {
      if (questions.length >= MAX_GAP_QUESTIONS) break;
      const item = asRecord(value);
      if (!item) continue;
      const title = asString(item.title).trim();
      const gapTypeRaw = asString(item.gapType).trim().toLowerCase();
      const content = asString(item.content).trim();
      const reason = asString(item.reason).trim();
      if (!title || !isGapQuestionType(gapTypeRaw) || (!content && !reason)) continue;
      const sources: string[] = [];
      if (Array.isArray(item.sources)) {
        for (const rawSource of item.sources) {
          if (typeof rawSource !== "string") continue;
          const source = rawSource.trim();
          if (!source) continue;
          if (!sources.some((existing) => existing.toLowerCase() === source.toLowerCase())) {
            sources.push(source);
          }
          if (sources.length >= MAX_GAP_SOURCES) break;
        }
      }
      if (sources.length === 0) continue;
      const priorityRaw = asString(item.priority).trim().toLowerCase();
      const priority: GapQuestionPriority = (
        GAP_QUESTION_PRIORITIES as readonly string[]
      ).includes(priorityRaw)
        ? (priorityRaw as GapQuestionPriority)
        : "medium";
      const existingRaw = asString(item.existingOqId).trim().toUpperCase();
      const existingOqId = /^OQ-\d+$/.test(existingRaw) ? existingRaw : null;
      questions.push({
        title,
        content,
        gapType: gapTypeRaw,
        reason,
        sources,
        priority,
        existingOqId,
        updateable: existingOqId !== null || item.updateable === true,
      });
    }
  }
  return { available: true, questions };
}

export function openQuestionCategory(
  catalog: ProjectKnowledgeBase | null,
): KnowledgeBaseCategory | null {
  if (!catalog) return null;
  return (
    catalog.knowledge.find(
      (category) =>
        category.key === "open_question" ||
        category.prefix.toUpperCase() === OPEN_QUESTION_PREFIX,
    ) ?? null
  );
}

function normalizeGapQuestionTitle(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s，。、；;：:,.!?！？（）()【】「」『』"'“”‘’_\-—/\\]+/g, "");
}

export interface GapQuestionWriteTarget {
  category: KnowledgeBaseCategory;
  existing: KnowledgeBaseEntry | null;
  /** A same-title entry that is 已确认/已废弃 must not be overwritten. */
  lockedExisting: KnowledgeBaseEntry | null;
}

/**
 * Resolves which OQ entry a gap question targets in a fresh catalog: an
 * explicit existingOqId, or a pending OQ with the same normalized title
 * (defensive against another writer creating it meanwhile). A confirmed or
 * deprecated entry is reported as lockedExisting so the caller refuses to
 * overwrite it.
 */
export function resolveGapQuestionWriteTarget(
  catalog: ProjectKnowledgeBase | null,
  question: GapQuestion,
): GapQuestionWriteTarget | null {
  const category = openQuestionCategory(catalog);
  if (!catalog || !category) return null;
  const entries = category.entries;
  const wanted = question.existingOqId?.trim().toUpperCase() ?? "";
  const normalizedTitle = normalizeGapQuestionTitle(question.title);
  const findLocked = () =>
    entries.find(
      (entry) =>
        (entry.status === "已确认" || entry.status === "已废弃") &&
        (entry.id.toUpperCase() === wanted ||
          normalizeGapQuestionTitle(entry.title) === normalizedTitle),
    ) ?? null;

  if (wanted) {
    const matched = entries.find((entry) => entry.id.toUpperCase() === wanted) ?? null;
    if (matched) {
      if (matched.status === "已确认" || matched.status === "已废弃") {
        return { category, existing: null, lockedExisting: matched };
      }
      return { category, existing: matched, lockedExisting: null };
    }
  }
  const pendingMatch =
    entries.find(
      (entry) =>
        (entry.status === "待确认" || entry.status === "") &&
        normalizedTitle !== "" &&
        normalizeGapQuestionTitle(entry.title) === normalizedTitle,
    ) ?? null;
  if (pendingMatch) {
    return { category, existing: pendingMatch, lockedExisting: null };
  }
  const locked = findLocked();
  return { category, existing: null, lockedExisting: locked };
}

function gapRelatedRequirements(catalog: ProjectKnowledgeBase, sources: readonly string[]): string[] {
  const wanted = new Set(sources.map((source) => source.trim().toUpperCase()).filter(Boolean));
  const related: string[] = [];
  const add = (values: readonly string[]) => {
    for (const value of values) {
      const trimmed = value.trim();
      if (trimmed && !related.includes(trimmed)) related.push(trimmed);
    }
  };
  for (const material of catalog.materials) {
    if (wanted.has(material.materialId.trim().toUpperCase())) {
      add(material.relatedRequirements);
    }
  }
  for (const category of catalog.knowledge) {
    for (const entry of category.entries) {
      if (wanted.has(entry.id.trim().toUpperCase())) add(entry.relatedRequirements);
    }
  }
  return related;
}

/** Appends the inline field answer recorded on a gap card to OQ content. */
function appendGapAnswer(content: string, answer: string): string {
  const trimmed = answer.trim();
  if (!trimmed) return content.trim();
  if (content.includes(trimmed)) return content.trim();
  return [content.trim(), `现场回答：${trimmed}`].filter(Boolean).join("\n");
}

function gapQuestionContent(question: GapQuestion, answer = ""): string {
  const pieces: string[] = [];
  const content = question.content.trim();
  if (content) pieces.push(content);
  const reason = question.reason.trim();
  if (reason) pieces.push(`缺口说明：${reason}`);
  return appendGapAnswer(pieces.join("\n"), answer);
}

/**
 * Allocates a new 待确认 OQ entry draft for a gap question. Returns null when
 * the catalog has no open_question category/doc or the question is incomplete.
 */
export function buildNewGapOpenQuestion(
  catalog: ProjectKnowledgeBase | null,
  question: GapQuestion,
  reservedIds: readonly string[] = [],
  answer = "",
): KnowledgeEntryDraft | null {
  const category = openQuestionCategory(catalog);
  if (!catalog || !category) return null;
  const title = question.title.trim();
  const sources = question.sources.map((source) => source.trim()).filter(Boolean);
  if (!title || sources.length === 0) return null;
  const existingIds = [
    ...catalog.knowledge.flatMap((item) => item.entries.map((entry) => entry.id)),
    ...reservedIds,
  ];
  const id = nextKnowledgeId(category.prefix || OPEN_QUESTION_PREFIX, existingIds);
  return {
    id,
    title,
    content: gapQuestionContent(question, answer) || title,
    source: sources.join("、"),
    relatedRequirements: gapRelatedRequirements(catalog, sources),
    status: "待确认",
  };
}

/**
 * Builds a 待确认 update for an existing pending OQ: keeps its id, title and
 * structured fields, appends the new supplement/reason, and merges sources.
 */
export function buildUpdatedGapOpenQuestion(
  existing: KnowledgeBaseEntry,
  question: GapQuestion,
  catalog: ProjectKnowledgeBase | null = null,
  answer = "",
): KnowledgeEntryDraft {
  const baseContent = existing.content.trim();
  const additions: string[] = [];
  const content = question.content.trim();
  if (content && !baseContent.includes(content)) additions.push(`补充：${content}`);
  const reason = question.reason.trim();
  if (reason && !baseContent.includes(reason)) additions.push(`缺口说明：${reason}`);
  const trimmedAnswer = answer.trim();
  if (trimmedAnswer && !baseContent.includes(trimmedAnswer)) additions.push(`现场回答：${trimmedAnswer}`);
  const mergedContent = [baseContent, ...additions].filter(Boolean).join("\n") || question.title.trim();

  const sources: string[] = [];
  const addSource = (raw: string) => {
    const source = raw.trim();
    if (!source) return;
    if (!sources.some((value) => value.toLowerCase() === source.toLowerCase())) sources.push(source);
  };
  for (const value of splitIdField(existing.source)) addSource(value);
  for (const value of question.sources) addSource(value);

  const related = [...existing.relatedRequirements];
  if (catalog) {
    for (const value of gapRelatedRequirements(catalog, question.sources)) {
      if (!related.includes(value)) related.push(value);
    }
  }
  return {
    id: existing.id,
    title: existing.title.trim() || question.title.trim(),
    content: mergedContent,
    condition: existing.condition || undefined,
    action: existing.action || undefined,
    exception: existing.exception || undefined,
    flowSteps: existing.flowSteps || undefined,
    flowException: existing.flowException || undefined,
    constraintCategory: existing.constraintCategory || undefined,
    constraintImpact: existing.constraintImpact || undefined,
    arbitration: existing.arbitration || undefined,
    arbitratedAt: existing.arbitratedAt || undefined,
    source: sources.join("、"),
    relatedRequirements: related,
    status: "待确认",
  };
}

// ---------------------------------------------------------------------------
// Structured assistant answers (MULT-112). The server validates citations
// against its own project projection and returns suggested follow-up
// questions when an answer has no knowledge-base basis; the workbench turns
// those questions into 待确认 OQ entries through the existing write endpoint.
// Older responses only carry {available, reply} and stay plain text.
// ---------------------------------------------------------------------------

export const ASSISTANT_CITATION_TYPES = ["material", "knowledge", "open_question", "file"] as const;
export type AssistantCitationType = (typeof ASSISTANT_CITATION_TYPES)[number];

export interface AssistantCitation {
  type: AssistantCitationType;
  id: string;
  title: string;
  /** Server-validated excerpt from a cited material's searchable text. */
  quote?: string;
  /** Rune offsets of the excerpt inside the material's searchable text. */
  start?: number;
  end?: number;
}

export interface SuggestedQuestion {
  question: string;
  reason: string;
}

export type ResearchAssistantReply =
  | {
      available: true;
      reply: string;
      /** null when the response predates structured answer fields. */
      grounded: boolean | null;
      citations: AssistantCitation[];
      suggestedQuestions: SuggestedQuestion[];
    }
  | { available: false; reason: string };

const ASSISTANT_UNUSABLE_REASON = "助手返回的内容无法识别";
const MAX_ASSISTANT_CITATIONS = 8;
const MAX_SUGGESTED_QUESTIONS = 3;

function isAssistantCitationType(value: string): value is AssistantCitationType {
  return (ASSISTANT_CITATION_TYPES as readonly string[]).includes(value);
}

function inferredCitationType(id: string): AssistantCitationType {
  const upper = id.toUpperCase();
  if (upper.startsWith("MAT-")) return "material";
  if (upper.startsWith(`${OPEN_QUESTION_PREFIX}-`)) return "open_question";
  return "knowledge";
}

export function suggestedQuestionKey(question: string): string {
  return normalizeGapQuestionTitle(question.trim());
}

/**
 * Normalizes one project assistant response. Responses without any structured
 * field read as legacy plain-text answers (`grounded: null`) so old servers
 * keep working without errors.
 */
export function parseResearchAssistantReply(raw: unknown): ResearchAssistantReply {
  const record = asRecord(raw);
  if (!record || record.available !== true) {
    const reason = record ? asString(record.reason).trim() : "";
    return { available: false, reason: reason || ASSISTANT_UNUSABLE_REASON };
  }
  const reply = asString(record.reply).trim();
  if (!reply) return { available: false, reason: ASSISTANT_UNUSABLE_REASON };

  const citations: AssistantCitation[] = [];
  const seenCitations = new Set<string>();
  if (Array.isArray(record.citations)) {
    for (const value of record.citations) {
      if (citations.length >= MAX_ASSISTANT_CITATIONS) break;
      const item = asRecord(value);
      if (!item) continue;
      const id = asString(item.id).trim();
      if (!id) continue;
      const seenKey = id.toUpperCase();
      if (seenCitations.has(seenKey)) continue;
      seenCitations.add(seenKey);
      const rawType = asString(item.type).trim().toLowerCase();
      const type = isAssistantCitationType(rawType) ? rawType : inferredCitationType(id);
      const title = asString(item.title).trim() || id;
      const citation: AssistantCitation = { type, id, title };
      const quote = asString(item.quote).trim();
      if (quote) {
        citation.quote = quote;
        if (typeof item.start === "number" && Number.isFinite(item.start)) citation.start = item.start;
        if (typeof item.end === "number" && Number.isFinite(item.end)) citation.end = item.end;
      }
      citations.push(citation);
    }
  }

  const suggestedQuestions: SuggestedQuestion[] = [];
  const seenQuestions = new Set<string>();
  if (Array.isArray(record.suggestedQuestions)) {
    for (const value of record.suggestedQuestions) {
      if (suggestedQuestions.length >= MAX_SUGGESTED_QUESTIONS) break;
      const item = asRecord(value);
      if (!item) continue;
      const question = asString(item.question).trim();
      if (!question) continue;
      const key = normalizeGapQuestionTitle(question);
      if (!key || seenQuestions.has(key)) continue;
      seenQuestions.add(key);
      suggestedQuestions.push({ question, reason: asString(item.reason).trim() });
    }
  }

  const hasStructured =
    typeof record.grounded === "boolean" ||
    Array.isArray(record.citations) ||
    Array.isArray(record.suggestedQuestions);
  let grounded: boolean | null = null;
  if (typeof record.grounded === "boolean") {
    grounded = record.grounded;
  } else if (hasStructured) {
    grounded = citations.length > 0;
  }
  if (grounded === true && citations.length === 0) grounded = false;

  return {
    available: true,
    reply,
    grounded,
    citations,
    suggestedQuestions,
  };
}

export interface SuggestedQuestionConversionInput {
  question: string;
  reason?: string;
  askedQuestion: string;
  /** The selected knowledge entry ID, material ID or asked document title. */
  contextRef: string;
}

/**
 * Allocates a new 待确认 OQ entry draft for an assistant suggested follow-up
 * question. The source records the current question context and the asked
 * document/material so the resulting OQ stays traceable.
 */
export function buildSuggestedQuestionOpenQuestion(
  catalog: ProjectKnowledgeBase | null,
  input: SuggestedQuestionConversionInput,
  reservedIds: readonly string[] = [],
): KnowledgeEntryDraft | null {
  const category = openQuestionCategory(catalog);
  if (!catalog || !category) return null;
  const title = input.question.trim();
  if (!title) return null;
  const reason = input.reason?.trim() ?? "";
  const asked = input.askedQuestion.trim();
  const context = input.contextRef.trim();
  const contentParts: string[] = [];
  if (reason) contentParts.push(`建议追问原因：${reason}`);
  if (asked) contentParts.push(`来源问题：${asked}`);
  const content = contentParts.join("\n") || title;
  const sourceParts: string[] = [];
  if (context) sourceParts.push(context);
  if (asked) sourceParts.push(`追问：${asked}`);
  const source = sourceParts.join("；") || "调研追问助手";
  const existingIds = [
    ...catalog.knowledge.flatMap((item) => item.entries.map((entry) => entry.id)),
    ...reservedIds,
  ];
  const id = nextKnowledgeId(category.prefix || OPEN_QUESTION_PREFIX, existingIds);
  return {
    id,
    title,
    content,
    source,
    relatedRequirements: context ? gapRelatedRequirements(catalog, [context]) : [],
    status: "待确认",
  };
}

// ---------------------------------------------------------------------------
// Unified Agent conversation (MULT-121): context capsule resolution and the
// intent-routed /assistant reply parser. The page always sends the resolved
// scope/ids; the server stays the source of truth for prompts and writes.
// ---------------------------------------------------------------------------

export type ResearchContextScope = "selection" | "preview" | "global";
export type ResearchContextSource = "selection" | "reference" | "preview" | "global";

export interface ResearchContextInput {
  selectedMaterialIds?: readonly string[];
  referencedMaterialIds?: readonly string[];
  previewMaterialId?: string | null;
}

export interface ResolvedResearchContext {
  scope: ResearchContextScope;
  source: ResearchContextSource;
  materialIds: string[];
  previewMaterialId: string | null;
}

export function normalizeMaterialIdList(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of ids) {
    const id = raw.trim().toUpperCase();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Context priority: checked materials (including manual @ references) >
 * single preview material > global project knowledge base. Referenced ids
 * merge into the selected set; removing the last entry falls back one level.
 */
export function resolveResearchContext(input: ResearchContextInput): ResolvedResearchContext {
  const selected = normalizeMaterialIdList(input.selectedMaterialIds ?? []);
  const referenced = normalizeMaterialIdList(input.referencedMaterialIds ?? []);
  const merged = normalizeMaterialIdList([...selected, ...referenced]);
  const preview = input.previewMaterialId?.trim().toUpperCase() || null;
  if (merged.length > 0) {
    return {
      scope: "selection",
      source: selected.length > 0 ? "selection" : "reference",
      materialIds: merged,
      previewMaterialId: preview,
    };
  }
  if (preview) {
    return {
      scope: "preview",
      source: "preview",
      materialIds: [preview],
      previewMaterialId: preview,
    };
  }
  return { scope: "global", source: "global", materialIds: [], previewMaterialId: null };
}

/** Splits a material scope into server-sized batches (the drafts/gap cap is 10). */
export function chunkMaterialIds(ids: readonly string[], size = 10): string[][] {
  const normalized = normalizeMaterialIdList(ids);
  if (size <= 0) return normalized.length > 0 ? [normalized] : [];
  const chunks: string[][] = [];
  for (let index = 0; index < normalized.length; index += size) {
    chunks.push(normalized.slice(index, index + size));
  }
  return chunks;
}

export type WorkbenchAssistantIntent = "question" | "extract_drafts" | "gap_questions" | "compound";

export interface WorkbenchDraftsResult {
  kind: "drafts";
  available: boolean;
  reason: string;
  entries: KnowledgeDraft[];
}

export interface WorkbenchGapsResult {
  kind: "gap_questions";
  available: boolean;
  reason: string;
  questions: GapQuestion[];
}

export type WorkbenchAssistantResult = WorkbenchDraftsResult | WorkbenchGapsResult;

export type WorkbenchAssistantReply =
  | { available: false; reason: string }
  | {
      available: true;
      intent: WorkbenchAssistantIntent;
      reply: string;
      grounded: boolean | null;
      citations: AssistantCitation[];
      suggestedQuestions: SuggestedQuestion[];
      results: WorkbenchAssistantResult[];
    };

function parseWorkbenchAssistantResult(value: unknown): WorkbenchAssistantResult | null {
  const record = asRecord(value);
  if (!record) return null;
  const kind = asString(record.kind).trim().toLowerCase();
  if (kind === "drafts") {
    const parsed = parseKnowledgeDraftReply(record);
    if (!parsed) return null;
    return parsed.available
      ? { kind: "drafts", available: true, reason: "", entries: parsed.entries }
      : { kind: "drafts", available: false, reason: parsed.reason, entries: [] };
  }
  if (kind === "gap_questions") {
    const parsed = parseGapQuestionsReply(record);
    if (!parsed) return null;
    return parsed.available
      ? { kind: "gap_questions", available: true, reason: "", questions: parsed.questions }
      : { kind: "gap_questions", available: false, reason: parsed.reason, questions: [] };
  }
  return null;
}

function normalizeAssistantIntent(raw: string): WorkbenchAssistantIntent | null {
  switch (raw.trim().toLowerCase()) {
    case "question":
      return "question";
    case "extract_drafts":
      return "extract_drafts";
    case "gap_questions":
      return "gap_questions";
    case "compound":
      return "compound";
    default:
      return null;
  }
}

/**
 * Normalizes the unified /api/workbench/assistant response (intent + results)
 * and keeps legacy question answers / old servers readable.
 */
export function parseWorkbenchAssistantReply(raw: unknown): WorkbenchAssistantReply {
  const record = asRecord(raw);
  if (!record || record.available !== true) {
    const reason = record ? asString(record.reason).trim() : "";
    return { available: false, reason: reason || ASSISTANT_UNUSABLE_REASON };
  }
  const rawReply = asString(record.reply).trim();
  const legacy = parseResearchAssistantReply(
    rawReply ? record : { ...record, reply: "__pending__" },
  );
  if (!legacy.available) return legacy;

  const results: WorkbenchAssistantResult[] = [];
  if (Array.isArray(record.results)) {
    for (const value of record.results) {
      const parsed = parseWorkbenchAssistantResult(value);
      if (parsed) results.push(parsed);
    }
  }
  // Older/single-capability responses may only carry top-level entries or
  // questions; project them into the same results list.
  if (results.length === 0) {
    if (Array.isArray(record.entries)) {
      const parsed = parseKnowledgeDraftReply({ available: true, entries: record.entries });
      if (parsed?.available) {
        results.push({ kind: "drafts", available: true, reason: "", entries: parsed.entries });
      }
    }
    if (Array.isArray(record.questions)) {
      const parsed = parseGapQuestionsReply({ available: true, questions: record.questions });
      if (parsed?.available) {
        results.push({
          kind: "gap_questions",
          available: true,
          reason: "",
          questions: parsed.questions,
        });
      }
    }
  }

  let intent = normalizeAssistantIntent(asString(record.intent));
  if (!intent) {
    if (results.length > 1) intent = "compound";
    else if (results[0]?.kind === "drafts") intent = "extract_drafts";
    else if (results[0]?.kind === "gap_questions") intent = "gap_questions";
    else intent = "question";
  }
  if (intent === "compound" && results.length === 1) {
    intent = results[0]?.kind === "drafts" ? "extract_drafts" : "gap_questions";
  }

  let reply = rawReply;
  if (!reply && results.length > 0) {
    reply =
      results[0]?.kind === "drafts"
        ? "已完成知识草稿整理。"
        : "已完成知识缺口扫描。";
  }
  if (!reply) return { available: false, reason: ASSISTANT_UNUSABLE_REASON };

  return {
    available: true,
    intent,
    reply,
    grounded: legacy.grounded,
    citations: legacy.citations,
    suggestedQuestions: legacy.suggestedQuestions,
    results,
  };
}

// ---------------------------------------------------------------------------
// Project resource import: the assistant reads files from the project's Git
// repository / local directory and returns candidate materials; the page
// writes the selected ones into 01 原始素材 through the normal doc API.
// ---------------------------------------------------------------------------

export const PROJECT_IMPORT_MAX_MATERIALS = 8;

export interface ProjectImportMaterial {
  path: string;
  title: string;
  materialType: string;
  content: string;
}

export type ProjectImportReply =
  | { available: true; reply: string; materials: ProjectImportMaterial[] }
  | { available: false; reason: string };

export function parseProjectImportReply(raw: unknown): ProjectImportReply {
  const record = asRecord(raw);
  if (!record || record.available !== true) {
    const reason = record ? asString(record.reason).trim() : "";
    return { available: false, reason: reason || ASSISTANT_UNUSABLE_REASON };
  }
  const materials: ProjectImportMaterial[] = [];
  const seen = new Set<string>();
  if (Array.isArray(record.materials)) {
    for (const value of record.materials) {
      if (materials.length >= PROJECT_IMPORT_MAX_MATERIALS) break;
      const item = asRecord(value);
      if (!item) continue;
      const path = asString(item.path).trim();
      const content = asString(item.content).trim();
      if (!path || !content) continue;
      const key = path.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const title = asString(item.title).trim() || path.split("/").pop() || path;
      const rawType = asString(item.materialType).trim();
      const materialType = (MATERIAL_TYPES as readonly string[]).includes(rawType) ? rawType : "项目背景";
      materials.push({ path, title, materialType, content });
    }
  }
  const reply =
    asString(record.reply).trim() ||
    (materials.length === 0
      ? "项目资源里没有找到可导入的文档素材。"
      : `已从项目资源找到 ${materials.length} 份可导入素材，确认后写入 01 原始素材。`);
  return { available: true, reply, materials };
}

export type ProjectResourceSummary =
  | { kind: "github_repo"; id: string; label: string; url: string; ref: string }
  | { kind: "local_directory"; id: string; label: string; localPath: string; executionMode: string };

export function parseProjectResourcesResponse(raw: unknown): ProjectResourceSummary[] | null {
  const record = asRecord(raw);
  if (!record || !Array.isArray(record.resources)) return null;
  const resources: ProjectResourceSummary[] = [];
  for (const value of record.resources) {
    const item = asRecord(value);
    if (!item) continue;
    const id = asString(item.id).trim();
    const type = asString(item.resource_type).trim();
    const ref = asRecord(item.resource_ref) ?? {};
    const label = asString(item.label).trim();
    if (type === "github_repo") {
      const url = asString(ref.url).trim();
      if (!url) continue;
      resources.push({
        kind: "github_repo",
        id,
        label: label || url,
        url,
        ref: asString(ref.ref).trim(),
      });
      continue;
    }
    if (type === "local_directory") {
      const localPath = asString(ref.local_path).trim();
      if (!localPath) continue;
      const refLabel = asString(ref.label).trim();
      resources.push({
        kind: "local_directory",
        id,
        label: label || refLabel || localPath,
        localPath,
        executionMode: asString(ref.execution_mode).trim(),
      });
    }
  }
  return resources;
}
