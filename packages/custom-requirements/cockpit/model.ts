import { defaultStorage } from "@multica/core/platform";
import type { StorageAdapter } from "@multica/core/types";
import {
  requirementChangeState,
  type ContractRecord,
  type OmacRequirementContext,
  type RequirementChangeState,
} from "@multica/custom-omac/model";
import { parseEvidenceLinks, type EvidenceLink } from "@multica/custom-omac/evidence";
import type { Requirement } from "../delivery-control/model";
import { SPEC_STATUS_LABELS } from "../delivery-control/copy";
import { readRootMarkers, type RootCommentLike } from "../dispatch/markers";
import {
  archiveConfirmations,
  type ArchiveConfirmations,
} from "../pipeline/archive-model";
import { COCKPIT_COPY } from "./copy";

export type CockpitView = "business" | "engineering";

/**
 * The cabin preference is a per-browser user choice, not an account role: the
 * workspace member model has no business/engineering split to default from.
 */
export const COCKPIT_VIEW_PREF_KEY = "multica:cockpit:view";

export function viewFromParam(value: string | null | undefined): CockpitView | null {
  return value === "business" || value === "engineering" ? value : null;
}

export function readViewPreference(
  storage: Pick<StorageAdapter, "getItem"> = defaultStorage,
): CockpitView {
  try {
    return viewFromParam(storage.getItem(COCKPIT_VIEW_PREF_KEY)) ?? "business";
  } catch {
    return "business";
  }
}

export function writeViewPreference(
  view: CockpitView,
  storage: Pick<StorageAdapter, "setItem"> = defaultStorage,
): void {
  try {
    storage.setItem(COCKPIT_VIEW_PREF_KEY, view);
  } catch {
    // A browser that refuses storage keeps the in-memory switch working.
  }
}

/** The cockpit URL, keeping only the view and the selected requirement. */
export function cockpitPath(
  pathname: string,
  hash: string,
  view: CockpitView,
  requirementId: string | null,
): string {
  const params = new URLSearchParams();
  params.set("view", view);
  if (requirementId) params.set("req", requirementId);
  return `${pathname}?${params.toString()}${hash}`;
}

