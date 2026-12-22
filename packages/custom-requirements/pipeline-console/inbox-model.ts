/**
 * Pure helpers for the inbox master-detail view: system gate-check states,
 * artifact references and evidence payload extracts. Kept free of React so
 * parsing matrices stay unit-testable.
 */
import { isPreviewableArtifactPath } from "./artifact-model";
import {
  gateCheckDetailText,
  gateCheckLabel,
  isSkippedGateRule,
  type EvidenceDetail,
  type InboxCondition,
  type InboxEscalation,
  type InboxSignoff,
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
