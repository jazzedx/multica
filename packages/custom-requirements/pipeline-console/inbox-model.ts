/**
 * Pure helpers for the inbox master-detail view: system gate-check states,
 * artifact references and evidence payload extracts. Kept free of React so
 * parsing matrices stay unit-testable.
 */
import { isPreviewableArtifactPath } from "./artifact-model";
import { CONSOLE_COPY } from "./copy";
import {
  gateCheckDetailText,
  gateCheckLabel,
  isSkippedGateRule,
  type EvidenceDetail,
  type InboxCondition,
  type InboxEscalation,
  type InboxSignoff,
  type InboxStuck,
} from "./model";

export type GateConditionState = "pass" | "skip" | "fail";

const DESIGN_GATE_PATTERN = /设计/;

/** Design-review gates are judged on the design document rather than code verification. */
export function isDesignGate(item: { gate_name: string; status_name?: string }): boolean {
  return DESIGN_GATE_PATTERN.test(item.gate_name) || DESIGN_GATE_PATTERN.test(item.status_name ?? "");
}

/**
 * `checked` carries the system self-check result. Disabled rules and skipped
 * CI rules pass as "skip": they need no manual confirmation and do not block
 * approval.
 */
export function gateConditionState(condition: InboxCondition): GateConditionState {
  if (!condition.checked) return "fail";
  return isSkippedGateRule(condition.detail) ? "skip" : "pass";
}

/**
 * Shared disabled-reason source for the sign-off actions, so the button state
 * and the visible explanation next to each button never disagree.
 */
export function signoffActionBlockedReason(
  choice: "approve" | "reject",
  state: { hasActor: boolean; failedCount: number; submitting: boolean },
): string | null {
  if (state.submitting) return CONSOLE_COPY.inboxBlockedSubmitting;
  if (!state.hasActor) return CONSOLE_COPY.inboxHintActor;
  if (choice === "approve" && state.failedCount > 0) {
    return CONSOLE_COPY.inboxHintFailed(state.failedCount);
  }
  return null;
}

export interface InboxChangedFileRef {
  path: string;
  note: string;
}

export interface InboxArtifactRef extends InboxChangedFileRef {
  commit: string | null;
  previewable: boolean;
}

export type InboxItemData = InboxSignoff | InboxEscalation;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
}

function implementationChangedFiles(evidence: EvidenceDetail): string[] {
  if (evidence.type !== "implementation") return [];
  return stringArray(evidence.payload.changed_files).map((file) => file.replace(/\\/g, "/").trim());
}

function implementationEvidence(evidence: readonly EvidenceDetail[]): EvidenceDetail[] {
  return evidence
    .filter((item) => item.type === "implementation")
    .slice()
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.seq - a.seq);
}

/** Changed files declared by the inbox item and its node's implementation evidence. */
export function inboxChangedFiles(
  item: InboxItemData,
  evidence: readonly EvidenceDetail[],
): InboxChangedFileRef[] {
  const result: InboxChangedFileRef[] = [];
  const seen = new Set<string>();
  const add = (filePath: string, note: string) => {
    const normalized = filePath.replace(/\\/g, "/").trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    result.push({ path: normalized, note });
  };
  if ("changed_files" in item) {
    for (const file of item.changed_files) add(file.path, file.note || "变更文件");
  }
  for (const record of implementationEvidence(evidence)) {
    for (const file of implementationChangedFiles(record)) add(file, "变更文件");
  }
  return result;
}

/** Artifact candidates with the commit recorded by the latest implementation evidence. */
export function inboxArtifacts(
  item: InboxItemData,
  evidence: readonly EvidenceDetail[],
): InboxArtifactRef[] {
  const commitByPath = new Map<string, string>();
  for (const record of implementationEvidence(evidence)) {
    const commit = typeof record.payload.commit === "string" ? record.payload.commit.trim() : "";
    if (!commit) continue;
    for (const file of implementationChangedFiles(record)) {
      if (!commitByPath.has(file)) commitByPath.set(file, commit);
    }
  }
  return inboxChangedFiles(item, evidence).map((file) => ({
    ...file,
    commit: commitByPath.get(file.path) ?? null,
    previewable: isPreviewableArtifactPath(file.path),
  }));
}

export interface InboxEvidenceCommand {
  cmd: string;
  exit_code: number;
  stdout_hash: string;
  tail: string;
}

