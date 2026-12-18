import type { ContractRecord } from "@multica/custom-omac/model";
import type { WorkbenchRequirement } from "../workbench-model";
import {
  allKnowledgeEntries,
  type DocsCatalog,
  type DocsDocSummary,
} from "./model";
import {
  WORKSHOP_TEMPLATES,
  assembleWorkshopContext,
  buildWorkshopDocContent,
  defaultWorkshopParams,
  parseWorkshopDocMeta,
  replaceWorkshopDocBody,
  setWorkshopDocStatus,
  workshopDocBody,
  workshopDiffLines,
  workshopTemplate,
  type WorkshopContext,
  type WorkshopDiffLine,
  type WorkshopDocMeta,
  type WorkshopLength,
  type WorkshopParams,
  type WorkshopScope,
  type WorkshopTemplate,
} from "./workshop-model";

/**
 * MULT-107 pure model for multi-version workshop documents (对内版 / 客户版 /
 * 精简汇报版), external-version desensitization checks/redaction and source
 * staleness detection. All documents still persist through the existing doc
 * API into `03 阶段文档`; variants keep independent revisions and record
 * their source master `docId@revision` in the metadata header.
 */

export const WORKSHOP_VARIANT_KINDS = ["internal", "customer", "brief"] as const;
export type WorkshopVariantKind = (typeof WORKSHOP_VARIANT_KINDS)[number];

export interface WorkshopVariantConfig {
  kind: WorkshopVariantKind;
  label: string;
  scope: WorkshopScope;
  length: WorkshopLength;
  audience: string;
  description: string;
}

export const WORKSHOP_VARIANTS: readonly WorkshopVariantConfig[] = [
  {
    kind: "internal",
    label: "对内版",
    scope: "内部",
    length: "详细",
    audience: "内部项目组",
    description: "保留内部信息与内部追踪说明；未确认知识/OQ 仍逐项标注待确认，不得写成结论。",
  },
  {
    kind: "customer",
    label: "客户版",
    scope: "对外",
    length: "中等",
    audience: "客户 / 对外受众",
    description: "面向客户；生成前执行对外脱敏检查，移除内部标识、内部风险/评论/人员信息与未确认内容。",
  },
  {
    kind: "brief",
    label: "精简汇报版",
    scope: "内部",
    length: "简短",
    audience: "管理层 / 汇报受众",
    description: "保留关键结论与来源引用的精简篇幅，便于快速汇报。",
  },
];

export function workshopVariant(kindOrLabel: string): WorkshopVariantConfig | null {
  const wanted = kindOrLabel.trim();
  if (!wanted) return null;
  return (
    WORKSHOP_VARIANTS.find(
      (entry) => entry.kind === wanted || entry.label === wanted,
    ) ?? null
  );
}

export function matchWorkshopTemplate(meta: Pick<WorkshopDocMeta, "template">): WorkshopTemplate {
  return (
    WORKSHOP_TEMPLATES.find(
      (entry) => entry.label === meta.template || entry.shortLabel === meta.template,
    ) ?? workshopTemplate("progress_report")
  );
}

