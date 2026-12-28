import type { IssueProperty, IssuePropertyValues, Project } from "@multica/core/types";
import {
  buildKnowledgeCoverage,
  type CoverageRefinementInput,
  type KnowledgeCoverage,
  type KnowledgeCoverageCategory,
  type OutlineCoverageSummary,
} from "./coverage-model";
import type { RefinementSummary } from "./extraction-model";
import { researchDeliverableDocs } from "./deliverable-model";
import { isMaterialParseReady } from "./evidence-model";
import { deriveGaps } from "./gap-model";
import {
  REQUIREMENT_STATES,
  parseRequirementSections,
  requirementStateOf,
  type RequirementState,
} from "./requirement-model";
import {
  entryReviewState,
  materialDisplayName,
  type EntryChangeInfo,
  type KnowledgeBaseEntry,
  type ProjectKnowledgeBase,
} from "./model";

/**
 * Pure model behind the research overview page. Every number is derived from
 * the data the workbench already holds (project knowledge base, entry changes,
 * project candidates, the doc tree and the local review store) — no new
 * request and no new table.
 */

export interface ResearchOverviewRequirement {
  id?: string;
  title?: string;
  updatedAt?: string | null;
  description?: string | null;
  properties?: IssuePropertyValues;
}

/** Structurally compatible with `review-model.ChangeProposal`. */
export interface ResearchOverviewProposal {
  id: string;
  kind: "update" | "new" | "conflict";
  /** Only `"待审核"` proposals count as candidate facts. */
  status: string;
  target: { kind: "update" | "new"; entryId?: string; title?: string };
  sources?: readonly { materialId: string }[];
  proposed?: { title?: string };
  conflict?: {
    existing?: { title?: string; content?: string };
    incoming?: { title?: string; content?: string };
    reason?: string;
  };
}

/** Structurally compatible with `review-model.ReviewRecord`. */
export interface ResearchOverviewReviewRecord {
  id: string;
  at: string;
  actor: string;
  action: "accepted" | "modified" | "rejected" | "marked_conflict" | "arbitrated";
  entryId: string;
  note?: string;
  decisionCode?: string;
}

export interface ResearchOverviewInput {
  catalog: ProjectKnowledgeBase | null;
  changes?: Readonly<Record<string, EntryChangeInfo>>;
  /** Current project candidate requirements. */
  candidates?: readonly ResearchOverviewRequirement[];
  /** `updatedAt` by doc id, from the workspace doc tree. Missing ids are ignored. */
  docUpdatedAt?: Readonly<Record<string, string>>;
  /** Compatibility field; used as the candidate-fact count when `proposals` is omitted. */
  pendingReviewCount?: number;
  /** MULT-251 refinement summary (structurally compatible); omitted fields fall back to catalog derivation. */
  refinement?: CoverageRefinementInput | RefinementSummary | null;
  /** AI review proposals from the local review store. */
  proposals?: readonly ResearchOverviewProposal[];
  /** Local review history (fills in when no persisted record exists for the entry). */
  reviewRecords?: readonly ResearchOverviewReviewRecord[];
  /** Requirement-state property definitions (`propertyListOptions`). */
  requirementDefinitions?: readonly IssueProperty[];
}

export type ResearchOverviewCategoryCoverage = KnowledgeCoverageCategory;

export interface OverviewKnowledgeStates {
  confirmed: number;
  pendingReview: number;
  conflict: number;
  deprecated: number;
}

export interface OverviewPendingSummary {
  /** Deduplicated pending total N. */
  total: number;
  /** Pending AI proposals X. */
  candidateFacts: number;
  /** Explicit conflicts awaiting arbitration Y. */
  conflicts: number;
  /** Open questions awaiting the customer Z. */
  customerConfirmations: number;
}

export interface OverviewTodoReview {
  kind: "review";
  id: "review";
  count: number;
  materialNames: readonly string[];
  targetTitles: readonly string[];
}

export interface OverviewTodoConflict {
  kind: "conflict";
  id: string;
  entryId: string;
  entryTitle: string;
  materialName: string;
  existingSummary: string;
  incomingSummary: string;
}

