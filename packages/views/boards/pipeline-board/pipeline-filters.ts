"use client";

import { useMemo } from "react";
import { shiftCalendarDay } from "../../resources/activity-time";
import { useBoardDay } from "../use-board-day";
import { useNavigation } from "../../navigation";
import { parsePipelinePageSize } from "./pipeline-page-size";
import { DISPLAY_ORIGINS, type DisplayOrigin } from "./pipeline-board-model";

const PRESET_DAYS = new Set([1, 3, 7, 30]);
export type PipelineDayCount = 1 | 3 | 7 | 30;
export type PipelineOriginFilter = "all" | DisplayOrigin;
export const PIPELINE_ORIGIN_FILTERS: readonly PipelineOriginFilter[] = ["all", ...DISPLAY_ORIGINS];

function parseCalendarDate(dateStr: string | null) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  return date.toISOString().slice(0, 10) === dateStr ? dateStr : null;
}

export function usePipelineFilters() {
  const { today, calendar } = useBoardDay();
  const nav = useNavigation();
  const params = nav.searchParams;

  const repositoryId = params.get("repository") || null;
  const page = Math.max(1, Number(params.get("page")) || 1);
  // Both lists share one page size; the merge list pages with `page`, the
  // commit list with `commit_page`.
  const perPage = parsePipelinePageSize(params.get("per_page"));
  const commitPage = Math.max(1, Number(params.get("commit_page")) || 1);
  const originParam = params.get("origin");
  const originFilter: PipelineOriginFilter =
    PIPELINE_ORIGIN_FILTERS.find((value) => value === originParam && value !== "all") ?? "all";
  const author = params.get("author") || null;
  const groupByAuthor = params.get("group") === "author";

  const daysParam = params.get("days");
  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value == null || value === "") next.delete(key);
      else next.set(key, value);
    }
    const scopeChange = "days" in patch || "repository" in patch || "per_page" in patch || "origin" in patch || "author" in patch;
    if (patch.page == null && scopeChange) {
      next.delete("page");
    }
    // Both lists change size together, so a new size restarts both.
    if (patch.commit_page == null && (scopeChange || "per_page" in patch)) {
      next.delete("commit_page");
    }
    // Publish the new filters to links in the same input event: replaceSearch
    // updates the location snapshot synchronously, unlike a path replace.
    if (nav.replaceSearch) {
      nav.replaceSearch(next);
      return;
    }
    const search = next.toString();
    nav.replace(search ? `${nav.pathname}?${search}` : nav.pathname);
  };

  const start = parseCalendarDate(params.get("since"));
  const end = parseCalendarDate(params.get("until"));
  const custom = daysParam === "custom" && start && end && start <= end;
  const preset = PRESET_DAYS.has(Number(daysParam)) ? (Number(daysParam) as PipelineDayCount) : 7;
  const sinceDate = custom ? start : shiftCalendarDay(today, 1 - preset);
  const untilDate = custom ? end : today;
  const dayCount = (Date.parse(untilDate) - Date.parse(sinceDate)) / 86_400_000 + 1;
  const range = useMemo(() => calendar.range(sinceDate, untilDate), [calendar, sinceDate, untilDate]);
  const period = custom ? ("custom" as const) : (String(preset) as `${PipelineDayCount}`);

  return {
    repositoryId,
    calendar,
    dayCount,
    range,
    sinceDate,
    untilDate,
    period,
    page,
    perPage,
    commitPage,
    originFilter,
    author,
    groupByAuthor,
    update,
  };
}
