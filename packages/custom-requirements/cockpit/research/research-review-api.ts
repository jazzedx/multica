import { api } from "@multica/core/api";
import {
  emptyReviewStore,
  parseReviewRecord,
  parseStoredReviewStore,
  type ArbitrationDecisionCode,
  type CandidateFact,
  type ChangeProposal,
  type ProposalProposed,
  type ReviewAction,
  type ReviewRecord,
  type ReviewStore,
} from "./review-model";

/**
 * Server-persisted research review document: candidates, merge proposals,
 * review records, decided fingerprints and counters per project. All responses
 * are parsed leniently so an older desktop client survives newer server fields.
 */
export interface ResearchReviewDocument {
  projectId: string;
  revision: number;
  updatedAt: string;
  updatedBy: string;
  store: ReviewStore;
}

export interface ExtractionApplied {
  candidates: number;
  proposals: number;
  skippedCandidates: number;
  skippedProposals: number;
}

export interface LegacyImportResult {
  candidates: number;
  proposals: number;
  records: number;
  skipped: number;
}

export interface ResearchKnowledgeWritePayload {
  categoryKey: string;
  docId?: string;
  baseRevision: number;
  action?: string;
  entry?: unknown;
  entries?: readonly unknown[];
  entryId?: string;
  decision?: string;
  decisionCode?: ArbitrationDecisionCode;
  confirmOverwrite?: boolean;
  message?: string;
}

const reviewPath = (projectId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/research-review`;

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

function parseReviewDocument(raw: unknown): ResearchReviewDocument {
  const record = asRecord(raw);
  if (!record) throw new Error("审核队列返回内容无法识别");
  const storeRecord = asRecord(record.store);
  const store = storeRecord
    ? parseStoredReviewStore(JSON.stringify({ ...storeRecord, version: 1 }))
    : emptyReviewStore();
  return {
    projectId: asString(record.project_id),
    revision: asNumber(record.revision),
    updatedAt: asString(record.updated_at),
    updatedBy: asString(record.updated_by),
    store,
  };
}

function parseApplied(raw: unknown): ExtractionApplied {
  const record = asRecord(raw);
  return {
    candidates: asNumber(record?.candidates),
    proposals: asNumber(record?.proposals),
    skippedCandidates: asNumber(record?.skippedCandidates),
    skippedProposals: asNumber(record?.skippedProposals),
  };
}

function parseImported(raw: unknown): LegacyImportResult {
  const record = asRecord(raw);
  return {
    candidates: asNumber(record?.candidates),
    proposals: asNumber(record?.proposals),
    records: asNumber(record?.records),
    skipped: asNumber(record?.skipped),
  };
}

export async function fetchResearchReview(projectId: string): Promise<ResearchReviewDocument> {
  const raw = await api.request(reviewPath(projectId));
  return parseReviewDocument(raw);
}

export async function commitResearchReviewExtraction(input: {
  projectId: string;
  baseRevision: number;
  materialId: string;
  candidates: readonly CandidateFact[];
  proposals: readonly ChangeProposal[];
  counters: { candidate: number; proposal: number };
}): Promise<{ doc: ResearchReviewDocument; applied: ExtractionApplied }> {
  const raw = await api.request(`${reviewPath(input.projectId)}/extractions`, {
    method: "POST",
    body: JSON.stringify({
      baseRevision: input.baseRevision,
      materialId: input.materialId,
      candidates: input.candidates,
      proposals: input.proposals,
      counters: input.counters,
    }),
  });
  const record = asRecord(raw);
  return { doc: parseReviewDocument(raw), applied: parseApplied(record?.applied) };
}

export async function commitResearchReviewDecision(input: {
  projectId: string;
  baseRevision: number;
  proposalId: string;
  action: ReviewAction;
  edited?: Partial<ProposalProposed>;
  note: string;
  decisionCode?: ArbitrationDecisionCode;
  followUpEntryId?: string;
  knowledgeWrites: readonly ResearchKnowledgeWritePayload[];
}): Promise<{ doc: ResearchReviewDocument; record: ReviewRecord | null }> {
  const body: Record<string, unknown> = {
    baseRevision: input.baseRevision,
    proposalId: input.proposalId,
    action: input.action,
    note: input.note,
    knowledgeWrites: input.knowledgeWrites,
  };
  if (input.edited) body.edited = input.edited;
  if (input.decisionCode) body.decisionCode = input.decisionCode;
  if (input.followUpEntryId) body.followUpEntryId = input.followUpEntryId;
  const raw = await api.request(`${reviewPath(input.projectId)}/decisions`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  const record = asRecord(raw);
  return { doc: parseReviewDocument(raw), record: parseReviewRecord(record?.record) };
}

export async function importLegacyResearchReview(input: {
  projectId: string;
  baseRevision: number;
  store: ReviewStore;
}): Promise<{ doc: ResearchReviewDocument; imported: LegacyImportResult }> {
  const raw = await api.request(`${reviewPath(input.projectId)}/legacy-import`, {
    method: "POST",
    body: JSON.stringify({
      baseRevision: input.baseRevision,
      store: input.store,
    }),
  });
  const record = asRecord(raw);
  return { doc: parseReviewDocument(raw), imported: parseImported(record?.imported) };
}
