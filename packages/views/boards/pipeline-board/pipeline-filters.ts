"use client";

import {
  localCalendarDayRange,
  shiftCalendarDay,
  todayInTz,
} from "../../resources/activity-time";
import { useViewingTimezone } from "../../common/use-viewing-timezone";
import { useNavigation } from "../../navigation";
import { parsePipelinePageSize } from "./pipeline-page-size";

const PRESET_DAYS = new Set([7, 30]);
export type PipelineDayCount = 7 | 30;
export type PipelineEventKind = "all" | "commit" | "merge";

function parseCalendarDate(dateStr: string | null) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  return Number.isNaN(date.getTime()) ? null : dateStr;
}

export function usePipelineFilters() {
  const viewTZ = useViewingTimezone();
  const nav = useNavigation();
  const params = nav.searchParams;

  const repositoryId = params.get("repository") || null;
  const page = Math.max(1, Number(params.get("page")) || 1);
  const perPage = parsePipelinePageSize(params.get("per_page"));
  const typeParam = params.get("type");
  const eventKind: PipelineEventKind =
    typeParam === "commit" || typeParam === "merge" ? typeParam : "all";

  const daysParam = params.get("days");
  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value == null || value === "") next.delete(key);
      else next.set(key, value);
    }
    const scopeChange =
      patch.days != null || patch.repository != null || patch.per_page != null;
    if (patch.page == null && scopeChange) {
      next.delete("page");
    }
    const search = next.toString();
    nav.replace(search ? `${nav.pathname}?${search}` : nav.pathname);
  };

  let dayCount: PipelineDayCount = 30;
  let sinceDate: string;
  let untilDate: string;
  let range: { since: string; until: string };

  if (daysParam === "custom") {
    const since = parseCalendarDate(params.get("since"));
    const until = parseCalendarDate(params.get("until"));
    if (since && until && since <= until) {
      range = localCalendarDayRange(since, until);
      sinceDate = since;
      untilDate = until;
      const [sy, sm, sd] = since.split("-").map(Number);
      const [ey, em, ed] = until.split("-").map(Number);
      const span =
        Math.floor(
          (Date.UTC(ey ?? 1970, (em ?? 1) - 1, ed ?? 1) -
            Date.UTC(sy ?? 1970, (sm ?? 1) - 1, sd ?? 1)) /
            86_400_000,
        ) + 1;
      dayCount = (span <= 30 ? span : 30) as PipelineDayCount;
    } else {
      untilDate = todayInTz(viewTZ);
      sinceDate = shiftCalendarDay(untilDate, -6);
      range = localCalendarDayRange(sinceDate, untilDate);
    }
  } else {
    const parsed = Number(daysParam);
    dayCount = (PRESET_DAYS.has(parsed) ? parsed : 30) as PipelineDayCount;
    untilDate = todayInTz(viewTZ);
    sinceDate = shiftCalendarDay(untilDate, -(dayCount - 1));
    range = localCalendarDayRange(sinceDate, untilDate);
  }

  const period =
    daysParam === "custom" ? ("custom" as const) : (String(dayCount) as `${PipelineDayCount}`);

  return {
    repositoryId,
    dayCount,
    range,
    sinceDate,
    untilDate,
    period,
    page,
    perPage,
    eventKind,
    update,
  };
}