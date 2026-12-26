import { resolveProjectWorkflow, workflowStartStatus } from "@multica/core/issue-workflows";
import type {
  Issue,
  IssueStatusCategory,
  IssueWorkflow,
  Project,
} from "@multica/core/types";
import type {
  Requirement,
  RequirementPriority,
} from "../delivery-control/model";
import { isRequirementIssue, type RequirementLevel } from "../model";

/**
 * Pure model for the requirement management page (Epic → Feature/Story →
 * dev Issue). Everything here is derived from the requirement projection,
 * its child issues and the workspace workflows; nothing is persisted.
 */

import {
  CHAIN_STAGES,
  CHAIN_STAGE_TABS,
  chainStageOfRequirement,
  type ChainStageKey,
  type ChainStageResult,
} from "../stage-chain/model";

export type ManagementStageFilter = "all" | ChainStageKey;
export type ManagementPhaseFilter = ManagementStageFilter;
export type ManagementPhase = ChainStageKey;
export type ManagementSource = "research" | "manual" | "docs" | "dev" | "unknown";
export type ManagementPriorityFilter = "all" | RequirementPriority;
export type DocStatus = "none" | "draft" | "confirmed";
export type FeatureDevState = "needs_docs" | "no_issue" | "in_dev" | "blocked" | "done";

export const MANAGEMENT_STAGE_FILTERS: readonly ManagementStageFilter[] = [...CHAIN_STAGE_TABS];
/** @deprecated compatibility aliases; use MANAGEMENT_STAGE_FILTERS. */
export const MANAGEMENT_PHASE_FILTERS: readonly ManagementPhaseFilter[] = MANAGEMENT_STAGE_FILTERS;
export const MANAGEMENT_PHASES: readonly ManagementPhase[] = [...CHAIN_STAGES.map((stage) => stage.key)];

export const MANAGEMENT_SOURCES: readonly ManagementSource[] = [
  "research",
  "manual",
  "docs",
  "dev",
];

export const MANAGEMENT_PRIORITIES: readonly RequirementPriority[] = [
  "必达",
  "期望",
  "可选",
  "未设置",
];

export interface ManagedDevIssue {
  /** Issue identifier when present, else the UUID. */
  id: string;
  issueId: string;
  title: string;
  projectId: string | null;
  projectTitle: string | null;
  workflowId: string | null;
  workflowName: string | null;
  statusKey: string;
  statusLabel: string;
  statusCategory: IssueStatusCategory;
  updatedAt?: string;
}

export interface ManagedDocState {
  prd: DocStatus;
  ued: DocStatus;
  contract: DocStatus;
}

export interface ManagedRequirementNode {
  requirement: Requirement & { level: RequirementLevel };
  /** Parent requirement row id (`REQ-xxx`); null for Epics and orphans. */
  parentId: string | null;
  /** Feature/Story children; Epics only. */
  children: ManagedRequirementNode[];
  /** Dev issues parented under this Feature/Story; Epics only have them on children. */
  devIssues: ManagedDevIssue[];
  /** MULT-261: shared chain stage shown in the ledger and detail panel. */
  chainStage: ChainStageResult;
  sourceWorkbench: ManagementSource;
  docState: ManagedDocState;
  devState: FeatureDevState;
  updatedAt?: string;
}

export interface ManagementHierarchyInput {
  requirements: readonly Requirement[];
  /** Child issues keyed by parent issue UUID (from `childrenByParentsOptions`). */
  devIssuesByParentId: ReadonlyMap<string, readonly Issue[]>;
  projects: readonly Project[];
  workflows: readonly IssueWorkflow[];
  statusNames: Readonly<Record<string, string>>;
  statusCategories?: Readonly<Record<string, IssueStatusCategory>>;
}

const BUILTIN_STATUS_CATEGORY: Readonly<Record<string, IssueStatusCategory>> = {
  backlog: "unstarted",
  todo: "unstarted",
  in_progress: "started",
  in_review: "started",
  blocked: "started",
  done: "done",
  cancelled: "closed",
};

const BLOCKED_STATUS_LABEL = /阻塞|需介入/;

const BEYOND_ANALYSIS = new Set(["ready_for_dev", "in_dev", "released", "retro_done"]);

export function devIssueStatusCategory(
  statusKey: string,
  categories?: Readonly<Record<string, IssueStatusCategory>>,
): IssueStatusCategory {
  return categories?.[statusKey] ?? BUILTIN_STATUS_CATEGORY[statusKey] ?? "started";
}

