/**
 * Pure helpers for the inbox master-detail view: system gate-check states,
 * artifact references and evidence payload extracts. Kept free of React so
 * parsing matrices stay unit-testable.
 */
import { isPreviewableArtifactPath } from "./artifact-model";
import type { EvidenceDetail, InboxCondition, InboxEscalation, InboxSignoff } from "./model";

export type GateConditionState = "pass" | "skip" | "fail";

const SKIPPED_RULE_PATTERN = /rule (?:disabled|skipped)/i;

/**
 * `checked` carries the system self-check result. Disabled rules and skipped
 * CI rules pass as "skip": they need no manual confirmation and do not block
 * approval.
 */
export function gateConditionState(condition: InboxCondition): GateConditionState {
  if (!condition.checked) return "fail";
  return SKIPPED_RULE_PATTERN.test(condition.detail) ? "skip" : "pass";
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