export function evidenceCommands(evidence: EvidenceDetail): InboxEvidenceCommand[] {
  const raw = evidence.payload.commands;
  if (!Array.isArray(raw)) return [];
  const commands: InboxEvidenceCommand[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const cmd = typeof entry.cmd === "string" ? entry.cmd.trim() : "";
    if (!cmd) continue;
    commands.push({
      cmd,
      exit_code: typeof entry.exit_code === "number" && Number.isFinite(entry.exit_code) ? entry.exit_code : 0,
      stdout_hash: typeof entry.stdout_hash === "string" ? entry.stdout_hash : "",
      tail: typeof entry.tail === "string" ? entry.tail : "",
    });
  }
  return commands;
}

export interface InboxEvidenceFinding {
  severity: string;
  message: string;
  file: string | null;
  line: number | null;
}

export function evidenceFindings(evidence: EvidenceDetail): InboxEvidenceFinding[] {
  const raw = evidence.payload.findings;
  if (!Array.isArray(raw)) return [];
  const findings: InboxEvidenceFinding[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const message = typeof entry.message === "string" ? entry.message.trim() : "";
    if (!message) continue;
    findings.push({
      severity: typeof entry.severity === "string" && entry.severity ? entry.severity : "info",
      message,
      file: typeof entry.file === "string" && entry.file ? entry.file : null,
      line: typeof entry.line === "number" && Number.isFinite(entry.line) ? entry.line : null,
    });
  }
  return findings;
}

export function evidenceFiles(evidence: EvidenceDetail): string[] {
  return implementationChangedFiles(evidence);
}

/** Latest implementation evidence for a node's proof, newest first. */
export function latestImplementationEvidence(evidence: readonly EvidenceDetail[]): EvidenceDetail | null {
  return implementationEvidence(evidence)[0] ?? null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AssigneeLabel {
  label: string;
  full: string;
  isId: boolean;
}

/** Raw UUID assignees read as noise on screen; shorten them and keep the full id for hover. */
export function formatAssignee(value: string | null | undefined): AssigneeLabel {
  const full = (value ?? "").trim();
  if (!full) return { label: "", full: "", isId: false };
  if (UUID_PATTERN.test(full)) {
    return { label: `${full.slice(0, 8)}…`, full, isId: true };
  }
  return { label: full, full, isId: false };
}

export function evidenceReproCommand(commands: readonly InboxEvidenceCommand[]): string {
  return commands.map((command) => command.cmd).join("\n");
}

export type EvidenceCommandKind = "test" | "typecheck" | "lint" | "build" | "check" | "git" | "other";

const GIT_COMMAND_PATTERN = /^\s*git\s+/i;
const AUTOMATED_COMMAND_PATTERNS: ReadonlyArray<{ kind: EvidenceCommandKind; pattern: RegExp }> = [
  { kind: "test", pattern: /\b(vitest|jest|pytest|playwright|test|tests|spec)\b/i },
  { kind: "typecheck", pattern: /\b(typecheck|tsc)\b/i },
  { kind: "lint", pattern: /\b(lint|eslint)\b/i },
  { kind: "build", pattern: /\b(build|compile)\b/i },
  { kind: "check", pattern: /\bcheck\b/i },
];

/** Git output commands are audit/reproduction steps, not automated verification. */
export function evidenceCommandKind(cmd: string): EvidenceCommandKind {
  if (GIT_COMMAND_PATTERN.test(cmd)) return "git";
  for (const rule of AUTOMATED_COMMAND_PATTERNS) {
    if (rule.pattern.test(cmd)) return rule.kind;
  }
  return "other";
}

export function isAutomatedEvidenceCommand(cmd: string): boolean {
  const kind = evidenceCommandKind(cmd);
  return kind !== "git" && kind !== "other";
}

/** Plain-language label shown next to each command so signers know what it checked. */
export function evidenceCommandKindLabel(cmd: string): string {
  const trimmed = cmd.trim();
  const kind = evidenceCommandKind(trimmed);
  if (kind === "git") {
    if (/\bdiff\b/.test(trimmed) && /--check\b/.test(trimmed)) return "检查格式";
    if (/\bshow\b/.test(trimmed)) return "确认文件已提交";
    return "查看提交记录";
  }
  switch (kind) {
    case "test":
      return "自动化测试";
    case "typecheck":
      return "类型检查";
    case "lint":
      return "代码检查";
    case "build":
      return "构建检查";
    case "check":
      return "检查脚本";
    default:
      return "其他命令";
  }
}

export interface EvidenceVerificationSummary {
  total: number;
  failed: number;
  automated: number;
  automatedPassed: number;
  /** Commands exist but none of them run tests, type checks, lint or build checks. */
  docOnly: boolean;
}

export function evidenceVerificationSummary(
  commands: readonly InboxEvidenceCommand[],
): EvidenceVerificationSummary {
  const automated = commands.filter((command) => isAutomatedEvidenceCommand(command.cmd));
  const failed = commands.filter((command) => command.exit_code !== 0).length;
  return {
    total: commands.length,
    failed,
    automated: automated.length,
    automatedPassed: automated.filter((command) => command.exit_code === 0).length,
    docOnly: commands.length > 0 && automated.length === 0,
  };
}

function looksLikeFileRef(ref: string): boolean {
  return ref.includes("/") || /\.[a-z0-9]+$/i.test(ref);
}

export interface EvidenceContractRefs {
  /** Acceptance criteria / issue anchors the delivery declares it answers to. */
  acceptance: string[];
  /** Related repo documents declared alongside the entry. */
  files: string[];
}

export function evidenceContractRefs(evidence: EvidenceDetail): EvidenceContractRefs {
  const acceptance: string[] = [];
  const files: string[] = [];
  for (const ref of stringArray(evidence.payload.contract_refs)) {
    const trimmed = ref.trim();
    if (!trimmed) continue;
    if (looksLikeFileRef(trimmed)) files.push(trimmed);
    else acceptance.push(trimmed);
  }
  return { acceptance, files };
}

/** Acceptance anchors declared by the node's implementation evidence, used as the sign-off yardstick. */
export function nodeAcceptanceRefs(evidence: readonly EvidenceDetail[]): string[] {
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const item of evidence) {
    if (item.type !== "implementation") continue;
    for (const ref of evidenceContractRefs(item).acceptance) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      refs.push(ref);
    }
  }
  return refs;
}

