import { paths } from "@multica/core/paths";
import { defaultStorage } from "@multica/core/platform";
import type { Project, StorageAdapter } from "@multica/core/types";
import type { Requirement } from "../delivery-control/model";
import { fiveStageOfRequirement } from "./five-stage";
import { COCKPIT_COPY } from "./copy";
import {
  LINEAR_PIPELINE_NODES,
  isLinearPipelineStatus,
  linearPipelineNode,
} from "../linear-flow/pipeline-nodes";

export type WorkbenchId = "research" | "docs" | "dev";

export const WORKBENCH_IDS: readonly WorkbenchId[] = ["research", "docs", "dev"];

export type RequirementLifecycleState =
  | "candidate"
  | "analyzing"
  | "ready_for_dev"
  | "in_dev"
  | "released"
  | "retro_done"
  | "terminated"
  | "unknown";

const LIFECYCLE_LABELS: Readonly<Record<RequirementLifecycleState, string>> = {
  candidate: "候选",
  analyzing: "分析中",
  ready_for_dev: "可研发",
  in_dev: "研发中",
  released: "已发布",
  retro_done: "复盘完成",
  terminated: "已终止或已取消",
  unknown: "待识别",
};

const LIFECYCLE_STATES = Object.keys(LIFECYCLE_LABELS) as RequirementLifecycleState[];

/**
 * Additive projection fields from the requirement model (MULT-92). They are
 * optional here so the shell works before and after the lifecycle ticket
 * lands; when present they are the source of truth, otherwise the same
 * seven-state rules are derived from the issue status.
 */
export interface RequirementWorkbenchFields {
  lifecycle?: RequirementLifecycleState;
  lifecycleLabel?: string;
  workbenchSlices?: readonly WorkbenchId[];
  origin?: "pool" | "analysis_passed" | "direct_input";
  requirementType?: "标准" | "轻量";
}

export type WorkbenchRequirement = Requirement & RequirementWorkbenchFields;

export type WorkbenchStatusProjection =
  | { kind: "linear-node"; statusKey: string; node: (typeof LINEAR_PIPELINE_NODES)[keyof typeof LINEAR_PIPELINE_NODES]; lifecycle: RequirementLifecycleState }
  | { kind: "lifecycle"; lifecycle: RequirementLifecycleState }
  | { kind: "unknown"; statusKey: string; label: string };

/** MULT-237: explicit status projection used by the dev workbench and tests. */
export function workbenchStatusProjection(
  requirement: WorkbenchRequirement,
): WorkbenchStatusProjection {
  const statusKey = requirement.statusKey?.trim() ?? "";
  if (isLinearPipelineStatus(statusKey)) {
    const node = linearPipelineNode(statusKey);
    if (node) {
      return {
        kind: "linear-node",
        statusKey,
        node,
        lifecycle: node.lifecycle,
      };
    }
  }
  const lifecycle = requirementLifecycleState(requirement);
  if (lifecycle === "unknown") {
    return { kind: "unknown", statusKey, label: requirement.status?.trim() || "待识别" };
  }
  return { kind: "lifecycle", lifecycle };
}

export function projectRequirements(
  requirements: readonly Requirement[],
  projectId: string | null | undefined,
): WorkbenchRequirement[] {
  if (!projectId) return [];
  return requirements.filter(
    (row) => (row as WorkbenchRequirement).projectId === projectId,
  ) as WorkbenchRequirement[];
}

const DEV_STATUS_KEYS = new Set([
  // Unified v1.1 pipeline: from 开发中 through 待发布.
  "in_progress",
  "code_review",
  "biz_audit",
  "ready_to_release",
  // Unified eight-stage pipeline: from 开发/单元测试 through 人工审核.
  "stage_3",
  "stage_4",
  "stage_5",
  "stage_6",
  "stage_6_review",
  "station_6",
  "gate_6",
  "station_7",
  "gate_7",
  // Linear R&D pipeline nodes (MULT-237).
  "flow_design",
  "flow_design_review",
  "flow_dev",
  "flow_self_review",
  "flow_test",
  "flow_review",
  "flow_merge",
  "station_8",
  "gate_8",
  "station_9",
  "gate_9",
  "archive_summary",
  "archive_confirm",
]);

const ANALYSIS_STATUS_KEYS = new Set([
  "design_spec",
  "stage_2",
  "station_2",
  "gate_2",
  "station_3",
  "gate_3",
  "station_4",
  "gate_4",
  "station_5",
  "gate_5",
]);

const CANDIDATE_STATUS_KEYS = new Set([
  "stage_1",
  "backlog",
  "todo",
  "blocked",
  "station_1",
  "gate_1",
]);

