/**
 * MULT-270 pure model for the research workbench's "生成需求规格" handoff.
 * No React, no network: scope selection, handoff URL params and the
 * requirement-spec deliverable card summary.
 */
import type { IssueProperty } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";
import { REQUIREMENT_STATE_PROPERTY_NAME } from "../../model";
import { REQUIREMENT_SPEC_CATEGORY } from "./deliverable-model";
import type { ResearchStageDoc } from "./model";
import {
  requirementEvidenceRefs,
  requirementStateOf,
} from "./requirement-model";

export const SPEC_TEMPLATES = [
  { key: "standard", label: "需求规格说明书（标准）", scenario: "prd", docType: "PRD" },
  { key: "research_minutes", label: "调研纪要", scenario: "research", docType: "调研纪要" },
] as const;
export type SpecTemplateKey = (typeof SPEC_TEMPLATES)[number]["key"];

export function specTemplate(key: SpecTemplateKey) {
  return SPEC_TEMPLATES.find((entry) => entry.key === key) ?? SPEC_TEMPLATES[0];
}

export interface SpecScopeOption {
  /** Requirement identifier (`MULT-123`). */
  id: string;
  title: string;
  /** requirementStateOf(...) result. */
  state: string;
  /** Only 已确认 / 已排期 are selected by default. */
  defaultSelected: boolean;
  /** 待确认 items carry the 「待客户确认」 marker. */
  pendingConfirm: boolean;
  issueId: string | null;
}

const SPEC_SCOPE_STATES: readonly string[] = ["已确认", "已排期", "待确认"];

function normalizedId(value: string | null | undefined): string {
  return (value ?? "").trim().toUpperCase();
}

/**
 * Dialog scope list: 已确认 / 已排期 / 待确认 requirements in pool order.
 * Returns an empty list with `propertiesReady=false` until the 需求状态
 * property is initialised on the workspace.
 */
export function buildSpecScopeOptions(input: {
  requirements: readonly WorkbenchRequirement[];
  definitions: readonly IssueProperty[];
  presetIds?: readonly string[];
}): { options: SpecScopeOption[]; propertiesReady: boolean } {
  const propertiesReady = input.definitions.some(
    (definition) => definition.name === REQUIREMENT_STATE_PROPERTY_NAME,
  );
  if (!propertiesReady) return { options: [], propertiesReady: false };
  const options: SpecScopeOption[] = [];
  const seen = new Set<string>();
  for (const requirement of input.requirements) {
    const id = normalizedId(requirement.id);
    if (!id || seen.has(id)) continue;
    const state = requirementStateOf(requirement, input.definitions);
    if (!SPEC_SCOPE_STATES.includes(state)) continue;
    seen.add(id);
    const pendingConfirm = state === "待确认";
    options.push({
      id,
      title: requirement.title,
      state,
      defaultSelected: !pendingConfirm && (state === "已确认" || state === "已排期"),
      pendingConfirm,
      issueId: requirement.issueId ?? null,
    });
  }
  return { options, propertiesReady: true };
}

export interface SpecSelection {
  /** Selected requirement identifiers in scope-list order. */
  requirementIds: readonly string[];
  /** Selected 待确认 requirement identifiers (「待客户确认」 marker). */
  pendingRequirementIds: readonly string[];
  templateKey: SpecTemplateKey;
}

export interface SpecHandoffParams {
  project: string;
  req: string | null;
  scenario: "prd" | "research";
  reqs: string;
  reqPending: string | null;
}

/** Docs workbench deep-link params; the template maps to the existing scenario. */
export function buildSpecHandoffParams(input: {
  projectId: string;
  selection: SpecSelection;
}): SpecHandoffParams {
  const ids: string[] = [];
  for (const raw of input.selection.requirementIds) {
    const id = normalizedId(raw);
    if (id && !ids.includes(id)) ids.push(id);
  }
  const idSet = new Set(ids);
  const pending: string[] = [];
  for (const raw of input.selection.pendingRequirementIds) {
    const id = normalizedId(raw);
    if (id && idSet.has(id) && !pending.includes(id)) pending.push(id);
  }
  const template = specTemplate(input.selection.templateKey);
  return {
    project: input.projectId,
    req: ids[0] ?? null,
    scenario: template.scenario,
    reqs: ids.join(","),
    reqPending: pending.length > 0 ? pending.join(",") : null,
  };
}

export interface SpecCardModel {
  docId: string | null;
  title: string;
  signed: boolean | null;
  signer?: string;
  signedAt?: string;
  versionLabel: string;
  coveredCount: number;
  confirmedCoveredCount: number;
  updatedAtLabel: string;
  owner: string;
  sourceRangeLabel: string | null;
  evidenceRefCount: number;
  /** Requirement identifiers linked to the card doc, in document order. */
  relatedRequirementIds: readonly string[];
}