function normalizeFilePath(value: string): string {
  return value.replace(/\\/g, "/").trim();
}

export interface EvidenceRelatedFiles {
  /** Files actually changed by this delivery. */
  changed: string[];
  /** Files cited by the evidence contract that are not part of the change set. */
  reference: string[];
}

export function evidenceRelatedFiles(
  evidence: EvidenceDetail,
  changedFiles: readonly string[] = [],
): EvidenceRelatedFiles {
  const changed: string[] = [];
  const seenChanged = new Set<string>();
  const addChanged = (file: string) => {
    const normalized = normalizeFilePath(file);
    if (!normalized || seenChanged.has(normalized)) return;
    seenChanged.add(normalized);
    changed.push(normalized);
  };
  for (const file of changedFiles) addChanged(file);
  for (const file of evidenceFiles(evidence)) addChanged(file);

  const reference: string[] = [];
  const seenReference = new Set<string>();
  for (const file of evidenceContractRefs(evidence).files) {
    const normalized = normalizeFilePath(file);
    if (!normalized || seenChanged.has(normalized) || seenReference.has(normalized)) continue;
    seenReference.add(normalized);
    reference.push(normalized);
  }
  return { changed, reference };
}

export type StuckActionChoice = "redispatch" | "manual_takeover" | "terminate";

export type StuckRecommendationCode =
  | "evidence_chain_invalid"
  | "run_cancelled"
  | "run_delivered"
  | "agent_running"
  | "agent_failed_exhausted"
  | "agent_failed_retry"
  | "agent_completed_no_evidence"
  | "evidence_pending"
  | "dispatch_no_evidence"
  | "only_option"
  | "fallback";

export interface StuckRecommendation {
  choice: StuckActionChoice;
  code: StuckRecommendationCode;
}

const STUCK_ACTION_ORDER: readonly StuckActionChoice[] = ["redispatch", "manual_takeover", "terminate"];

function stuckActionEnabled(item: InboxStuck, choice: StuckActionChoice): boolean {
  if (choice === "redispatch") return item.can_redispatch;
  if (choice === "manual_takeover") return item.can_takeover;
  return item.can_terminate;
}

function preferredStuckRecommendation(item: InboxStuck): StuckRecommendation {
  const task = item.latest_task_run ?? null;
  const taskStatus = (task?.status ?? "").toLowerCase();
  if (item.kind === "evidence_chain_invalid") {
    return { choice: "manual_takeover", code: "evidence_chain_invalid" };
  }
  if (item.run_status === "cancelled") return { choice: "terminate", code: "run_cancelled" };
  if (item.run_status === "delivered") return { choice: "manual_takeover", code: "run_delivered" };
  if (["running", "in_progress", "queued", "pending"].includes(taskStatus)) {
    return { choice: "manual_takeover", code: "agent_running" };
  }
  if (item.kind === "evidence_pending") return { choice: "redispatch", code: "evidence_pending" };
  const taskFailed = [
    "failed",
    "error",
    "errored",
    "timeout",
    "timed_out",
    "cancelled",
    "canceled",
  ].includes(taskStatus);
  if (taskFailed) {
    const exhausted =
      task?.attempt !== null &&
      task?.attempt !== undefined &&
      task?.max_attempts !== null &&
      task?.max_attempts !== undefined &&
      task.max_attempts > 0 &&
      task.attempt >= task.max_attempts;
    return exhausted
      ? { choice: "manual_takeover", code: "agent_failed_exhausted" }
      : { choice: "redispatch", code: "agent_failed_retry" };
  }
  if (["completed", "succeeded", "done"].includes(taskStatus)) {
    return { choice: "redispatch", code: "agent_completed_no_evidence" };
  }
  return { choice: "redispatch", code: "dispatch_no_evidence" };
}