export function isBlockedDevIssue(issue: ManagedDevIssue): boolean {
  return (
    issue.statusKey === "blocked" ||
    issue.statusKey === "flow_blocked" ||
    BLOCKED_STATUS_LABEL.test(issue.statusLabel)
  );
}

export function isDoneDevIssue(issue: ManagedDevIssue): boolean {
  return issue.statusCategory === "done" || issue.statusKey === "done";
}

/**
 * Document progress derived from the requirement projection: a requirement
 * past analysis (ready_for_dev and beyond) has confirmed PRD / UED / contract
 * artifacts; during analysis the finalized spec and the trace's stage docs
 * tell draft from confirmed; nothing recorded reads as `none`.
 */
export function docStateOf(requirement: Requirement): ManagedDocState {
  if (requirement.lifecycle && BEYOND_ANALYSIS.has(requirement.lifecycle)) {
    return { prd: "confirmed", ued: "confirmed", contract: "confirmed" };
  }
  const stageDocs = requirement.sourceTrace?.stageDocs ?? [];
  const hasStageDoc = (pattern: RegExp) => stageDocs.some((doc) => pattern.test(doc));
  const prd: DocStatus =
    requirement.specStatus === "finalized"
      ? "confirmed"
      : requirement.specStatus === "draft" ||
          requirement.specStatus === "clarifying" ||
          hasStageDoc(/PRD/i)
        ? "draft"
        : "none";
  const ued: DocStatus = hasStageDoc(/UED|交互|设计/i) ? "draft" : "none";
  const contract: DocStatus = hasStageDoc(/契约|合同|ADR|数据模型|API/i) ? "draft" : "none";
  return { prd, ued, contract };
}

export function hasDocProgress(docState: ManagedDocState): boolean {
  return docState.prd !== "none" || docState.ued !== "none" || docState.contract !== "none";
}

/**
 * A Feature/Story needs confirmed PRD and UED before it can be handed to dev
 * (or have dev issues created); with no dev issue it is `no_issue`, then
 * blocked / done / in_dev by its dev issues.
 */
export function featureDevStateOf(
  docState: ManagedDocState,
  devIssues: readonly ManagedDevIssue[],
): FeatureDevState {
  if (docState.prd !== "confirmed" || docState.ued !== "confirmed") return "needs_docs";
  if (devIssues.length === 0) return "no_issue";
  if (devIssues.some(isBlockedDevIssue)) return "blocked";
  if (devIssues.every(isDoneDevIssue)) return "done";
  return "in_dev";
}

export function canCreateDevIssue(node: Pick<ManagedRequirementNode, "devState">): boolean {
  return node.devState !== "needs_docs";
}

export function isTerminatedRequirement(requirement: Pick<Requirement, "lifecycle" | "group" | "status" | "statusKey">): boolean {
  return (
    requirement.lifecycle === "terminated" ||
    requirement.group === "terminal" ||
    requirement.statusKey === "cancelled"
  );
}

/**
 * Which workbench an item entered from. Children of a requirement came from
 * the docs workbench; a direct-input trace or origin is the dev workbench;
 * an Epic whose trace carries no evidence was entered by hand (manual),
 * otherwise the research workbench produced it.
 */
export function sourceWorkbenchOf(
  requirement: Requirement,
  hasRequirementParent: boolean,
): ManagementSource {
  const trace = requirement.sourceTrace;
  if (requirement.origin === "direct_input" || trace?.directInputBy) return "dev";
  if (hasRequirementParent) return "docs";
  if (trace?.present) {
    const hasEvidence =
      trace.materials.length > 0 ||
      trace.knowledge.length > 0 ||
      trace.stageDocs.length > 0 ||
      trace.feedback !== null;
    if (!hasEvidence && trace.note === null) return "manual";
  }
  return "research";
}

function chainStageOfManagedRequirement(requirement: Requirement): ChainStageResult {
  return chainStageOfRequirement({
    statusKey: requirement.statusKey,
    status: requirement.status,
    requirementType: requirement.requirementType,
    specStatus: requirement.specStatus,
    approvedGates: requirement.approvedGates,
    sourceTrace: requirement.sourceTrace,
    lifecycle: requirement.lifecycle,
    blocked: requirement.blocked,
  });
}

