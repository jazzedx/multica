/**
 * The requirement layer's rule layer (VTX-351): state machine, description
 * fixed sections (AS-IS / TO-BE / acceptance / confirmations / change log),
 * board grouping, filtering, evidence references and the knowledge-page
 * back-reference. Pure functions only: no React, no network.
 */
import type { IssueProperty, IssuePropertyValues } from "@multica/core/types";
import {
  CONFIRMER_PROPERTY_NAME,
  CONFIRMER_ROLES,
  REQUIREMENT_STATE_PROPERTY_NAME,
  REQUIREMENT_STATES,
  parseSourceTrace,
  type ConfirmerRole,
  type RequirementState,
} from "../../model";
import type { RequirementPriority } from "../../delivery-control/model";
import type { RequirementSourceTrace } from "../../model";
import { materialDisplayName, type ProjectKnowledgeBase } from "./model";
import { parseEvidenceRef, resolveEvidenceRef, type EvidenceRef } from "./evidence-references";

export {
  CONFIRMER_PROPERTY_NAME,
  CONFIRMER_ROLES,
  REQUIREMENT_STATE_PROPERTY_NAME,
  REQUIREMENT_STATES,
};
export type { ConfirmerRole, RequirementState };

/** Fixed option ids shared with the server seed (`requirementmgmt/seed.go`). */
export const REQUIREMENT_STATE_OPTION_IDS: Readonly<Record<RequirementState, string>> = {
  候选: "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0d",
  待确认: "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0e",
  已确认: "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e0f",
  已排期: "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e10",
  已实现: "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e11",
  已拒绝: "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e12",
};

export const CONFIRMER_OPTION_IDS: Readonly<Record<ConfirmerRole, string>> = {
  客户: "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e13",
  内部: "9c1d2f3a-4b5c-4d6e-8f70-1a2b3c4d5e14",
};

export const REQUIREMENT_STATE_OPTIONS: Readonly<Record<RequirementState, { id: string; name: string }>> =
  {
    候选: { id: REQUIREMENT_STATE_OPTION_IDS.候选, name: "候选" },
    待确认: { id: REQUIREMENT_STATE_OPTION_IDS.待确认, name: "待确认" },
    已确认: { id: REQUIREMENT_STATE_OPTION_IDS.已确认, name: "已确认" },
    已排期: { id: REQUIREMENT_STATE_OPTION_IDS.已排期, name: "已排期" },
    已实现: { id: REQUIREMENT_STATE_OPTION_IDS.已实现, name: "已实现" },
    已拒绝: { id: REQUIREMENT_STATE_OPTION_IDS.已拒绝, name: "已拒绝" },
  };

export const CONFIRMER_OPTIONS: Readonly<Record<ConfirmerRole, { id: string; name: string }>> = {
  客户: { id: CONFIRMER_OPTION_IDS.客户, name: "客户" },
  内部: { id: CONFIRMER_OPTION_IDS.内部, name: "内部" },
};

/** Allowed state transitions; every other pair is rejected. */
export const REQUIREMENT_TRANSITIONS: Readonly<Record<RequirementState, readonly RequirementState[]>> = {
  候选: ["待确认", "已拒绝"],
  待确认: ["已确认", "已拒绝", "候选"],
  已确认: ["已排期", "已拒绝", "待确认"],
  已排期: ["已实现", "已确认"],
  已实现: [],
  已拒绝: ["候选"],
};

export function canTransition(from: RequirementState, to: RequirementState): boolean {
  return REQUIREMENT_TRANSITIONS[from].includes(to);
}

export function allowedTransitions(from: RequirementState): readonly RequirementState[] {
  return REQUIREMENT_TRANSITIONS[from];
}

export const REQUIREMENT_SECTION_HEADINGS = {
  asIs: "## 现状（AS-IS）",
  toBe: "## 目标（TO-BE）",
  acceptance: "## 验收标准",
  confirmations: "## 确认记录",
  changes: "## 需求变更记录",
} as const;

