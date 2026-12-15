import type {
  DashboardWorkload,
  DashboardWorkloadPerson,
  DashboardWorkloadTotals,
} from "@multica/core/types";

/**
 * Pure view model for the workload board and the weekly report.
 *
 * Every field comes straight from `GET /api/dashboard/workload`; nothing here
 * invents a number. The only derived values are rates and averages over those
 * counts, and each one is `null` — rendered as "—" — when its denominator is
 * zero, because "0%" and "nobody ran anything" are different statements.
 */

export interface WorkloadRow extends DashboardWorkloadPerson {
  /** done / created, or null when this member requested nothing. */
  completion: number | null;
  /** Successful / resolved runs, or null without a measured outcome. */
  success: number | null;
  /** run_seconds / runs, or null when nothing ran. */
  avgRunSeconds: number | null;
  /** additions + deletions across merged PRs. */
  lines: number;
  /** True when the member drove anything at all in the window. */
  active: boolean;
}

export type WorkloadMetricKey =
  | "issues_created"
  | "issues_done"
  | "completion"
  | "comments"
  | "runs"
  | "tokens"
  | "lines";

type RunCounts = Pick<DashboardWorkloadPerson, "runs" | "runs_failed" | "runs_succeeded">;

function successRate({ runs, runs_failed, runs_succeeded }: RunCounts): number | null {
  if (runs_succeeded === undefined) return null;
  const resolved = runs_succeeded + runs_failed;
  return resolved > 0 && resolved <= runs ? Math.round((runs_succeeded / resolved) * 100) : null;
}

export function toWorkloadRow(person: DashboardWorkloadPerson): WorkloadRow {
  const completion = person.issues_created > 0
    ? Math.round((person.issues_done / person.issues_created) * 100)
    : null;
  const success = successRate(person);
  const avgRunSeconds = person.runs > 0 ? person.run_seconds / person.runs : null;
  const lines = person.additions + person.deletions;
  return {
    ...person,
    completion,
    success,
    avgRunSeconds,
    lines,
    active: person.issues_created > 0 ||
      person.comments > 0 ||
      person.runs > 0 ||
      person.tokens > 0 ||
      lines > 0,
  };
}

export function workloadRows(people: readonly DashboardWorkloadPerson[]): WorkloadRow[] {
  return people.map(toWorkloadRow);
}

/**
 * Sorts a copy of the roster. `completion` and other nullable metrics sort
 * their nulls last in both directions: an empty row must never lead a board
 * because "—" compared as -1 in a descending sort.
 */
export function sortWorkloadRows(
  rows: readonly WorkloadRow[],
  key: WorkloadMetricKey,
  direction: "asc" | "desc" = "desc",
): WorkloadRow[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = a[key];
    const right = b[key];
    if (left === null && right === null) return a.name.localeCompare(b.name);
    if (left === null) return 1;
    if (right === null) return -1;
    if (left === right) return a.name.localeCompare(b.name);
    return (left - right) * sign;
  });
}

export interface WorkloadSummary extends DashboardWorkloadTotals {
  /** done / created across the roster, null when nothing was requested. */
  completion: number | null;
  /** Successful / resolved runs, null without a measured outcome. */
  success: number | null;
  /** Distinct members with any activity. */
  activeMembers: number;
  /** additions + deletions. */
  lines: number;
}

/**
 * Workspace totals. Uses the server's own sum when it shipped one and folds
 * the visible rows otherwise, so a board that hides rows still carries a
 * self-consistent total.
 */
