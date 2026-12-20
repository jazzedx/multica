/**
 * Client model for the v1.1 pipeline guardrail panel. Mirrors the JSON shape
 * server/internal/custom/flowpilot returns and parses it defensively so an
 * older server, a partial body or a future field never crashes the issue page.
 */

export const FLOWPILOT_SNAPSHOT_PATH = (issueId: string) =>
  `/api/flowpilot/issues/${encodeURIComponent(issueId)}`;
export const FLOWPILOT_SYNC_PATH = (issueId: string) =>
  `/api/flowpilot/issues/${encodeURIComponent(issueId)}/sync`;
export const flowpilotQueryKey = (wsId: string, issueId: string) =>
  ["custom-requirements", "flowpilot", wsId, issueId] as const;

export interface FlowpilotLabelFlags {
  needs_ui: boolean;
  needs_db_migration: boolean;
  biz_approved: boolean;
  need_human_help: boolean;
  milestone?: string;
}

export type GuardrailLabelKey =
  | "needs_ui"
  | "needs_db_migration"
  | "biz_approved"
  | "need_human_help";

export interface FlowpilotBreaker {
  returns: number;
  limit: number;
  remaining: number;
  tripped: boolean;
}

export interface FlowpilotEvidenceItem {
  text: string;
  checked: boolean;
}

export interface FlowpilotAcceptancePack {
  found: boolean;
  complete: boolean;
  commentId?: string;
  requirement?: string;
  branch?: string;
  previewUrl?: string;
  summary?: string;
  evidence: FlowpilotEvidenceItem[];
  guide?: string;
}

export interface FlowpilotBatchIssue {
  id: string;
  identifier: string;
  title: string;
  status: string;
}

export type FlowpilotBatchState = "waiting" | "ready" | "released";

export interface FlowpilotBatch {
  milestone: string;
  total: number;
  ready: number;
  released: number;
  state: FlowpilotBatchState;
  waiting: FlowpilotBatchIssue[];
}

export type FlowpilotWakeupStatus =
  | "active"
  | "missing"
  | "label_missing"
  | "agent_missing";

export interface FlowpilotWakeupState {
  key: string;
  agent: string;
  purpose: string;
  status: FlowpilotWakeupStatus;
}

export interface FlowpilotSnapshot {
  active: boolean;
  issueId: string;
  status: string;
  labels: FlowpilotLabelFlags;
  breaker: FlowpilotBreaker;
  acceptancePack: FlowpilotAcceptancePack | null;
  batch: FlowpilotBatch | null;
  wakeups: FlowpilotWakeupState[];
}