export const REQUIREMENT_SECTION_FIELD_LABELS = {
  summary: "描述",
  asIs: "现状（AS-IS）",
  toBe: "目标（TO-BE）",
  acceptance: "验收标准",
} as const;

export type RequirementSectionField = keyof typeof REQUIREMENT_SECTION_FIELD_LABELS;

const SOURCE_TRACE_HEADING = "## 来源追溯";
const FIXED_HEADINGS: readonly string[] = [
  ...Object.values(REQUIREMENT_SECTION_HEADINGS),
  SOURCE_TRACE_HEADING,
];
const MAX_RECORD_LINES = 50;
const MAX_NOTE_LENGTH = 200;
const RECORD_TIME_RE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2})$/;

export interface RequirementConfirmation {
  at: string;
  role: ConfirmerRole;
  name: string;
  note: string;
}

export interface RequirementChange {
  at: string;
  actor: string;
  kind: "state" | "field";
  from?: string;
  to?: string;
  note?: string;
}

export interface RequirementSections {
  summary: string;
  asIs: string;
  toBe: string;
  acceptance: string[];
  confirmations: RequirementConfirmation[];
  changes: RequirementChange[];
}

function normalizeText(description: string | null | undefined): string {
  return (description ?? "").replace(/\r\n?/g, "\n");
}

function clampNote(value: string | null | undefined): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= MAX_NOTE_LENGTH) return text;
  return text.slice(0, MAX_NOTE_LENGTH);
}

/** Local-time `YYYY-MM-DD HH:mm`, the timestamp format every record line uses. */
export function formatRecordTime(at: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function parseConfirmationLine(line: string): RequirementConfirmation | null {
  const match = /^[-*]\s+(\S+ \S+)\s+·\s+(客户|内部)\s+·\s+(.+?)(?:\s+·\s*(.*))?$/.exec(line.trim());
  if (!match) return null;
  return {
    at: match[1]!,
    role: match[2] as ConfirmerRole,
    name: match[3]!.trim(),
    note: (match[4] ?? "").trim(),
  };
}

function parseChangeLine(line: string): RequirementChange | null {
  const match = /^[-*]\s+(\S+ \S+)\s+·\s+(.+?)\s+·\s+(.*)$/.exec(line.trim());
  if (!match) return null;
  const at = match[1]!;
  const actor = match[2]!.trim();
  const rest = match[3]!.trim();
  const stateMatch = /^状态[：:]\s*(.+?)\s*→\s*(.+?)(?:\s+·\s+(.*))?$/.exec(rest);
  if (stateMatch) {
    const note = (stateMatch[3] ?? "").trim();
    return {
      at,
      actor,
      kind: "state",
      from: stateMatch[1]!.trim(),
      to: stateMatch[2]!.trim(),
      ...(note ? { note } : {}),
    };
  }
  return { at, actor, kind: "field", to: rest.replace(/^修改了\s*/, "").trim() };
}

/** Splits a requirement description into its free summary and fixed sections. */
export function parseRequirementSections(description: string | null | undefined): RequirementSections {
  const text = normalizeText(description);
  const summaryLines: string[] = [];
  const buckets: Record<string, string[]> = {};
  let current: string | null = null;
  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (/^##\s/.test(trimmed)) {
      if (FIXED_HEADINGS.includes(trimmed)) {
        current = trimmed;
        buckets[current] = buckets[current] ?? [];
        continue;
      }
      // Any other `## ` heading stays part of the summary text.
      current = null;
      summaryLines.push(rawLine);
      continue;
    }
    if (current) buckets[current]!.push(rawLine);
    else summaryLines.push(rawLine);
  }
  const bodyOf = (heading: string) => (buckets[heading] ?? []).join("\n").trim();
  const acceptance = (buckets[REQUIREMENT_SECTION_HEADINGS.acceptance] ?? [])
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^[-*]\s+/, "").trim())
    .filter(Boolean);
  const confirmations = (buckets[REQUIREMENT_SECTION_HEADINGS.confirmations] ?? [])
    .map(parseConfirmationLine)
    .filter((row): row is RequirementConfirmation => row !== null);
  const changes = (buckets[REQUIREMENT_SECTION_HEADINGS.changes] ?? [])
    .map(parseChangeLine)
    .filter((row): row is RequirementChange => row !== null);
  return {
    summary: summaryLines.join("\n").trim(),
    asIs: bodyOf(REQUIREMENT_SECTION_HEADINGS.asIs),
    toBe: bodyOf(REQUIREMENT_SECTION_HEADINGS.toBe),
    acceptance,
    confirmations,
    changes,
  };
}

