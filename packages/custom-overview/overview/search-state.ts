import { useCallback, useState } from "react";
import { useOptionalNavigation } from "@multica/views/navigation";

export type SearchUpdates = Record<string, string | null>;

/** The current query with `updates` applied; null removes a parameter. */
export function withSearch(current: URLSearchParams, updates: SearchUpdates): URLSearchParams {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(updates)) {
    if (value === null) next.delete(key);
    else next.set(key, value);
  }
  return next;
}

/**
 * Board state kept in the URL so reload, links and Back restore it. A "push"
 * adds a history entry (a drill-down step Back should undo); a "replace"
 * does not (a toggle). Hosts without navigation keep the state locally.
 */
export function useSearchState() {
  const navigation = useOptionalNavigation();
  const [local, setLocal] = useState(() => new URLSearchParams());
  const params = navigation?.searchParams ?? local;
  const update = useCallback((updates: SearchUpdates, mode: "push" | "replace") => {
    const next = withSearch(params, updates);
    if (!navigation) {
      setLocal(next);
      return;
    }
    const query = next.toString();
    const path = `${navigation.pathname}${query ? `?${query}` : ""}`;
    if (mode === "push") navigation.push(path);
    else navigation.replace(path);
  }, [navigation, params]);
  return { params, update };
}

/** Query parameters of the usage board's drill-down. */
export const USAGE_SEARCH = {
  project: "usage_project",
  issue: "usage_issue",
  roles: "usage_roles",
  days: "usage_days",
  breakdown: "usage_by",
} as const;

export const USAGE_RANGES = [7, 30, 90] as const;
const DEFAULT_DAYS = 30;

export interface UsageLocation {
  projectId: string | null;
  issueId: string | null;
  showRoles: boolean;
  days: number;
  breakdown: "project" | "agent" | "person";
}

/** Reads the drill-down from the URL; each level needs the one above it. */
export function readUsageLocation(params: URLSearchParams): UsageLocation {
  const projectId = params.get(USAGE_SEARCH.project) || null;
  const issueId = projectId ? params.get(USAGE_SEARCH.issue) || null : null;
  const days = Number(params.get(USAGE_SEARCH.days));
  return {
    projectId,
    issueId,
    showRoles: !!issueId && params.get(USAGE_SEARCH.roles) === "1",
    days: (USAGE_RANGES as readonly number[]).includes(days) ? days : DEFAULT_DAYS,
    breakdown: readBreakdown(params.get(USAGE_SEARCH.breakdown)),
  };
}

function readBreakdown(value: string | null): "project" | "agent" | "person" {
  if (value === "project" || value === "person") return value;
  return "agent";
}

/** Parameter updates that move the drill-down to `level`. */
export function usageLevelSearch(level: { projectId: string | null; issueId: string | null; showRoles: boolean }): SearchUpdates {
  return {
    [USAGE_SEARCH.project]: level.projectId,
    [USAGE_SEARCH.issue]: level.projectId ? level.issueId : null,
    [USAGE_SEARCH.roles]: level.projectId && level.issueId && level.showRoles ? "1" : null,
  };
}

export const usageDaysSearch = (days: number): SearchUpdates => ({
  [USAGE_SEARCH.days]: days === DEFAULT_DAYS ? null : String(days),
});

export const usageBreakdownSearch = (breakdown: "project" | "agent" | "person"): SearchUpdates => ({
  [USAGE_SEARCH.breakdown]: breakdown === "agent" ? null : breakdown,
});

/** Parameter of the mission selected in the mission board. */
export const MISSION_SEARCH = "mission";

/** Board-specific parameters to drop when leaving `view` for another board. */
export function boardSearchToDrop(next: string): string[] {
  const drop: string[] = [];
  if (next !== "usage") drop.push(...Object.values(USAGE_SEARCH));
  if (next !== "missions") drop.push(MISSION_SEARCH);
  return drop;
}