function normalizeIssueRef(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/** Both references a contract may carry for a requirement: identifier and UUID. */
export function requirementRefs(requirement: Pick<Requirement, "id" | "issueId">): string[] {
  const refs: string[] = [];
  for (const candidate of [requirement.id, requirement.issueId]) {
    const normalized = normalizeIssueRef(candidate);
    if (normalized && !refs.includes(normalized)) refs.push(normalized);
  }
  return refs;
}

/**
 * Contracts dispatched against this requirement. The association key is the
 * contract's existing `parentIssueId`, matched against either the issue
 * identifier the console shows or the issue UUID, newest contract first.
 */
export function linkedContractsForRequirement(
  requirement: Pick<Requirement, "id" | "issueId"> | null | undefined,
  contracts: readonly ContractRecord[],
): ContractRecord[] {
  if (!requirement) return [];
  const refs = requirementRefs(requirement);
  if (refs.length === 0) return [];
  return contracts
    .map((contract, index) => ({ contract, index }))
    .filter(({ contract }) => refs.includes(normalizeIssueRef(contract.parentIssueId)))
    .sort(
      (left, right) =>
        right.contract.createdAt - left.contract.createdAt || left.index - right.index,
    )
    .map(({ contract }) => contract);
}

export interface CockpitVersionBadge {
  specLabel: string;
  blueprintLabel: string;
  linked: boolean;
  version?: number;
  contractId?: string;
}

/** The header badge: the selected requirement's Spec state and latest blueprint version. */
export function cockpitVersionBadge(
  requirement: Pick<Requirement, "id" | "issueId" | "specStatus"> | null | undefined,
  contracts: readonly ContractRecord[],
): CockpitVersionBadge | null {
  if (!requirement) return null;
  const latest = linkedContractsForRequirement(requirement, contracts)[0];
  return {
    specLabel: COCKPIT_COPY.specBadge(SPEC_STATUS_LABELS[requirement.specStatus]),
    blueprintLabel: latest ? COCKPIT_COPY.blueprintBadge(latest.version) : COCKPIT_COPY.noBlueprint,
    linked: Boolean(latest),
    ...(latest ? { version: latest.version, contractId: latest.id } : {}),
  };
}

export interface RequirementProgress {
  /** Rounded percentage across completed child slices and contract tasks. */
  percent: number;
  done: number;
  total: number;
  issueDone: number;
  issueTotal: number;
  taskDone: number;
  taskTotal: number;
}

/**
 * Progress for a requirement: finished child issues from the projection plus
 * linked omac contract tasks that reached the merge/acceptance stage. Returns
 * null when neither source has any countable unit, so the UI can show a dash
 * instead of a misleading 0%.
 */
export function requirementProgress(
  requirement: Pick<Requirement, "id" | "issueId" | "slices"> | null | undefined,
  contracts: readonly ContractRecord[],
): RequirementProgress | null {
  if (!requirement) return null;
  const issueDone = Math.max(0, requirement.slices.done);
  const issueTotal = Math.max(0, requirement.slices.total);
  let taskDone = 0;
  let taskTotal = 0;
  for (const contract of linkedContractsForRequirement(requirement, contracts)) {
    for (const task of contract.tasks) {
      taskTotal += 1;
      if (task.stage === "merge") taskDone += 1;
    }
  }
  const total = issueTotal + taskTotal;
  if (total <= 0) return null;
  const done = Math.min(issueDone, issueTotal) + taskDone;
  return {
    percent: Math.round((done / total) * 100),
    done,
    total,
    issueDone: Math.min(issueDone, issueTotal),
    issueTotal,
    taskDone,
    taskTotal,
  };
}

export interface LinkedBlueprintQuestion {
  contractId: string;
  version: number;
  id: string;
  question: string;
  blocking: boolean;
  assumption: string;
  owner: string;
}

export interface LinkedBlueprintConflict {
  contractId: string;
  version: number;
  id: string;
  term: string;
  conflict: string;
  blocking: boolean;
  resolution: string;
}

export interface RequirementDeliveryEvidenceItem {
  contractId: string;
  contractVersion: number;
  taskId: string;
  taskTitle: string;
  criterion: string;
  link: EvidenceLink;
}

export interface RequirementDeliveryEvidence {
  items: RequirementDeliveryEvidenceItem[];
  video: number;
  sandbox: number;
  link: number;
}

/**
 * Collects video/sandbox/link evidence attached to the acceptance criteria of
 * tasks in the requirement's linked contracts, newest contract first.
 */
export function requirementDeliveryEvidence(
  requirement: Pick<Requirement, "id" | "issueId"> | null | undefined,
  contracts: readonly ContractRecord[],
): RequirementDeliveryEvidence {
  const items: RequirementDeliveryEvidenceItem[] = [];
  const seen = new Set<string>();
  for (const contract of linkedContractsForRequirement(requirement, contracts)) {
    for (const task of contract.tasks) {
      for (const criterion of task.acceptance) {
        if (!criterion.evidence) continue;
        for (const link of parseEvidenceLinks(criterion.evidence)) {
          const key = `${contract.id}:${task.id}:${link.url}`;
          if (seen.has(key)) continue;
          seen.add(key);
          items.push({
            contractId: contract.id,
            contractVersion: contract.version,
            taskId: task.id,
            taskTitle: task.title,
            criterion: criterion.text,
            link,
          });
        }
      }
    }
  }
  return {
    items,
    video: items.filter((item) => item.link.kind === "video").length,
    sandbox: items.filter((item) => item.link.kind === "sandbox").length,
    link: items.filter((item) => item.link.kind === "link").length,
  };
}

export type RequirementChangePart = "issue" | "prd" | "questions";

export interface RequirementChangeSummary {
  pending: boolean;
  parts: RequirementChangePart[];
  changedContracts: number;
  affectedTaskIds: string[];
  states: RequirementChangeState[];
}

/**
 * The changed-but-unacknowledged linked contracts for this requirement. A
 * blueprint without a captured source snapshot reports nothing to compare.
 */
export function requirementChangeSummary(
  requirement: Pick<Requirement, "id" | "issueId"> | null | undefined,
  contracts: readonly ContractRecord[],
  context: OmacRequirementContext | null | undefined,
): RequirementChangeSummary {
  const states: RequirementChangeState[] = [];
  if (requirement && context) {
    for (const contract of linkedContractsForRequirement(requirement, contracts)) {
      const state = requirementChangeState(contract, context);
      if (state) states.push(state);
    }
  }
  const pendingStates = states.filter((state) => state.changed && !state.acknowledged);
  const parts: RequirementChangePart[] = [];
  if (pendingStates.some((state) => state.issueChanged)) parts.push("issue");
  if (pendingStates.some((state) => state.prdChanged)) parts.push("prd");
  if (pendingStates.some((state) => state.questionsChanged)) parts.push("questions");
  return {
    pending: pendingStates.length > 0,
    parts,
    changedContracts: pendingStates.length,
    affectedTaskIds: [...new Set(pendingStates.flatMap((state) => state.affectedTaskIds))],
    states,
  };
}

export function requirementChangePartLabel(part: RequirementChangePart): string {
  switch (part) {
    case "issue":
      return COCKPIT_COPY.requirementChangePartIssue;
    case "prd":
      return COCKPIT_COPY.requirementChangePartPrd;
    case "questions":
      return COCKPIT_COPY.requirementChangePartQuestions;
  }
}

export interface RetroArchiveState {
  confirmations: ArchiveConfirmations;
  ready: boolean;
  approvedGates: string[];
}

/** Reads both archive confirmations from the requirement root's timeline markers. */
export function retroArchiveStateFromComments(
  comments: readonly RootCommentLike[],
): RetroArchiveState {
  const { approvedGates } = readRootMarkers(comments);
  const confirmations = archiveConfirmations(approvedGates);
  return { confirmations, ready: confirmations.complete, approvedGates };
}

/** Open questions and glossary conflicts carried by the linked contracts, newest first. */
export function linkedBlueprintSignals(
  requirement: Pick<Requirement, "id" | "issueId"> | null | undefined,
  contracts: readonly ContractRecord[],
): { questions: LinkedBlueprintQuestion[]; conflicts: LinkedBlueprintConflict[] } {
  const linked = linkedContractsForRequirement(requirement, contracts);
  return {
    questions: linked.flatMap((contract) =>
      (contract.openQuestions ?? []).map((question) => ({
        contractId: contract.id,
        version: contract.version,
        id: question.id,
        question: question.question,
        blocking: question.blocking,
        assumption: question.assumption,
        owner: question.owner,
      })),
    ),
    conflicts: linked.flatMap((contract) =>
      (contract.conflicts ?? []).map((conflict) => ({
        contractId: contract.id,
        version: contract.version,
        id: conflict.id,
        term: conflict.term,
        conflict: conflict.conflict,
        blocking: conflict.blocking,
        resolution: conflict.resolution,
      })),
    ),
  };
}
