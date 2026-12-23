/**
 * Pure helpers for the inbox master-detail view: system gate-check states,
 * artifact references and evidence payload extracts. Kept free of React so
 * parsing matrices stay unit-testable.
 */
import { isPreviewableArtifactPath } from "./artifact-model";
import {
  EVIDENCE_TYPE_LABEL,
  gateCheckDetailText,
  gateCheckLabel,
  isSkippedGateRule,
  type EvidenceDetail,
  type GateReport,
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

function newestEvidenceFirst(evidence: readonly EvidenceDetail[]): EvidenceDetail[] {
  return evidence
    .slice()
    .sort(
      (a, b) =>
        b.seq - a.seq ||
        b.created_at.localeCompare(a.created_at) ||
        b.id.localeCompare(a.id),
    );
}

function implementationSignature(evidence: EvidenceDetail): string | null {
  if (evidence.type !== "implementation") return null;
  const commit = typeof evidence.payload.commit === "string" ? evidence.payload.commit.trim().toLowerCase() : "";
  if (!commit) return null;
  const author = typeof evidence.payload.author === "string" ? evidence.payload.author.trim() : "";
  const files = evidenceFiles(evidence).slice().sort().join(",");
  const commands = evidenceCommands(evidence)
    .map((command) => `${command.cmd}|${command.exit_code}|${command.stdout_hash}`)
    .join(";");
  return `${author}|${commit}|${files}|${commands}`;
}

export interface InboxEvidenceEntry {
  /** Representative record of a submission; the newest one when duplicates exist. */
  evidence: EvidenceDetail;
  /** Identical submissions re-reported for the same node (same commit, files and commands). */
  duplicates: EvidenceDetail[];
  /** Newest distinct record for its evidence type on this node. */
  current: boolean;
}

export interface InboxEvidenceTypeCount {
  type: EvidenceDetail["type"];
  label: string;
  count: number;
}

export interface InboxEvidenceOverview {
  /** Raw evidence records received for the node, including duplicates. */
  total: number;
  /** Display entries newest first; identical submissions are merged into one entry. */
  entries: InboxEvidenceEntry[];
  /** Number of raw records folded into another entry as a duplicate. */
  duplicates: number;
  typeCounts: InboxEvidenceTypeCount[];
}

const EVIDENCE_TYPE_ORDER: Record<EvidenceDetail["type"], number> = {
  implementation: 0,
  review: 1,
  gate: 2,
  merge: 3,
};

/**
 * Collapses identical implementation re-submissions into one display entry and
 * keeps only the newest distinct record of each type as current, so the
 * sign-off view shows one card per submission instead of echoing repeats.
 */
export function inboxEvidenceOverview(evidence: readonly EvidenceDetail[]): InboxEvidenceOverview {
  const ordered = newestEvidenceFirst(evidence);
  const entries: InboxEvidenceEntry[] = [];
  const bySignature = new Map<string, InboxEvidenceEntry>();
  const seenTypes = new Set<EvidenceDetail["type"]>();
  let duplicates = 0;

  for (const record of ordered) {
    const signature = implementationSignature(record);
    if (signature) {
      const existing = bySignature.get(signature);
      if (existing) {
        existing.duplicates.push(record);
        duplicates += 1;
        continue;
      }
    }
    const entry: InboxEvidenceEntry = {
      evidence: record,
      duplicates: [],
      current: !seenTypes.has(record.type),
    };
    seenTypes.add(record.type);
    entries.push(entry);
    if (signature) bySignature.set(signature, entry);
  }

  const typeCounts: InboxEvidenceTypeCount[] = [];
  for (const record of ordered) {
    const existing = typeCounts.find((item) => item.type === record.type);
    if (existing) {
      existing.count += 1;
      continue;
    }
    typeCounts.push({
      type: record.type,
      label: record.type_label || record.type,
      count: 1,
    });
  }
  typeCounts.sort((a, b) => EVIDENCE_TYPE_ORDER[a.type] - EVIDENCE_TYPE_ORDER[b.type]);

  return { total: evidence.length, entries, duplicates, typeCounts };
}

/** Files involved across the node's submissions: changed files plus cited references. */
export function nodeEvidenceFiles(
  item: InboxItemData,
  evidence: readonly EvidenceDetail[],
): EvidenceRelatedFiles {
  const changed: string[] = [];
  const seenChanged = new Set<string>();
  const addChanged = (file: string) => {
    const normalized = normalizeFilePath(file);
    if (!normalized || seenChanged.has(normalized)) return;
    seenChanged.add(normalized);
    changed.push(normalized);
  };
  for (const file of inboxChangedFiles(item, evidence)) addChanged(file.path);

  const reference: string[] = [];
  const seenReference = new Set<string>();
  for (const record of implementationEvidence(evidence)) {
    for (const file of evidenceContractRefs(record).files) {
      const normalized = normalizeFilePath(file);
      if (!normalized || seenChanged.has(normalized) || seenReference.has(normalized)) continue;
      seenReference.add(normalized);
      reference.push(normalized);
    }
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

export interface StuckEvidenceImplementationSummary {
  files: number;
  commands: number;
  failedCommands: number;
  automatedCommands: number;
  docOnly: boolean;
}

export interface StuckEvidenceReviewSummary {
  verdict: string;
  approve: boolean;
  independent: boolean;
}

export interface StuckEvidenceRow {
  type: string;
  label: string;
  present: boolean;
  count: number;
  at: string | null;
  summary: string;
  implementation: StuckEvidenceImplementationSummary | null;
  review: StuckEvidenceReviewSummary | null;
}

export interface StuckEvidenceReadiness {
  rows: StuckEvidenceRow[];
  /** Non-gate evidence records received for the node. */
  received: number;
  requiredCount: number;
  presentCount: number;
  complete: boolean;
  /** Latest review on the node asks for changes; a gate run would fail on it. */
  reviewRejected: boolean;
  gate: { verdict: "pass" | "fail"; reason: string } | null;
}

function evidenceTypeLabel(type: string): string {
  return EVIDENCE_TYPE_LABEL[type as keyof typeof EVIDENCE_TYPE_LABEL] ?? type;
}

function gateOutcome(gate: GateReport): { verdict: "pass" | "fail"; reason: string } {
  const failedDetail = gate.checks
    .filter((check) => !check.passed)
    .map((check) => check.detail.trim())
    .find(Boolean);
  return {
    verdict: gate.verdict,
    reason: (gate.reason || failedDetail || "").trim(),
  };
}

/**
 * Compares a stuck node's required evidence with what actually arrived, so the
 * handling card can tell whether the work is done and whether re-processing
 * goes straight to the gate instead of re-running the agent.
 */
export function stuckEvidenceReadiness(input: {
  required: readonly { type: string; label: string }[];
  evidence: readonly EvidenceDetail[];
  gate: GateReport | null;
}): StuckEvidenceReadiness {
  const records = input.evidence
    .filter((item) => item.type !== "gate")
    .slice()
    .sort(
      (left, right) =>
        right.seq - left.seq ||
        right.created_at.localeCompare(left.created_at) ||
        right.id.localeCompare(left.id),
    );
  const required =
    input.required.length > 0
      ? input.required
      : [...new Set(records.map((record) => record.type))].map((type) => ({
          type,
          label: evidenceTypeLabel(type),
        }));

  const rows: StuckEvidenceRow[] = required.map((requirement) => {
    const matching = records.filter((record) => record.type === requirement.type);
    const latest = matching[0] ?? null;
    let implementation: StuckEvidenceImplementationSummary | null = null;
    let review: StuckEvidenceReviewSummary | null = null;
    if (latest?.type === "implementation") {
      const verification = evidenceVerificationSummary(evidenceCommands(latest));
      implementation = {
        files: evidenceFiles(latest).length,
        commands: verification.total,
        failedCommands: verification.failed,
        automatedCommands: verification.automated,
        docOnly: verification.docOnly,
      };
    } else if (latest?.type === "review") {
      const info = evidenceReviewInfo(latest);
      review = {
        verdict: typeof latest.payload.verdict === "string" ? latest.payload.verdict : "",
        approve: info.approve,
        independent: info.independent,
      };
    }
    return {
      type: requirement.type,
      label: requirement.label || evidenceTypeLabel(requirement.type),
      present: Boolean(latest),
      count: matching.length,
      at: latest?.created_at ?? null,
      summary: latest?.summary ?? "",
      implementation,
      review,
    };
  });

  const latestReview = records.find((record) => record.type === "review") ?? null;
  const presentCount = rows.filter((row) => row.present).length;
  return {
    rows,
    received: records.length,
    requiredCount: rows.length,
    presentCount,
    complete: rows.length > 0 ? presentCount === rows.length : records.length > 0,
    reviewRejected: latestReview ? latestReview.payload.verdict === "reject" : false,
    gate: input.gate ? gateOutcome(input.gate) : null,
  };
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

export type FollowupActionKind =
  | "cancel_task"
  | "resume"
  | "redispatch"
  | "terminate"
  | "trigger_loop";

/** A queued task older than this is likely stuck behind an offline runtime. */
export const QUEUED_DIAGNOSTIC_SECONDS = 600;

export function isFollowupTakeover(item: InboxStuck): boolean {
  return item.followup?.active === true;
}

/** Availability matrix shared by the follow-up panel and its unit tests. */
export function followupActionAvailable(
  item: InboxStuck,
  action: FollowupActionKind,
  options: { demo?: boolean } = {},
): boolean {
  if (options.demo) return false;
  const followup = item.followup;
  if (!followup?.active) return false;
  if (action === "cancel_task") {
    return followup.actions.cancel_task && followup.active_task !== null;
  }
  if (action === "trigger_loop") return followup.actions.trigger_loop;
  return followup.actions[action];
}

/** Least risky next step for a takeover item: cancel an active task before unblocking. */
export function recommendFollowupAction(item: InboxStuck): FollowupActionKind | null {
  const followup = item.followup;
  if (!followup?.active) return null;
  if (followup.actions.cancel_task && followup.active_task) return "cancel_task";
  if (followup.actions.resume) return "resume";
  if (followup.actions.redispatch) return "redispatch";
  if (followup.actions.terminate) return "terminate";
  return null;
}

export function isQueuedTaskStatus(status: string | null | undefined): boolean {
  const normalized = (status ?? "").trim().toLowerCase();
  return normalized === "queued" || normalized === "pending";
}

export function queuedTooLong(waitedSeconds: number | null | undefined): boolean {
  return typeof waitedSeconds === "number" && waitedSeconds > QUEUED_DIAGNOSTIC_SECONDS;
}

/** Snapshot fingerprint used to stop polling once the stuck item changes. */
export function stuckStateSignature(item: InboxStuck): string {
  const followup = item.followup;
  return [
    item.node_id,
    item.status_key,
    item.issue_status,
    item.run_status ?? "",
    followup?.active ? "1" : "0",
    followup?.active_task?.task_id ?? "",
    followup?.active_task?.status ?? "",
    followup?.actions.cancel_task ? "1" : "0",
    followup?.actions.resume ? "1" : "0",
    item.latest_task_run?.task_id ?? "",
    item.latest_task_run?.status ?? "",
  ].join("|");
}