export interface SpecCardDocMeta {
  updatedAt?: string;
  owner?: string;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function sameCalendarDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** Prototype-style 「最近更新」: 今天 HH:mm / 昨天 HH:mm / YYYY-MM-DD HH:mm. */
export function formatSpecUpdatedAt(
  iso: string | null | undefined,
  now: Date = new Date(),
): string {
  const trimmed = iso?.trim();
  if (!trimmed) return "—";
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return "—";
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (sameCalendarDay(date, now)) return `今天 ${clock}`;
  const yesterday = new Date(now.getTime());
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameCalendarDay(date, yesterday)) return `昨天 ${clock}`;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${clock}`;
}

function cardDocCandidates(docs: readonly ResearchStageDoc[]): ResearchStageDoc[] {
  return docs
    .filter((doc) => doc.category.trim().toUpperCase() === REQUIREMENT_SPEC_CATEGORY)
    .slice()
    .sort((left, right) => (right.revision ?? 0) - (left.revision ?? 0));
}

/**
 * Builds the deliverable summary card for the newest-revision PRD doc.
 * Returns null when the project has no PRD doc yet (empty state, no fake
 * version or signing data).
 */
export function buildSpecCardModel(input: {
  projectName: string;
  docs: readonly ResearchStageDoc[];
  docMetaByDocId: Readonly<Record<string, SpecCardDocMeta | undefined>>;
  requirements: readonly WorkbenchRequirement[];
  definitions: readonly IssueProperty[];
  signingByRequirement: ReadonlyMap<
    string,
    { signed: boolean | null; signer?: string; signedAt?: string }
  >;
  now?: Date;
}): SpecCardModel | null {
  const doc = cardDocCandidates(input.docs)[0];
  if (!doc) return null;

  const relatedRequirementIds: string[] = [];
  for (const raw of doc.relatedRequirements) {
    const id = normalizedId(raw);
    if (id && !relatedRequirementIds.includes(id)) relatedRequirementIds.push(id);
  }
  const relatedSet = new Set(relatedRequirementIds);
  const requirementById = new Map<string, WorkbenchRequirement>();
  for (const requirement of input.requirements) {
    const id = normalizedId(requirement.id);
    if (id && relatedSet.has(id) && !requirementById.has(id)) requirementById.set(id, requirement);
  }

  let confirmedCoveredCount = 0;
  let evidenceRefCount = doc.sourceKnowledgeIds.length;
  const coveredRows: WorkbenchRequirement[] = [];
  for (const id of relatedRequirementIds) {
    const requirement = requirementById.get(id);
    if (!requirement) continue;
    coveredRows.push(requirement);
    const state = requirementStateOf(requirement, input.definitions);
    if (state === "已确认" || state === "已排期") confirmedCoveredCount += 1;
    const refs = requirementEvidenceRefs(requirement.description);
    evidenceRefCount += refs.refs.length + refs.materials.length;
  }

  let signed: boolean | null = null;
  let signer: string | undefined;
  let signedAt: string | undefined;
  {
    let anyTrue = false;
    let anyFalse = false;
    for (const id of relatedRequirementIds) {
      const state = input.signingByRequirement.get(id);
      if (!state) continue;
      if (state.signed === true) {
        anyTrue = true;
        if (!signer && !signedAt) {
          signer = state.signer;
          signedAt = state.signedAt;
        }
      } else if (state.signed === false) {
        anyFalse = true;
      }
    }
    if (anyTrue) signed = true;
    else if (anyFalse) signed = false;
    else signed = null;
  }

  const meta = doc.docId ? input.docMetaByDocId[doc.docId] : undefined;
  const ownerName = meta?.owner?.trim();
  const projectName = input.projectName.trim();

  return {
    docId: doc.docId,
    title: `需求规格说明书（${projectName || "—"}）`,
    signed,
    ...(signer ? { signer } : {}),
    ...(signedAt ? { signedAt } : {}),
    versionLabel: doc.revision ? `v${doc.revision}` : "—",
    coveredCount: relatedRequirementIds.length,
    confirmedCoveredCount,
    updatedAtLabel: formatSpecUpdatedAt(meta?.updatedAt, input.now),
    owner: ownerName || "—",
    sourceRangeLabel:
      relatedRequirementIds.length === 0
        ? null
        : relatedRequirementIds.length === 1
          ? relatedRequirementIds[0]!
          : `${relatedRequirementIds[0]} ~ ${relatedRequirementIds[relatedRequirementIds.length - 1]}`,
    evidenceRefCount,
    relatedRequirementIds,
  };
}
