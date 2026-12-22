import { ANALYSIS_GATE_SEQUENCE, ANALYSIS_GATE_SHORT_LABELS, ANALYSIS_GATE_TITLES, type AnalysisGateId } from "../../lifecycle";
import type { GateBoundDocument, InlineGateRecord } from "./inline-artifact-model";

/**
 * MULT-187 pure model for the artifact version + sign-off ledger.
 * Every row is projected from real doc versions and real issue gate records;
 * missing fields stay explicitly empty instead of being filled in.
 */

export const WITHDRAWAL_WINDOW_MINUTES = 30;
export const WITHDRAWAL_WINDOW_MS = WITHDRAWAL_WINDOW_MINUTES * 60 * 1000;

export interface DocVersionLike {
  number: number;
  message?: string;
  action?: string;
  actionRef?: number | null;
  authorType?: string;
  authorId?: string;
  contributors?: readonly { type?: string; id?: string }[];
  createdAt?: string;
  updatedAt?: string;
  docThreadId?: string | null;
  docThreadQuote?: string | null;
  taskId?: string | null;
  issueId?: string | null;
}

export type LedgerVersionAction = "create" | "edit" | "restore" | "unknown";

export interface LedgerVersionSignoff {
  gateId: AnalysisGateId;
  gateCode: string;
}

export interface LedgerVersionEntry {
  number: number;
  action: LedgerVersionAction;
  actionLabel: string;
  isCurrent: boolean;
  time: string;
  timeLabel: string;
  authorLabel: string;
  summary: string;
  basis: string[];
  boundSignoffs: LedgerVersionSignoff[];
}

export type LedgerSignoffState = "signed" | "awaiting-human" | "locked";

export interface LedgerSignoffEntry {
  gateId: AnalysisGateId;
  gateCode: string;
  gateTitle: string;
  state: LedgerSignoffState;
  recordSynced: boolean;
  signer: string | null;
  approvedAt: string | null;
  approvedAtLabel: string | null;
  result: string | null;
  risks: string[];
  handling: "risks-recorded" | "precheck-passed" | null;
  documents: GateBoundDocument[];
  matchedBinding: GateBoundDocument | null;
  locateVersion: number | null;
}

export interface WithdrawalWindowState {
  state: "idle" | "open" | "closed";
  gateId: AnalysisGateId | null;
  gateCode: string | null;
  signedAt: string | null;
  boundRevision: number | null;
  targetVersion: number | null;
  expiresAt: string | null;
}

export type SignOffStateKind =
  | "no-gate"
  | "loading"
  | "signed"
  | "awaiting-human"
  | "locked"
  | "unavailable";

export type SignOffDisabledReason = "member-required" | "gate-unavailable" | "not-ready";

export interface SignOffState {
  kind: SignOffStateKind;
  canSign: boolean;
  disabledReason: SignOffDisabledReason | null;
}

export function ledgerTimeLabel(value: string | null | undefined): string {
  const clean = (value ?? "").trim();
  if (!clean) return "时间未记录";
  const normalized = clean.includes("T") ? clean.replace("T", " ") : clean;
  return normalized.slice(0, 16);
}

export function gateCodeLabel(gateId: AnalysisGateId): string {
  return ANALYSIS_GATE_SHORT_LABELS[gateId];
}

function versionAction(action: string | undefined): LedgerVersionAction {
  if (action === "create" || action === "edit" || action === "restore") return action;
  return "unknown";
}

function versionActionLabel(action: LedgerVersionAction): string {
  switch (action) {
    case "create":
      return "创建";
    case "edit":
      return "编辑";
    case "restore":
      return "恢复";
    default:
      return "更新";
  }
}

function versionSummary(version: DocVersionLike, action: LedgerVersionAction): string {
  const message = (version.message ?? "").trim();
  if (message) return message;
  switch (action) {
    case "create":
      return "创建文档";
    case "edit":
      return "编辑保存";
    case "restore":
      return version.actionRef ? `恢复自 v${version.actionRef}` : "恢复历史版本";
    default:
      return "版本更新";
  }
}

export type VersionAuthorNameResolver = (
  type: string,
  id: string,
) => string | null | undefined;

