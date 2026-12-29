import type { WhatsNewRelease } from "./releases";

/**
 * Highlights of features this fork no longer has. Upstream's release data
 * stays untouched, since every upstream release edits it; the entry is left
 * out here instead.
 *
 * - `mention-tabs`: the @ menu lost its tabs when upstream #13305 was taken.
 */
const WITHDRAWN_HIGHLIGHTS: ReadonlySet<string> = new Set(["mention-tabs"]);

export function withoutUnavailableHighlights(
  releases: readonly WhatsNewRelease[],
  passwordAuth: boolean,
): WhatsNewRelease[] {
  return releases.map((release) => ({
    ...release,
    highlights: release.highlights.filter(
      (highlight) => !WITHDRAWN_HIGHLIGHTS.has(highlight.id)
        && !(passwordAuth && highlight.id === "two-step-verification"),
    ),
  }));
}
