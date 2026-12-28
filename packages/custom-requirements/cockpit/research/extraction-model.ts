/**
 * Pure model for per-material knowledge extraction state (MULT-251).
 *
 * Tracks "extracting" and persisted "failed" states per material, classifies
 * failures into retryable vs manual, and computes bounded auto-retry schedules
 * and refinement summaries. No React, no network, no direct localStorage
 * access: the storage helpers only read and write strings so tests stay
 * deterministic.
 */
import { RESEARCH_COPY } from "./copy";
import { parseMaterialMeta } from "./evidence-model";
import {
  isMaterialExtracted,
  materialHasExtractionSource,
  type KnowledgeBaseMaterial,
  type ProjectKnowledgeBase,
} from "./model";

// ---- Storage ----

export const MATERIAL_EXTRACTION_STORAGE_PREFIX =
  "multica.custom-requirements.research.extraction";

/** Per-workspace, per-project storage key so extraction state never leaks across projects. */
export function researchExtractionStorageKey(wsId: string, projectId: string): string {
  return `${MATERIAL_EXTRACTION_STORAGE_PREFIX}:${wsId.trim()}:${projectId.trim()}`;
}

export const EXTRACTION_MAX_RECORDS = 100;
export const EXTRACTION_MAX_REASON_LENGTH = 200;

export type ExtractionPhase = "extracting" | "failed";

export interface MaterialExtractionRecord {
  materialId: string;
  phase: ExtractionPhase;
  retryable: boolean;
  reason: string;
  autoRetries: number;
  nextRetryAt: string | null;
  startedAt: string;
  updatedAt: string;
}

export interface ExtractionStore {
  version: 1;
  materials: Record<string, MaterialExtractionRecord>;
}

export function emptyExtractionStore(): ExtractionStore {
  return { version: 1, materials: {} };
}

const MATERIAL_ID_RE = /^MAT-\d+$/;

function normalizeMaterialId(value: unknown): string {
  if (typeof value !== "string") return "";
  const key = value.trim().toUpperCase();
  return MATERIAL_ID_RE.test(key) ? key : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !Number.isNaN(Date.parse(value));
}

function truncateReason(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return Array.from(text).slice(0, EXTRACTION_MAX_REASON_LENGTH).join("");
}

export function parseExtractionStore(raw: string | null): ExtractionStore {
  if (!raw) return emptyExtractionStore();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyExtractionStore();
  }
  const record = asRecord(parsed);
  if (!record || record.version !== 1) return emptyExtractionStore();
  const materialsRecord = asRecord(record.materials);
  if (!materialsRecord) return emptyExtractionStore();

  const records: MaterialExtractionRecord[] = [];
  for (const value of Object.values(materialsRecord)) {
    const item = asRecord(value);
    if (!item) continue;
    const materialId = normalizeMaterialId(item.materialId);
    if (!materialId) continue;
    const phase = item.phase;
    if (phase !== "extracting" && phase !== "failed") continue;
    if (phase === "failed" && typeof item.retryable !== "boolean") continue;
    const retryable = phase === "extracting" ? true : item.retryable === true;
    const autoRetries = item.autoRetries;
    if (
      typeof autoRetries !== "number" ||
      !Number.isInteger(autoRetries) ||
      autoRetries < 0 ||
      autoRetries > EXTRACTION_MAX_AUTO_RETRIES
    ) {
      continue;
    }
    if (!isIsoDate(item.startedAt) || !isIsoDate(item.updatedAt)) continue;
    const nextRetryAt = isIsoDate(item.nextRetryAt) ? item.nextRetryAt : null;
    records.push({
      materialId,
      phase,
      retryable,
      reason: truncateReason(item.reason),
      autoRetries,
      nextRetryAt:
        phase === "failed" && retryable && autoRetries < EXTRACTION_MAX_AUTO_RETRIES
          ? nextRetryAt
          : null,
      startedAt: item.startedAt,
      updatedAt: item.updatedAt,
    });
  }
  records.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const materials: Record<string, MaterialExtractionRecord> = {};
  for (const entry of records.slice(0, EXTRACTION_MAX_RECORDS)) {
    materials[entry.materialId] = entry;
  }
  return { version: 1, materials };
}

export function serializeExtractionStore(store: ExtractionStore): string {
  return JSON.stringify(store);
}

