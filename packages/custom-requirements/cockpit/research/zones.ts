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
