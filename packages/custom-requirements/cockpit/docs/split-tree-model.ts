import type { AnalysisGateId } from "../../lifecycle";
import type { WorkbenchRequirement } from "../workbench-model";
import {
  knowledgeLinkedToRequirement,
  nextGateForStatus,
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
 */

export type SplitLevel = "L0" | "L1";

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
}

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
): RequirementSplitNode {
  const stageDocs = catalog?.stageDocs ?? [];
  return {
    requirement,
    level,
    parentId,
    children,
    prd: stageDocForRequirement(stageDocs, requirement.id, "PRD"),
    ued: stageDocForRequirement(stageDocs, requirement.id, "UED"),
    nextGate: nextGateForStatus(requirement.statusKey),
    pendingCount: pendingConfirmations(catalog, requirement.id),
  };
}

/**
 * Builds one tree per L0 root in pool order. A requirement whose parent is
 * itself an L0-level requirement becomes its L1 child; anything whose parent
 * is missing, self, or nested deeper stays a root so no requirement vanishes.
 */
export function buildSplitTrees(
  requirements: readonly WorkbenchRequirement[],
  catalog: DocsCatalog | null,
): RequirementSplitNode[] {
  const seen = new Set<string>();
  const pool = requirements.filter((requirement) => {
    const key = requirement.id || requirement.issueId || "";
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
  const roots = pool.filter(isRoot);
  const attached = new Set<string>();
  const trees: RequirementSplitNode[] = [];
  for (const root of roots) {
    const childRows = childrenByParent.get(root.id) ?? [];
    const children = childRows.map((child) => {
      attached.add(child.id);
      return makeNode(child, "L1", root.id, catalog);
    });
    attached.add(root.id);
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