export interface OverviewTodoMaterial {
  kind: "material";
  id: string;
  materialId: string;
  materialName: string;
  parseError: string;
}

export interface OverviewTodoGaps {
  kind: "gaps";
  id: "gaps";
  customerCount: number;
  missingCount: number;
  conflictCount: number;
}

export type OverviewTodoItem =
  | OverviewTodoReview
  | OverviewTodoConflict
  | OverviewTodoMaterial
  | OverviewTodoGaps;

export interface OverviewActivityItem {
  id: string;
  /** ISO-8601 timestamp. */
  at: string;
  kind: "knowledge" | "requirement" | "material" | "review";
  actor?: string;
  action: string;
  subject: string;
  result?: string;
}

export interface ResearchOverviewModel {
  /** True when the project has no materials, no knowledge entries and no candidates. */
  empty: boolean;
  materialCount: number;
  knowledgeCount: number;
  confirmedKnowledgeCount: number;
  candidateCount: number;
  deliverableCount: number;
  /** Knowledge coverage model — the single source of truth the overview UI consumes. */
  coverage: KnowledgeCoverage;
  /** Compatibility fields derived from `coverage`. */
  coveragePercent: number;
  coveredCategories: number;
  categoryCount: number;
  categoryCoverage: readonly ResearchOverviewCategoryCoverage[];
  /** Entries still waiting for a human: pending / added / revised (never conflicts). */
  pendingCount: number;
  /** AI change proposals waiting for review. */
  pendingReviewCount: number;
  conflictCount: number;
  /** Materials ready to be read / cited / extracted (已解析). */
  readyMaterialCount: number;
  /** Materials still importing or parsing. */
  parsingMaterialCount: number;
  /** Materials whose parse failed, with the reason. */
  failedMaterials: readonly { id: string; name: string; parseError: string }[];
  /** Newest timestamp across the project's knowledge docs and candidates, ISO-8601. */
  lastUpdatedAt: string | null;

  knowledgeStates: OverviewKnowledgeStates;
  requirementStates: Readonly<Record<RequirementState, number>>;
  confirmedRequirementCount: number;
  pending: OverviewPendingSummary;
  outline: OutlineCoverageSummary;
  todos: readonly OverviewTodoItem[];
  activity: readonly OverviewActivityItem[];
  /** MULT-251 refinement summary, present when the caller passed a full summary. */
  refinement?: RefinementSummary | null;
}

const MAX_OVERVIEW_ACTIVITY = 10;
const SUMMARY_LIMIT = 80;
const MAX_TODO_NAMES = 3;
const SOURCE_FALLBACK = "来源材料";
const MATERIAL_ID_RE = /MAT-\d{3,}/i;
const LOCAL_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;

/** Doc ids that belong to the project knowledge base (materials, knowledge, stage and archive docs). */
export function researchProjectDocIds(catalog: ProjectKnowledgeBase | null): string[] {
  if (!catalog) return [];
  const ids = new Set<string>();
  const add = (id?: string | null) => {
    if (id && id.trim()) ids.add(id.trim());
  };
  add(catalog.tree.indexDoc?.id);
  for (const material of catalog.materials) add(material.docId);
  for (const category of catalog.knowledge) {
    for (const document of category.documents) add(document.id);
  }
  for (const doc of catalog.stageDocs) add(doc.docId);
  for (const doc of catalog.archiveDocs ?? []) add(doc.id);
  return Array.from(ids);
}

function latestTimestamp(values: Iterable<string | null | undefined>): string | null {
  let best: string | null = null;
  let bestTime = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    const raw = value?.trim();
    if (!raw) continue;
    const time = Date.parse(raw);
    if (Number.isNaN(time)) continue;
    if (time > bestTime) {
      bestTime = time;
      best = raw;
    }
  }
  return best;
}

