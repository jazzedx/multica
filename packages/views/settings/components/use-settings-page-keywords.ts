"use client";

import { useCallback, useMemo } from "react";
import { FEATURE_ENTRIES, useFeatureKeywords, type FeatureId } from "../../feature-map";

/** Settings tab value → its feature registry entry. */
const FEATURE_BY_TAB = new Map<string, FeatureId>(
  FEATURE_ENTRIES.flatMap((item) =>
    item.target.kind === "settings" ? [[item.target.tab, item.id] as const] : [],
  ),
);

/**
 * Search keywords of each settings page, read from the feature registry:
 * the current language's plus the English and Simplified Chinese ones, so a
 * page is found by its old names and common words in either language.
 * Pages the registry does not list (device pages) have none.
 */
export function useSettingsPageKeywords(): (tab: string) => readonly string[] {
  const keywordsOf = useFeatureKeywords();
  const byTab = useMemo(
    () => new Map([...FEATURE_BY_TAB].map(([tab, id]) => [tab, keywordsOf(id)] as const)),
    [keywordsOf],
  );
  return useCallback((tab: string) => byTab.get(tab) ?? [], [byTab]);
}