export function formatVersionAuthor(
  version: DocVersionLike,
  resolveName?: VersionAuthorNameResolver,
): string {
  const type = (version.authorType ?? "").trim();
  const id = (version.authorId ?? "").trim();
  let base: string;
  const resolved = id && (type === "agent" || type === "member")
    ? (resolveName?.(type, id) ?? "").trim()
    : "";
  if (resolved) {
    base = `${type === "agent" ? "Agent" : "成员"}：${resolved}`;
  } else if (type === "agent") {
    base = id ? `AI 代理（${id}）` : "AI 代理";
  } else if (type === "member") {
    base = id ? `项目成员（${id}）` : "项目成员";
  } else {
    base = id ? `操作者（${id}）` : "操作者未记录";
  }
  const contributorCount = version.contributors?.length ?? 0;
  return contributorCount > 1 ? `${base} 等 ${contributorCount} 人` : base;
}

function versionBasis(version: DocVersionLike): string[] {
  const basis: string[] = [];
  if (version.action === "restore" && typeof version.actionRef === "number" && version.actionRef > 0) {
    basis.push(`恢复自 v${version.actionRef}`);
  }
  const quote = (version.docThreadQuote ?? "").trim();
  if (quote) basis.push(`来源讨论：${quote}`);
  else if ((version.docThreadId ?? "").trim()) basis.push(`来源讨论：${version.docThreadId?.trim()}`);
  if ((version.taskId ?? "").trim()) basis.push(`AI 任务：${version.taskId?.trim()}`);
  if ((version.issueId ?? "").trim()) basis.push(`关联需求 Issue：${version.issueId?.trim()}`);
  return basis;
}

export function buildVersionEntries(input: {
  versions: readonly DocVersionLike[];
  currentRevision: number;
  docId: string | null;
  records?: Partial<Record<AnalysisGateId, InlineGateRecord>>;
  /** Directory lookup for member/agent names; unresolved ids keep the id fallback. */
  resolveAuthorName?: VersionAuthorNameResolver;
}): LedgerVersionEntry[] {
  const seen = new Set<number>();
  const ordered = [...input.versions]
    .filter((version) => Number.isInteger(version.number) && version.number > 0)
    .sort((left, right) => right.number - left.number)
    .filter((version) => {
      if (seen.has(version.number)) return false;
      seen.add(version.number);
      return true;
    });
  return ordered.map((version) => {
    const action = versionAction(version.action);
    const boundSignoffs: LedgerVersionSignoff[] = [];
    if (input.docId) {
      for (const gateId of ANALYSIS_GATE_SEQUENCE) {
        const record = input.records?.[gateId];
        if (!record) continue;
        const bound = record.documents?.some(
          (doc) => doc.docId === input.docId && doc.revision === version.number,
        );
        if (bound) boundSignoffs.push({ gateId, gateCode: gateCodeLabel(gateId) });
      }
    }
    return {
      number: version.number,
      action,
      actionLabel: versionActionLabel(action),
      isCurrent: version.number === input.currentRevision,
      time: version.updatedAt ?? version.createdAt ?? "",
      timeLabel: ledgerTimeLabel(version.updatedAt ?? version.createdAt),
      authorLabel: formatVersionAuthor(version, input.resolveAuthorName),
      summary: versionSummary(version, action),
      basis: versionBasis(version),
      boundSignoffs,
    };
  });
}

export function buildSignoffEntries(input: {
  records: Partial<Record<AnalysisGateId, InlineGateRecord>>;
  approvedGates: readonly string[];
  nextGate: AnalysisGateId | null;
  docId: string | null;
}): LedgerSignoffEntry[] {
  return ANALYSIS_GATE_SEQUENCE.map((gateId) => {
    const base = {
      gateId,
      gateCode: gateCodeLabel(gateId),
      gateTitle: ANALYSIS_GATE_TITLES[gateId],
    };
    if (!input.approvedGates.includes(gateId)) {
      return {
        ...base,
        state: input.nextGate === gateId ? "awaiting-human" : "locked",
        recordSynced: false,
        signer: null,
        approvedAt: null,
        approvedAtLabel: null,
        result: null,
        risks: [],
        handling: null,
        documents: [],
        matchedBinding: null,
        locateVersion: null,
      };
    }
    const record = input.records[gateId];
    const documents = record?.documents ?? [];
    const matchedBinding = input.docId
      ? (documents.find((doc) => doc.docId === input.docId) ?? null)
      : null;
    const risks = record?.risks ?? [];
    return {
      ...base,
      state: "signed",
      recordSynced: Boolean(record),
      signer: record?.signer ?? null,
      approvedAt: record?.approvedAt ?? null,
      approvedAtLabel: record ? ledgerTimeLabel(record.approvedAt) : null,
      result: record?.result ?? null,
      risks,
      handling: !record ? null : risks.length > 0 ? "risks-recorded" : "precheck-passed",
      documents,
      matchedBinding,
      locateVersion: matchedBinding?.revision ?? null,
    };
  });
}