const RELEASED_STATUS_KEYS = new Set([
  "stage_7",
  "released",
  "done",
]);

const RETRO_DONE_STATUS_KEYS = new Set(["stage_8"]);

const TERMINATED_NAME = /终止|取消/;
const RELEASED_NAME = /已发布/;

function isKnownLegacyStatusKey(statusKey: string): boolean {
  return (
    DEV_STATUS_KEYS.has(statusKey) ||
    ANALYSIS_STATUS_KEYS.has(statusKey) ||
    CANDIDATE_STATUS_KEYS.has(statusKey) ||
    RELEASED_STATUS_KEYS.has(statusKey) ||
    RETRO_DONE_STATUS_KEYS.has(statusKey) ||
    statusKey === "ready" ||
    statusKey === "released" ||
    statusKey === "archived" ||
    statusKey === "cancelled"
  );
}

export function requirementLifecycleState(
  requirement: WorkbenchRequirement,
): RequirementLifecycleState {
  const statusKey = requirement.statusKey?.trim() ?? "";
  // Linear pipeline nodes and genuinely unknown keys project explicitly, so an
  // upstream stale injection cannot override them.
  if (isLinearPipelineStatus(statusKey)) return linearPipelineNode(statusKey)?.lifecycle ?? "unknown";
  if (statusKey && !isKnownLegacyStatusKey(statusKey)) return "unknown";
  if (requirement.lifecycle && LIFECYCLE_STATES.includes(requirement.lifecycle)) {
    return requirement.lifecycle;
  }
  const status = requirement.status?.trim() ?? "";
  if (statusKey === "cancelled" || requirement.group === "terminal" || TERMINATED_NAME.test(status)) {
    return "terminated";
  }
  if (statusKey === "archived" || RETRO_DONE_STATUS_KEYS.has(statusKey)) return "retro_done";
  if (RELEASED_STATUS_KEYS.has(statusKey) || RELEASED_NAME.test(status)) return "released";
  if (requirement.requirementType === "轻量") return "in_dev";
  if (statusKey === "ready") return "ready_for_dev";
  if (DEV_STATUS_KEYS.has(statusKey)) return "in_dev";
  if (ANALYSIS_STATUS_KEYS.has(statusKey)) return "analyzing";
  if (CANDIDATE_STATUS_KEYS.has(statusKey)) return "candidate";
  if (!statusKey || requirement.group === "human") return "candidate";
  return "unknown";
}

export function requirementLifecycleLabel(requirement: WorkbenchRequirement): string {
  const statusKey = requirement.statusKey?.trim() ?? "";
  if (isLinearPipelineStatus(statusKey)) {
    return LIFECYCLE_LABELS[requirementLifecycleState(requirement)];
  }
  if (statusKey && !isKnownLegacyStatusKey(statusKey)) return LIFECYCLE_LABELS.unknown;
  if (requirement.lifecycleLabel) return requirement.lifecycleLabel;
  return LIFECYCLE_LABELS[requirementLifecycleState(requirement)];
}

/**
 * Workbench slices a requirement belongs to. Mirrors the lifecycle ticket:
 * research = candidate; docs = standard waiting for analysis or analyzing;
 * dev = ready_for_dev / in_dev / released / retro_done (and lightweight
 * requirements, which start at dev). Terminated rows enter no slice.
 */
export function requirementWorkbenchSlices(
  requirement: WorkbenchRequirement,
): WorkbenchId[] {
  const statusKey = requirement.statusKey?.trim() ?? "";
  const linear = isLinearPipelineStatus(statusKey);
  const unknown = Boolean(statusKey) && !linear && !isKnownLegacyStatusKey(statusKey);
  if (!linear && !unknown && Array.isArray(requirement.workbenchSlices)) {
    return [...requirement.workbenchSlices];
  }
  const state = requirementLifecycleState(requirement);
  if (state === "terminated") return [];
  const slices: WorkbenchId[] = [];
  const lightweight = requirement.requirementType === "轻量";
  if (state === "candidate") slices.push("research");
  if (!lightweight && (state === "candidate" || state === "analyzing")) slices.push("docs");
  if (
    state === "ready_for_dev" ||
    state === "in_dev" ||
    state === "released" ||
    state === "retro_done" ||
    state === "unknown"
  ) {
    slices.push("dev");
  }
  return slices;
}

export function sliceRequirements(
  requirements: readonly Requirement[],
  workbench: WorkbenchId,
): WorkbenchRequirement[] {
  return requirements.filter((row) =>
    requirementWorkbenchSlices(row as WorkbenchRequirement).includes(workbench),
  ) as WorkbenchRequirement[];
}