/** Replaces one fixed section in place, keeping every other byte of the body. */
export function withRequirementSection(
  description: string | null | undefined,
  heading: string,
  body: string,
): string {
  const text = normalizeText(description);
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === heading);
  const sectionLines = body.length > 0 ? body.split("\n") : [];
  if (start < 0) {
    const base = text.trim();
    const section = sectionLines.length > 0 ? `${heading}\n\n${body}` : heading;
    return base ? `${base}\n\n${section}` : section;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s/.test(lines[index]!.trim())) {
      end = index;
      break;
    }
  }
  const before = lines.slice(0, start);
  const after = lines.slice(end);
  const replacement = sectionLines.length > 0 ? [heading, "", ...sectionLines] : [heading];
  // Keep exactly one blank line between the replaced section and the next one.
  if (after.length > 0) replacement.push("");
  const merged = [...before, ...replacement, ...after].join("\n");
  // Only trim the ends: blank-line runs inside untouched sections stay verbatim.
  return merged.trim();
}

/**
 * Replaces the free-text summary (everything outside the fixed sections)
 * while keeping every fixed section verbatim.
 */
export function withRequirementSummary(
  description: string | null | undefined,
  summary: string,
): string {
  const text = normalizeText(description);
  const lines = text.split("\n");
  const fixedBlocks: string[] = [];
  let current: string[] | null = null;
  const flush = () => {
    if (!current) return;
    const block = current.join("\n").trimEnd();
    if (block.trim()) fixedBlocks.push(block);
    current = null;
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\s/.test(trimmed)) {
      flush();
      if (FIXED_HEADINGS.includes(trimmed)) current = [trimmed];
      continue;
    }
    if (current) current.push(line);
  }
  flush();
  const summaryText = summary.replace(/\r\n?/g, "\n").trim();
  return [summaryText, ...fixedBlocks].filter(Boolean).join("\n\n");
}