const EPIC_SELF_AUTHORITATIVE = new Set<ChainStageKey>([
  "cancelled",
  "done",
  "research",
  "scope",
  "spec",
  "contract",
]);

/**
 * Epic stage: an Epic carrying its own authoritative stage (terminal, research
 * or analysis gate) keeps it; otherwise its children decide (earliest active
 * stage, all done -> done, all cancelled -> own).
 */
export function epicChainStageOf(
  epic: Requirement,
  children: readonly ManagedRequirementNode[],
): ChainStageResult {
  const own = chainStageOfManagedRequirement(epic);
  if (EPIC_SELF_AUTHORITATIVE.has(own.key)) return own;
  if (children.length === 0) return own;
  const active = children.filter(
    (child) => child.chainStage.key !== "done" && child.chainStage.key !== "cancelled",
  );
  if (active.length > 0) {
    return [...active].sort(
      (left, right) =>
        left.chainStage.order - right.chainStage.order ||
        left.requirement.id.localeCompare(right.requirement.id),
    )[0]!.chainStage;
  }
  if (children.every((child) => child.chainStage.key === "done")) {
    return chainStageOfRequirement({ statusKey: "done", requirementType: epic.requirementType });
  }
  return own;
}

function rootDevStateOf(
  root: ManagedRequirementNode,
  docState: ManagedDocState,
): FeatureDevState {
  if (root.children.length === 0) return featureDevStateOf(docState, root.devIssues);
  if (root.children.some((child) => child.devState === "blocked")) return "blocked";
  if (root.children.every((child) => child.devState === "done")) return "done";
  if (root.children.some((child) => child.devIssues.length > 0)) return "in_dev";
  if (root.children.some((child) => child.devState === "no_issue")) return "no_issue";
  return "needs_docs";
}

function latestTimestamp(values: ReadonlyArray<string | undefined>): string | undefined {
  let latest: string | undefined;
  for (const value of values) {
    if (!value) continue;
    if (!latest || value > latest) latest = value;
  }
  return latest;
}

export function devIssuesOf(
  children: readonly Issue[] | undefined,
  context: Pick<
    ManagementHierarchyInput,
    "projects" | "workflows" | "statusNames" | "statusCategories"
  >,
): ManagedDevIssue[] {
  const projectById = new Map(context.projects.map((project) => [project.id, project]));
  const result: ManagedDevIssue[] = [];
  for (const issue of children ?? []) {
    // Requirement-labelled children are deeper requirement items, not dev issues.
    if (isRequirementIssue(issue.labels)) continue;
    const project = issue.project_id ? projectById.get(issue.project_id) ?? null : null;
    const workflow = resolveProjectWorkflow(context.workflows, project);
    const statusLabel =
      context.statusNames[issue.status] ?? issue.status_name?.trim() ?? issue.status;
    result.push({
      id: issue.identifier || issue.id,
      issueId: issue.id,
      title: issue.title,
      projectId: issue.project_id ?? null,
      projectTitle: project?.title ?? null,
      workflowId: workflow?.id ?? null,
      workflowName: workflow?.name ?? null,
      statusKey: issue.status,
      statusLabel,
      statusCategory: devIssueStatusCategory(issue.status, context.statusCategories),
      updatedAt: issue.updated_at,
    });
  }
  return result;
}

