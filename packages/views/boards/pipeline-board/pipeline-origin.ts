// @vitest-environment node

import type { OriginTotals } from "@multica/core/resources";
import { DISPLAY_ORIGINS, type DisplayOrigin } from "./pipeline-board-model";

export type OriginFilter = "all" | DisplayOrigin;
export const ORIGIN_FILTERS: readonly OriginFilter[] = ["all", ...DISPLAY_ORIGINS];

/**
 * One colour per displayed origin, shared by the chip, the legend and the
 * chart so a reader can follow a category across the board:
 *   multica    brand (the agent colour used for commits elsewhere) — via
 *              Multica, confirmed or inferred push evidence
 *   ai_outside warning: AI work that bypassed the platform
 *   other      neutral: no claim is made about these
 */
export const ORIGIN_STYLE: Record<DisplayOrigin, { chip: string; bar: string }> = {
  multica: { chip: "bg-brand/15 text-brand", bar: "bg-brand" },
  other: { chip: "bg-surface-hover text-muted-foreground", bar: "bg-muted-foreground/50" },
};

/**
 * Counts for the filter chips. `null` for every entry when the backend did
 * not report the window's origin totals, so the chips hide their numbers
 * instead of showing a wrong zero. The two families merge the raw evidence
 * buckets: Multica = confirmed + inferred; other = AI-outside + other.
 */
export function originFilterCounts(origin: OriginTotals | null): Record<OriginFilter, number | null> {
  if (!origin) return { all: null, multica: null, other: null };
  return {
    all: origin.scope,
    multica: origin.multica + origin.multica_inferred,
    other: origin.ai_outside + origin.other,
  };
}