export interface FlowpilotSyncResult {
  snapshot: FlowpilotSnapshot;
  created: string[];
  attachedLabel: boolean;
  errors: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asBool(value: unknown): boolean {
  return value === true;
}

export function parseFlowpilotSnapshot(raw: unknown): FlowpilotSnapshot | null {
  const record = asRecord(raw);
  if (!record) return null;
  const labels = asRecord(record.labels) ?? {};
  const breaker = asRecord(record.breaker) ?? {};
  const snapshot: FlowpilotSnapshot = {
    active: asBool(record.active),
    issueId: asString(record.issue_id),
    status: asString(record.status),
    labels: {
      needs_ui: asBool(labels.needs_ui),
      needs_db_migration: asBool(labels.needs_db_migration),
      biz_approved: asBool(labels.biz_approved),
      need_human_help: asBool(labels.need_human_help),
      ...(asString(labels.milestone) ? { milestone: asString(labels.milestone) } : {}),
    },
    breaker: {
      returns: asNumber(breaker.returns),
      limit: asNumber(breaker.limit),
      remaining: asNumber(breaker.remaining),
      tripped: asBool(breaker.tripped),
    },
    acceptancePack: parseAcceptancePack(record.acceptance_pack),
    batch: parseBatch(record.batch),
    wakeups: parseWakeups(record.wakeups),
  };
  return snapshot;
}

function parseAcceptancePack(raw: unknown): FlowpilotAcceptancePack | null {
  const record = asRecord(raw);
  if (!record) return null;
  const evidenceRaw = Array.isArray(record.evidence) ? record.evidence : [];
  const evidence: FlowpilotEvidenceItem[] = [];
  for (const item of evidenceRaw) {
    const entry = asRecord(item);
    if (!entry) continue;
    evidence.push({ text: asString(entry.text), checked: asBool(entry.checked) });
  }
  return {
    found: asBool(record.found),
    complete: asBool(record.complete),
    ...(asString(record.comment_id) ? { commentId: asString(record.comment_id) } : {}),
    ...(asString(record.requirement) ? { requirement: asString(record.requirement) } : {}),
    ...(asString(record.branch) ? { branch: asString(record.branch) } : {}),
    ...(asString(record.preview_url) ? { previewUrl: asString(record.preview_url) } : {}),
    ...(asString(record.summary) ? { summary: asString(record.summary) } : {}),
    ...(asString(record.guide) ? { guide: asString(record.guide) } : {}),
    evidence,
  };
}

export function parseBatchState(value: unknown): FlowpilotBatchState {
  if (value === "ready" || value === "released") return value;
  return "waiting";
}

function parseBatch(raw: unknown): FlowpilotBatch | null {
  const record = asRecord(raw);
  if (!record) return null;
  const waitingRaw = Array.isArray(record.waiting) ? record.waiting : [];
  const waiting: FlowpilotBatchIssue[] = [];
  for (const item of waitingRaw) {
    const entry = asRecord(item);
    if (!entry) continue;
    waiting.push({
      id: asString(entry.id),
      identifier: asString(entry.identifier),
      title: asString(entry.title),
      status: asString(entry.status),
    });
  }
  return {
    milestone: asString(record.milestone),
    total: asNumber(record.total),
    ready: asNumber(record.ready),
    released: asNumber(record.released),
    state: parseBatchState(record.state),
    waiting,
  };
}

export function parseWakeupStatus(value: unknown): FlowpilotWakeupStatus {
  if (value === "active" || value === "missing" || value === "label_missing" || value === "agent_missing") {
    return value;
  }
  return "missing";
}

function parseWakeups(raw: unknown): FlowpilotWakeupState[] {
  if (!Array.isArray(raw)) return [];
  const wakeups: FlowpilotWakeupState[] = [];
  for (const item of raw) {
    const entry = asRecord(item);
    if (!entry) continue;
    wakeups.push({
      key: asString(entry.key),
      agent: asString(entry.agent),
      purpose: asString(entry.purpose),
      status: parseWakeupStatus(entry.status),
    });
  }
  return wakeups;
}

export function parseFlowpilotSyncResult(raw: unknown): FlowpilotSyncResult | null {
  const record = asRecord(raw);
  if (!record) return null;
  const snapshot = parseFlowpilotSnapshot(record.snapshot);
  if (!snapshot) return null;
  return {
    snapshot,
    created: Array.isArray(record.created)
      ? record.created.filter((entry): entry is string => typeof entry === "string")
      : [],
    attachedLabel: asBool(record.attached_label),
    errors: Array.isArray(record.errors)
      ? record.errors.filter((entry): entry is string => typeof entry === "string")
      : [],
  };
}

/** Labels the guardrail panel badges, in a fixed order. */
export function guardrailLabelKeys(labels: FlowpilotLabelFlags): GuardrailLabelKey[] {
  const keys: GuardrailLabelKey[] = [];
  if (labels.needs_ui) keys.push("needs_ui");
  if (labels.needs_db_migration) keys.push("needs_db_migration");
  if (labels.biz_approved) keys.push("biz_approved");
  if (labels.need_human_help) keys.push("need_human_help");
  return keys;
}

/** Wakeup rules that still need the sync pass to create. */
export function pendingWakeups(wakeups: readonly FlowpilotWakeupState[]): FlowpilotWakeupState[] {
  return wakeups.filter((wakeup) => wakeup.status === "missing");
}

/** Whether the sync action can still change something on the issue. */
export function needsSync(snapshot: FlowpilotSnapshot): boolean {
  if (!snapshot.active) return false;
  if (snapshot.breaker.tripped && !snapshot.labels.need_human_help) return true;
  return snapshot.wakeups.some((wakeup) => wakeup.status === "missing");
}