function capExtractionStore(
  materials: Record<string, MaterialExtractionRecord>,
): ExtractionStore {
  const records = Object.values(materials);
  if (records.length <= EXTRACTION_MAX_RECORDS) return { version: 1, materials };
  records.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const kept: Record<string, MaterialExtractionRecord> = {};
  for (const record of records.slice(0, EXTRACTION_MAX_RECORDS)) {
    kept[record.materialId] = record;
  }
  return { version: 1, materials: kept };
}

// ---- Auto-retry policy ----

export const EXTRACTION_AUTO_RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000, 45_000];
export const EXTRACTION_MAX_AUTO_RETRIES = EXTRACTION_AUTO_RETRY_DELAYS_MS.length;

// ---- Failure classification ----

export interface ExtractionFailureInput {
  /** Server-explicit `KnowledgeDraftReply.retryable`. */
  retryable?: boolean;
  reason: string;
  /** Client AbortController timeout on `extract_drafts`. */
  timedOut?: boolean;
  /** `WorkbenchTransportError.retryable`. */
  transport?: { retryable: boolean };
  canceled?: boolean;
}

export interface ExtractionFailureClassification {
  kind: "canceled" | "failed";
  failureClass?: "retryable" | "manual";
  retryable?: boolean;
  reason?: string;
}

/** Server `retryableReason` copy, used as a fallback when `retryable` is absent. */
const RETRYABLE_REASON_TEXTS = [
  "助手暂时不可用",
  "助手智能体响应超时",
  "助手智能体运行时离线",
  "助手提交超时，请稍后重试",
] as const;

export function classifyExtractionFailure(
  input: ExtractionFailureInput,
): ExtractionFailureClassification {
  if (input.canceled) return { kind: "canceled" };
  const fallbackReason = (input.reason ?? "").trim() || RESEARCH_COPY.materialExtractFailed;
  if (input.timedOut) {
    return {
      kind: "failed",
      failureClass: "retryable",
      retryable: true,
      reason: RESEARCH_COPY.materialExtractTimeout,
    };
  }
  if (input.transport) {
    const retryable = input.transport.retryable;
    return {
      kind: "failed",
      failureClass: retryable ? "retryable" : "manual",
      retryable,
      reason: fallbackReason,
    };
  }
  if (typeof input.retryable === "boolean") {
    return {
      kind: "failed",
      failureClass: input.retryable ? "retryable" : "manual",
      retryable: input.retryable,
      reason: fallbackReason,
    };
  }
  const retryable = RETRYABLE_REASON_TEXTS.some((text) => fallbackReason.includes(text));
  return {
    kind: "failed",
    failureClass: retryable ? "retryable" : "manual",
    retryable,
    reason: fallbackReason,
  };
}

/** Human next-step hint for failures that need manual intervention. */
export function manualHintFor(reason: string): string {
  const text = (reason ?? "").trim();
  const hints = RESEARCH_COPY.materialExtractManualHints;
  if (text.includes("服务端未配置模型")) return hints.modelUnconfigured;
  if (
    text.includes("助手智能体未配置") ||
    text.includes("不存在") ||
    text.includes("已停用") ||
    text.includes("未启用") ||
    text.includes("无权调用") ||
    text.includes("版本过旧")
  ) {
    return hints.assistantUnconfigured;
  }
  if (text.includes("无法解析")) return hints.badOutput;
  if (text.includes("附件")) return hints.attachment;
  return hints.generic;
}

// ---- State transitions (all return a new store) ----

export type ExtractionTrigger = "auto_after_deliver" | "manual" | "auto_retry";

function nextRetryAtFor(
  retryable: boolean,
  autoRetries: number,
  now: Date,
  delaysMs: readonly number[],
): string | null {
  if (!retryable || autoRetries >= delaysMs.length) return null;
  const delay = delaysMs[autoRetries];
  if (delay === undefined) return null;
  return new Date(now.getTime() + delay).toISOString();
}

export function recordExtractionStart(
  store: ExtractionStore,
  materialId: string,
  options: { now: Date; trigger: ExtractionTrigger },
): ExtractionStore {
  const key = normalizeMaterialId(materialId);
  if (!key) return store;
  const existing = store.materials[key];
  const autoRetries =
    options.trigger === "auto_retry"
      ? Math.min((existing?.autoRetries ?? 0) + 1, EXTRACTION_MAX_AUTO_RETRIES)
      : 0;
  const nowIso = options.now.toISOString();
  const record: MaterialExtractionRecord = {
    materialId: key,
    phase: "extracting",
    retryable: true,
    reason: "",
    autoRetries,
    nextRetryAt: null,
    startedAt: nowIso,
    updatedAt: nowIso,
  };
  return capExtractionStore({ ...store.materials, [key]: record });
}

