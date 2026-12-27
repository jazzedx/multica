/**
 * The six research-workspace zones (overview → evidence → knowledge →
 * requirements → gaps → deliverables) and their `?zone=` URL mapping.
 *
 * The zone lives on the existing research-workbench URL (`?zone=`) instead of
 * new routes, so old deep links (`zone=output`, `zone=knowledge`,
 * `zone=materials`, `entry`, `category`) keep working.
 */

export type ResearchZoneId =
  | "overview"
  | "materials"
  | "knowledge"
  | "requirements"
  | "gaps"
  | "deliverables";

/** Which part of the rail a zone belongs to: entry, the three layers, or follow-up. */
export type ResearchZoneGroup = "entry" | "layers" | "followup";

export interface ResearchZoneDefinition {
  id: ResearchZoneId;
  group: ResearchZoneGroup;
}

/** Ordered zones shown by the zone rail. */
export const RESEARCH_ZONES: readonly ResearchZoneDefinition[] = [
  { id: "overview", group: "entry" },
  { id: "materials", group: "layers" },
  { id: "knowledge", group: "layers" },
  { id: "requirements", group: "layers" },
  { id: "gaps", group: "followup" },
  { id: "deliverables", group: "followup" },
];

/** Canonical `zone=` value written back to the URL for each zone. */
export const RESEARCH_ZONE_PARAMS: Readonly<Record<ResearchZoneId, string>> = {
  overview: "overview",
  materials: "materials",
  knowledge: "knowledge",
  requirements: "requirements",
  gaps: "gaps",
  deliverables: "deliverables",
};

/** Legacy `zone=` values and the zones they now select. */
const LEGACY_ZONE_PARAMS: Readonly<Record<string, ResearchZoneId>> = {
  output: "requirements",
};

export interface ResearchZoneResolution {
  zone: ResearchZoneId;
  /**
   * One-shot hand-off: only `?zone=materials&intake=material` opens the
   * material intake dialog on arrival. The workbench consumes `intake` from
   * the URL so a reload, close or submit never reopens it. Plain
   * `?zone=materials` lands on the materials zone without opening the dialog.
   */
  openDeliver: boolean;
}

export function researchZoneParam(zone: ResearchZoneId): string {
  return RESEARCH_ZONE_PARAMS[zone];
}

/**
 * Resolves the active zone from the workbench URL.
 *
 * - `entry` / `category` deep links always land on the knowledge zone (the
 *   workbench then locates the requested entry there).
 * - Old aliases (`output` → requirements) keep working.
 * - Unknown or missing values fall back to the overview.
 */
export function resolveResearchZone(searchParams: {
  zone?: string | null;
  entry?: string | null;
  category?: string | null;
  intake?: string | null;
}): ResearchZoneResolution {
  const entry = searchParams.entry?.trim() ?? "";
  const category = searchParams.category?.trim() ?? "";
  if (entry || category) return { zone: "knowledge", openDeliver: false };

  const raw = searchParams.zone?.trim() ?? "";
  if (!raw) return { zone: "overview", openDeliver: false };

  const zone = LEGACY_ZONE_PARAMS[raw] ?? (raw as ResearchZoneId);
  if (!Object.prototype.hasOwnProperty.call(RESEARCH_ZONE_PARAMS, zone)) {
    return { zone: "overview", openDeliver: false };
  }
  const intake = searchParams.intake?.trim() ?? "";
  return { zone, openDeliver: zone === "materials" && intake === "material" };
}

/**
 * Drops the one-shot `intake` hand-off param while keeping every other param
 * in its original order. Returns the query string without a leading `?`.
 */
export function stripResearchIntake(search: URLSearchParams | string): string {
  const params = new URLSearchParams(search);
  params.delete("intake");
  return params.toString();
}

/** True when the zone uses the knowledge workspace (directory + canvas). */
export function isKnowledgeWorkspaceZone(zone: ResearchZoneId): boolean {
  return zone === "knowledge";
}

/** Knowledge filter URL params (single source of truth). */
export const RESEARCH_KNOWLEDGE_STATUS_FILTERS = [
  "all",
  "pending",
  "confirmed",
  "conflict",
  "deprecated",
] as const;
export type ResearchKnowledgeStatusFilter =
  (typeof RESEARCH_KNOWLEDGE_STATUS_FILTERS)[number];

export const RESEARCH_KNOWLEDGE_CHANGE_FILTERS = ["all", "added", "revised"] as const;
export type ResearchKnowledgeChangeFilter =
  (typeof RESEARCH_KNOWLEDGE_CHANGE_FILTERS)[number];

export interface ResearchKnowledgeFilterState {
  status: ResearchKnowledgeStatusFilter;
  change: ResearchKnowledgeChangeFilter;
}

const LEGACY_STATUS_ALIASES: Readonly<Record<string, ResearchKnowledgeStatusFilter>> = {
  locked: "confirmed",
};

const LEGACY_CHANGE_ALIASES: Readonly<Record<string, ResearchKnowledgeChangeFilter>> = {
  added: "added",
  revised: "revised",
};

/**
 * Parse the knowledge filter URL params. Legacy single-value aliases keep
 * their confirmed contract and take precedence over `change`:
 * - locked → { status: "confirmed", change: "all" }
 * - added → { status: "all", change: "added" }
 * - revised → { status: "all", change: "revised" }
 * - pending / conflict / deprecated / all preserve the status and combine
 *   with a valid `change` param (default all)
 * - unknown filter values fall back to all/all
 * - unknown change values fall back to all
 */
export function parseKnowledgeFilterParams(
  filterRaw: string | null | undefined,
  changeRaw: string | null | undefined,
): ResearchKnowledgeFilterState {
  const rawFilter = (filterRaw ?? "").trim().toLowerCase();
  const rawChange = (changeRaw ?? "").trim().toLowerCase();
  if (LEGACY_STATUS_ALIASES[rawFilter]) {
    return { status: LEGACY_STATUS_ALIASES[rawFilter]!, change: "all" };
  }
  if (LEGACY_CHANGE_ALIASES[rawFilter]) {
    return { status: "all", change: LEGACY_CHANGE_ALIASES[rawFilter]! };
  }
  let status: ResearchKnowledgeStatusFilter = "all";
  if (rawFilter) {
    if (!(RESEARCH_KNOWLEDGE_STATUS_FILTERS as readonly string[]).includes(rawFilter)) {
      return { status: "all", change: "all" };
    }
    status = rawFilter as ResearchKnowledgeStatusFilter;
  }
  const change: ResearchKnowledgeChangeFilter = (
    RESEARCH_KNOWLEDGE_CHANGE_FILTERS as readonly string[]
  ).includes(rawChange)
    ? (rawChange as ResearchKnowledgeChangeFilter)
    : "all";
  return { status, change };
}

export function knowledgeFilterSearchParams(state: ResearchKnowledgeFilterState): {
  filter: string | null;
  change: string | null;
} {
  return {
    filter: state.status === "all" ? null : state.status,
    change: state.change === "all" ? null : state.change,
  };
}

/** `?gapView=` selects the gaps-zone view (`list` is the default and never written). */
export const GAP_VIEW_PARAMS = ["list", "outline"] as const;

export type GapViewKey = (typeof GAP_VIEW_PARAMS)[number];

export function parseGapViewParam(raw: string | null | undefined): GapViewKey | null {
  const value = raw?.trim().toLowerCase() ?? "";
  if (!value) return null;
  return (GAP_VIEW_PARAMS as readonly string[]).includes(value) ? (value as GapViewKey) : null;
}
