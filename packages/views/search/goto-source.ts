"use client";

import { useMemo } from "react";
import type { IconComponent } from "@multica/ui/icons";
import type { WorkspacePageKey } from "@multica/core/paths";
import {
  useFeatureEntries,
  useStableWorkspacePaths,
  type FeatureId,
  type ResolvedFeatureEntry,
} from "../feature-map";
import { scoreRow } from "./matching";

/**
 * The palette's "Go to" group, fed by the feature registry: every Boards row,
 * Settings tab, the feedback hub, member chat history and the rest, already
 * filtered for the viewer's role, guest access, flags and platform.
 *
 * One row per destination. A destination the Pages group already lists (same
 * href) stays a Pages row; the registry only lends it its current name and
 * keywords, legacy names included, so both groups answer the same words.
 */
export interface GotoEntry {
  id: FeatureId;
  name: string;
  /** One line under the name: what the screen is for. */
  purpose: string;
  /** Lower-cased search aliases (both languages, legacy names included). */
  keywords: string[];
  /** Lower-cased names of the space and panel section that hold the row. */
  places: string[];
  href: string;
  icon: IconComponent;
}

export interface GotoSource {
  /** Registry destinations the Pages group does not list, in registry order. */
  entries: GotoEntry[];
  /** Extra lower-cased aliases for the pages the Pages group does list. */
  pageKeywords: ReadonlyMap<WorkspacePageKey, readonly string[]>;
  /**
   * The registry icon of each listed page, so a Pages row shows the icon the
   * Boards panel and the feature map use for the same destination.
   */
  pageIcons: ReadonlyMap<WorkspacePageKey, IconComponent>;
}

/** At most this many Go to rows show, so issue and doc results stay in view. */
export const GOTO_ROW_LIMIT = 5;

const aliases = (entry: ResolvedFeatureEntry) => [
  ...new Set([entry.name, ...entry.keywords].map((word) => word.toLowerCase())),
];

const placeAliases = (entry: ResolvedFeatureEntry) =>
  [entry.spaceLabel, entry.sectionLabel].filter(Boolean).map((word) => word.toLowerCase());

/**
 * Splits resolved registry entries into Go to rows and Pages aliases.
 * `pageHrefs` maps each Pages row's href to its page key.
 */
export function buildGotoSource(
  entries: readonly ResolvedFeatureEntry[],
  pageHrefs: ReadonlyMap<string, WorkspacePageKey>,
): GotoSource {
  const rows: GotoEntry[] = [];
  const pageKeywords = new Map<WorkspacePageKey, string[]>();
  const pageIcons = new Map<WorkspacePageKey, IconComponent>();
  for (const entry of entries) {
    const page = pageHrefs.get(entry.href);
    if (page) {
      pageKeywords.set(page, [...(pageKeywords.get(page) ?? []), ...aliases(entry)]);
      if (!pageIcons.has(page)) pageIcons.set(page, entry.icon);
      continue;
    }
    rows.push({
      id: entry.id,
      name: entry.name,
      purpose: entry.purpose,
      keywords: aliases(entry),
      places: placeAliases(entry),
      href: entry.href,
      icon: entry.icon,
    });
  }
  return { entries: rows, pageKeywords, pageIcons };
}

/** A row found only through its space or section ranks below every own-word hit. */
const PLACE_SCORE = 10;

/**
 * Score a Go to row the way Pages rows are scored: name first, then aliases.
 * A row that matches on neither still answers to the space and panel section
 * that hold it, so typing "boards" lists boards whose own names do not say
 * "board" — after the rows that matched on their own words.
 */
export function scoreGotoEntry(entry: GotoEntry, q: string): number {
  const own = scoreRow(entry.name, entry.keywords, q);
  if (own > 0) return own;
  return q.length >= 2 && entry.places.some((place) => place.startsWith(q)) ? PLACE_SCORE : 0;
}

/** The Go to source for the current viewer, deduplicated against `pageKeys`. */
export function useGotoSource(pageKeys: readonly WorkspacePageKey[]): GotoSource {
  const entries = useFeatureEntries();
  const p = useStableWorkspacePaths();
  return useMemo(() => {
    const pageHrefs = new Map(pageKeys.map((key) => [p[key](), key] as const));
    return buildGotoSource(entries, pageHrefs);
  }, [entries, p, pageKeys]);
}