export function recordExtractionFailure(
  store: ExtractionStore,
  input: {
    materialId: string;
    reason: string;
    retryable: boolean;
    now: Date;
    delaysMs?: readonly number[];
  },
): ExtractionStore {
  const key = normalizeMaterialId(input.materialId);
  if (!key) return store;
  const delays = input.delaysMs ?? EXTRACTION_AUTO_RETRY_DELAYS_MS;
  const existing = store.materials[key];
  const autoRetries = Math.min(
    Math.max(existing?.autoRetries ?? 0, 0),
    EXTRACTION_MAX_AUTO_RETRIES,
  );
  const nowIso = input.now.toISOString();
  const record: MaterialExtractionRecord = {
    materialId: key,
    phase: "failed",
    retryable: input.retryable,
    reason: truncateReason(input.reason),
    autoRetries,
    nextRetryAt: nextRetryAtFor(input.retryable, autoRetries, input.now, delays),
    startedAt: existing?.startedAt ?? nowIso,
    updatedAt: nowIso,
  };
  return capExtractionStore({ ...store.materials, [key]: record });
}

export function clearExtractionRecord(store: ExtractionStore, materialId: string): ExtractionStore {
  const key = normalizeMaterialId(materialId);
  if (!key || !(key in store.materials)) return store;
  const materials = { ...store.materials };
  delete materials[key];
  return { version: 1, materials };
}

export function recordExtractionSuccess(store: ExtractionStore, materialId: string): ExtractionStore {
  return clearExtractionRecord(store, materialId);
}

export function reconcileInterruptedExtractions(
  store: ExtractionStore,
  now: Date,
  delaysMs: readonly number[] = EXTRACTION_AUTO_RETRY_DELAYS_MS,
): ExtractionStore {
  let changed = false;
  const materials = { ...store.materials };
  for (const [key, record] of Object.entries(store.materials)) {
    if (record.phase !== "extracting") continue;
    changed = true;
    const autoRetries = Math.min(Math.max(record.autoRetries, 0), EXTRACTION_MAX_AUTO_RETRIES);
    materials[key] = {
      ...record,
      phase: "failed",
      retryable: true,
      reason: RESEARCH_COPY.materialExtractInterrupted,
      autoRetries,
      nextRetryAt: nextRetryAtFor(true, autoRetries, now, delaysMs),
      updatedAt: now.toISOString(),
    };
  }
  return changed ? { version: 1, materials } : store;
}

function hasRetryBudget(record: MaterialExtractionRecord): boolean {
  return record.phase === "failed" && record.retryable && record.autoRetries < EXTRACTION_MAX_AUTO_RETRIES;
}

export function dueAutoRetryMaterialIds(store: ExtractionStore, now: Date): string[] {
  const nowMs = now.getTime();
  return Object.values(store.materials)
    .filter((record) => {
      if (!hasRetryBudget(record) || !record.nextRetryAt) return false;
      const due = Date.parse(record.nextRetryAt);
      return !Number.isNaN(due) && due <= nowMs;
    })
    .sort((a, b) => Date.parse(a.nextRetryAt ?? "") - Date.parse(b.nextRetryAt ?? ""))
    .map((record) => record.materialId);
}

export function nextAutoRetryAt(store: ExtractionStore): string | null {
  let best: string | null = null;
  let bestTime = Number.POSITIVE_INFINITY;
  for (const record of Object.values(store.materials)) {
    if (!hasRetryBudget(record) || !record.nextRetryAt) continue;
    const time = Date.parse(record.nextRetryAt);
    if (Number.isNaN(time)) continue;
    if (time < bestTime) {
      bestTime = time;
      best = record.nextRetryAt;
    }
  }
  return best;
}

// ---- State derivation and summaries ----

