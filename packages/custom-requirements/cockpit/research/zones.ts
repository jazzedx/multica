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
   * `zone=materials` is the docs-workbench "add material" hand-off: it still
   * opens the material intake dialog once on arrival.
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
  return { zone, openDeliver: zone === "materials" };
}

/** True when the zone reuses the existing knowledge/evidence workbench canvas. */
export function isResearchLayerZone(zone: ResearchZoneId): boolean {
  return zone === "materials" || zone === "knowledge";
}

/**
 * `?filter=` mirrors the knowledge canvas change filter so a zone link and its
 * filter survive a reload. `zone=knowledge` without a filter keeps the legacy
 * docs-workbench hand-off (focus pending review).
 */
export const RESEARCH_ZONE_FILTERS = [
  "all",
  "pending",
  "added",
  "revised",
  "conflict",
  "locked",
  "deprecated",
] as const;

export type ResearchZoneFilter = (typeof RESEARCH_ZONE_FILTERS)[number];

export function parseResearchZoneFilter(raw: string | null | undefined): ResearchZoneFilter | null {
  const value = raw?.trim() ?? "";
  if (!value) return null;
  return (RESEARCH_ZONE_FILTERS as readonly string[]).includes(value)
    ? (value as ResearchZoneFilter)
    : null;
}

/** `?gapView=` selects the gaps-zone view (`list` is the default and never written). */
export const GAP_VIEW_PARAMS = ["list", "outline"] as const;

export type GapViewKey = (typeof GAP_VIEW_PARAMS)[number];

export function parseGapViewParam(raw: string | null | undefined): GapViewKey | null {
  const value = raw?.trim().toLowerCase() ?? "";
  if (!value) return null;
  return (GAP_VIEW_PARAMS as readonly string[]).includes(value) ? (value as GapViewKey) : null;
}