export function paramsFromMasterMeta(
  meta: WorkshopDocMeta,
  template: WorkshopTemplate,
  overrides: Partial<WorkshopParams> = {},
): WorkshopParams {
  return defaultWorkshopParams(template.key, {
    audience: meta.audience || template.defaultAudience,
    purpose: meta.purpose || template.defaultPurpose,
    scope: meta.scope === "对外" ? "对外" : "内部",
    length: template.defaultLength,
    relatedRequirements: [...meta.relatedRequirements],
    instruction: "",
    ...overrides,
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function lineMentionsAnyId(line: string, ids: ReadonlySet<string>): boolean {
  for (const id of ids) {
    if (!id) continue;
    if (new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(id)}([^A-Za-z0-9]|$)`, "i").test(line)) {
      return true;
    }
  }
  return false;
}

/**
 * Pending knowledge/OQ ids from the catalog plus the metadata header's source
 * ids. Used to make sure internal versions mark unconfirmed facts 待确认 and
 * external versions remove them.
 */
export function pendingKnowledgeIds(
  meta: Pick<WorkshopDocMeta, "sourceKnowledgeIds">,
  catalog: DocsCatalog | null,
): string[] {
  const ids = new Set<string>();
  if (catalog) {
    const entries = allKnowledgeEntries(catalog);
    const byId = new Map(entries.map((entry) => [entry.id.toUpperCase(), entry]));
    for (const entry of entries) {
      if (entry.status !== "已确认" && entry.status !== "已废弃") ids.add(entry.id.toUpperCase());
    }
    for (const id of meta.sourceKnowledgeIds) {
      const entry = byId.get(id.toUpperCase());
      if (!entry || (entry.status !== "已确认" && entry.status !== "已废弃")) {
        ids.add(id.toUpperCase());
      }
    }
  } else {
    for (const id of meta.sourceKnowledgeIds) {
      if (/^OQ-/i.test(id)) ids.add(id.toUpperCase());
    }
  }
  return [...ids];
}

/** Internal version: keep internal details but mark unconfirmed lines 待确认. */
export function ensureUnconfirmedMarked(
  body: string,
  pendingIds: ReadonlySet<string>,
): string {
  return body
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      if (!line.trim()) return line;
      const needsMark =
        lineMentionsAnyId(line, pendingIds) || /\bOQ-\d+\b/i.test(line);
      if (needsMark && !line.includes("待确认")) return `${line}（待确认）`;
      return line;
    })
    .join("\n");
}

/**
 * External version: remove internal Issue identifiers, internal
 * risks/comments/personnel info and unconfirmed/missing-fact lines so the
 * result passes the external desensitization check.
 */
export function redactExternalBody(
  body: string,
  pendingIds: ReadonlySet<string>,
): string {
  const normalized = body.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const output: string[] = [];
  let redacted = false;
  const redactIds = (line: string): string =>
    line.replace(/\bMULT-\d+\b/gi, "内部编号已脱敏");

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (output.length > 0 && output[output.length - 1] !== "") output.push("");
      continue;
    }
    if (/^#{1,6}\s/.test(trimmed)) {
      const nextHeading = redactIds(line);
      if (nextHeading !== line) redacted = true;
      output.push(nextHeading);
      continue;
    }
    const next = redactIds(line);
    if (next !== line) redacted = true;
    const sensitive =
      /内部风险|内部评论|内部批注|内部备注|内部人员|内部成员|内部未决|内部追踪|员工姓名|手机号|未决\s*OQ/i.test(
        next,
      );
    const unconfirmed =
      /待确认|待补充/.test(next) ||
      /\bOQ-\d+\b/i.test(next) ||
      lineMentionsAnyId(next, pendingIds);
    if (sensitive || unconfirmed) {
      redacted = true;
      continue;
    }
    output.push(next);
  }

  // Collapse blank lines created by removed bullets.
  const cleaned: string[] = [];
  for (const line of output) {
    if (line === "" && cleaned[cleaned.length - 1] === "") continue;
    cleaned.push(line);
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === "") cleaned.pop();
  if (!redacted) return cleaned.join("\n").trim();
  return [`- （对外版已脱敏处理）`, "", ...cleaned].join("\n").trim();
}

/** Concise report version: keep section headings, citations and at most 2 bullets per section. */
export function condenseBriefBody(
  body: string,
  pendingIds: ReadonlySet<string>,
): string {
  const marked = ensureUnconfirmedMarked(body, pendingIds);
  const lines = marked.split("\n");
  const hasHeading = lines.some((line) => /^#{1,6}\s/.test(line.trim()));
  if (!hasHeading) {
    return lines
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 6)
      .join("\n");
  }
  const output: string[] = [];
  let bulletsInSection = 0;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s/.test(trimmed)) {
      output.push(raw);
      bulletsInSection = 0;
      continue;
    }
    const isBullet = /^[-*+]\s/.test(trimmed);
    if (bulletsInSection >= 2) continue;
    output.push(raw);
    if (isBullet) bulletsInSection += 1;
  }
  return output.join("\n").trim();
}

export function buildVariantBody(
  masterBody: string,
  kind: WorkshopVariantKind,
  pendingIds: ReadonlySet<string>,
): string {
  if (kind === "customer") return redactExternalBody(masterBody, pendingIds);
  if (kind === "brief") return condenseBriefBody(masterBody, pendingIds);
  return ensureUnconfirmedMarked(masterBody, pendingIds);
}

export interface VariantDraftResult {
  title: string;
  content: string;
  meta: WorkshopDocMeta;
  config: WorkshopVariantConfig;
  context: WorkshopContext;
}

/** Generates one audience variant document from a master workshop document. */
export function buildVariantDraft(input: {
  masterDocId: string;
  masterRevision: number | null;
  masterTitle: string;
  masterContent: string;
  kind: WorkshopVariantKind;
  projectName: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  contracts?: readonly ContractRecord[];
  excludeStageDocIds?: readonly string[];
}): VariantDraftResult {
  const config = workshopVariant(input.kind)!;
  const masterMeta = parseWorkshopDocMeta(input.masterContent);
  const template = matchWorkshopTemplate(masterMeta);
  const params = paramsFromMasterMeta(masterMeta, template, {
    audience: config.audience,
    scope: config.scope,
    length: config.length,
    instruction: `基于母版《${input.masterTitle}》生成${config.label}`,
  });
  const context = assembleWorkshopContext({
    projectName: input.projectName,
    catalog: input.catalog,
    requirements: input.requirements,
    templateKey: template.key,
    params,
    contracts: input.contracts,
    excludeStageDocIds: input.excludeStageDocIds,
  });
  const pending = new Set(pendingKnowledgeIds(masterMeta, input.catalog));
  const masterBody = workshopDocBody(input.masterContent);
  const body = buildVariantBody(masterBody, config.kind, pending);
  const content = buildWorkshopDocContent({
    projectName: input.projectName,
    template,
    params,
    context,
    body,
    status: "AI 草稿",
    variantLabel: config.label,
    sourceMaster: `${input.masterDocId}@${input.masterRevision ?? 0}`,
    redactionAck: false,
    generationMethod: `基于母版生成（${config.label}）`,
  });
  return {
    title: `${input.masterTitle}（${config.label}）`,
    content,
    meta: parseWorkshopDocMeta(content),
    config,
    context,
  };
}

export interface ParsedVariantMeta {
  kind: WorkshopVariantKind;
  label: string;
  config: WorkshopVariantConfig;
  sourceMaster: string;
  masterDocId: string;
  masterRevision: number | null;
  redactionAck: boolean;
  meta: WorkshopDocMeta;
}

function splitRef(ref: string): { id: string; revision: number | null } {
  const index = ref.lastIndexOf("@");
  if (index <= 0) return { id: ref.trim(), revision: null };
  const revision = Number(ref.slice(index + 1));
  return {
    id: ref.slice(0, index).trim(),
    revision: Number.isFinite(revision) ? revision : null,
  };
}

export function parseVariantMeta(content: string): ParsedVariantMeta | null {
  const meta = parseWorkshopDocMeta(content);
  const label = meta.variantLabel ?? "";
  const sourceMaster = meta.sourceMaster ?? "";
  if (!label && !sourceMaster) return null;
  const config = workshopVariant(label) ?? WORKSHOP_VARIANTS[0]!;
  const master = sourceMaster ? splitRef(sourceMaster) : { id: "", revision: null };
  return {
    kind: config.kind,
    label: config.label,
    config,
    sourceMaster,
    masterDocId: master.id,
    masterRevision: master.revision,
    redactionAck: meta.redactionAck === true,
    meta,
  };
}

interface RevisionLookup {
  stageDocs: Map<string, number>;
  archiveDocs: Map<string, number>;
}

function revisionLookup(catalog: DocsCatalog | null): RevisionLookup {
  const stageDocs = new Map<string, number>();
  const archiveDocs = new Map<string, number>();
  if (!catalog) return { stageDocs, archiveDocs };
  for (const doc of catalog.stageDocs) {
    if (doc.docId && typeof doc.revision === "number") stageDocs.set(doc.docId, doc.revision);
  }
  for (const doc of catalog.archiveDocs ?? []) {
    if (typeof doc.revision === "number") archiveDocs.set(doc.id, doc.revision);
  }
  return { stageDocs, archiveDocs };
}

/**
 * Compares basis docs/archive revisions and requirement status snapshots
 * recorded in the metadata header against the current catalog and pool.
 */
export function basisStaleReasons(
  meta: Pick<WorkshopDocMeta, "basisStageDocs" | "basisArchiveDocs" | "requirementStatuses">,
  catalog: DocsCatalog | null,
  requirements?: readonly WorkbenchRequirement[],
): string[] {
  const reasons: string[] = [];
  const lookup = revisionLookup(catalog);
  for (const ref of meta.basisStageDocs ?? []) {
    if (!ref || ref === "无") continue;
    const parsed = splitRef(ref);
    if (!parsed.id) continue;
    const current = lookup.stageDocs.get(parsed.id);
    if (current === undefined) {
      reasons.push(`依据阶段文档已不可用：${ref}`);
    } else if (parsed.revision !== null && current !== parsed.revision) {
      reasons.push(`依据阶段文档已更新：${parsed.id}@${parsed.revision} → @${current}`);
    }
  }
  for (const ref of meta.basisArchiveDocs ?? []) {
    if (!ref || ref === "无") continue;
    const parsed = splitRef(ref);
    if (!parsed.id) continue;
    const current = lookup.archiveDocs.get(parsed.id);
    if (current === undefined) {
      reasons.push(`依据归档文档已不可用：${ref}`);
    } else if (parsed.revision !== null && current !== parsed.revision) {
      reasons.push(`依据归档文档已更新：${parsed.id}@${parsed.revision} → @${current}`);
    }
  }
  if (requirements) {
    const byId = new Map(requirements.map((row) => [row.id.toUpperCase(), row]));
    for (const entry of meta.requirementStatuses ?? []) {
      if (!entry || entry === "无") continue;
      const eq = entry.indexOf("=");
      if (eq <= 0) continue;
      const id = entry.slice(0, eq).trim().toUpperCase();
      const expected = entry.slice(eq + 1).trim();
      const row = byId.get(id);
      if (!row) {
        reasons.push(`关联需求已不在需求池：${id}`);
        continue;
      }
      const current = row.status || row.statusKey || "未知";
      if (expected && current !== expected) {
        reasons.push(`关联需求状态已变化：${id} ${expected} → ${current}`);
      }
    }
  }
  return reasons;
}

export interface StaleCheckResult {
  stale: boolean;
  reasons: string[];
}

export function variantStaleCheck(
  contentOrMeta: string | WorkshopDocMeta,
  catalog: DocsCatalog | null,
  requirements?: readonly WorkbenchRequirement[],
): StaleCheckResult {
  const meta =
    typeof contentOrMeta === "string" ? parseWorkshopDocMeta(contentOrMeta) : contentOrMeta;
  const reasons = basisStaleReasons(meta, catalog, requirements);
  const sourceMaster = meta.sourceMaster ?? "";
  if (sourceMaster) {
    const master = splitRef(sourceMaster);
    if (master.id) {
      const lookup = revisionLookup(catalog);
      const current = lookup.stageDocs.get(master.id);
      if (current === undefined) {
        reasons.push(`来源母版已不可用：${sourceMaster}`);
      } else if (master.revision !== null && current !== master.revision) {
        reasons.push(`来源母版已更新：${master.id}@${master.revision} → @${current}`);
      }
    }
  }
  return { stale: reasons.length > 0, reasons };
}

/** Draft box / any workshop doc staleness: source master + basis docs + requirement status. */
export function detectWorkshopDocStaleness(
  content: string,
  catalog: DocsCatalog | null,
  requirements?: readonly WorkbenchRequirement[],
): StaleCheckResult {
  return variantStaleCheck(content, catalog, requirements);
}

export type ExternalRedactionIssueKind =
  | "internal_id"
  | "internal_risk"
  | "internal_comment"
  | "internal_person"
  | "unconfirmed_item";

export interface ExternalRedactionIssue {
  kind: ExternalRedactionIssueKind;
  severity: "block";
  message: string;
}

export interface ExternalRedactionResult {
  ok: boolean;
  issues: ExternalRedactionIssue[];
}

/** Detects content that must not be finalized in an external version. */
export function checkExternalRedaction(input: {
  meta: WorkshopDocMeta;
  content?: string;
  catalog?: DocsCatalog | null;
}): ExternalRedactionResult {
  const body = workshopDocBody(input.content ?? input.meta.body);
  const issues: ExternalRedactionIssue[] = [];
  const seen = new Set<string>();
  const add = (kind: ExternalRedactionIssueKind, message: string) => {
    const key = `${kind}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({ kind, severity: "block", message });
  };

  for (const match of body.matchAll(/\bMULT-\d+\b/gi)) {
    add("internal_id", `内部 Issue 标识：${match[0]}`);
  }
  for (const match of body.matchAll(/内部风险|内部未决|内部追踪/g)) {
    add("internal_risk", `内部风险/未决信息：${match[0]}`);
  }
  for (const match of body.matchAll(/内部评论|内部批注|内部备注/g)) {
    add("internal_comment", `内部评论信息：${match[0]}`);
  }
  for (const match of body.matchAll(/内部人员|内部成员|员工姓名|手机号|未决\s*OQ/gi)) {
    add("internal_person", `内部人员/未决项信息：${match[0]}`);
  }

  const pendingIds = new Set(pendingKnowledgeIds(input.meta, input.catalog ?? null));
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    for (const keyword of ["待确认", "待补充"]) {
      if (trimmed.includes(keyword)) {
        add("unconfirmed_item", `包含未确认/缺失事实标注：${keyword}`);
      }
    }
    for (const match of trimmed.matchAll(/\bOQ-\d+\b/gi)) {
      add("unconfirmed_item", `引用了未决 OQ：${match[0]}`);
    }
    for (const id of pendingIds) {
      if (
        new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(id)}([^A-Za-z0-9]|$)`, "i").test(trimmed)
      ) {
        add("unconfirmed_item", `引用了未确认知识：${id}`);
      }
    }
  }

  return { ok: issues.length === 0, issues };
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

/** Removes internal/unconfirmed content from the body and resets the redaction ack. */
export function applyExternalRedaction(content: string, catalog?: DocsCatalog | null): string {
  const meta = parseWorkshopDocMeta(content);
  const pending = new Set(pendingKnowledgeIds(meta, catalog ?? null));
  const body = redactExternalBody(workshopDocBody(content), pending);
  const next = replaceWorkshopDocBody(content, body);
  return replaceHeaderField(next, "脱敏确认", "未确认");
}

/** Records the human confirmation that the external desensitization result was reviewed. */
export function setExternalRedactionAck(content: string, confirmed: boolean): string {
  return replaceHeaderField(content, "脱敏确认", confirmed ? "已确认" : "未确认");
}

export interface FinalizeGateResult {
  allowed: boolean;
  requiresRedaction: boolean;
  issues: ExternalRedactionIssue[];
  reason: string;
}

/**
 * External versions cannot be finalized until blocking redaction issues are
 * resolved and a human confirmed the redaction result. Internal versions keep
 * the existing human-driven finalize behavior.
 */
export function evaluateFinalizeGate(input: {
  meta: WorkshopDocMeta;
  content?: string;
  catalog?: DocsCatalog | null;
}): FinalizeGateResult {
  if (input.meta.scope !== "对外") {
    return { allowed: true, requiresRedaction: false, issues: [], reason: "" };
  }
  const result = checkExternalRedaction({
    meta: input.meta,
    content: input.content,
    catalog: input.catalog,
  });
  if (!result.ok) {
    return {
      allowed: false,
      requiresRedaction: true,
      issues: result.issues,
      reason: "对外版存在内部标识/敏感信息或未确认内容，请先应用脱敏处理。",
    };
  }
  if (!input.meta.redactionAck) {
    return {
      allowed: false,
      requiresRedaction: true,
      issues: [],
      reason: "对外版需人工确认脱敏检查结果后才能定稿。",
    };
  }
  return { allowed: true, requiresRedaction: false, issues: [], reason: "" };
}

/** Regenerates a variant from the latest master, preserving its status. */
export function rebuildVariantContent(input: {
  existingContent: string;
  existingDocId?: string;
  masterDocId: string;
  masterRevision: number | null;
  masterTitle: string;
  masterContent: string;
  projectName: string;
  catalog: DocsCatalog | null;
  requirements: readonly WorkbenchRequirement[];
  contracts?: readonly ContractRecord[];
}): { nextContent: string; diff: WorkshopDiffLine[] } | null {
  const parsed = parseVariantMeta(input.existingContent);
  if (!parsed) return null;
  const draft = buildVariantDraft({
    masterDocId: input.masterDocId,
    masterRevision: input.masterRevision,
    masterTitle: input.masterTitle,
    masterContent: input.masterContent,
    kind: parsed.kind,
    projectName: input.projectName,
    catalog: input.catalog,
    requirements: input.requirements,
    contracts: input.contracts,
    ...(input.existingDocId ? { excludeStageDocIds: [input.existingDocId] } : {}),
  });
  const status = parsed.meta.status;
  const nextContent = setWorkshopDocStatus(draft.content, status);
  return {
    nextContent,
    diff: workshopDiffLines(input.existingContent, nextContent),
  };
}

/** Archive doc summaries used by the retro summary template. */
export function archiveDocsFromCatalog(catalog: DocsCatalog | null): readonly DocsDocSummary[] {
  return catalog?.archiveDocs ?? [];
}
