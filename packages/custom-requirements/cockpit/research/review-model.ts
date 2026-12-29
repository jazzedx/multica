/**
 * Pure rules for the review pipeline: candidate facts extracted from one
 * material, cross-material merge into page-level change proposals, the diff
 * lines shown to a reviewer, the review decisions/records, and the local
 * review store. No React, no network, no direct localStorage access: the
 * storage helpers only read and write strings so tests stay deterministic.
 */
import type {
  DraftKnowledgeEntry,
  DraftMaterialInput,
  KnowledgeBaseEntry,
  KnowledgeDraft,
  KnowledgeEntryDraft,
  ProjectKnowledgeBase,
} from "./model";
import { nextKnowledgeId } from "./model";
import { anchorForQuote } from "./evidence-model";
import { formatEvidenceRef } from "./evidence-references";

export const REVIEW_CONFIDENCE_LEVELS = ["高", "中", "低"] as const;
export type ReviewConfidence = (typeof REVIEW_CONFIDENCE_LEVELS)[number];

export const PROPOSAL_STATUSES = ["待审核", "已接受", "已修改接受", "已驳回", "已标记冲突"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const ARBITRATION_CODES = [
  "keep_existing",
  "adopt_new",
  "merge_branch",
  "defer_customer",
] as const;
export type ArbitrationDecisionCode = (typeof ARBITRATION_CODES)[number];

export const DEFER_ARBITRATION_LABEL = "待客户确认";

export const DIFF_FIELD_LABELS = {
  title: "标题",
  content: "摘要",
  keyPoints: "要点",
  details: "详细说明",
  evidenceRefs: "证据引用",
  secondaryType: "二级类型",
  flowStage: "流程阶段",
} as const;
export type DiffField = keyof typeof DIFF_FIELD_LABELS;

export interface CandidateFact {
  id: string;
  materialId: string;
  anchor: string;
  evidenceRef: string;
  quote: string;
  category: string;
  secondaryType?: string;
  flowStage?: string;
  title: string;
  content: string;
  confidence: ReviewConfidence;
  conflictWith?: string;
  conflictReason?: string;
  createdAt: string;
  fingerprint: string;
}

export interface ProposalProposed {
  title: string;
  content: string;
  keyPoints: readonly string[];
  details: string;
  evidenceRefs: readonly string[];
  secondaryType?: string;
  flowStage?: string;
}

export interface ProposalQuote {
  quote: string;
  evidenceRef: string;
}

export interface ProposalSource {
  materialId: string;
  quotes: readonly ProposalQuote[];
}

export interface ConflictSnapshot {
  entryId?: string;
  title: string;
  content: string;
  evidenceRefs: readonly string[];
}

export interface ProposalConflict {
  existing: ConflictSnapshot;
  incoming: ConflictSnapshot;
  reason: string;
}

export interface ProposalTarget {
  kind: "update" | "new";
  categoryKey: string;
  entryId?: string;
  docId?: string;
  title?: string;
}

export interface DiffLine {
  field: DiffField;
  text: string;
  evidenceRefs: readonly string[];
}

export interface ProposalDiff {
  added: readonly DiffLine[];
  removed: readonly DiffLine[];
}

export type ProposalKind = "update" | "new" | "conflict";

export interface ChangeProposal {
  id: string;
  target: ProposalTarget;
  kind: ProposalKind;
  candidateIds: readonly string[];
  sources: readonly ProposalSource[];
  diff: ProposalDiff;
  proposed: ProposalProposed;
  status: ProposalStatus;
  requiresReconfirm: boolean;
  conflict?: ProposalConflict;
  fingerprint: string;
}

export type ReviewAction = "accepted" | "modified" | "rejected" | "marked_conflict" | "arbitrated";

export interface ReviewRecord {
  id: string;
  proposalId: string;
  action: ReviewAction;
  entryId: string;
  actor: string;
  at: string;
  note: string;
  decisionCode?: ArbitrationDecisionCode;
  followUpEntryId?: string;
}

export interface ReviewStore {
  version: 1;
  candidates: CandidateFact[];
  proposals: ChangeProposal[];
  records: ReviewRecord[];
  decidedFingerprints: string[];
  counters: { candidate: number; proposal: number; record: number };
}

export const RESEARCH_REVIEW_STORAGE_PREFIX = "multica.custom-requirements.research.review";

/** Per-workspace, per-project storage key so the queue never leaks across projects. */
export function researchReviewStorageKey(wsId: string, projectId: string): string {
  return `${RESEARCH_REVIEW_STORAGE_PREFIX}:${wsId.trim()}:${projectId.trim()}`;
}

export function emptyReviewStore(): ReviewStore {
  return {
    version: 1,
    candidates: [],
    proposals: [],
    records: [],
    decidedFingerprints: [],
    counters: { candidate: 0, proposal: 0, record: 0 },
  };
}

const MAX_RECORDS = 500;
const MAX_DECIDED_PROPOSALS = 200;
const MAX_CANDIDATES = 200;

export function serializeReviewStore(store: ReviewStore): string {
  return JSON.stringify(store);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function parseCandidateFact(value: unknown): CandidateFact | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const fingerprint = asString(record.fingerprint);
  if (!id || !fingerprint) return null;
  const confidence = asString(record.confidence);
  const fact: CandidateFact = {
    id,
    materialId: asString(record.materialId),
    anchor: asString(record.anchor),
    evidenceRef: asString(record.evidenceRef),
    quote: asString(record.quote),
    category: asString(record.category),
    title: asString(record.title),
    content: asString(record.content),
    confidence:
      confidence === "高" || confidence === "中" || confidence === "低" ? confidence : "中",
    createdAt: asString(record.createdAt),
    fingerprint,
  };
  const secondaryType = asString(record.secondaryType);
  if (secondaryType) fact.secondaryType = secondaryType;
  const flowStage = asString(record.flowStage);
  if (flowStage) fact.flowStage = flowStage;
  const conflictWith = asString(record.conflictWith);
  if (conflictWith) fact.conflictWith = conflictWith;
  const conflictReason = asString(record.conflictReason);
  if (conflictReason) fact.conflictReason = conflictReason;
  return fact;
}

function parseProposal(value: unknown): ChangeProposal | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const fingerprint = asString(record.fingerprint);
  const targetRecord = asRecord(record.target);
  const proposedRecord = asRecord(record.proposed);
  if (!id || !fingerprint || !targetRecord || !proposedRecord) return null;
  const status = asString(record.status);
  if (!(PROPOSAL_STATUSES as readonly string[]).includes(status)) return null;
  const kind = asString(record.kind);
  if (kind !== "update" && kind !== "new" && kind !== "conflict") return null;
  const target: ProposalTarget = {
    kind: asString(targetRecord.kind) === "new" ? "new" : "update",
    categoryKey: asString(targetRecord.categoryKey),
  };
  const entryId = asString(targetRecord.entryId);
  if (entryId) target.entryId = entryId;
  const docId = asString(targetRecord.docId);
  if (docId) target.docId = docId;
  const title = asString(targetRecord.title);
  if (title) target.title = title;
  const proposed: ProposalProposed = {
    title: asString(proposedRecord.title),
    content: asString(proposedRecord.content),
    keyPoints: asStringArray(proposedRecord.keyPoints),
    details: asString(proposedRecord.details),
    evidenceRefs: asStringArray(proposedRecord.evidenceRefs),
  };
  const secondaryType = asString(proposedRecord.secondaryType);
  if (secondaryType) proposed.secondaryType = secondaryType;
  const flowStage = asString(proposedRecord.flowStage);
  if (flowStage) proposed.flowStage = flowStage;
  const sources: ProposalSource[] = [];
  if (Array.isArray(record.sources)) {
    for (const item of record.sources) {
      const sourceRecord = asRecord(item);
      if (!sourceRecord) continue;
      const quotes: ProposalQuote[] = [];
      if (Array.isArray(sourceRecord.quotes)) {
        for (const quoteItem of sourceRecord.quotes) {
          const quoteRecord = asRecord(quoteItem);
          if (!quoteRecord) continue;
          quotes.push({ quote: asString(quoteRecord.quote), evidenceRef: asString(quoteRecord.evidenceRef) });
        }
      }
      sources.push({ materialId: asString(sourceRecord.materialId), quotes });
    }
  }
  const diffRecord = asRecord(record.diff);
  const parseLines = (value: unknown): DiffLine[] => {
    if (!Array.isArray(value)) return [];
    const lines: DiffLine[] = [];
    for (const item of value) {
      const lineRecord = asRecord(item);
      if (!lineRecord) continue;
      const field = asString(lineRecord.field);
      if (!(field in DIFF_FIELD_LABELS)) continue;
      lines.push({
        field: field as DiffField,
        text: asString(lineRecord.text),
        evidenceRefs: asStringArray(lineRecord.evidenceRefs),
      });
    }
    return lines;
  };
  const diff: ProposalDiff = {
    added: parseLines(diffRecord?.added),
    removed: parseLines(diffRecord?.removed),
  };
  const proposal: ChangeProposal = {
    id,
    target,
    kind,
    candidateIds: asStringArray(record.candidateIds),
    sources,
    diff,
    proposed,
    status: status as ProposalStatus,
    requiresReconfirm: record.requiresReconfirm === true,
    fingerprint,
  };
  const conflictRecord = asRecord(record.conflict);
  if (conflictRecord) {
    const existingRecord = asRecord(conflictRecord.existing);
    const incomingRecord = asRecord(conflictRecord.incoming);
    if (existingRecord && incomingRecord) {
      proposal.conflict = {
        existing: {
          entryId: asString(existingRecord.entryId) || undefined,
          title: asString(existingRecord.title),
          content: asString(existingRecord.content),
          evidenceRefs: asStringArray(existingRecord.evidenceRefs),
        },
        incoming: {
          title: asString(incomingRecord.title),
          content: asString(incomingRecord.content),
          evidenceRefs: asStringArray(incomingRecord.evidenceRefs),
        },
        reason: asString(conflictRecord.reason),
      };
    }
  }
  return proposal;
}