/** Appends one record line to a fixed section, keeping the latest 50 lines. */
export function appendRecord(
  description: string | null | undefined,
  heading: string,
  line: string,
): string {
  const text = normalizeText(description);
  const lines = text.split("\n");
  const start = lines.findIndex((row) => row.trim() === heading);
  const existing: string[] = [];
  if (start >= 0) {
    for (let index = start + 1; index < lines.length; index += 1) {
      const trimmed = lines[index]!.trim();
      if (/^##\s/.test(trimmed)) break;
      if (trimmed) existing.push(trimmed);
    }
  }
  const merged = [...existing, line.trim()].slice(-MAX_RECORD_LINES);
  return withRequirementSection(text, heading, merged.join("\n"));
}

/** Minimal requirement shape the rule layer reads. */
export interface RequirementLike {
  id: string;
  issueId?: string;
  title: string;
  description?: string | null;
  priority: RequirementPriority;
  properties?: IssuePropertyValues;
  updatedAt?: string;
  sourceTrace?: RequirementSourceTrace;
}

function propertyDefinition(definitions: readonly IssueProperty[], name: string): IssueProperty | undefined {
  return definitions.find((definition) => definition.name.trim() === name);
}

function selectOptionName(
  definition: IssueProperty | undefined,
  value: unknown,
): string | null {
  if (!definition) return null;
  if (typeof value !== "string" || !value.trim()) return null;
  const option = definition.config?.options?.find(
    (candidate) => candidate.id === value || candidate.name === value,
  );
  return option?.name ?? null;
}

/** Reads the requirement-layer state off an issue; unset/unrecognised reads 候选. */
export function requirementStateOf(
  issue: { properties?: IssuePropertyValues | null },
  definitions: readonly IssueProperty[],
): RequirementState {
  const definition = propertyDefinition(definitions, REQUIREMENT_STATE_PROPERTY_NAME);
  if (!definition) return "候选";
  const name = selectOptionName(definition, issue.properties?.[definition.id]);
  return name && (REQUIREMENT_STATES as readonly string[]).includes(name)
    ? (name as RequirementState)
    : "候选";
}

/** Reads the confirmer role off an issue; unset reads null. */
export function confirmerOf(
  issue: { properties?: IssuePropertyValues | null },
  definitions: readonly IssueProperty[],
): ConfirmerRole | null {
  const definition = propertyDefinition(definitions, CONFIRMER_PROPERTY_NAME);
  if (!definition) return null;
  const name = selectOptionName(definition, issue.properties?.[definition.id]);
  return name && (CONFIRMER_ROLES as readonly string[]).includes(name)
    ? (name as ConfirmerRole)
    : null;
}

/** Option id to write for a state: the workspace's own option when renamed/rebuilt, else the fixed seed id. */
export function requirementStateOptionId(
  definitions: readonly IssueProperty[],
  state: RequirementState,
): string {
  const definition = propertyDefinition(definitions, REQUIREMENT_STATE_PROPERTY_NAME);
  const option = definition?.config?.options?.find((candidate) => candidate.name === state);
  return option?.id ?? REQUIREMENT_STATE_OPTION_IDS[state];
}

/** Option id to write for a confirmer role, resolved like the state option. */
export function confirmerOptionId(
  definitions: readonly IssueProperty[],
  role: ConfirmerRole,
): string {
  const definition = propertyDefinition(definitions, CONFIRMER_PROPERTY_NAME);
  const option = definition?.config?.options?.find((candidate) => candidate.name === role);
  return option?.id ?? CONFIRMER_OPTION_IDS[role];
}

/** Whether the workspace has both requirement-layer property definitions seeded. */
export function hasRequirementProperties(definitions: readonly IssueProperty[]): boolean {
  return (
    Boolean(propertyDefinition(definitions, REQUIREMENT_STATE_PROPERTY_NAME)) &&
    Boolean(propertyDefinition(definitions, CONFIRMER_PROPERTY_NAME))
  );
}

export interface TransitionInput {
  description: string | null | undefined;
  from: RequirementState;
  to: RequirementState;
  actor: string;
  at: Date;
  note?: string;
  confirmation?: { role: ConfirmerRole; name: string; note?: string };
}

export type TransitionResult =
  | {
      ok: true;
      description: string;
      stateOptionId: string;
      confirmerOptionId?: string;
      change: RequirementChange;
    }
  | { ok: false; reason: string };

function changeLine(at: string, actor: string, from: string, to: string, note: string): string {
  const base = `- ${at} · ${actor} · 状态：${from} → ${to}`;
  return note ? `${base} · ${note}` : base;
}

/**
 * Builds the description + property writes for one human state transition.
 * Invalid transitions and an unconfirmed 待确认 → 已确认 return `ok: false`
 * and produce no write at all.
 */
export function transitionPatch(input: TransitionInput): TransitionResult {
  const { from, to, at } = input;
  if (!canTransition(from, to)) {
    return { ok: false, reason: `不允许从 ${from} 流转到 ${to}` };
  }
  const actor = clampNote(input.actor) || "—";
  if (to === "已确认") {
    const confirmation = input.confirmation;
    if (!confirmation?.role || !confirmation.name?.trim()) {
      return { ok: false, reason: "确认需填写确认人与确认人姓名" };
    }
  }
  const atText = formatRecordTime(at);
  const note = clampNote(
    input.note ?? (to === "待确认" && from === "已确认" ? "撤回确认" : ""),
  );
  let description = appendRecord(
    input.description,
    REQUIREMENT_SECTION_HEADINGS.changes,
    changeLine(atText, actor, from, to, note),
  );
  const change: RequirementChange = {
    at: atText,
    actor,
    kind: "state",
    from,
    to,
    ...(note ? { note } : {}),
  };
  if (to === "已确认" && input.confirmation) {
    const { role } = input.confirmation;
    const name = clampNote(input.confirmation.name);
    const confirmNote = clampNote(input.confirmation.note);
    const line = confirmNote
      ? `- ${atText} · ${role} · ${name} · ${confirmNote}`
      : `- ${atText} · ${role} · ${name}`;
    description = appendRecord(description, REQUIREMENT_SECTION_HEADINGS.confirmations, line);
    return {
      ok: true,
      description,
      stateOptionId: REQUIREMENT_STATE_OPTION_IDS[to],
      confirmerOptionId: CONFIRMER_OPTION_IDS[role],
      change,
    };
  }
  return { ok: true, description, stateOptionId: REQUIREMENT_STATE_OPTION_IDS[to], change };
}

export interface SectionEditInput {
  description: string | null | undefined;
  field: RequirementSectionField;
  value: string | string[];
  actor: string;
  at: Date;
}

/** Writes one editable section (summary / AS-IS / TO-BE / acceptance) plus a change log row. */
export function sectionEditPatch(input: SectionEditInput): {
  description: string;
  change: RequirementChange;
} {
  const { field, at } = input;
  const atText = formatRecordTime(at);
  const actor = clampNote(input.actor) || "—";
  const label = REQUIREMENT_SECTION_FIELD_LABELS[field];
  let description: string;
  if (field === "summary") {
    description = withRequirementSummary(input.description, String(input.value ?? ""));
  } else {
    const heading = REQUIREMENT_SECTION_HEADINGS[field];
    const body =
      field === "acceptance"
        ? (Array.isArray(input.value) ? input.value : [input.value])
            .map((item) => item.trim())
            .filter(Boolean)
            .map((item) => `- ${item}`)
            .join("\n")
        : String(input.value ?? "").trim();
    description = withRequirementSection(input.description, heading, body);
  }
  description = appendRecord(
    description,
    REQUIREMENT_SECTION_HEADINGS.changes,
    `- ${atText} · ${actor} · 修改了 ${label}`,
  );
  return {
    description,
    change: { at: atText, actor, kind: "field", to: label },
  };
}

export interface RequirementFilter {
  state: RequirementState | "all";
  priority: RequirementPriority | "all";
  confirmer: ConfirmerRole | "all";
}

/** Requirement-layer priority options (the requirement pool's own values). */
export const REQUIREMENT_PRIORITIES: readonly RequirementPriority[] = [
  "必达",
  "期望",
  "可选",
  "未设置",
];

const PRIORITY_ORDER: Readonly<Record<RequirementPriority, number>> = {
  必达: 0,
  期望: 1,
  可选: 2,
  未设置: 3,
};

function compareRequirements(a: RequirementLike, b: RequirementLike): number {
  const byPriority = (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9);
  if (byPriority !== 0) return byPriority;
  const aTime = a.updatedAt ?? "";
  const bTime = b.updatedAt ?? "";
  if (aTime === bTime) return a.id.localeCompare(b.id);
  return aTime < bTime ? 1 : -1;
}

/** Filters requirements by state, priority and confirmer; `all` passes everything. */
export function filterRequirements<T extends RequirementLike>(
  rows: readonly T[],
  filter: RequirementFilter,
  definitions: readonly IssueProperty[] = [],
): T[] {
  return rows.filter((row) => {
    if (filter.state !== "all" && requirementStateOf(row, definitions) !== filter.state) {
      return false;
    }
    if (filter.priority !== "all" && row.priority !== filter.priority) return false;
    if (filter.confirmer !== "all" && confirmerOf(row, definitions) !== filter.confirmer) {
      return false;
    }
    return true;
  });
}

/** Buckets requirements into the six board columns (empty columns included). */
export function groupByState<T extends RequirementLike>(
  rows: readonly T[],
  definitions: readonly IssueProperty[] = [],
): Record<RequirementState, T[]> {
  const groups = Object.fromEntries(
    REQUIREMENT_STATES.map((state) => [state, [] as T[]]),
  ) as Record<RequirementState, T[]>;
  for (const row of rows) {
    groups[requirementStateOf(row, definitions)].push(row);
  }
  for (const state of REQUIREMENT_STATES) groups[state].sort(compareRequirements);
  return groups;
}

const MATERIAL_ONLY_RE = /^MAT-\d{3,}$/;

export interface RequirementEvidenceRefs {
  refs: EvidenceRef[];
  invalid: string[];
  materials: string[];
}

/** Parses the `## 来源追溯` material list into paragraph refs and whole materials. */
export function requirementEvidenceRefs(
  description: string | null | undefined,
): RequirementEvidenceRefs {
  const trace = parseSourceTrace(description);
  const refs: EvidenceRef[] = [];
  const invalid: string[] = [];
  const materials: string[] = [];
  const materialRefs =
    trace.materialRefs ?? trace.materials.map((id) => ({ id, label: id, docId: "" }));
  for (const item of materialRefs) {
    const label = item.label || item.id;
    if (label.includes("#")) {
      const ref = parseEvidenceRef(label);
      if (ref) refs.push(ref);
      else invalid.push(label);
      continue;
    }
    const materialId = item.id.trim().toUpperCase();
    if (MATERIAL_ONLY_RE.test(materialId)) materials.push(materialId);
    else invalid.push(label);
  }
  return { refs, invalid, materials };
}

/** Requirements whose `## 来源追溯` lists the given knowledge entry id. */
export function requirementsLinkedToEntry<T extends RequirementLike>(
  rows: readonly T[],
  entryId: string,
): T[] {
  const wanted = entryId.trim();
  if (!wanted) return [];
  return rows.filter((row) => parseSourceTrace(row.description).knowledge.includes(wanted));
}

/** Whether a record timestamp string is in the `YYYY-MM-DD HH:mm` shape. */
export function isRecordTime(value: string): boolean {
  return RECORD_TIME_RE.test(value.trim());
}

export interface RequirementEvidenceSummary {
  kind: "ref" | "material";
  ref?: EvidenceRef;
  materialId: string;
  anchor?: string;
}

/** First evidence listed in `## 来源追溯`: paragraph refs first, then whole materials. */
export function firstRequirementEvidence(
  description: string | null | undefined,
): RequirementEvidenceSummary | null {
  const evidence = requirementEvidenceRefs(description);
  const ref = evidence.refs[0];
  if (ref) return { kind: "ref", ref, materialId: ref.materialId, anchor: ref.anchor };
  const materialId = evidence.materials[0];
  if (materialId) return { kind: "material", materialId };
  return null;
}

export interface RequirementEvidenceDisplay {
  label: string;
  anchor: string;
  evidence: RequirementEvidenceSummary;
}

/** Resolves the first evidence against the project catalog; falls back to stable ids. */
export function requirementEvidenceDisplay(
  catalog: ProjectKnowledgeBase | null,
  evidence: RequirementEvidenceSummary | null,
): RequirementEvidenceDisplay | null {
  if (!evidence) return null;
  const materialOf = (materialId: string) =>
    catalog?.materials.find(
      (item) => item.materialId.trim().toUpperCase() === materialId.trim().toUpperCase(),
    ) ?? null;
  if (evidence.kind === "ref" && evidence.ref) {
    const ref = evidence.ref;
    const resolved = resolveEvidenceRef(catalog, ref);
    if (resolved) {
      return {
        label: `${materialDisplayName(resolved.material)} · ${resolved.position || ref.anchor}`,
        anchor: ref.anchor,
        evidence,
      };
    }
    const material = materialOf(ref.materialId);
    return {
      label: material
        ? `${materialDisplayName(material)} · ${ref.anchor}`
        : `${ref.materialId}#${ref.anchor}`,
      anchor: ref.anchor,
      evidence,
    };
  }
  const material = materialOf(evidence.materialId);
  return {
    label: material ? materialDisplayName(material) : evidence.materialId,
    anchor: evidence.materialId,
    evidence,
  };
}

/** First non-empty free-description line, whitespace-collapsed and length-clipped. */
export function requirementSummaryLine(
  description: string | null | undefined,
  maxLength = 80,
): string {
  const summary = parseRequirementSections(description).summary;
  const first =
    summary
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  const chars = Array.from(first);
  const limit = Math.max(0, maxLength);
  if (chars.length <= limit) return first;
  return `${chars.slice(0, limit).join("")}…`;
}

export interface RequirementConfirmerDisplay {
  role: ConfirmerRole;
  name: string;
  label: string;
}

/** `内部：张敏` for a confirmed requirement; null when no confirmer role is set. */
export function requirementConfirmerDisplay(
  requirement: Pick<RequirementLike, "description" | "properties">,
  definitions: readonly IssueProperty[],
): RequirementConfirmerDisplay | null {
  const role = confirmerOf(requirement, definitions);
  if (!role) return null;
  const confirmations = parseRequirementSections(requirement.description).confirmations;
  const sameRole = [...confirmations].reverse().find((row) => row.role === role);
  const latest = sameRole ?? confirmations.at(-1) ?? null;
  const name = latest?.name?.trim() ?? "";
  return { role, name, label: name ? `${role}：${name}` : role };
}

export const REQUIREMENT_SUMMARY_STATE_ORDER: readonly RequirementState[] = [
  "已确认",
  "待确认",
  "候选",
  "已排期",
  "已实现",
  "已拒绝",
];

export function requirementStateCounts(
  rows: readonly Pick<RequirementLike, "properties">[],
  definitions: readonly IssueProperty[] = [],
): Record<RequirementState, number> {
  const counts = Object.fromEntries(
    REQUIREMENT_STATES.map((state) => [state, 0]),
  ) as Record<RequirementState, number>;
  for (const row of rows) counts[requirementStateOf(row, definitions)] += 1;
  return counts;
}

/** e.g. `6 条 · 已确认 1 · 待确认 2 · 候选 2 · 已排期 1`; zero-count states are omitted. */
export function requirementCountSummary(
  rows: readonly Pick<RequirementLike, "properties">[],
  definitions: readonly IssueProperty[] = [],
): string {
  const counts = requirementStateCounts(rows, definitions);
  const parts = [`${rows.length} 条`];
  for (const state of REQUIREMENT_SUMMARY_STATE_ORDER) {
    if (counts[state] > 0) parts.push(`${state} ${counts[state]}`);
  }
  return parts.join(" · ");
}

export const REQUIREMENT_FLOW_STATES: readonly RequirementState[] = [
  "候选",
  "待确认",
  "已确认",
  "已排期",
  "已实现",
];

export type RequirementFlowMarker = "done" | "now" | "todo";

/** Main-line progress: earlier states done, current now, later todo; 已拒绝 is all todo. */
export function requirementFlowSteps(
  state: RequirementState,
): { state: RequirementState; marker: RequirementFlowMarker }[] {
  const current = REQUIREMENT_FLOW_STATES.indexOf(state);
  return REQUIREMENT_FLOW_STATES.map((step, index) => ({
    state: step,
    marker: current < 0 || index > current ? "todo" : index === current ? "now" : "done",
  }));
}

/** Local-time `YYYY-MM-DD`; null for missing/invalid timestamps. */
export function formatRequirementDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** Local-time `YYYY-MM-DD HH:mm`; null for missing/invalid timestamps. */
export function formatRequirementDateTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  return formatRecordTime(at);
}
