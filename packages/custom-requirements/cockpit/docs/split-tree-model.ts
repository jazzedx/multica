import type { Issue } from "@multica/core/types";
import { requirementFromIssue } from "../../delivery-control/model";
import { ANALYSIS_GATE_TITLES, statusNeedsGateEvidence, type AnalysisGateId } from "../../lifecycle";
import type { WorkbenchRequirement } from "../workbench-model";
import { DOCS_COPY } from "./copy";
import {
  isLinearPipelineStatus,
  linearNextActionLabel,
  linearNodeLabel,
} from "../../linear-flow/pipeline-nodes";
import { chainStageOfRow, nextAnalysisGateOf } from "../../stage-chain/model";
import {
  knowledgeLinkedToRequirement,
  stageDocForRequirement,
  type DocsCatalog,
  type DocsStageDoc,
} from "./model";

/**
 * MULT-160 projection of the L0→L1 requirement split for the docs workbench:
 * L0 roots are standard requirements whose parent is not another L0 root,
 * L1 nodes are the direct sub-requirements hanging under an L0. Each node
 * carries its own gate, PRD/UED stage docs and pending confirmation count so
 * the split tree can drive per-L1 studio and artifact actions.
 *
 * MULT-231 extends the projection with applicability rules derived from real
 * status/workflow data and merges real child issues (e.g. rework/fix tickets)
 * that are not part of the labelled requirement pool.
 */

export type SplitLevel = "L0" | "L1";
export type SplitNodeKind = "l1" | "child_issue";

export interface SplitNodePresentation {
  /** Readable Chinese stage label; never mixes raw status keys with Chinese. */
  stageLabel: string;
  /** Next or current gate, null when gates do not apply to this node. */
  gate: { title: string; kind: "next" | "current" } | null;
  /** Real next action for linear pipeline stages, null otherwise. */
  nextActionLabel: string | null;
  /** Whether the linear node is a manual gate waiting for confirmation. */
  pendingConfirmation?: boolean;
  /** Whether PRD/UED stages apply to this requirement. */
  prdApplicable: boolean;
  uedApplicable: boolean;
  /** Source of the node: requirement pool L1 vs real child issue. */
  nodeKind: SplitNodeKind;
  /** Distinct label for child_issue nodes, null for L1/L0. */
  childKindLabel: string | null;
}

export interface RequirementSplitNode {
  requirement: WorkbenchRequirement;
  level: SplitLevel;
  /** L0 requirement identifier for an L1 node; null on roots. */
  parentId: string | null;
  children: readonly RequirementSplitNode[];
  prd: DocsStageDoc | null;
  ued: DocsStageDoc | null;
  nextGate: AnalysisGateId | null;
  /** Linked knowledge entries / open questions still waiting for confirmation. */
  pendingCount: number;
  /** MULT-231 applicability projection used by the split-tree renderer. */
  presentation: SplitNodePresentation;
}

const LINEAR_STATUS_KEYS = new Set([
  "todo",
  "flow_design",
  "flow_design_review",
  "flow_dev",
  "flow_self_review",
  "stage_4",
  "flow_test",
  "flow_review",
  "flow_merge",
  "flow_blocked",
]);

const TERMINAL_STATUS_KEYS = new Set(["done", "released", "archived", "cancelled"]);

const CHINESE_TEXT = /[\u4e00-\u9fff]/;
const REWORK_TEXT = /修复|返工|fix|bug/i;