/** Formats a timestamp as `YYYY-MM-DD HH:mm` in the viewer's local time. */
export function formatResearchUpdatedAt(value: string | null): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  const date = new Date(time);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** Parses ISO-8601 or local `YYYY-MM-DD HH:mm` into epoch ms; null when invalid. */
export function parseOverviewTimestamp(value: string | null | undefined): number | null {
  const raw = value?.trim();
  if (!raw) return null;
  const local = LOCAL_TIME_RE.exec(raw);
  if (local) {
    const year = Number(local[1]);
    const month = Number(local[2]);
    const day = Number(local[3]);
    const hour = Number(local[4]);
    const minute = Number(local[5]);
    const second = Number(local[6] ?? 0);
    if (
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > 31 ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    ) {
      return null;
    }
    const date = new Date(year, month - 1, day, hour, minute, second);
    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day ||
      date.getHours() !== hour ||
      date.getMinutes() !== minute
    ) {
      return null;
    }
    return date.getTime();
  }
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : parsed;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function localDayDiff(targetMs: number, nowMs: number): number {
  const target = new Date(targetMs);
  const now = new Date(nowMs);
  const targetDay = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((nowDay - targetDay) / 86_400_000);
}

/** Header "最近更新": 今天 HH:mm / 昨天 HH:mm / MM-DD HH:mm / YYYY-MM-DD HH:mm. */
export function formatResearchOverviewUpdatedAt(
  value: string | null | undefined,
  now: Date = new Date(),
): string | null {
  const ms = parseOverviewTimestamp(value);
  if (ms === null) return null;
  const date = new Date(ms);
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const diff = localDayDiff(ms, now.getTime());
  if (diff === 0) return `今天 ${hm}`;
  if (diff === 1) return `昨天 ${hm}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hm}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hm}`;
}