export function summarizeWorkload(
  rows: readonly WorkloadRow[],
  serverTotals?: DashboardWorkloadTotals,
): WorkloadSummary {
  const folded = rows.reduce<DashboardWorkloadTotals & { activeMembers: number }>(
    (acc, row) => {
      acc.members += 1;
      acc.issues_created += row.issues_created;
      acc.issues_done += row.issues_done;
      acc.issues_active += row.issues_active;
      acc.issues_assigned += row.issues_assigned;
      acc.comments += row.comments;
      acc.runs += row.runs;
      acc.runs_failed += row.runs_failed;
      for (const key of ["runs_succeeded", "runs_cancelled", "runs_queued", "runs_running"] as const) {
        if (row.runs > 0 && row[key] === undefined) acc[key] = undefined;
        else if (acc[key] !== undefined) acc[key] += row[key] ?? 0;
      }
      acc.run_seconds += row.run_seconds;
      acc.tokens += row.tokens;
      acc.cost_usd_ticks += row.cost_usd_ticks;
      acc.prs_merged += row.prs_merged;
      acc.additions += row.additions;
      acc.deletions += row.deletions;
      if (row.active) acc.activeMembers += 1;
      return acc;
    },
    {
      members: 0,
      issues_created: 0,
      issues_done: 0,
      issues_active: 0,
      issues_assigned: 0,
      comments: 0,
      runs: 0,
      runs_failed: 0,
      runs_succeeded: 0,
      runs_cancelled: 0,
      runs_queued: 0,
      runs_running: 0,
      run_seconds: 0,
      tokens: 0,
      cost_usd_ticks: 0,
      prs_merged: 0,
      additions: 0,
      deletions: 0,
      activeMembers: 0,
    },
  );
  const totals = serverTotals ? { ...folded, ...serverTotals } : folded;
  return {
    ...totals,
    activeMembers: folded.activeMembers,
    lines: totals.additions + totals.deletions,
    completion: totals.issues_created > 0
      ? Math.round((totals.issues_done / totals.issues_created) * 100)
      : null,
    success: successRate(serverTotals ?? folded),
  };
}

/** The largest value of a metric, for scaling meters and bar widths. */
export function metricPeak(rows: readonly WorkloadRow[], key: WorkloadMetricKey): number {
  let peak = 0;
  for (const row of rows) {
    const value = row[key];
    if (value !== null && value > peak) peak = value;
  }
  return peak;
}

export function percentShare(value: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((value / total) * 100);
}

/**
 * Provider-reported spend in USD. `cost_usd_ticks` is the backend's fixed-point
 * unit (1e-10 USD per tick), the same scale `estimateCost` reads, so the
 * workload totals line up with the usage board's authoritative half.
 */
export function costUsdOf(ticks: number): number {
  return ticks / 10_000_000_000;
}

/** First day of the report range in the viewer's zone, as YYYY-MM-DD. */
export function reportDateInput(instant: Date): string {
  const year = instant.getFullYear();
  const month = String(instant.getMonth() + 1).padStart(2, "0");
  const day = String(instant.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Turns the two `<input type="date">` values into the RFC3339 instants the
 * endpoint expects. The end date is inclusive for the reader, so it is sent as
 * the last millisecond of that local day; otherwise a one-day report would
 * cover an empty slice. Returns null for an invalid or inverted pair so the
 * caller can keep the button disabled instead of asking the server.
 */
export function reportRange(fromDate: string, toDate: string): { from: string; to: string } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) return null;
  const start = dateAtMidnight(fromDate);
  const end = dateAtMidnight(toDate);
  if (!start || !end) return null;
  end.setHours(23, 59, 59, 999);
  if (end.getTime() < start.getTime()) return null;
  return { from: start.toISOString(), to: end.toISOString() };
}

/**
 * Parses YYYY-MM-DD into a local midnight Date, or null when the day does not
 * exist. `new Date(2026, 1, 31)` silently rolls into March, so the round trip
 * is checked and a fabricated day is rejected rather than aggregated into a
 * report the reader never asked for.
 */
function dateAtMidnight(value: string): Date | null {
  const parts = value.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (Number.isNaN(date.getTime())) return null;
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

/** Default report window: the seven calendar days ending today, inclusive. */
export function defaultReportRange(now: Date): { fromDate: string; toDate: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  return { fromDate: reportDateInput(start), toDate: reportDateInput(now) };
}

/** Rows worth showing in a leaderboard: members who drove anything. */
export function activeWorkloadRows(rows: readonly WorkloadRow[]): WorkloadRow[] {
  return rows.filter((row) => row.active);
}

/** Total tokens across the roster, 0 when nothing was reported. */
export function workloadTokenTotal(rows: readonly WorkloadRow[]): number {
  return rows.reduce((sum, row) => sum + row.tokens, 0);
}

/**
 * Picks the members a report leads with. A board ranks by output, but a report
 * should not shame a quiet week: this returns the top `limit` by completed
 * tasks, ties broken by tokens, and is only used for the narrative section.
 */
export function topContributors(rows: readonly WorkloadRow[], limit = 3): WorkloadRow[] {
  return sortWorkloadRows(activeWorkloadRows(rows), "issues_done", "desc").slice(0, limit);
}

export type { DashboardWorkload };