function normalizeRef(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function requirementRefs(requirement: WorkbenchRequirement): string[] {
  const refs: string[] = [];
  for (const candidate of [requirement.id, requirement.issueId]) {
    const normalized = normalizeRef(candidate);
    if (normalized && !refs.includes(normalized)) refs.push(normalized);
  }
  return refs;
}

function isChinese(value: string | null | undefined): boolean {
  return Boolean(value && CHINESE_TEXT.test(value));
}

function stageLabelOf(requirement: WorkbenchRequirement): string {
  const statusKey = (requirement.statusKey ?? "").trim();
  const chainLabel = chainStageOfRow(requirement).label;
  if (chainLabel) return chainLabel;
  const linearLabel = linearNodeLabel(statusKey);
  if (linearLabel) return linearLabel;
  const mapped = DOCS_COPY.splitTreeStageLabels[statusKey];
  if (mapped) return mapped;
  const status = (requirement.status ?? "").trim();
  if (isChinese(status)) return status;
  return status || statusKey;
}

function childKindLabelOf(requirement: WorkbenchRequirement): string {
  return REWORK_TEXT.test(`${requirement.title} ${requirement.status ?? ""}`)
    ? DOCS_COPY.splitTreeChildKindLabels.rework_child_issue
    : DOCS_COPY.splitTreeChildKindLabels.child_issue;
}

function presentationOf(
  requirement: WorkbenchRequirement,
  nodeKind: SplitNodeKind,
  nextGate: AnalysisGateId | null,
): SplitNodePresentation {
  const statusKey = (requirement.statusKey ?? "").trim();
  const analysisApplicable =
    nodeKind === "l1" &&
    statusNeedsGateEvidence(statusKey) &&
    requirement.requirementType !== "轻量";
  const linear = isLinearPipelineStatus(statusKey) || LINEAR_STATUS_KEYS.has(statusKey);
  const terminal = TERMINAL_STATUS_KEYS.has(statusKey);

  let gate: SplitNodePresentation["gate"] = null;
  let nextActionLabel: string | null = null;
  let pendingConfirmation = false;
  if (analysisApplicable && nextGate) {
    gate = { title: ANALYSIS_GATE_TITLES[nextGate], kind: "next" };
  } else if (linear) {
    nextActionLabel =
      statusKey === "done" || statusKey === "cancelled"
        ? null
        : linearNextActionLabel(statusKey) ?? chainStageOfRow(requirement).nextAction;
    pendingConfirmation = statusKey === "flow_design_review" || statusKey === "flow_review";
  } else if (!terminal) {
    // Unknown / non-linear status: show only the real stage label, never invent a gate.
  }
  if (!terminal) {
    nextActionLabel =
      linearNextActionLabel(statusKey) ?? chainStageOfRow(requirement).nextAction;
  }

  return {
    stageLabel: stageLabelOf(requirement),
    gate,
    nextActionLabel,
    pendingConfirmation,
    prdApplicable: analysisApplicable,
    uedApplicable: analysisApplicable,
    nodeKind,
    childKindLabel: nodeKind === "child_issue" ? childKindLabelOf(requirement) : null,
  };
}

/**
 * The parent requirement identifier for a split child, or null when the
 * requirement is an L0 root (no parent, parent outside the pool, or self).
 */
export function parentRequirementIdOf(
  requirement: Pick<WorkbenchRequirement, "id" | "issueId" | "parentIssueId">,
  pool: readonly WorkbenchRequirement[],
): string | null {
  const parentRef = normalizeRef(requirement.parentIssueId);
  if (!parentRef) return null;
  if (requirementRefs(requirement as WorkbenchRequirement).includes(parentRef)) return null;
  const parent = pool.find(
    (candidate) =>
      candidate.id !== requirement.id && requirementRefs(candidate).includes(parentRef),
  );
  return parent ? parent.id : null;
}

function pendingConfirmations(catalog: DocsCatalog | null, requirementId: string): number {
  return knowledgeLinkedToRequirement(catalog, requirementId).filter(
    (entry) => entry.status !== "已确认" && entry.status !== "已废弃",
  ).length;
}

function makeNode(
  requirement: WorkbenchRequirement,
  level: SplitLevel,
  parentId: string | null,
  catalog: DocsCatalog | null,
  children: readonly RequirementSplitNode[] = [],
  nodeKind: SplitNodeKind = "l1",
): RequirementSplitNode {
  const stageDocs = catalog?.stageDocs ?? [];
  const nextGate = nextAnalysisGateOf(chainStageOfRow(requirement));
  return {
    requirement,
    level,
    parentId,
    children,
    prd: stageDocForRequirement(stageDocs, requirement.id, "PRD"),
    ued: stageDocForRequirement(stageDocs, requirement.id, "UED"),
    nextGate,
    pendingCount: pendingConfirmations(catalog, requirement.id),
    presentation: presentationOf(requirement, nodeKind, nextGate),
  };
}

/**
 * Builds one tree per L0 root in pool order. A requirement whose parent is
 * itself an L0-level requirement becomes its L1 child; anything whose parent
 * is missing, self, or nested deeper stays a root so no requirement vanishes.
 *
 * `childIssuesByParentId` supplies real child issues keyed by parent issue
 * UUID; direct children absent from the labelled requirement pool are appended
 * as `child_issue` nodes (max two levels) and deduped by id/issueId.
 */
export function buildSplitTrees(
  requirements: readonly WorkbenchRequirement[],
  catalog: DocsCatalog | null,
  childIssuesByParentId?: ReadonlyMap<string, readonly Issue[]>,
  options: { statusNames?: Readonly<Record<string, string>> } = {},
): RequirementSplitNode[] {
  const seen = new Set<string>();
  const pool = requirements.filter((requirement) => {
    const key = requirement.id || requirement.issueId || "";
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const poolRefs = new Set<string>();
  for (const requirement of pool) {
    for (const ref of requirementRefs(requirement)) poolRefs.add(ref);
  }
  const parentById = new Map<string, string | null>();
  for (const requirement of pool) {
    parentById.set(requirement.id, parentRequirementIdOf(requirement, pool));
  }
  const isRoot = (requirement: WorkbenchRequirement): boolean => {
    const parent = parentById.get(requirement.id) ?? null;
    if (!parent) return true;
    return parentById.get(parent) != null;
  };
  const childrenByParent = new Map<string, WorkbenchRequirement[]>();
  for (const requirement of pool) {
    const parent = parentById.get(requirement.id) ?? null;
    if (!parent) continue;
    if (isRoot(requirement)) continue;
    const list = childrenByParent.get(parent) ?? [];
    list.push(requirement);
    childrenByParent.set(parent, list);
  }
  const normalizedChildIssues = new Map<string, readonly Issue[]>();
  if (childIssuesByParentId) {
    for (const [parentId, issues] of childIssuesByParentId) {
      const key = normalizeRef(parentId);
      if (key) normalizedChildIssues.set(key, issues);
    }
  }
  const roots = pool.filter(isRoot);
  const attached = new Set<string>();
  const trees: RequirementSplitNode[] = [];
  for (const root of roots) {
    const childRows = childrenByParent.get(root.id) ?? [];
    const children: RequirementSplitNode[] = childRows.map((child) => {
      attached.add(child.id);
      for (const ref of requirementRefs(child)) attached.add(ref);
      return makeNode(child, "L1", root.id, catalog);
    });
    const parentIssueKey = normalizeRef(root.issueId || root.id);
    const realChildren = normalizedChildIssues.get(parentIssueKey) ?? [];
    for (const issue of realChildren) {
      const childRequirement = requirementFromIssue(issue, {
        statusNames: options.statusNames,
      });
      const refs = requirementRefs(childRequirement);
      if (refs.some((ref) => poolRefs.has(ref) || attached.has(ref))) continue;
      attached.add(childRequirement.id);
      for (const ref of refs) attached.add(ref);
      children.push(makeNode(childRequirement, "L1", root.id, catalog, [], "child_issue"));
    }
    attached.add(root.id);
    for (const ref of requirementRefs(root)) attached.add(ref);
    trees.push(makeNode(root, "L0", null, catalog, children));
  }
  for (const requirement of pool) {
    if (attached.has(requirement.id)) continue;
    trees.push(makeNode(requirement, "L0", null, catalog));
  }
  return trees;
}

/** Finds one node (root or L1 child) by requirement identifier. */
export function findSplitNode(
  trees: readonly RequirementSplitNode[],
  requirementId: string,
): RequirementSplitNode | null {
  const wanted = normalizeRef(requirementId);
  if (!wanted) return null;
  for (const root of trees) {
    if (normalizeRef(root.requirement.id) === wanted) return root;
    for (const child of root.children) {
      if (normalizeRef(child.requirement.id) === wanted) return child;
    }
  }
  return null;
}

/**
 * Narrows a full split-tree list to the single tree that owns the selected
 * requirement: the root itself, or the root of a selected L1 child. The
 * sidebar renders only this tree so it never lists every requirement at once;
 * without a selection the result is empty.
 */
export function scopeSplitTrees(
  trees: readonly RequirementSplitNode[],
  selectedId: string | null | undefined,
): RequirementSplitNode[] {
  const wanted = normalizeRef(selectedId);
  if (!wanted) return [];
  for (const root of trees) {
    if (requirementRefs(root.requirement).includes(wanted)) return [root];
    for (const child of root.children) {
      if (requirementRefs(child.requirement).includes(wanted)) return [root];
    }
  }
  return [];
}
