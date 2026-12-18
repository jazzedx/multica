"use client";

import { useMemo } from "react";
import { shiftCalendarDay } from "../../resources/activity-time";
import { useBoardDay } from "../use-board-day";
import { useNavigation } from "../../navigation";
import { parsePipelinePageSize } from "./pipeline-page-size";

const PRESET_DAYS = new Set([7, 30]);
export type PipelineDayCount = 7 | 30;
export type PipelineEventKind = "all" | "commit" | "merge";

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
  const perPage = parsePipelinePageSize(params.get("per_page"));
  const commitPage = Math.max(1, Number(params.get("commit_page")) || 1);
  const commitPerPage = parsePipelinePageSize(params.get("commit_per_page"));
  const typeParam = params.get("type");
  const eventKind: PipelineEventKind = typeParam === "commit" || typeParam === "merge" ? typeParam : "all";

  const daysParam = params.get("days");
  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value == null || value === "") next.delete(key);
      else next.set(key, value);
    }
    const scopeChange = "days" in patch || "repository" in patch || "per_page" in patch;
    if (patch.page == null && scopeChange) {
      next.delete("page");
    }
    const commitScopeChange = "days" in patch || "repository" in patch || "commit_per_page" in patch;
    if (patch.commit_page == null && commitScopeChange) {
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
    commitPerPage,
    eventKind,
    update,
  };
}