export function buildRequirementHierarchy(
  input: ManagementHierarchyInput,
): ManagedRequirementNode[] {
  // L2 tasks are implementation-level breakdowns and live outside the
  // Epic → Feature/Story → dev Issue ledger.
  const requirements = input.requirements.filter((row) => row.level !== "L2");
  const byIssueId = new Map<string, Requirement>();
  for (const row of requirements) {
    if (row.issueId) byIssueId.set(row.issueId, row);
  }

  const parentOf = (row: Requirement): Requirement | null => {
    const parent = row.parentIssueId ? byIssueId.get(row.parentIssueId) : undefined;
    return parent && parent.issueId !== row.issueId ? parent : null;
  };
  const levelOf = (row: Requirement): RequirementLevel => {
    if (row.level) return row.level;
    return parentOf(row) ? "L1" : "L0";
  };

  const nodeByRowId = new Map<string, ManagedRequirementNode>();
  const ordered = [...requirements].sort(
    (left, right) =>
      (left.createdAt ?? "").localeCompare(right.createdAt ?? "") || left.id.localeCompare(right.id),
  );
  for (const row of ordered) {
    const parent = parentOf(row);
    const docState = docStateOf(row);
    const devIssues = devIssuesOf(
      row.issueId ? input.devIssuesByParentId.get(row.issueId) : undefined,
      input,
    );
    const devState = featureDevStateOf(docState, devIssues);
    const level = levelOf(row);
    const node: ManagedRequirementNode = {
      requirement: { ...row, level },
      parentId: parent ? parent.id : null,
      children: [],
      devIssues,
      chainStage: chainStageOfManagedRequirement(row),
      sourceWorkbench: sourceWorkbenchOf(row, parent !== null),
      docState,
      devState,
      updatedAt: row.updatedAt ?? row.createdAt,
    };
    nodeByRowId.set(row.id, node);
  }

  const roots: ManagedRequirementNode[] = [];
  for (const row of ordered) {
    const node = nodeByRowId.get(row.id)!;
    const parent = parentOf(row);
    const parentNode = parent ? nodeByRowId.get(parent.id) : undefined;
    if (parentNode) {
      parentNode.children.push(node);
    } else {
      node.parentId = null;
      roots.push(node);
    }
  }

  for (const root of roots) {
    root.chainStage = epicChainStageOf(root.requirement, root.children);
    root.devState = rootDevStateOf(root, root.docState);
    root.updatedAt = latestTimestamp([
      root.requirement.updatedAt,
      root.requirement.createdAt,
      ...root.children.flatMap((child) => [
        child.requirement.updatedAt,
        child.requirement.createdAt,
        ...child.devIssues.map((issue) => issue.updatedAt),
      ]),
    ]);
  }
  roots.sort((left, right) => {
    const byUpdate = (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "");
    return byUpdate !== 0 ? byUpdate : left.requirement.id.localeCompare(right.requirement.id);
  });
  return roots;
}

export interface ManagedFeatureEntry {
  epic: ManagedRequirementNode;
  feature: ManagedRequirementNode;
}

/** Every Feature/Story paired with its parent Epic, in ledger order. */
export function featureEntriesOf(
  nodes: readonly ManagedRequirementNode[],
): ManagedFeatureEntry[] {
  const entries: ManagedFeatureEntry[] = [];
  for (const epic of nodes) {
    for (const feature of epic.children) entries.push({ epic, feature });
  }
  return entries;
}

export function findManagedNode(
  nodes: readonly ManagedRequirementNode[],
  ref: string | null | undefined,
): ManagedRequirementNode | null {
  if (!ref) return null;
  for (const node of nodes) {
    if (
      node.requirement.id === ref ||
      node.requirement.issueId === ref
    ) {
      return node;
    }
    for (const child of node.children) {
      if (child.requirement.id === ref || child.requirement.issueId === ref) return child;
    }
  }
  return null;
}

export function epicOfNode(
  nodes: readonly ManagedRequirementNode[],
  node: ManagedRequirementNode | null,
): ManagedRequirementNode | null {
  if (!node) return null;
  for (const epic of nodes) {
    if (epic === node) return epic;
    if (epic.children.includes(node)) return epic;
  }
  return null;
}

export interface ManagementQuery {
  phase: ManagementPhaseFilter;
  source: "all" | ManagementSource;
  /** '' means all projects. */
  project: string;
  priority: ManagementPriorityFilter;
  blocked: boolean;
  q: string;
  req: string;
}

export const DEFAULT_MANAGEMENT_QUERY: Readonly<ManagementQuery> = {
  phase: "all",
  source: "all",
  project: "",
  priority: "all",
  blocked: false,
  q: "",
  req: "",
};

const LEGACY_PHASE_FILTERS: Readonly<Record<string, ManagementStageFilter>> = {
  docs: "all",
  dev: "develop",
  terminated: "cancelled",
};

function isStageFilter(value: string | null): value is ManagementStageFilter {
  return value !== null && (MANAGEMENT_STAGE_FILTERS as readonly string[]).includes(value);
}

function stageFilterOf(value: string | null): ManagementStageFilter {
  if (isStageFilter(value)) return value;
  if (value !== null && Object.prototype.hasOwnProperty.call(LEGACY_PHASE_FILTERS, value)) {
    return LEGACY_PHASE_FILTERS[value]!;
  }
  return "all";
}

function isSourceFilter(value: string | null): value is "all" | ManagementSource {
  return value === "all" || (MANAGEMENT_SOURCES as readonly string[]).includes(value ?? "");
}