/** Label a requirement carries inside a workbench's slice view. */
export function workbenchSliceLabel(
  workbench: WorkbenchId,
  requirement: WorkbenchRequirement,
): string {
  const state = requirementLifecycleState(requirement);
  if (workbench === "dev" && state === "unknown") return "待识别节点";
  if (workbench === "docs" && state === "candidate") return "待分析";
  if (workbench === "research" && state === "candidate") return "候选";
  return requirementLifecycleLabel(requirement);
}

export function requirementOriginLabel(requirement: WorkbenchRequirement): string {
  const origin =
    requirement.origin ??
    (requirementWorkbenchSlices(requirement).includes("dev") ? "analysis_passed" : "pool");
  return COCKPIT_COPY.originLabels[origin];
}

export function requirementOrigin(
  requirement: WorkbenchRequirement,
): "pool" | "analysis_passed" | "direct_input" {
  return (
    requirement.origin ??
    (requirementWorkbenchSlices(requirement).includes("dev") ? "analysis_passed" : "pool")
  );
}

export interface WorkbenchUrlParams {
  project?: string | null;
  req?: string | null;
  /** Research workbench deep-link: locate one knowledge/OQ entry. */
  entry?: string | null;
  /** Research workbench deep-link: focus one knowledge category when no entry is selected. */
  category?: string | null;
  /** Research workbench deep-link: open one canvas zone (e.g. "output" for new candidates). */
  zone?: string | null;
  /** Evidence deep-link: focus one material (`MAT-NNN`) in the materials zone. */
  material?: string | null;
  /** Evidence deep-link: highlight one paragraph anchor (`p-NN`). */
  anchor?: string | null;
  /** Evidence deep-link: materials parse-state filter (`failed` etc.). */
  materialStatus?: string | null;
  /** Research workbench one-shot hand-off: only "material" opens the intake dialog once. */
  intake?: "material" | null;
  /** Knowledge deep-link: focus one knowledge page (`BP-003` etc.). */
  page?: string | null;
  /** Knowledge deep-link: knowledge zone view (`index` or `lint`). */
  knowledgeView?: string | null;
  /** Requirement deep-link: requirement zone view (`list` or `board`). */
  reqView?: string | null;
  /** Docs workbench deep-link: preselect one scenario (`prd` etc.). */
  scenario?: string | null;
  /** Docs workbench deep-link: confirmed requirement identifiers (`MULT-101,MULT-102`). */
  reqs?: string | null;
  /** Docs workbench deep-link: pending-confirmation subset of `reqs` (MULT-270). */
  reqPending?: string | null;
  /** Knowledge zone deep-link: 页面状态 filter (`pending` etc., legacy aliases accepted). */
  filter?: string | null;
  /** Knowledge zone deep-link: AI 变更 filter (`added` / `revised`). */
  change?: string | null;
  /** Docs workbench deep-link: initial view (`review` lands in focus review for the selected requirement). */
  docsView?: string | null;
  /** Gaps zone deep-link: `outline` opens the standard-outline coverage view. */
  gapView?: string | null;
  /** Knowledge review deep-link: highlight the latest extraction batch of one material (`MAT-NNN`). */
  extract?: string | null;
}

export const MATERIAL_URL_RE = /^MAT-\d{3,}$/;
export const KNOWLEDGE_PAGE_URL_RE = /^(BP|BR|TM|RL|PN|OQ)-\d{3,}$/;
export const KNOWLEDGE_VIEW_PARAMS = ["index", "lint", "review", "conflict"] as const;
export const REQUIREMENT_VIEW_PARAMS = ["list", "board"] as const;
export const DOCS_SCENARIO_URL_PARAMS = ["prd", "spec", "research", "meeting", "split"] as const;
export const DOCS_VIEW_URL_PARAMS = ["home", "review"] as const;
export const GAP_VIEW_PARAMS = ["list", "outline"] as const;
export type DocsViewKey = (typeof DOCS_VIEW_URL_PARAMS)[number];

/** Parse and normalize the docs workbench `docsView` URL param; invalid/empty returns null. */
export function parseDocsViewParam(raw: string | null | undefined): DocsViewKey | null {
  const value = raw?.trim().toLowerCase();
  return value && (DOCS_VIEW_URL_PARAMS as readonly string[]).includes(value)
    ? (value as DocsViewKey)
    : null;
}
export const REQUIREMENT_ID_LIST_RE = /^[A-Z][A-Z0-9]*-\d+(?:,[A-Z][A-Z0-9]*-\d+)*$/;
export type RequirementViewKey = (typeof REQUIREMENT_VIEW_PARAMS)[number];
export const ANCHOR_URL_RE = /^p-\d{2,}$/;
export const MATERIAL_STATUS_PARAMS = ["all", "failed", "parsing", "importing", "ready"] as const;
export const RESEARCH_INTAKE_PARAMS = ["material"] as const;