/**
 * Suggests the least risky handling plan for a stuck node from the facts
 * already attached to the inbox item. The human still confirms the decision;
 * this only marks and explains a default choice.
 */
export function recommendStuckAction(item: InboxStuck): StuckRecommendation | null {
  const enabled = STUCK_ACTION_ORDER.filter((choice) => stuckActionEnabled(item, choice));
  if (enabled.length === 0) return null;
  const preferred = preferredStuckRecommendation(item);
  if (stuckActionEnabled(item, preferred.choice)) return preferred;
  if (enabled.length === 1) return { choice: enabled[0]!, code: "only_option" };
  const fallback = enabled.includes("manual_takeover") ? "manual_takeover" : enabled[0]!;
  return { choice: fallback, code: "fallback" };
}

export interface EvidenceReviewInfo {
  reviewer: string;
  author: string;
  approve: boolean;
  independent: boolean;
}

export function evidenceReviewInfo(evidence: EvidenceDetail): EvidenceReviewInfo {
  if (evidence.type !== "review") {
    return { reviewer: "", author: "", approve: false, independent: false };
  }
  const reviewer = typeof evidence.payload.reviewer === "string" ? evidence.payload.reviewer.trim() : "";
  const author = typeof evidence.payload.author === "string" ? evidence.payload.author.trim() : "";
  return {
    reviewer,
    author,
    approve: evidence.payload.verdict === "approve",
    independent: Boolean(reviewer) && Boolean(author) && reviewer !== author,
  };
}

export interface EvidenceGateCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
  skipped: boolean;
}

export function evidenceGateChecks(evidence: EvidenceDetail): EvidenceGateCheck[] {
  const raw = evidence.payload.checks;
  if (!Array.isArray(raw)) return [];
  const checks: EvidenceGateCheck[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id : "check";
    const passed = entry.passed === true;
    const detail = typeof entry.detail === "string" ? entry.detail : "";
    checks.push({
      id,
      label: gateCheckLabel(id),
      passed,
      detail: gateCheckDetailText(id, passed, detail),
      skipped: isSkippedGateRule(detail),
    });
  }
  return checks;
}

export type SignoffReviewState = "approved" | "rejected" | "pending" | "failed" | "not_required" | "unspecified";

export interface SignoffReviewSummary {
  state: SignoffReviewState;
  /** Plain-language conclusion for the sign-off summary strip. */
  label: string;
}

/**
 * Summarizes whether independent review is satisfied for this sign-off:
 * review evidence wins, then gate conditions, then gate evidence checks.
 */
export function signoffReviewState(
  item: InboxSignoff,
  evidence: readonly EvidenceDetail[],
): SignoffReviewSummary {
  const reviews = evidence
    .filter((candidate) => candidate.type === "review")
    .slice()
    .sort((a, b) => a.seq - b.seq || a.created_at.localeCompare(b.created_at));
  const latest = reviews[reviews.length - 1];
  if (latest) {
    if (!latest.chain_ok) return { state: "failed", label: "评审记录异常" };
    const verdict = latest.payload.verdict;
    if (verdict === "approve") return { state: "approved", label: "已通过" };
    if (verdict === "reject") return { state: "rejected", label: "要求修改" };
    return { state: "pending", label: "待确认" };
  }

  const condition = item.conditions.find(
    (candidate) => candidate.id === "independent_review" || /独立评审/.test(candidate.label),
  );
  if (condition) {
    const state = gateConditionState(condition);
    if (state === "skip") return { state: "not_required", label: "本环节不需要" };
    if (state === "fail") return { state: "failed", label: "未通过" };
    return { state: "approved", label: "已通过" };
  }

  for (const gate of evidence) {
    if (gate.type !== "gate") continue;
    const check = evidenceGateChecks(gate).find((candidate) => candidate.id === "independent_review");
    if (!check) continue;
    if (check.skipped) return { state: "not_required", label: "本环节不需要" };
    if (check.passed) return { state: "approved", label: "已通过" };
    return { state: "failed", label: "未通过" };
  }

  return { state: "unspecified", label: "未要求" };
}