export type MaterialRefinementState =
  | { kind: "parsing"; status: "导入中" | "解析中"; progress: number }
  | { kind: "parse_failed"; error: string }
  | { kind: "extracting"; autoRetry: boolean }
  | {
      kind: "extraction_failed";
      failureClass: "retryable" | "manual";
      retryable: boolean;
      reason: string;
      autoRetries: number;
      maxAutoRetries: number;
      nextRetryAt: string | null;
    }
  | { kind: "not_extractable" }
  | { kind: "draft_pending"; count: number }
  | { kind: "extracted" }
  | { kind: "unextracted" };

export interface MaterialRefinementContext {
  catalog: ProjectKnowledgeBase | null;
  extraction: ExtractionStore;
  pendingDraftCount?: number;
}

export function materialRefinementState(
  material: KnowledgeBaseMaterial,
  context: MaterialRefinementContext,
): MaterialRefinementState {
  const meta = parseMaterialMeta(material);
  if (meta.status === "导入中" || meta.status === "解析中") {
    return { kind: "parsing", status: meta.status, progress: meta.progress };
  }
  if ((material.parseStatus ?? "").trim() === "解析失败") {
    return { kind: "parse_failed", error: meta.error };
  }
  const key = material.materialId.trim().toUpperCase();
  const record = key ? context.extraction.materials[key] : undefined;
  if (record?.phase === "extracting") {
    return { kind: "extracting", autoRetry: record.autoRetries > 0 };
  }
  if (record?.phase === "failed") {
    return {
      kind: "extraction_failed",
      failureClass: record.retryable ? "retryable" : "manual",
      retryable: record.retryable,
      reason: record.reason,
      autoRetries: record.autoRetries,
      maxAutoRetries: EXTRACTION_MAX_AUTO_RETRIES,
      nextRetryAt: record.nextRetryAt,
    };
  }
  if ((context.pendingDraftCount ?? 0) > 0) {
    return { kind: "draft_pending", count: context.pendingDraftCount ?? 0 };
  }
  if (isMaterialExtracted(material, context.catalog)) return { kind: "extracted" };
  if (!materialHasExtractionSource(material)) return { kind: "not_extractable" };
  return { kind: "unextracted" };
}

export interface RefinementSummary {
  /** Parsed materials (excluding parsing, importing and parse failures). */
  readyCount: number;
  extractedCount: number;
  draftPendingCount: number;
  extractingCount: number;
  failedRetryableCount: number;
  failedManualCount: number;
  /** Parsed, not extracted, no in-flight/failed record and no pending draft. */
  unextractedReadyCount: number;
  /** Parsed but has neither text nor a readable attachment (needs a body). */
  notExtractableCount: number;
  parseFailedCount: number;
  parsingCount: number;
}

export function summarizeMaterialRefinement(
  materials: readonly KnowledgeBaseMaterial[],
  context: {
    catalog: ProjectKnowledgeBase | null;
    extraction: ExtractionStore;
    pendingDraftCounts?: ReadonlyMap<string, number>;
  },
): RefinementSummary {
  const summary: RefinementSummary = {
    readyCount: 0,
    extractedCount: 0,
    draftPendingCount: 0,
    extractingCount: 0,
    failedRetryableCount: 0,
    failedManualCount: 0,
    unextractedReadyCount: 0,
    notExtractableCount: 0,
    parseFailedCount: 0,
    parsingCount: 0,
  };
  for (const material of materials) {
    const key = material.materialId.trim().toUpperCase();
    const state = materialRefinementState(material, {
      catalog: context.catalog,
      extraction: context.extraction,
      pendingDraftCount: context.pendingDraftCounts?.get(key) ?? 0,
    });
    switch (state.kind) {
      case "parsing":
        summary.parsingCount += 1;
        break;
      case "parse_failed":
        summary.parseFailedCount += 1;
        break;
      case "extracting":
        summary.extractingCount += 1;
        summary.readyCount += 1;
        break;
      case "extraction_failed":
        if (state.failureClass === "retryable") summary.failedRetryableCount += 1;
        else summary.failedManualCount += 1;
        summary.readyCount += 1;
        break;
      case "draft_pending":
        summary.draftPendingCount += 1;
        summary.readyCount += 1;
        break;
      case "extracted":
        summary.extractedCount += 1;
        summary.readyCount += 1;
        break;
      case "not_extractable":
        summary.notExtractableCount += 1;
        summary.readyCount += 1;
        break;
      case "unextracted":
        summary.unextractedReadyCount += 1;
        summary.readyCount += 1;
        break;
    }
  }
  return summary;
}