export function parseReviewRecord(value: unknown): ReviewRecord | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const proposalId = asString(record.proposalId);
  const action = asString(record.action);
  if (!id || !proposalId) return null;
  if (
    action !== "accepted" &&
    action !== "modified" &&
    action !== "rejected" &&
    action !== "marked_conflict" &&
    action !== "arbitrated"
  ) {
    return null;
  }
  const result: ReviewRecord = {
    id,
    proposalId,
    action,
    entryId: asString(record.entryId),
    actor: asString(record.actor),
    at: asString(record.at),
    note: asString(record.note),
  };
  const decisionCode = asString(record.decisionCode);
  if ((ARBITRATION_CODES as readonly string[]).includes(decisionCode)) {
    result.decisionCode = decisionCode as ArbitrationDecisionCode;
  }
  const followUpEntryId = asString(record.followUpEntryId);
  if (followUpEntryId) result.followUpEntryId = followUpEntryId;
  return result;
}

/** Structural validation for a stored review store; malformed items are dropped. */
export function parseStoredReviewStore(raw: string | null | undefined): ReviewStore {
  if (!raw) return emptyReviewStore();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyReviewStore();
  }
  const record = asRecord(parsed);
  if (!record || asNumber(record.version) !== 1) return emptyReviewStore();
  const candidates = Array.isArray(record.candidates)
    ? record.candidates.map(parseCandidateFact).filter((item): item is CandidateFact => item !== null)
    : [];
  const proposals = Array.isArray(record.proposals)
    ? record.proposals.map(parseProposal).filter((item): item is ChangeProposal => item !== null)
    : [];
  const records = Array.isArray(record.records)
    ? record.records.map(parseReviewRecord).filter((item): item is ReviewRecord => item !== null)
    : [];
  const countersRecord = asRecord(record.counters);
  return {
    version: 1,
    candidates,
    proposals,
    records,
    decidedFingerprints: asStringArray(record.decidedFingerprints),
    counters: {
      candidate: asNumber(countersRecord?.candidate),
      proposal: asNumber(countersRecord?.proposal),
      record: asNumber(countersRecord?.record),
    },
  };
}