export function deriveSignOffState(input: {
  gateId: AnalysisGateId | null;
  gateStatus: "loading" | "error" | "forbidden" | "ready";
  approvedGates: readonly string[];
  nextGate: AnalysisGateId | null;
  humanActorAvailable?: boolean;
  busy?: boolean;
}): SignOffState {
  if (!input.gateId) return { kind: "no-gate", canSign: false, disabledReason: null };
  if (input.gateStatus === "loading") {
    return { kind: "loading", canSign: false, disabledReason: "not-ready" };
  }
  if (input.gateStatus === "forbidden") {
    return { kind: "unavailable", canSign: false, disabledReason: "member-required" };
  }
  if (input.gateStatus === "error") {
    return { kind: "unavailable", canSign: false, disabledReason: "gate-unavailable" };
  }
  if (input.approvedGates.includes(input.gateId)) {
    return { kind: "signed", canSign: false, disabledReason: null };
  }
  if (input.nextGate !== input.gateId) {
    return { kind: "locked", canSign: false, disabledReason: "not-ready" };
  }
  if (input.humanActorAvailable === false) {
    return { kind: "awaiting-human", canSign: false, disabledReason: "member-required" };
  }
  if (input.busy) {
    return { kind: "awaiting-human", canSign: false, disabledReason: "not-ready" };
  }
  return { kind: "awaiting-human", canSign: true, disabledReason: null };
}

export function deriveWithdrawalWindow(input: {
  records: Partial<Record<AnalysisGateId, InlineGateRecord>>;
  docId: string | null;
  versions: readonly DocVersionLike[];
  now?: number;
}): WithdrawalWindowState {
  const idle: WithdrawalWindowState = {
    state: "idle",
    gateId: null,
    gateCode: null,
    signedAt: null,
    boundRevision: null,
    targetVersion: null,
    expiresAt: null,
  };
  if (!input.docId) return idle;
  const candidates = ANALYSIS_GATE_SEQUENCE.flatMap((gateId) => {
    const record = input.records[gateId];
    if (!record) return [];
    const binding = record.documents?.find((doc) => doc.docId === input.docId);
    if (!binding) return [];
    return [{ gateId, record, binding }];
  }).sort((left, right) => {
    const leftMs = Date.parse(left.record.approvedAt);
    const rightMs = Date.parse(right.record.approvedAt);
    return (Number.isFinite(rightMs) ? rightMs : 0) - (Number.isFinite(leftMs) ? leftMs : 0);
  });
  const latest = candidates[0];
  if (!latest) return idle;
  const versionNumbers = input.versions
    .map((version) => version.number)
    .filter((number) => Number.isInteger(number) && number > 0 && number < latest.binding.revision)
    .sort((left, right) => right - left);
  const targetVersion = versionNumbers[0] ?? null;
  const signedMs = Date.parse(latest.record.approvedAt);
  const expiresMs = Number.isFinite(signedMs) ? signedMs + WITHDRAWAL_WINDOW_MS : NaN;
  const now = input.now ?? Date.now();
  const open =
    targetVersion !== null &&
    Number.isFinite(signedMs) &&
    Number.isFinite(expiresMs) &&
    now >= signedMs &&
    now <= expiresMs;
  return {
    state: open ? "open" : "closed",
    gateId: latest.gateId,
    gateCode: gateCodeLabel(latest.gateId),
    signedAt: latest.record.approvedAt,
    boundRevision: latest.binding.revision,
    targetVersion,
    expiresAt: Number.isFinite(expiresMs) ? new Date(expiresMs).toISOString() : null,
  };
}