export interface ResearchWorkbenchTarget {
  entryId?: string | null;
  categoryKey?: string | null;
  zone?: string | null;
  /** One-shot hand-off: only "material" opens the material intake dialog on arrival. */
  intake?: "material" | null;
}

export const KNOWLEDGE_FILTER_URL_PARAMS = [
  "all",
  "pending",
  "confirmed",
  "conflict",
  "deprecated",
  "locked",
  "added",
  "revised",
] as const;
export const KNOWLEDGE_CHANGE_URL_PARAMS = ["all", "added", "revised"] as const;

/** Build a workbench URL with the shared shell params and optional locate params. */
export function workbenchUrl(
  slug: string,
  workbench: WorkbenchId,
  params: WorkbenchUrlParams = {},
): string {
  const base = paths.workspace(slug).cockpitWorkbench(workbench);
  const search = new URLSearchParams();
  const project = params.project?.trim();
  const req = params.req?.trim();
  const entry = params.entry?.trim();
  const category = params.category?.trim();
  const zone = params.zone?.trim();
  const material = params.material?.trim().toUpperCase();
  const anchor = params.anchor?.trim().toLowerCase();
  const materialStatus = params.materialStatus?.trim().toLowerCase();
  const page = params.page?.trim().toUpperCase();
  const knowledgeView = params.knowledgeView?.trim().toLowerCase();
  const reqView = params.reqView?.trim().toLowerCase();
  const scenario = params.scenario?.trim().toLowerCase();
  const reqs = params.reqs?.replace(/\s+/g, "").toUpperCase();
  const reqPendingRaw = params.reqPending?.replace(/\s+/g, "").toUpperCase() ?? "";
  const intake = params.intake?.trim().toLowerCase();
  const filter = params.filter?.trim().toLowerCase();
  const change = params.change?.trim().toLowerCase();
  const docsView = parseDocsViewParam(params.docsView);
  const gapView = params.gapView?.trim().toLowerCase();
  const extract = params.extract?.trim().toUpperCase();
  if (project) search.set("project", project);
  if (req) search.set("req", req);
  if (entry) search.set("entry", entry);
  if (category) search.set("category", category);
  if (zone) search.set("zone", zone);
  if (material && MATERIAL_URL_RE.test(material)) search.set("material", material);
  if (anchor && ANCHOR_URL_RE.test(anchor)) search.set("anchor", anchor);
  if (
    materialStatus &&
    (MATERIAL_STATUS_PARAMS as readonly string[]).includes(materialStatus)
  ) {
    search.set("materialStatus", materialStatus);
  }
  if (intake && (RESEARCH_INTAKE_PARAMS as readonly string[]).includes(intake)) {
    search.set("intake", intake);
  }
  if (page && KNOWLEDGE_PAGE_URL_RE.test(page)) search.set("page", page);
  if (knowledgeView && (KNOWLEDGE_VIEW_PARAMS as readonly string[]).includes(knowledgeView)) {
    search.set("knowledgeView", knowledgeView);
  }
  if (reqView && (REQUIREMENT_VIEW_PARAMS as readonly string[]).includes(reqView)) {
    search.set("reqView", reqView);
  }
  if (scenario && (DOCS_SCENARIO_URL_PARAMS as readonly string[]).includes(scenario)) {
    search.set("scenario", scenario);
  }
  if (reqs && REQUIREMENT_ID_LIST_RE.test(reqs)) {
    search.set("reqs", reqs);
    if (reqPendingRaw && REQUIREMENT_ID_LIST_RE.test(reqPendingRaw)) {
      const reqsSet = new Set(reqs.split(","));
      const pending = reqPendingRaw.split(",").filter((id) => reqsSet.has(id));
      if (pending.length > 0) search.set("reqPending", pending.join(","));
    }
  }
  if (filter && (KNOWLEDGE_FILTER_URL_PARAMS as readonly string[]).includes(filter)) {
    search.set("filter", filter);
  }
  if (change && (KNOWLEDGE_CHANGE_URL_PARAMS as readonly string[]).includes(change)) {
    search.set("change", change);
  }
  if (extract && MATERIAL_URL_RE.test(extract)) {
    search.set("extract", extract);
  }
  if (docsView) search.set("docsView", docsView);
  if (
    gapView &&
    gapView !== "list" &&
    (GAP_VIEW_PARAMS as readonly string[]).includes(gapView)
  ) {
    search.set("gapView", gapView);
  }
  const qs = search.toString();
  return qs ? `${base}?${qs}` : base;
}