function isPriorityFilter(value: string | null): value is ManagementPriorityFilter {
  return value === "all" || (MANAGEMENT_PRIORITIES as readonly string[]).includes(value ?? "");
}

export function parseManagementQuery(search: URLSearchParams | string): ManagementQuery {
  const params =
    typeof search === "string"
      ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
      : search;
  const phase = params.get("phase");
  const source = params.get("source");
  const priority = params.get("priority");
  const blockedValue = params.get("blocked");
  return {
    phase: stageFilterOf(phase),
    source: isSourceFilter(source) ? source : "all",
    project: params.get("project")?.trim() ?? "",
    priority: isPriorityFilter(priority) ? priority : "all",
    blocked: blockedValue === "1" || blockedValue === "true",
    q: params.get("q")?.trim() ?? "",
    req: params.get("req")?.trim() ?? "",
  };
}

export function serializeManagementQuery(query: ManagementQuery): string {
  const params = new URLSearchParams();
  if (query.phase !== "all") params.set("phase", query.phase);
  if (query.source !== "all") params.set("source", query.source);
  if (query.project.trim()) params.set("project", query.project.trim());
  if (query.priority !== "all") params.set("priority", query.priority);
  if (query.blocked) params.set("blocked", "1");
  if (query.q.trim()) params.set("q", query.q.trim());
  if (query.req.trim()) params.set("req", query.req.trim());
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export function managementUrl(base: string, query: ManagementQuery): string {
  return `${base}${serializeManagementQuery(query)}`;
}

export function hasActiveFilters(query: ManagementQuery): boolean {
  return (
    query.source !== "all" ||
    query.project !== "" ||
    query.priority !== "all" ||
    query.blocked ||
    query.q.trim() !== ""
  );
}

function matchesText(node: ManagedRequirementNode, needle: string): boolean {
  const row = node.requirement;
  const haystack = [row.id, row.title, ...(row.prdRefs ?? [])];
  if (haystack.some((value) => value.toLowerCase().includes(needle))) return true;
  if (node.children.some((child) => matchesText(child, needle))) return true;
  return node.devIssues.some(
    (issue) =>
      issue.id.toLowerCase().includes(needle) ||
      issue.title.toLowerCase().includes(needle) ||
      issue.issueId.toLowerCase().includes(needle),
  );
}

function selfOrDescendants(
  node: ManagedRequirementNode,
  predicate: (candidate: ManagedRequirementNode) => boolean,
): boolean {
  if (predicate(node)) return true;
  return node.children.some((child) => selfOrDescendants(child, predicate));
}

export function isBlockedNode(node: ManagedRequirementNode): boolean {
  return selfOrDescendants(
    node,
    (candidate) =>
      candidate.devState === "blocked" ||
      candidate.requirement.blocked === true ||
      candidate.requirement.group === "abnormal",
  );
}

function matchesNonPhase(node: ManagedRequirementNode, query: ManagementQuery): boolean {
  if (query.source !== "all") {
    if (!selfOrDescendants(node, (candidate) => candidate.sourceWorkbench === query.source)) {
      return false;
    }
  }
  if (query.project) {
    const projectMatches = (candidate: ManagedRequirementNode) =>
      candidate.requirement.projectId === query.project ||
      candidate.devIssues.some((issue) => issue.projectId === query.project);
    if (!selfOrDescendants(node, projectMatches)) return false;
  }
  if (query.priority !== "all") {
    if (
      !selfOrDescendants(
        node,
        (candidate) => candidate.requirement.priority === query.priority,
      )
    ) {
      return false;
    }
  }
  if (query.blocked && !isBlockedNode(node)) return false;
  const needle = query.q.trim().toLowerCase();
  if (needle && !matchesText(node, needle)) return false;
  return true;
}

export function matchesManagementQuery(
  node: ManagedRequirementNode,
  query: ManagementQuery,
): boolean {
  if (query.phase !== "all" && node.chainStage.key !== query.phase) return false;
  return matchesNonPhase(node, query);
}

export function filterManagementNodes(
  nodes: readonly ManagedRequirementNode[],
  query: ManagementQuery,
): ManagedRequirementNode[] {
  return nodes.filter((node) => matchesManagementQuery(node, query));
}

export function managementStageCounts(
  nodes: readonly ManagedRequirementNode[],
  query: ManagementQuery,
): Record<ManagementStageFilter, number> {
  const counts = Object.fromEntries(
    MANAGEMENT_STAGE_FILTERS.map((filter) => [filter, 0]),
  ) as Record<ManagementStageFilter, number>;
  counts.unknown = 0;
  for (const node of nodes) {
    if (!matchesNonPhase(node, query)) continue;
    counts.all += 1;
    counts[node.chainStage.key] += 1;
  }
  return counts;
}

/** @deprecated use managementStageCounts. */
export const managementPhaseCounts = managementStageCounts;

export interface ManagementMetrics {
  epics: number;
  epicsBySource: Record<ManagementSource, number>;
  features: number;
  featuresWithoutIssue: number;
  devIssues: number;
  devIssuesDone: number;
  devIssuesInProgress: number;
  blocked: number;
}

export function managementMetrics(nodes: readonly ManagedRequirementNode[]): ManagementMetrics {
  const epicsBySource: Record<ManagementSource, number> = {
    research: 0,
    manual: 0,
    docs: 0,
    dev: 0,
    unknown: 0,
  };
  let features = 0;
  let featuresWithoutIssue = 0;
  let devIssues = 0;
  let devIssuesDone = 0;
  let blocked = 0;
  for (const epic of nodes) {
    epicsBySource[epic.sourceWorkbench] += 1;
    features += epic.children.length;
    for (const feature of epic.children) {
      devIssues += feature.devIssues.length;
      devIssuesDone += feature.devIssues.filter(isDoneDevIssue).length;
      if (feature.devIssues.length === 0 && feature.devState === "no_issue") {
        featuresWithoutIssue += 1;
      }
    }
    if (isBlockedNode(epic)) blocked += 1;
  }
  return {
    epics: nodes.length,
    epicsBySource,
    features,
    featuresWithoutIssue,
    devIssues,
    devIssuesDone,
    devIssuesInProgress: devIssues - devIssuesDone,
    blocked,
  };
}

export interface DevStageTrackItem {
  key: string;
  label: string;
  state: "done" | "current" | "upcoming";
}

/** The bound workflow's steps with done / current / upcoming relative to `statusKey`. */
export function devStageTrack(
  workflow: Pick<IssueWorkflow, "steps"> | null | undefined,
  statusKey: string,
  statusNames: Readonly<Record<string, string>>,
): DevStageTrackItem[] {
  if (!workflow) return [];
  const index = workflow.steps.findIndex((step) => step.status_key === statusKey);
  return workflow.steps.map((step, stepIndex) => ({
    key: step.status_key,
    label: statusNames[step.status_key] ?? step.status_key,
    state: index < 0 ? "upcoming" : stepIndex < index ? "done" : stepIndex === index ? "current" : "upcoming",
  }));
}

/** Initial status a new dev issue starts on in the project's bound workflow. */
export function devWorkflowStart(
  workflow: Pick<IssueWorkflow, "steps"> | null | undefined,
  statusNames: Readonly<Record<string, string>>,
): { key: string; label: string } {
  // A new dev issue is queued work, not a pool candidate: start on 待办 when
  // the workflow lists it so its handler starts the stage on creation. The
  // first column fallback stays for workflows that have no todo.
  const steps = workflow?.steps ?? [];
  const key = steps.some((step) => step.status_key === "todo")
    ? "todo"
    : workflowStartStatus(workflow ?? null);
  return { key, label: statusNames[key] ?? key };
}

export interface DevIssueDraft {
  title: string;
  description: string;
}

/** `YYYY-MM-DD` slice of an ISO timestamp, or '' when absent. */
export function shortDateTime(value: string | null | undefined): string {
  if (!value) return "";
  return value.slice(0, 10);
}

/** Default title and body for a dev issue created from a Feature/Story. */
export function devIssueDraft(
  feature: ManagedRequirementNode,
  epic: ManagedRequirementNode | null,
): DevIssueDraft {
  const row = feature.requirement;
  const lines = [
    `来源：Feature/Story ${row.id} ${row.title}`,
    `父 Epic：${epic ? `${epic.requirement.id} ${epic.requirement.title}` : "—"}`,
  ];
  if (row.prdRefs && row.prdRefs.length > 0) {
    lines.push(`PRD 条目：${row.prdRefs.join("、")}`);
  }
  return { title: row.title, description: lines.join("\n") };
}