/** Activity time: today HH:mm / 昨天 / MM-DD / YYYY-MM-DD. */
export function formatOverviewActivityTime(
  value: string,
  now: Date = new Date(),
): string | null {
  const ms = parseOverviewTimestamp(value);
  if (ms === null) return null;
  const date = new Date(ms);
  const diff = localDayDiff(ms, now.getTime());
  if (diff === 0) return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (diff === 1) return "昨天";
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Display name of the project lead; `null` when unknown. */
export function projectLeadDisplayName(
  project: Pick<Project, "lead_type" | "lead_id">,
  members: readonly { user_id: string; name: string }[],
): string | null {
  if (project.lead_type === "agent") return "智能体";
  if (project.lead_type !== "member") return null;
  const leadId = project.lead_id?.trim();
  if (!leadId) return null;
  const lead = members.find((member) => member.user_id === leadId);
  const name = lead?.name?.trim();
  return name || null;
}

function compactText(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function clipText(value: string | null | undefined, max = SUMMARY_LIMIT): string {
  const text = compactText(value);
  if (!text) return "";
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join("") : text;
}

function firstLineClip(value: string | null | undefined, max = SUMMARY_LIMIT): string {
  const first =
    (value ?? "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? "";
  return clipText(first, max);
}

function pushUnique(target: string[], value: string, limit: number): void {
  const trimmed = value.trim();
  if (!trimmed || target.includes(trimmed) || target.length >= limit) return;
  target.push(trimmed);
}

function allEntries(catalog: ProjectKnowledgeBase | null): KnowledgeBaseEntry[] {
  if (!catalog) return [];
  return catalog.knowledge.flatMap((category) => category.entries);
}

const REVIEW_ACTION_LABELS: Readonly<Record<ResearchOverviewReviewRecord["action"], string>> = {
  accepted: "确认",
  modified: "修改后确认",
  rejected: "驳回",
  marked_conflict: "标记冲突",
  arbitrated: "裁决",
};

function reviewActionResult(record: ResearchOverviewReviewRecord): string | undefined {
  if (record.decisionCode === "defer_customer") return "待客户确认";
  if (record.action === "accepted" || record.action === "modified") return "已确认";
  if (record.action === "rejected") return "已驳回";
  return undefined;
}

function fullRefinementSummary(
  refinement: CoverageRefinementInput | RefinementSummary | null | undefined,
): RefinementSummary | null {
  if (!refinement) return null;
  const candidate = refinement as Partial<RefinementSummary>;
  const fields: readonly (keyof RefinementSummary)[] = [
    "readyCount",
    "extractedCount",
    "draftPendingCount",
    "extractingCount",
    "failedRetryableCount",
    "failedManualCount",
    "unextractedReadyCount",
    "notExtractableCount",
    "parseFailedCount",
    "parsingCount",
  ];
  if (!fields.every((field) => typeof candidate[field] === "number")) return null;
  return refinement as RefinementSummary;
}

export function buildResearchOverview(input: ResearchOverviewInput): ResearchOverviewModel {
  const catalog = input.catalog;
  const changes = input.changes ?? {};
  const candidates = input.candidates ?? [];
  const docUpdatedAt = input.docUpdatedAt ?? {};
  const definitions = input.requirementDefinitions ?? [];
  const proposals = input.proposals;

  const coverage = buildKnowledgeCoverage({
    catalog,
    changes,
    refinement: input.refinement ?? null,
  });

  const entries = allEntries(catalog);
  const entryById = new Map<string, KnowledgeBaseEntry>();
  for (const entry of entries) {
    const key = entry.id.trim().toUpperCase();
    if (key) entryById.set(key, entry);
  }

  const materials = catalog?.materials ?? [];
  const materialNameById = new Map<string, string>();
  for (const material of materials) {
    const key = material.materialId.trim().toUpperCase();
    if (!key) continue;
    materialNameById.set(key, materialDisplayName(material));
  }

  const materialNameOf = (materialId: string | null | undefined): string | null => {
    const key = (materialId ?? "").trim().toUpperCase();
    if (!key) return null;
    return materialNameById.get(key) ?? null;
  };

  const knowledgeStates: OverviewKnowledgeStates = {
    confirmed: 0,
    pendingReview: 0,
    conflict: 0,
    deprecated: 0,
  };
  for (const entry of entries) {
    const state = entryReviewState(entry, changes[entry.id] ?? null);
    if (state === "deprecated") {
      knowledgeStates.deprecated += 1;
    } else if (state === "conflict") {
      knowledgeStates.conflict += 1;
    } else if (state === "confirmed") {
      knowledgeStates.confirmed += 1;
    } else {
      knowledgeStates.pendingReview += 1;
    }
  }
  const knowledgeCount =
    knowledgeStates.confirmed + knowledgeStates.pendingReview + knowledgeStates.conflict;

  const gaps = deriveGaps(catalog, changes);
  const conflicts = gaps.conflicts;
  const customers = gaps.customers;

  const pendingProposals = proposals
    ? proposals.filter((proposal) => (proposal.status ?? "").trim() === "待审核")
    : [];
  const candidateFacts = proposals ? pendingProposals.length : Math.max(0, input.pendingReviewCount ?? 0);
  let pendingTotal = candidateFacts + conflicts.length + customers.length;
  if (proposals) {
    const keys = new Set<string>();
    for (const proposal of pendingProposals) {
      const entryId = proposal.target?.entryId?.trim();
      if (proposal.target?.kind === "update" && entryId) {
        keys.add(`entry:${entryId.toUpperCase()}`);
      } else {
        keys.add(`proposal:${proposal.id}`);
      }
    }
    for (const gap of conflicts) {
      const entryId = gap.entryId?.trim();
      if (entryId) keys.add(`entry:${entryId.toUpperCase()}`);
    }
    for (const gap of customers) {
      const entryId = gap.entryId?.trim();
      if (entryId) keys.add(`entry:${entryId.toUpperCase()}`);
    }
    pendingTotal = keys.size;
  }
  const pending: OverviewPendingSummary = {
    total: pendingTotal,
    candidateFacts,
    conflicts: conflicts.length,
    customerConfirmations: customers.length,
  };

  const requirementStates = {} as Record<RequirementState, number>;
  for (const state of REQUIREMENT_STATES) requirementStates[state] = 0;
  for (const candidate of candidates) {
    const state = requirementStateOf({ properties: candidate.properties }, definitions);
    requirementStates[state] += 1;
  }

  const materialCount = materials.length;
  const readyMaterialCount = materials.filter((material) => isMaterialParseReady(material)).length;
  const parsingMaterialCount = materials.filter((material) => {
    const status = (material.parseStatus ?? "").trim();
    return status === "导入中" || status === "解析中";
  }).length;
  const failedMaterials = materials
    .filter((material) => (material.parseStatus ?? "").trim() === "解析失败")
    .map((material) => ({
      id: material.materialId,
      name: materialDisplayName(material),
      parseError: (material.parseError ?? "").trim(),
    }));
  const deliverableCount = researchDeliverableDocs(catalog).length;

  // —— 待处理清单（review → conflict → material → gaps）——
  const todos: OverviewTodoItem[] = [];

  if (candidateFacts > 0) {
    const materialNames: string[] = [];
    const targetTitles: string[] = [];
    for (const proposal of pendingProposals) {
      for (const source of proposal.sources ?? []) {
        const name = materialNameOf(source?.materialId);
        if (name) pushUnique(materialNames, name, MAX_TODO_NAMES);
      }
      const proposedTitle = proposal.proposed?.title?.trim();
      const targetTitle = proposal.target?.title?.trim();
      const entryId = proposal.target?.entryId?.trim();
      const entryTitle = entryId ? entryById.get(entryId.toUpperCase())?.title?.trim() : "";
      const title = proposedTitle || targetTitle || entryTitle || entryId || "";
      if (title) pushUnique(targetTitles, title, MAX_TODO_NAMES);
    }
    todos.push({
      kind: "review",
      id: "review",
      count: candidateFacts,
      materialNames,
      targetTitles,
    });
  }

  const pendingConflictProposalFor = (entryId: string): ResearchOverviewProposal | undefined => {
    const key = entryId.trim().toUpperCase();
    if (!key) return undefined;
    const matching = pendingProposals.filter(
      (proposal) =>
        proposal.target?.kind === "update" &&
        (proposal.target?.entryId ?? "").trim().toUpperCase() === key,
    );
    return matching.find((proposal) => Boolean(proposal.conflict)) ?? matching[0];
  };

  for (const gap of conflicts) {
    const entryId = gap.entryId?.trim() || gap.id;
    const entry = entryById.get(entryId.toUpperCase());
    const proposal = pendingConflictProposalFor(entryId);
    const change = entry ? changes[entry.id] ?? changes[entryId] ?? null : changes[entryId] ?? null;
    let materialName = "";
    for (const sourceId of entry?.sourceMaterialIds ?? []) {
      materialName = materialNameOf(sourceId) ?? "";
      if (materialName) break;
    }
    if (!materialName) {
      const match = MATERIAL_ID_RE.exec(entry?.source ?? "");
      if (match) materialName = materialNameOf(match[0]) ?? "";
    }
    if (!materialName) {
      for (const ref of gap.refs) {
        materialName = materialNameOf(ref) ?? "";
        if (materialName) break;
      }
    }
    if (!materialName) materialName = SOURCE_FALLBACK;

    const existingSummary =
      clipText(proposal?.conflict?.existing?.content) ||
      firstLineClip(entry?.content) ||
      clipText(proposal?.conflict?.existing?.title);
    const incomingSummary =
      clipText(proposal?.conflict?.incoming?.content) ||
      clipText(change?.conflictReason) ||
      clipText(entry?.conflict) ||
      clipText(gap.reason);
    todos.push({
      kind: "conflict",
      id: entryId,
      entryId,
      entryTitle: gap.title?.trim() || entry?.title?.trim() || entryId,
      materialName,
      existingSummary,
      incomingSummary,
    });
  }

  for (const material of failedMaterials) {
    todos.push({
      kind: "material",
      id: material.id,
      materialId: material.id,
      materialName: material.name,
      parseError: material.parseError,
    });
  }

  if (customers.length > 0 || gaps.missing.length > 0) {
    todos.push({
      kind: "gaps",
      id: "gaps",
      customerCount: customers.length,
      missingCount: gaps.missing.length,
      conflictCount: conflicts.length,
    });
  }

  // —— 最近动态 ——
  interface RawActivity {
    id: string;
    atMs: number;
    kind: OverviewActivityItem["kind"];
    actor?: string;
    action: string;
    subject: string;
    result?: string;
  }
  const rawActivity: RawActivity[] = [];
  const seenActivityIds = new Set<string>();
  const entryMinutes = new Map<string, Set<number>>();
  const persistedEntries = new Set<string>();
  const markEntryMinute = (entryId: string, ms: number) => {
    const minute = Math.floor(ms / 60_000);
    const set = entryMinutes.get(entryId) ?? new Set<number>();
    set.add(minute);
    entryMinutes.set(entryId, set);
  };
  const entryHasMinute = (entryId: string, ms: number): boolean =>
    entryMinutes.get(entryId)?.has(Math.floor(ms / 60_000)) ?? false;
  const pushActivity = (item: {
    sourceId: string;
    atMs: number;
    kind: OverviewActivityItem["kind"];
    actor?: string;
    action: string;
    subject: string;
    result?: string;
  }) => {
    const iso = new Date(item.atMs).toISOString();
    const id = `${item.kind}:${item.sourceId}:${iso}:${item.action}`;
    if (seenActivityIds.has(id)) return;
    seenActivityIds.add(id);
    rawActivity.push({
      id,
      atMs: item.atMs,
      kind: item.kind,
      action: item.action,
      subject: item.subject,
      ...(item.actor ? { actor: item.actor } : {}),
      ...(item.result ? { result: item.result } : {}),
    });
  };

  for (const entry of entries) {
    const subject = `「${entry.title}」`;
    let emitted = false;
    for (const record of entry.changeLog ?? []) {
      const ms = parseOverviewTimestamp(record.at);
      if (ms === null) continue;
      const action = record.action?.trim() || "更新";
      pushActivity({
        sourceId: entry.id,
        atMs: ms,
        kind: "knowledge",
        actor: record.actor?.trim() || undefined,
        action,
        subject,
        result: record.summary?.trim() || entry.status?.trim() || undefined,
      });
      markEntryMinute(entry.id, ms);
      emitted = true;
    }
    const confirmedMs = parseOverviewTimestamp(entry.confirmedAt);
    if (confirmedMs !== null && !entryHasMinute(entry.id, confirmedMs)) {
      pushActivity({
        sourceId: entry.id,
        atMs: confirmedMs,
        kind: "knowledge",
        actor: entry.confirmedBy?.trim() || undefined,
        action: "确认",
        subject,
        result: "已确认",
      });
      markEntryMinute(entry.id, confirmedMs);
      emitted = true;
    }
    const arbitratedMs = parseOverviewTimestamp(entry.arbitratedAt);
    if (arbitratedMs !== null) {
      pushActivity({
        sourceId: entry.id,
        atMs: arbitratedMs,
        kind: "knowledge",
        action: "裁决",
        subject,
        result: entry.arbitration?.trim() || "已裁决",
      });
      markEntryMinute(entry.id, arbitratedMs);
      emitted = true;
    }
    const updatedMs = parseOverviewTimestamp(entry.updatedAt);
    if (!emitted && updatedMs !== null) {
      pushActivity({
        sourceId: entry.id,
        atMs: updatedMs,
        kind: "knowledge",
        action: "更新",
        subject,
        result: entry.status?.trim() || undefined,
      });
      markEntryMinute(entry.id, updatedMs);
      emitted = true;
    }
    if (emitted) persistedEntries.add(entry.id);
  }

  for (const [changeKey, change] of Object.entries(changes)) {
    if (!change) continue;
    if (change.change !== "added" && change.change !== "revised") continue;
    const entry = entryById.get(changeKey.trim().toUpperCase());
    if (!entry) continue;
    if ((entry.changeLog ?? []).length > 0) continue;
    const ms = parseOverviewTimestamp(docUpdatedAt[change.docId]);
    if (ms === null) continue;
    if (entryHasMinute(entry.id, ms)) continue;
    pushActivity({
      sourceId: entry.id,
      atMs: ms,
      kind: "knowledge",
      action: change.change === "added" ? "新增" : "修改",
      subject: `「${entry.title}」`,
      result: entry.status?.trim() || undefined,
    });
    markEntryMinute(entry.id, ms);
    persistedEntries.add(entry.id);
  }

  for (const material of materials) {
    const status = (material.parseStatus ?? "").trim();
    if (status !== "解析失败" && status !== "已解析") continue;
    const ms = parseOverviewTimestamp(material.parseUpdatedAt);
    if (ms === null) continue;
    pushActivity({
      sourceId: material.materialId,
      atMs: ms,
      kind: "material",
      action: "材料",
      subject: `《${materialDisplayName(material)}》`,
      result: status,
    });
  }

  for (const candidate of candidates) {
    const id = candidate.id?.trim() ?? "";
    const title = candidate.title?.trim() ?? "";
    const subject = `${id}「${title}」`;
    const sourceId = id || title;
    const requirementChanges = parseRequirementSections(candidate.description).changes;
    let emitted = false;
    for (const change of requirementChanges) {
      const ms = parseOverviewTimestamp(change.at);
      if (ms === null) continue;
      if (change.kind === "state") {
        pushActivity({
          sourceId,
          atMs: ms,
          kind: "requirement",
          actor: change.actor?.trim() || undefined,
          action: "需求状态",
          subject,
          result: `${change.from ?? ""} → ${change.to ?? ""}`,
        });
      } else {
        pushActivity({
          sourceId,
          atMs: ms,
          kind: "requirement",
          actor: change.actor?.trim() || undefined,
          action: "需求变更",
          subject,
          result: change.to ?? "",
        });
      }
      emitted = true;
    }
    const updatedMs = parseOverviewTimestamp(candidate.updatedAt);
    if (!emitted && updatedMs !== null) {
      pushActivity({
        sourceId,
        atMs: updatedMs,
        kind: "requirement",
        action: "需求更新",
        subject,
        result: requirementStateOf({ properties: candidate.properties }, definitions),
      });
    }
  }

  for (const record of input.reviewRecords ?? []) {
    const entry = entryById.get((record.entryId ?? "").trim().toUpperCase());
    if (entry && persistedEntries.has(entry.id)) continue;
    const ms = parseOverviewTimestamp(record.at);
    if (ms === null) continue;
    const action = REVIEW_ACTION_LABELS[record.action];
    if (!action) continue;
    const subject = entry ? `「${entry.title}」` : record.entryId?.trim() || "";
    if (!subject) continue;
    pushActivity({
      sourceId: record.id,
      atMs: ms,
      kind: "review",
      actor: record.actor?.trim() || undefined,
      action,
      subject,
      result: reviewActionResult(record),
    });
  }

  rawActivity.sort((left, right) => right.atMs - left.atMs || left.id.localeCompare(right.id));
  const activity: OverviewActivityItem[] = rawActivity
    .slice(0, MAX_OVERVIEW_ACTIVITY)
    .map((item) => ({
      id: item.id,
      at: new Date(item.atMs).toISOString(),
      kind: item.kind,
      ...(item.actor ? { actor: item.actor } : {}),
      action: item.action,
      subject: item.subject,
      ...(item.result ? { result: item.result } : {}),
    }));

  const conflictCount = knowledgeStates.conflict;
  const docTimestamps = researchProjectDocIds(catalog).map((id) => docUpdatedAt[id]);
  const candidateTimestamps = candidates.map((candidate) => candidate.updatedAt ?? null);
  const lastUpdatedAt = latestTimestamp([...docTimestamps, ...candidateTimestamps]);

  return {
    empty: materialCount === 0 && knowledgeCount === 0 && candidates.length === 0,
    materialCount,
    knowledgeCount,
    confirmedKnowledgeCount: knowledgeStates.confirmed,
    candidateCount: candidates.length,
    deliverableCount,
    coverage,
    coveragePercent: coverage.percent,
    coveredCategories: coverage.coveredCategories,
    categoryCount: coverage.categoryCount,
    categoryCoverage: coverage.categoryCoverage,
    pendingCount: knowledgeStates.pendingReview,
    pendingReviewCount: candidateFacts,
    conflictCount,
    readyMaterialCount,
    parsingMaterialCount,
    failedMaterials,
    lastUpdatedAt,
    knowledgeStates,
    requirementStates,
    confirmedRequirementCount: requirementStates["已确认"] ?? 0,
    pending,
    outline: coverage.outline,
    todos,
    activity,
    refinement: fullRefinementSummary(input.refinement),
  };
}