export type LegacyCockpitEntry = "cockpit" | "delivery" | "omac" | "requirements-new";

/** Convert Next.js page searchParams into URLSearchParams for redirect helpers. */
export function searchParamsFromRecord(
  input: Record<string, string | string[] | undefined>,
): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (Array.isArray(value)) {
      for (const entry of value) params.append(key, entry);
    } else if (value !== undefined) {
      params.set(key, value);
    }
  }
  return params;
}

/**
 * Canonical target for the retired FDE entries. `view=engineering` maps to the
 * dev workbench, `view=business` (and no view) to research; `/omac` to dev;
 * `/delivery` (including `?tab=requirements`) and `/requirements/new` to
 * research. `project` / `req` are preserved, old view/tab params dropped.
 */
export function legacyCockpitRedirectTarget(
  slug: string,
  entry: LegacyCockpitEntry,
  search: URLSearchParams | string = "",
): string {
  const params =
    typeof search === "string"
      ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
      : search;
  let workbench: WorkbenchId = "research";
  if (entry === "omac") {
    workbench = "dev";
  } else if (entry === "cockpit" && params.get("view") === "engineering") {
    workbench = "dev";
  }
  return workbenchUrl(slug, workbench, {
    project: params.get("project"),
    req: params.get("req"),
  });
}

export type CockpitProjectState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "no-projects" }
  | { status: "select" }
  | { status: "restore"; project: Project }
  | { status: "unavailable"; projectId: string }
  | { status: "ready"; project: Project };

export interface CockpitProjectContextInput {
  projectParam: string | null;
  projects: readonly Project[];
  loading: boolean;
  error: boolean;
  lastProjectId: string | null;
}

/**
 * Resolve the shared `?project=` context:
 * - missing param + accessible last project → restore it into the URL;
 * - missing param + no accessible last → stay in "select project" (no content);
 * - no visible projects → creation empty state;
 * - param not in the visible list (private/unknown) → unavailable, no content.
 * Visibility itself comes from `listProjects`, which already filters private
 * projects to their members server-side.
 */
export function resolveCockpitProjectContext(
  input: CockpitProjectContextInput,
): CockpitProjectState {
  if (input.loading) return { status: "loading" };
  if (input.error) return { status: "error" };
  if (input.projects.length === 0) return { status: "no-projects" };
  const projectParam = input.projectParam?.trim() || null;
  if (projectParam) {
    const project = input.projects.find((entry) => entry.id === projectParam);
    return project ? { status: "ready", project } : { status: "unavailable", projectId: projectParam };
  }
  if (input.lastProjectId) {
    const last = input.projects.find((entry) => entry.id === input.lastProjectId);
    if (last) return { status: "restore", project: last };
  }
  return { status: "select" };
}

export function cockpitProjectPrefKey(savedGroupSlug: string): string {
  return `multica:cockpit:project:${savedGroupSlug}`;
}

export function readLastProjectId(
  savedGroupSlug: string,
  storage: Pick<StorageAdapter, "getItem"> = defaultStorage,
): string | null {
  try {
    const value = storage.getItem(cockpitProjectPrefKey(savedGroupSlug))?.trim();
    return value || null;
  } catch {
    return null;
  }
}

export function writeLastProjectId(
  savedGroupSlug: string,
  projectId: string,
  storage: Pick<StorageAdapter, "setItem"> = defaultStorage,
): void {
  try {
    storage.setItem(cockpitProjectPrefKey(savedGroupSlug), projectId);
  } catch {
    // A browser that refuses storage still keeps the URL context working.
  }
}

export function isRetroRequirement(requirement: WorkbenchRequirement): boolean {
  return fiveStageOfRequirement(requirement) === "retro";
}

export function workbenchEmptyCopy(workbench: WorkbenchId): { title: string; hint: string } {
  switch (workbench) {
    case "research":
      return { title: COCKPIT_COPY.researchEmptyTitle, hint: COCKPIT_COPY.researchEmptyHint };
    case "docs":
      return { title: COCKPIT_COPY.docsEmptyTitle, hint: COCKPIT_COPY.docsEmptyHint };
    case "dev":
      return { title: COCKPIT_COPY.devEmptyTitle, hint: COCKPIT_COPY.devEmptyHint };
  }
}