export function collapseWhitespace(text: string): string {
  return (text ?? "").replace(/[\s\u3000]+/g, " ").trim();
}

export function normalizeProposalTitle(title: string): string {
  return (title ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function confidenceRank(confidence: ReviewConfidence): number {
  if (confidence === "高") return 0;
  if (confidence === "中") return 1;
  return 2;
}

export function candidateFingerprint(input: {
  materialId: string;
  anchor: string;
  category: string;
  title: string;
  content: string;
}): string {
  return [
    input.materialId.trim().toUpperCase(),
    input.anchor || "-",
    input.category.trim(),
    normalizeProposalTitle(input.title),
    collapseWhitespace(input.content).slice(0, 120),
  ].join("|");
}

export function proposalFingerprint(
  proposal: Pick<ChangeProposal, "target" | "candidateIds">,
  candidates: readonly CandidateFact[],
): string {
  const targetKey =
    proposal.target.kind === "update"
      ? `update:${(proposal.target.entryId ?? "").toUpperCase()}`
      : `new:${proposal.target.categoryKey}:${normalizeProposalTitle(proposal.target.title ?? "")}`;
  const byId = new Map(candidates.map((fact) => [fact.id, fact]));
  const parts = proposal.candidateIds
    .map((id) => byId.get(id)?.fingerprint ?? id)
    .sort();
  return `${targetKey}|${parts.join(",")}`;
}

function pad3(value: number): string {
  return String(Math.max(0, value)).padStart(3, "0");
}

export interface BuildCandidatesInput {
  material: DraftMaterialInput;
  drafts: readonly KnowledgeDraft[];
  existing: readonly CandidateFact[];
  decided: ReadonlySet<string>;
  startIndex: number;
  now: string;
}

export function buildCandidateFacts(input: BuildCandidatesInput): {
  facts: CandidateFact[];
  nextIndex: number;
  skipped: number;
} {
  const materialId = input.material.materialId.trim().toUpperCase();
  const known = new Set(input.existing.map((fact) => fact.fingerprint));
  const batch = new Set<string>();
  const facts: CandidateFact[] = [];
  let index = input.startIndex;
  let skipped = 0;
  for (const draft of input.drafts) {
    const quote = (draft.quote ?? "").trim().slice(0, 200);
    const anchor = quote ? (anchorForQuote(input.material, { quote }) ?? "") : "";
    const evidenceRef = anchor ? formatEvidenceRef({ materialId, anchor }) : "";
    // A quote that cannot be anchored back to a paragraph is not evidence.
    const confidence: ReviewConfidence = !quote || !anchor ? "低" : (draft.confidence ?? "中");
    const fingerprint = candidateFingerprint({
      materialId,
      anchor,
      category: draft.category,
      title: draft.title,
      content: draft.content,
    });
    if (known.has(fingerprint) || batch.has(fingerprint) || input.decided.has(fingerprint)) {
      skipped += 1;
      continue;
    }
    batch.add(fingerprint);
    index += 1;
    const fact: CandidateFact = {
      id: `CF-${pad3(index)}`,
      materialId,
      anchor,
      evidenceRef,
      quote,
      category: draft.category,
      title: draft.title,
      content: draft.content,
      confidence,
      createdAt: input.now,
      fingerprint,
    };
    if (draft.secondaryType) fact.secondaryType = draft.secondaryType;
    if (draft.flowStage) fact.flowStage = draft.flowStage;
    if (draft.conflictWith) fact.conflictWith = draft.conflictWith;
    if (draft.conflictReason) fact.conflictReason = draft.conflictReason;
    facts.push(fact);
  }
  return { facts, nextIndex: index, skipped };
}

function evidenceRefOrder(ref: string): number {
  const match = /^MAT-(\d+)#p-(\d+)$/i.exec(ref.trim());
  if (!match) return Number.MAX_SAFE_INTEGER;
  return Number(match[1]) * 1000 + Number(match[2]);
}

function sortEvidenceRefs(refs: readonly string[]): string[] {
  return Array.from(new Set(refs.filter((ref) => ref.trim()))).sort((left, right) => {
    const delta = evidenceRefOrder(left) - evidenceRefOrder(right);
    return delta !== 0 ? delta : left.localeCompare(right);
  });
}

function splitKeyPoints(content: string): string[] {
  return content
    .split(/[；;。\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export interface MergeProposalsInput {
  candidates: readonly CandidateFact[];
  catalog: ProjectKnowledgeBase;
  decided: ReadonlySet<string>;
  existingProposals: readonly ChangeProposal[];
  startIndex: number;
  now: string;
}

interface EntryLookup {
  entry: KnowledgeBaseEntry;
  categoryKey: string;
  docId: string;
}

function catalogEntries(catalog: ProjectKnowledgeBase): EntryLookup[] {
  const lookups: EntryLookup[] = [];
  for (const category of catalog.knowledge) {
    const docId = category.documents[0]?.id ?? "";
    for (const entry of category.entries) {
      lookups.push({ entry, categoryKey: category.key, docId });
    }
  }
  return lookups;
}

function entrySnapshot(entry: KnowledgeBaseEntry): ConflictSnapshot {
  return {
    entryId: entry.id,
    title: entry.title,
    content: entry.content,
    evidenceRefs: entry.evidenceRefs,
  };
}

function buildProposed(facts: readonly CandidateFact[]): ProposalProposed {
  const ordered = [...facts].sort((left, right) => {
    const delta = confidenceRank(left.confidence) - confidenceRank(right.confidence);
    if (delta !== 0) return delta;
    if (left.createdAt !== right.createdAt) return left.createdAt.localeCompare(right.createdAt);
    return left.id.localeCompare(right.id);
  });
  const top = ordered[0];
  const keyPoints: string[] = [];
  for (const fact of ordered) {
    for (const point of splitKeyPoints(fact.content)) {
      if (!keyPoints.includes(point) && keyPoints.length < 20) keyPoints.push(point);
    }
  }
  const detailsParts: string[] = [];
  for (const fact of ordered) {
    const text = fact.content.trim();
    if (text && !detailsParts.includes(text)) detailsParts.push(text);
  }
  const proposed: ProposalProposed = {
    title: top?.title ?? "",
    content: top?.content ?? "",
    keyPoints,
    details: detailsParts.join("\n").slice(0, 4000),
    evidenceRefs: sortEvidenceRefs(ordered.map((fact) => fact.evidenceRef)),
  };
  const secondaryType = ordered.find((fact) => fact.secondaryType)?.secondaryType;
  if (secondaryType) proposed.secondaryType = secondaryType;
  const flowStage = ordered.find((fact) => fact.flowStage)?.flowStage;
  if (flowStage) proposed.flowStage = flowStage;
  return proposed;
}

export function buildProposalDiff(
  proposed: ProposalProposed,
  current?: Pick<
    KnowledgeBaseEntry,
    "title" | "content" | "keyPoints" | "details" | "evidenceRefs" | "secondaryType" | "flowStage"
  >,
): ProposalDiff {
  const added: DiffLine[] = [];
  const removed: DiffLine[] = [];
  const evidenceRefs = [...proposed.evidenceRefs];
  const singleFields: Array<[DiffField, string, string]> = [
    ["title", proposed.title, current?.title ?? ""],
    ["content", proposed.content, current?.content ?? ""],
    ["details", proposed.details, current?.details ?? ""],
    ["secondaryType", proposed.secondaryType ?? "", current?.secondaryType ?? ""],
    ["flowStage", proposed.flowStage ?? "", current?.flowStage ?? ""],
  ];
  for (const [field, next, previous] of singleFields) {
    const nextText = next.trim();
    const previousText = previous.trim();
    if (nextText && nextText !== previousText) {
      added.push({ field, text: nextText, evidenceRefs: field === "evidenceRefs" ? [nextText] : evidenceRefs });
    }
    if (previousText && previousText !== nextText) {
      removed.push({ field, text: previousText, evidenceRefs });
    }
  }
  const listFields: Array<[DiffField, readonly string[], readonly string[]]> = [
    ["keyPoints", proposed.keyPoints, current?.keyPoints ?? []],
    ["evidenceRefs", proposed.evidenceRefs, current?.evidenceRefs ?? []],
  ];
  for (const [field, next, previous] of listFields) {
    const nextSet = new Set(next.map((item) => item.trim()).filter(Boolean));
    const previousSet = new Set(previous.map((item) => item.trim()).filter(Boolean));
    for (const item of nextSet) {
      if (!previousSet.has(item)) {
        added.push({
          field,
          text: item,
          evidenceRefs: field === "evidenceRefs" ? [item] : evidenceRefs,
        });
      }
    }
    for (const item of previousSet) {
      if (!nextSet.has(item)) {
        removed.push({
          field,
          text: item,
          evidenceRefs: field === "evidenceRefs" ? [item] : evidenceRefs,
        });
      }
    }
  }
  return { added, removed };
}

function groupKeyFor(
  fact: CandidateFact,
  entries: readonly EntryLookup[],
): { key: string; kind: ProposalKind; target: ProposalTarget; entry?: EntryLookup } {
  const conflictWith = (fact.conflictWith ?? "").trim().toUpperCase();
  if (conflictWith) {
    const hit = entries.find((item) => item.entry.id.trim().toUpperCase() === conflictWith);
    if (hit) {
      return {
        key: `conflict:${hit.entry.id.toUpperCase()}`,
        kind: "conflict",
        entry: hit,
        target: {
          kind: "update",
          entryId: hit.entry.id,
          categoryKey: hit.categoryKey,
          docId: hit.docId,
        },
      };
    }
  }
  const title = normalizeProposalTitle(fact.title);
  const hit = entries.find(
    (item) =>
      item.categoryKey === fact.category &&
      item.entry.status !== "已废弃" &&
      normalizeProposalTitle(item.entry.title) === title,
  );
  if (hit) {
    return {
      key: `update:${hit.entry.id.toUpperCase()}`,
      kind: "update",
      entry: hit,
      target: {
        kind: "update",
        entryId: hit.entry.id,
        categoryKey: hit.categoryKey,
        docId: hit.docId,
      },
    };
  }
  return {
    key: `new:${fact.category}:${title}`,
    kind: "new",
    target: { kind: "new", categoryKey: fact.category, title: fact.title.trim() },
  };
}

export function mergeCandidateFacts(input: MergeProposalsInput): {
  proposals: ChangeProposal[];
  nextIndex: number;
} {
  const entries = catalogEntries(input.catalog);
  const groups = new Map<string, { kind: ProposalKind; target: ProposalTarget; entry?: EntryLookup; facts: CandidateFact[] }>();
  for (const fact of input.candidates) {
    if (input.decided.has(fact.fingerprint)) continue;
    const grouped = groupKeyFor(fact, entries);
    const existing = groups.get(grouped.key);
    if (existing) existing.facts.push(fact);
    else groups.set(grouped.key, { ...grouped, facts: [fact] });
  }

  const pendingByKey = new Map<string, ChangeProposal>();
  for (const proposal of input.existingProposals) {
    if (proposal.status !== "待审核") continue;
    const key =
      proposal.kind === "conflict" || proposal.target.kind === "update"
        ? `${proposal.kind === "conflict" ? "conflict" : "update"}:${(proposal.target.entryId ?? "").toUpperCase()}`
        : `new:${proposal.target.categoryKey}:${normalizeProposalTitle(proposal.target.title ?? "")}`;
    pendingByKey.set(key, proposal);
  }

  let index = input.startIndex;
  const proposals: ChangeProposal[] = [];
  for (const [key, group] of groups) {
    const ordered = [...group.facts].sort((left, right) => {
      const delta = confidenceRank(left.confidence) - confidenceRank(right.confidence);
      if (delta !== 0) return delta;
      if (left.createdAt !== right.createdAt) return left.createdAt.localeCompare(right.createdAt);
      return left.id.localeCompare(right.id);
    });
    const proposed = buildProposed(ordered);
    const currentEntry = group.entry?.entry;
    const sources: ProposalSource[] = [];
    for (const fact of ordered) {
      let source = sources.find((item) => item.materialId === fact.materialId);
      if (!source) {
        source = { materialId: fact.materialId, quotes: [] };
        sources.push(source);
      }
      if (!source.quotes.some((quote) => quote.quote === fact.quote && quote.evidenceRef === fact.evidenceRef)) {
        (source.quotes as ProposalQuote[]).push({ quote: fact.quote, evidenceRef: fact.evidenceRef });
      }
    }
    const proposal: ChangeProposal = {
      id: pendingByKey.get(key)?.id ?? `CP-${pad3(++index)}`,
      target: group.target,
      kind: group.kind,
      candidateIds: ordered.map((fact) => fact.id),
      sources,
      diff: buildProposalDiff(proposed, currentEntry),
      proposed,
      status: "待审核",
      requiresReconfirm: currentEntry?.status === "已确认",
      fingerprint: proposalFingerprint(
        { target: group.target, candidateIds: ordered.map((fact) => fact.id) },
        ordered,
      ),
    };
    if (group.kind === "conflict" && currentEntry) {
      proposal.conflict = {
        existing: entrySnapshot(currentEntry),
        incoming: {
          title: proposed.title,
          content: proposed.content,
          evidenceRefs: proposed.evidenceRefs,
        },
        reason:
          ordered.find((fact) => (fact.conflictReason ?? "").trim())?.conflictReason ??
          "新来源与现行页面口径不一致",
      };
    }
    proposals.push(proposal);
  }

  const kindOrder: Record<ProposalKind, number> = { conflict: 0, update: 1, new: 2 };
  proposals.sort((left, right) => {
    const delta = kindOrder[left.kind] - kindOrder[right.kind];
    if (delta !== 0) return delta;
    const confidence =
      confidenceRank(proposalConfidence(left, input.candidates)) -
      confidenceRank(proposalConfidence(right, input.candidates));
    if (confidence !== 0) return confidence;
    return left.id.localeCompare(right.id);
  });
  return { proposals, nextIndex: index };
}

export interface ReviewDecisionInput {
  proposalId: string;
  action: ReviewAction;
  actor: string;
  at: string;
  note?: string;
  entryId?: string;
  decisionCode?: ArbitrationDecisionCode;
  followUpEntryId?: string;
}

function statusForAction(action: ReviewAction, decisionCode?: ArbitrationDecisionCode): ProposalStatus {
  switch (action) {
    case "accepted":
      return "已接受";
    case "modified":
      return "已修改接受";
    case "rejected":
      return "已驳回";
    case "marked_conflict":
      return "已标记冲突";
    case "arbitrated":
      return decisionCode === "defer_customer" ? "已标记冲突" : "已接受";
  }
}

export function applyReviewDecision(store: ReviewStore, input: ReviewDecisionInput): ReviewStore {
  const proposal = store.proposals.find((item) => item.id === input.proposalId);
  if (!proposal) return store;
  const nextStatus = statusForAction(input.action, input.decisionCode);
  const proposals = store.proposals.map((item) =>
    item.id === input.proposalId ? { ...item, status: nextStatus } : item,
  );
  const record: ReviewRecord = {
    id: `RR-${pad3(store.counters.record + 1)}`,
    proposalId: input.proposalId,
    action: input.action,
    entryId: input.entryId ?? proposal.target.entryId ?? "",
    actor: input.actor,
    at: input.at,
    note: (input.note ?? "").trim(),
  };
  if (input.decisionCode) record.decisionCode = input.decisionCode;
  if (input.followUpEntryId) record.followUpEntryId = input.followUpEntryId;
  const records = [...store.records, record];
  while (records.length > MAX_RECORDS) records.shift();
  const decided = new Set(store.decidedFingerprints);
  if (!(input.action === "arbitrated" && input.decisionCode === "defer_customer")) {
    const candidateById = new Map(store.candidates.map((fact) => [fact.id, fact]));
    for (const id of proposal.candidateIds) {
      const fact = candidateById.get(id);
      if (fact) decided.add(fact.fingerprint);
    }
  }
  const prunedProposals = pruneProposals(proposals);
  return {
    ...store,
    candidates: pruneCandidates(store.candidates, prunedProposals),
    proposals: prunedProposals,
    records,
    decidedFingerprints: Array.from(decided),
    counters: { ...store.counters, record: store.counters.record + 1 },
  };
}

function pruneProposals(proposals: readonly ChangeProposal[]): ChangeProposal[] {
  const pending = proposals.filter((item) => item.status === "待审核");
  const decided = proposals.filter((item) => item.status !== "待审核").slice(-MAX_DECIDED_PROPOSALS);
  return [...pending, ...decided];
}

/** Keep candidates referenced by pending proposals plus the latest 200 (LLD §4). */
function pruneCandidates(
  candidates: readonly CandidateFact[],
  proposals: readonly ChangeProposal[],
): CandidateFact[] {
  const referenced = new Set<string>();
  for (const proposal of proposals) {
    if (proposal.status !== "待审核") continue;
    for (const id of proposal.candidateIds) referenced.add(id);
  }
  const tailStart = Math.max(0, candidates.length - MAX_CANDIDATES);
  return candidates.filter((fact, index) => referenced.has(fact.id) || index >= tailStart);
}

export interface AcceptContext {
  actor: string;
  now: string;
  existingIds: readonly string[];
  materials: readonly DraftMaterialInput[];
  confirmOverwrite: boolean;
  edited?: Partial<ProposalProposed>;
  baseRevision: number;
}

export interface AcceptPayload {
  categoryKey: string;
  docId?: string;
  baseRevision: number;
  entry: KnowledgeEntryDraft;
  requiresReconfirm: boolean;
  /** Carried through so the caller can set `confirmOverwrite` on the write payload. */
  confirmOverwrite: boolean;
}

function proposalEntryId(proposal: ChangeProposal, existingIds: readonly string[], catalog: ProjectKnowledgeBase): string {
  if (proposal.target.entryId) return proposal.target.entryId;
  const category = catalog.knowledge.find((item) => item.key === proposal.target.categoryKey);
  const prefix = category?.prefix ?? "BR";
  const allIds = [
    ...existingIds,
    ...catalog.knowledge.flatMap((item) => item.entries.map((entry) => entry.id)),
  ];
  return nextKnowledgeId(prefix, allIds);
}

/** Related requirements of the materials a proposal actually draws on (LLD §5.7). */
function relatedRequirementsFromSources(
  proposal: ChangeProposal,
  materials: readonly DraftMaterialInput[],
): string[] {
  const sourceIds = new Set(
    proposal.sources.map((item) => item.materialId.trim().toUpperCase()).filter(Boolean),
  );
  const related: string[] = [];
  for (const material of materials) {
    if (!sourceIds.has(material.materialId.trim().toUpperCase())) continue;
    for (const requirement of material.relatedRequirements ?? []) {
      if (!related.includes(requirement)) related.push(requirement);
    }
  }
  return related;
}

export function buildAcceptPayload(
  proposal: ChangeProposal,
  ctx: AcceptContext & { catalog: ProjectKnowledgeBase; currentEntry?: KnowledgeBaseEntry },
): AcceptPayload {
  const merged: ProposalProposed = {
    ...proposal.proposed,
    ...(ctx.edited ?? {}),
  };
  const title = (merged.title ?? "").trim();
  const content = (merged.content ?? "").trim();
  if (!title) throw new Error("标题不能为空");
  if (!content) throw new Error("摘要不能为空");
  const current = ctx.currentEntry;
  const evidenceRefs = sortEvidenceRefs([
    ...(current?.evidenceRefs ?? []),
    ...(merged.evidenceRefs ?? []),
  ]);
  const isNew = proposal.target.kind === "new";
  // Update keeps the current page's fields as the base; new pages take the
  // related requirements of the materials the proposal draws on.
  const relatedRequirements = isNew
    ? relatedRequirementsFromSources(proposal, ctx.materials)
    : Array.from(
        new Set([
          ...(current?.relatedRequirements ?? []),
          ...relatedRequirementsFromSources(proposal, ctx.materials),
        ]),
      );
  const source =
    current?.source?.trim() ||
    proposal.sources.map((item) => item.materialId).filter(Boolean).join("、") ||
    "调研材料";
  const entry: KnowledgeEntryDraft = {
    id: isNew ? proposalEntryId(proposal, ctx.existingIds, ctx.catalog) : (proposal.target.entryId ?? ""),
    title,
    content,
    source,
    relatedRequirements,
    status: current?.status?.trim() || "待确认",
    evidenceRefs,
  };
  const details = merged.details?.trim() || current?.details?.trim() || "";
  if (details) entry.details = details;
  const keyPoints = merged.keyPoints?.length ? merged.keyPoints : (current?.keyPoints ?? []);
  if (keyPoints.length) entry.keyPoints = [...keyPoints];
  const secondaryType = merged.secondaryType?.trim() || current?.secondaryType?.trim() || "";
  if (secondaryType) entry.secondaryType = secondaryType;
  const flowStage = merged.flowStage?.trim() || current?.flowStage?.trim() || "";
  if (flowStage) entry.flowStage = flowStage;
  if (current) {
    entry.condition = current.condition;
    entry.action = current.action;
    entry.exception = current.exception;
    entry.flowSteps = current.flowSteps;
    entry.flowException = current.flowException;
    entry.constraintCategory = current.constraintCategory;
    entry.constraintImpact = current.constraintImpact;
    entry.arbitration = current.arbitration;
    entry.arbitratedAt = current.arbitratedAt;
    entry.owner = current.owner;
    entry.updatedAt = ctx.now;
    // An upsert replaces the 冲突 line with whatever the payload carries, so
    // keep the current conflict note unless the proposal itself resolves it.
    if (current.conflict?.trim()) entry.conflict = current.conflict.trim();
  }
  const payload: AcceptPayload = {
    categoryKey: proposal.target.categoryKey,
    baseRevision: ctx.baseRevision,
    entry,
    requiresReconfirm: proposal.requiresReconfirm,
    confirmOverwrite: ctx.confirmOverwrite,
  };
  if (proposal.target.docId) payload.docId = proposal.target.docId;
  return payload;
}

export function buildMarkConflictPayload(
  proposal: ChangeProposal,
  entry: KnowledgeBaseEntry,
  ctx: { baseRevision: number; note: string },
): {
  action: "mark_conflict";
  entryId: string;
  decision: string;
  categoryKey: string;
  baseRevision: number;
} {
  return {
    action: "mark_conflict",
    entryId: entry.id || proposal.target.entryId || "",
    decision: ctx.note.trim().slice(0, 200),
    categoryKey: proposal.target.categoryKey,
    baseRevision: ctx.baseRevision,
  };
}

export interface ArbitrationOption {
  code: ArbitrationDecisionCode;
  label: string;
  description: string;
  requiresEdit: boolean;
  confirmsEntry: boolean;
}

export function arbitrationOptions(_proposal: ChangeProposal): ArbitrationOption[] {
  return [
    {
      code: "keep_existing",
      label: "采用 A（现行结论）",
      description: "保留现行页面的结论与证据，清掉冲突标记并置为已确认。",
      requiresEdit: false,
      confirmsEntry: true,
    },
    {
      code: "adopt_new",
      label: "采用 B（新来源）",
      description: "用新来源的结论覆盖页面，清掉冲突标记并置为已确认。",
      requiresEdit: false,
      confirmsEntry: true,
    },
    {
      code: "merge_branch",
      label: "两者都保留（分场景）",
      description: "按场景条件同时保留两方结论，清掉冲突标记并置为已确认。",
      requiresEdit: true,
      confirmsEntry: true,
    },
    {
      code: "defer_customer",
      label: "转待客户确认",
      description: "页面保持「有冲突」，并新增一条待确认问题供后续追问。",
      requiresEdit: false,
      confirmsEntry: false,
    },
  ];
}

export interface ArbitrationPayloadInput {
  proposal: ChangeProposal;
  entry: KnowledgeBaseEntry;
  code: ArbitrationDecisionCode;
  note: string;
  branchText?: string;
  baseRevision: number;
  now: string;
}

export interface ArbitrationPayload {
  action: "arbitrate";
  decisionCode: ArbitrationDecisionCode;
  decision: string;
  entryId: string;
  categoryKey: string;
  baseRevision: number;
  entries?: readonly KnowledgeEntryDraft[];
  message: string;
}

const MERGE_BRANCH_DECISION = "分场景保留";

function arbitrationDecision(code: ArbitrationDecisionCode, label: string): string {
  if (code === "defer_customer") return DEFER_ARBITRATION_LABEL;
  if (code === "merge_branch") return MERGE_BRANCH_DECISION;
  return label;
}

export function buildArbitrationPayload(input: ArbitrationPayloadInput): ArbitrationPayload {
  const option = arbitrationOptions(input.proposal).find((item) => item.code === input.code);
  const label = option?.label ?? input.code;
  const base: ArbitrationPayload = {
    action: "arbitrate",
    decisionCode: input.code,
    // The stored arbitration label is what pageState reads back: a deferred
    // conflict must land exactly on 待客户确认, and merge_branch on 分场景保留,
    // not on the option's button text (LLD §5.8).
    decision: arbitrationDecision(input.code, label),
    entryId: input.entry.id,
    categoryKey: input.proposal.target.categoryKey,
    baseRevision: input.baseRevision,
    message: input.note.trim() || label,
  };
  if (input.code === "keep_existing" || input.code === "defer_customer") return base;
  const merged: KnowledgeEntryDraft = {
    id: input.entry.id,
    title: input.proposal.proposed.title || input.entry.title,
    content: input.proposal.proposed.content || input.entry.content,
    source: input.entry.source,
    relatedRequirements: input.entry.relatedRequirements,
    status: input.entry.status,
    evidenceRefs: sortEvidenceRefs([
      ...input.entry.evidenceRefs,
      ...input.proposal.proposed.evidenceRefs,
    ]),
    condition: input.entry.condition,
    action: input.entry.action,
    exception: input.entry.exception,
    flowSteps: input.entry.flowSteps,
    flowException: input.entry.flowException,
    constraintCategory: input.entry.constraintCategory,
    constraintImpact: input.entry.constraintImpact,
    secondaryType: input.proposal.proposed.secondaryType ?? input.entry.secondaryType,
    flowStage: input.proposal.proposed.flowStage ?? input.entry.flowStage,
    conflict: "",
    owner: input.entry.owner,
    updatedAt: input.now,
  };
  if (input.proposal.proposed.details.trim()) merged.details = input.proposal.proposed.details.trim();
  if (input.proposal.proposed.keyPoints.length > 0) merged.keyPoints = input.proposal.proposed.keyPoints;
  if (input.code === "merge_branch" && input.branchText?.trim()) merged.condition = input.branchText.trim();
  return { ...base, entries: [merged] };
}

export function incrementalCandidates(
  candidates: readonly CandidateFact[],
  store: ReviewStore,
  catalog: ProjectKnowledgeBase,
): CandidateFact[] {
  const decided = new Set(store.decidedFingerprints);
  const entries = catalogEntries(catalog);
  return candidates.filter((fact) => {
    if (decided.has(fact.fingerprint)) return false;
    const title = normalizeProposalTitle(fact.title);
    const content = collapseWhitespace(fact.content);
    return !entries.some(
      (item) =>
        item.categoryKey === fact.category &&
        normalizeProposalTitle(item.entry.title) === title &&
        collapseWhitespace(item.entry.content).includes(content),
    );
  });
}

export function migrateLegacyDrafts(
  drafts: readonly DraftKnowledgeEntry[],
  _materials: readonly DraftMaterialInput[],
  now: string,
  startIndex = 0,
): { candidates: CandidateFact[]; nextIndex: number } {
  const candidates: CandidateFact[] = [];
  let index = Math.max(0, startIndex);
  for (const draft of drafts) {
    const materialId = draft.source.trim().toUpperCase();
    const fingerprint = candidateFingerprint({
      materialId,
      anchor: "",
      category: draft.categoryKey,
      title: draft.title,
      content: draft.content,
    });
    index += 1;
    const fact: CandidateFact = {
      id: `CF-${pad3(index)}`,
      materialId,
      anchor: "",
      evidenceRef: "",
      quote: "",
      category: draft.categoryKey,
      title: draft.title,
      content: draft.content,
      confidence: "低",
      createdAt: now,
      fingerprint,
    };
    if (draft.conflictWith) fact.conflictWith = draft.conflictWith;
    if (draft.conflictReason) fact.conflictReason = draft.conflictReason;
    candidates.push(fact);
  }
  return { candidates, nextIndex: index };
}

export function pendingProposals(store: ReviewStore): ChangeProposal[] {
  return store.proposals.filter((item) => item.status === "待审核");
}

export function conflictProposals(store: ReviewStore): ChangeProposal[] {
  return store.proposals.filter((item) => item.status === "待审核" && item.kind === "conflict");
}

export function pendingProposalCount(store: ReviewStore): number {
  return pendingProposals(store).length;
}

export function reviewHistory(
  store: ReviewStore,
  filter?: { action?: ReviewAction | "all"; entryId?: string },
): ReviewRecord[] {
  return [...store.records]
    .reverse()
    .filter((record) => {
      if (filter?.action && filter.action !== "all" && record.action !== filter.action) return false;
      if (filter?.entryId && record.entryId !== filter.entryId) return false;
      return true;
    });
}

/** Whether a proposal may be accepted in bulk (not a conflict, high/medium confidence, traceable). */
export function isBatchAcceptable(proposal: ChangeProposal, candidates: readonly CandidateFact[]): boolean {
  if (proposal.kind === "conflict" || proposal.requiresReconfirm) return false;
  const byId = new Map(candidates.map((fact) => [fact.id, fact]));
  return proposal.candidateIds.every((id) => {
    const fact = byId.get(id);
    if (!fact) return false;
    return fact.confidence !== "低" && fact.evidenceRef !== "";
  });
}

export function proposalConfidence(
  proposal: ChangeProposal,
  candidates: readonly CandidateFact[],
): ReviewConfidence {
  const byId = new Map(candidates.map((fact) => [fact.id, fact]));
  let best: ReviewConfidence = "低";
  for (const id of proposal.candidateIds) {
    const fact = byId.get(id);
    if (fact && confidenceRank(fact.confidence) < confidenceRank(best)) best = fact.confidence;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Extraction batches: derive "what did this extraction produce" from facts.
// ---------------------------------------------------------------------------

export type ExtractionOutcome = "applied" | "empty" | "failed" | "unavailable" | "canceled";

export interface ExtractionBatchSummary {
  /** `${materialId}@${at}` */
  id: string;
  /** Upper-case material identifier (`MAT-NNN`). */
  materialId: string;
  materialName: string;
  /** ISO timestamp shared by the candidates committed in this batch. */
  at: string;
  outcome: ExtractionOutcome;
  addedCandidates: number;
  addedProposals: number;
  skipped: number;
  /** Candidate ids that actually landed in the store for this batch. */
  candidateIds: readonly string[];
  /** Pending proposal ids whose candidateIds intersect this batch. */
  proposalIds: readonly string[];
  notice: string;
}

export interface BuildExtractionBatchInput {
  materialId: string;
  materialName: string;
  at: string;
  outcome: ExtractionOutcome;
  addedCandidates: number;
  addedProposals: number;
  skipped: number;
  candidateIds: readonly string[];
  store?: ReviewStore | null;
  notice: string;
}

export function buildExtractionBatchSummary(
  input: BuildExtractionBatchInput,
): ExtractionBatchSummary {
  const materialId = input.materialId.trim().toUpperCase();
  const storedCandidateIds = input.store
    ? new Set(
        input.store.candidates
          .filter((fact) => fact.materialId.trim().toUpperCase() === materialId)
          .map((fact) => fact.id),
      )
    : null;
  const candidateIds = storedCandidateIds
    ? input.candidateIds.filter((id) => storedCandidateIds.has(id))
    : [...input.candidateIds];
  const candidateSet = new Set(candidateIds);
  const proposalIds = input.store
    ? input.store.proposals
        .filter((proposal) => proposal.candidateIds.some((id) => candidateSet.has(id)))
        .map((proposal) => proposal.id)
    : [];
  return {
    id: `${materialId}@${input.at}`,
    materialId,
    materialName: input.materialName,
    at: input.at,
    outcome: input.outcome,
    addedCandidates: input.addedCandidates,
    addedProposals: input.addedProposals,
    skipped: input.skipped,
    candidateIds,
    proposalIds,
    notice: input.notice,
  };
}

/**
 * Derive the most recent persisted extraction batch of one material from the
 * real review store (used after reload/deep-link). Returns null when the
 * material has no candidates with a usable createdAt — never fabricates a 0 batch.
 */
export function latestExtractionBatchFromStore(
  store: ReviewStore,
  materialId: string,
): ExtractionBatchSummary | null {
  const key = materialId.trim().toUpperCase();
  if (!key) return null;
  const candidates = store.candidates.filter(
    (fact) =>
      fact.materialId.trim().toUpperCase() === key && fact.createdAt.trim().length > 0,
  );
  if (candidates.length === 0) return null;
  let at = candidates[0]!.createdAt;
  for (const fact of candidates) {
    if (fact.createdAt > at) at = fact.createdAt;
  }
  const batchCandidates = candidates.filter((fact) => fact.createdAt === at);
  const candidateIds = batchCandidates.map((fact) => fact.id);
  const candidateSet = new Set(candidateIds);
  const proposalIds = store.proposals
    .filter((proposal) => proposal.candidateIds.some((id) => candidateSet.has(id)))
    .map((proposal) => proposal.id);
  return {
    id: `${key}@${at}`,
    materialId: key,
    materialName: key,
    at,
    outcome: "applied",
    addedCandidates: candidateIds.length,
    addedProposals: proposalIds.length,
    skipped: 0,
    candidateIds,
    proposalIds,
    notice: "",
  };
}

export function proposalInExtractionBatch(
  proposal: Pick<ChangeProposal, "id" | "candidateIds">,
  batch: ExtractionBatchSummary | null | undefined,
): boolean {
  if (!batch || batch.candidateIds.length === 0) return false;
  const candidateIds = new Set(batch.candidateIds);
  return proposal.candidateIds.some((id) => candidateIds.has(id));
}

export function formatExtractionTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
