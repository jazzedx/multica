import { calendarInZone, shiftCalendarDay } from "@multica/core/calendar";
import type {
  DashboardWorkload,
  DashboardWorkloadCodeStatus,
  DashboardWorkloadCost,
  DashboardWorkloadGranularity,
  DashboardWorkloadPerson,
  DashboardWorkloadProject,
  DashboardWorkloadProjectTrend,
  DashboardWorkloadTotals,
  DashboardWorkloadTrendPoint,
  DashboardWorkloadUsage,
} from "@multica/core/types";
import { estimateCost, formatUsd, isModelPriced } from "../../../runtimes/utils";

/**
 * Pure view model for the workload board and the weekly report.
 *
 * Every field comes straight from `GET /api/dashboard/workload`; nothing here
 * invents a number. The only derived values are rates and averages over those
 * counts, and each one is `null` — rendered as "—" — when its denominator is
 * zero, because "0%" and "nobody ran anything" are different statements.
 */

/**
 * How a reference cost is made up, mirroring the usage board's coverage:
 * `reported` is provider-charged only, `estimated` includes rate-table
 * estimates for tokens no provider priced, `partial` also has tokens on an
 * unpriced model, and `unknown` means nothing in the group could be priced.
 */
export type WorkloadCostCoverage = "reported" | "estimated" | "partial" | "unknown";

export interface WorkloadCostEstimate {
  /**
   * Reference cost in USD: provider-reported cost plus a rate-table estimate
   * for the uncosted tokens, priced per (provider, model) with the same
   * estimateCost the usage & cost board uses (参考费用).
   */
  estimatedCostUsd: number;
  costCoverage: WorkloadCostCoverage;
  /**
   * Usage records that carry a price — provider-reported, or estimated from
   * the rate table (including custom pricing) — and those that do not. The
   * board's 报价覆盖率 gauge reads these instead of the server's
   * provider-reported-only counts, so a model with a rate counts as priced.
   * Absent when the server sent no per-model usage rows.
   */
  pricedRecords?: number;
  unpricedRecords?: number;
  /** Tokens on records that no provider priced and no rate covers. */
  unpricedTokens?: number;
}

export const EMPTY_COST_ESTIMATE: WorkloadCostEstimate = { estimatedCostUsd: 0, costCoverage: "unknown" };

/** Project cost row enriched with its reference cost estimate. */
export interface WorkloadProjectCost extends DashboardWorkloadProject, WorkloadCostEstimate {}

export interface WorkloadRow extends DashboardWorkloadPerson, WorkloadCostEstimate {
  isUnattributed?: boolean;
  /** done / created, or null when this member requested nothing. */
  completion: number | null;
  /** Successful / resolved runs, or null without a measured outcome. */
  success: number | null;
  /** Only completed measurements contribute to the average on current servers. */
  avgRunSeconds: number | null;
  /** additions + deletions across merged PRs linked to this member's tasks. */
  lines: number;
  /** Lines authored in the connected repositories: commits plus merges. */
  codeLines: number;
  /** Distinct connected repositories the member committed to in the window. */
  codeRepos: number;
  /**
   * What the code columns read: the repository figure when the member authored
   * code there, otherwise the PR-linked figure, so a workspace with no linked
   * pull request is not reported as having written nothing.
   */
  displayLines: number;
  /** True when the member drove anything at all in the window. */
  active: boolean;
  /** One point per window day, oldest first. Always an array. */
  trend: DashboardWorkloadTrendPoint[];
  /** Priority-weighted scores: created, still done at cutoff, completed. */
  priorityScore: number;
  priorityScoreDone: number;
  priorityScoreCompleted: number;
}

export type WorkloadMetricKey =
  | "issues_created"
  | "issues_done"
  | "issues_completed"
  | "completion"
  | "comments"
  | "runs"
  | "tokens"
  /** Reference cost of the member's tokens, in USD. */
  | "estimatedCostUsd"
  | "lines"
  /** What the code column shows, so sorting matches the numbers in it. */
  | "displayLines"
  /** Repository code volume: commits, branch merges, lines, repositories. */
  | "commits"
  | "code_merges"
  | "codeLines"
  | "codeRepos"
  /** Priority-weighted contribution scores. */
  | "priorityScore"
  | "priorityScoreDone"
  | "priorityScoreCompleted";

type RunCounts = Pick<DashboardWorkloadPerson, "runs" | "runs_failed" | "runs_succeeded">;

function successRate({ runs, runs_failed, runs_succeeded }: RunCounts): number | null {
  if (runs_succeeded === undefined) return null;
  const resolved = runs_succeeded + runs_failed;
  return resolved > 0 && resolved <= runs ? Math.round((runs_succeeded / resolved) * 100) : null;
}

export function toWorkloadRow(
  person: DashboardWorkloadPerson,
  cost: WorkloadCostEstimate = EMPTY_COST_ESTIMATE,
): WorkloadRow {
  const completion = person.issues_created > 0
    ? Math.round((person.issues_done / person.issues_created) * 100)
    : null;
  const success = successRate(person);
  const timed = person.runs_timed ?? person.runs;
  const avgRunSeconds = timed > 0 && timed <= person.runs ? person.run_seconds / timed : null;
  const lines = person.additions + person.deletions;
  const codeLines = (person.code_additions ?? 0) + (person.code_deletions ?? 0);
  return {
    ...person,
    ...cost,
    completion,
    success,
    avgRunSeconds,
    lines,
    codeLines,
    codeRepos: person.code_repos ?? 0,
    displayLines: codeLines > 0 ? codeLines : lines,
    active: person.issues_created > 0 ||
      person.issues_assigned > 0 ||
      (person.issues_completed ?? 0) > 0 ||
      (person.issues_reopened ?? 0) > 0 ||
      (person.review_returns ?? 0) > 0 ||
      person.prs_merged > 0 ||
      person.cost_usd_ticks > 0 ||
      (person.priced_records ?? 0) > 0 ||
      (person.unpriced_records ?? 0) > 0 ||
      person.comments > 0 ||
      person.runs > 0 ||
      person.tokens > 0 ||
      lines > 0 ||
      codeLines > 0 ||
      (person.commits ?? 0) > 0,
    trend: person.remaining_trend ?? [],
    priorityScore: person.priority_score ?? 0,
    priorityScoreDone: person.priority_score_done ?? 0,
    priorityScoreCompleted: person.priority_score_completed ?? 0,
  };
}

export function workloadRows(
  people: readonly DashboardWorkloadPerson[],
  costByUser?: ReadonlyMap<string, WorkloadCostEstimate>,
): WorkloadRow[] {
  return people.map((person) => toWorkloadRow(person, costByUser?.get(person.user_id)));
}

/** `reported` + `estimated` stay distinct; any gap makes the whole partial. */
export function combineCostCoverage(a: WorkloadCostCoverage, b: WorkloadCostCoverage): WorkloadCostCoverage {
  if (a === "unknown") return b;
  if (b === "unknown") return a;
  if (a === "partial" || b === "partial") return "partial";
  if (a === "estimated" || b === "estimated") return "estimated";
  return "reported";
}

// Same rules as summarizeUsageRows on the usage board: provider-reported and
// estimated halves are priced with estimateCost, and a group whose unpriced
// tokens hit a model with no rate is "partial" (or "unknown" when nothing in
// it could be priced at all).
function foldUsageRows(rows: readonly DashboardWorkloadUsage[]): WorkloadCostEstimate {
  let estimatedCostUsd = 0;
  let reported = false;
  let estimated = false;
  let missing = false;
  let pricedRecords: number | undefined = 0;
  let unpricedRecords: number | undefined = 0;
  let unpricedTokens: number | undefined = 0;
  for (const row of rows) {
    const tokens = row.input_tokens + row.output_tokens + row.cache_read_tokens + row.cache_write_tokens;
    const unpriced =
      (row.uncosted_input_tokens ?? 0) +
      (row.uncosted_output_tokens ?? 0) +
      (row.uncosted_cache_read_tokens ?? 0) +
      (row.uncosted_cache_write_tokens ?? 0);
    if ((row.cost_usd_ticks ?? 0) > 0 || tokens > unpriced) reported = true;
    const pricedModel = isModelPriced(row.model, row.provider);
    if (unpriced > 0) {
      if (pricedModel) estimated = true;
      else missing = true;
    }
    if (unpriced > 0 || (row.cost_usd_ticks ?? 0) > 0) estimatedCostUsd += estimateCost(row);
    // Coverage counts a record as priced when the provider reported its cost
    // or the rate table prices its model — the same rule estimateCost uses.
    if (row.records === undefined || row.uncosted_records === undefined) {
      pricedRecords = undefined;
      unpricedRecords = undefined;
      unpricedTokens = undefined;
    } else if (pricedRecords !== undefined && unpricedRecords !== undefined && unpricedTokens !== undefined) {
      const uncostedRecords = row.uncosted_records;
      pricedRecords += row.records - uncostedRecords + (pricedModel ? uncostedRecords : 0);
      unpricedRecords += pricedModel ? 0 : uncostedRecords;
      unpricedTokens += pricedModel ? 0 : unpriced;
    }
  }
  const costCoverage: WorkloadCostCoverage =
    reported || estimated ? (missing ? "partial" : estimated ? "estimated" : "reported") : "unknown";
  return { estimatedCostUsd, costCoverage, pricedRecords, unpricedRecords, unpricedTokens };
}

export interface WorkloadCostEstimates {
  byUser: Map<string, WorkloadCostEstimate>;
  byProject: Map<string | null, WorkloadCostEstimate>;
  total: WorkloadCostEstimate;
}

/**
 * Fallback for a server that predates usage_by_model: it only carries the
 * provider-reported sum, so show that as a reported figure instead of a dash.
 */
function reportedEstimate(cost: DashboardWorkloadCost): WorkloadCostEstimate {
  const reported = (cost.cost_usd_ticks ?? 0) > 0 || (cost.priced_records ?? 0) > 0;
  return { estimatedCostUsd: costUsdOf(cost.cost_usd_ticks ?? 0), costCoverage: reported ? "reported" : "unknown" };
}

/**
 * Prices the workload's per-model usage rows the way the usage & cost board
 * does: provider-reported cost plus a rate-table estimate for the tokens the
 * provider did not price, summed per (provider, model). Rows are folded by
 * member (user id, "" for unattributed) and by project (null for no project),
 * so each total adds up across both axes.
 */
export function workloadCostEstimates(rows: readonly DashboardWorkloadUsage[]): WorkloadCostEstimates {
  const userRows = new Map<string, DashboardWorkloadUsage[]>();
  const projectRows = new Map<string | null, DashboardWorkloadUsage[]>();
  for (const row of rows) {
    const byUser = userRows.get(row.user_id) ?? [];
    byUser.push(row);
    userRows.set(row.user_id, byUser);
    const byProject = projectRows.get(row.project_id) ?? [];
    byProject.push(row);
    projectRows.set(row.project_id, byProject);
  }
  return {
    byUser: new Map([...userRows].map(([id, list]) => [id, foldUsageRows(list)])),
    byProject: new Map([...projectRows].map(([id, list]) => [id, foldUsageRows(list)])),
    total: foldUsageRows(rows),
  };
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
    const left = a[key] ?? null;
    const right = b[key] ?? null;
    if (left === null && right === null) return a.name.localeCompare(b.name);
    if (left === null) return 1;
    if (right === null) return -1;
    if (left === right) return a.name.localeCompare(b.name);
    return (left - right) * sign;
  });
}

export interface WorkloadSummary extends DashboardWorkloadTotals, WorkloadCostEstimate {
  /** done / created across the roster, null when nothing was requested. */
  completion: number | null;
  /** Successful / resolved runs, null without a measured outcome. */
  success: number | null;
  /** Distinct members with any activity. */
  activeMembers: number;
  /** additions + deletions. */
  lines: number;
  /** Lines authored in the connected repositories. */
  codeLines: number;
  /** Priority-weighted contribution scores folded from the visible rows. */
  priorityScore: number;
  priorityScoreDone: number;
  priorityScoreCompleted: number;
}

const measuredFields = [
  "issues_completed", "issues_carried", "issues_reopened", "review_returns",
  "runs_timed", "runs_unreported", "priced_records", "unpriced_records",
  "unpriced_tokens", "failed_tokens", "failed_cost_usd_ticks", "failed_priced_records",
] as const;
const emptyMeasures = Object.fromEntries(measuredFields.map((key) => [key, 0]));

/**
 * Workspace totals. Uses the server's own sum when it shipped one and folds
 * the visible rows otherwise, so a board that hides rows still carries a
 * self-consistent total.
 */
export function summarizeWorkload(
  rows: readonly WorkloadRow[],
  serverTotals?: DashboardWorkloadTotals,
): WorkloadSummary {
  let priorityScore = 0;
  let priorityScoreDone = 0;
  let priorityScoreCompleted = 0;
  let estimatedCostUsd = 0;
  let costCoverage: WorkloadCostCoverage = "unknown";
  const folded = rows.reduce<DashboardWorkloadTotals & { activeMembers: number }>(
    (acc, row) => {
      if (!row.isUnattributed) acc.members += 1;
      estimatedCostUsd += row.estimatedCostUsd ?? 0;
      costCoverage = combineCostCoverage(costCoverage, row.costCoverage ?? "unknown");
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
      for (const key of measuredFields) {
        if (row[key] === undefined) acc[key] = undefined;
        else if (acc[key] !== undefined) acc[key] += row[key];
      }
      acc.run_seconds += row.run_seconds;
      acc.tokens += row.tokens;
      acc.cost_usd_ticks += row.cost_usd_ticks;
      acc.prs_merged += row.prs_merged;
      acc.additions += row.additions;
      acc.deletions += row.deletions;
      acc.commits = (acc.commits ?? 0) + (row.commits ?? 0);
      acc.code_merges = (acc.code_merges ?? 0) + (row.code_merges ?? 0);
      acc.code_additions = (acc.code_additions ?? 0) + (row.code_additions ?? 0);
      acc.code_deletions = (acc.code_deletions ?? 0) + (row.code_deletions ?? 0);
      priorityScore += row.priorityScore;
      priorityScoreDone += row.priorityScoreDone;
      priorityScoreCompleted += row.priorityScoreCompleted;
      if (row.active && !row.isUnattributed) acc.activeMembers += 1;
      return acc;
    },
    {
      ...emptyMeasures,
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
      commits: 0,
      code_merges: 0,
      code_additions: 0,
      code_deletions: 0,
      activeMembers: 0,
    },
  );
  const totals = serverTotals ?? folded;
  return {
    ...totals,
    estimatedCostUsd,
    costCoverage,
    activeMembers: folded.activeMembers,
    priorityScore: serverTotals?.priority_score ?? priorityScore,
    priorityScoreDone: serverTotals?.priority_score_done ?? priorityScoreDone,
    priorityScoreCompleted: serverTotals?.priority_score_completed ?? priorityScoreCompleted,
    lines: totals.additions + totals.deletions,
    codeLines: (totals.code_additions ?? 0) + (totals.code_deletions ?? 0),
    completion: totals.issues_created > 0
      ? Math.round((totals.issues_done / totals.issues_created) * 100)
      : null,
    success: successRate(serverTotals ?? folded),
  };
}

/** Task status split of a roster or a summary, in the board's three buckets. */
export interface WorkloadStatusSplit {
  done: number;
  active: number;
  /** Created tasks that are neither done nor in flight — backlog and cancelled. */
  closed: number;
}

/**
 * The KPI card lines that say how the two period counts are measured: created
 * tasks by creation time, completed tasks by completion time, with the number
 * of tasks created earlier when there are any.
 */
export function workloadCreatedHint(
  createdCap: string,
  doneLabel: string,
  summary: Pick<WorkloadSummary, "issues_done">,
): string {
  return `${createdCap} · ${doneLabel} ${summary.issues_done}`;
}

export function workloadCompletedHint(
  completedCap: string,
  summary: Pick<WorkloadSummary, "issues_carried">,
  carriedLabel: (total: number) => string,
): string {
  const carried = summary.issues_carried;
  return carried && carried > 0 ? `${completedCap} · ${carriedLabel(carried)}` : completedCap;
}

/**
 * Folds created tasks into done / active / everything else. The remainder is
 * derived from `created` rather than counted per status so the three parts
 * always add back to the created total the KPI shows.
 */
export function statusSplit(summary: {
  issues_created: number;
  issues_done: number;
  issues_active: number;
}): WorkloadStatusSplit {
  const done = Math.max(0, summary.issues_done);
  const active = Math.max(0, summary.issues_active);
  const closed = Math.max(0, summary.issues_created - done - active);
  return { done, active, closed };
}

/**
 * Rows for the output ranking chart: members who drove anything, ordered by
 * tasks created, then completed, then name. A bar chart reads top-down, so the
 * heaviest producer leads.
 */
export function rankedOutputRows(rows: readonly WorkloadRow[]): WorkloadRow[] {
  return [...activeWorkloadRows(rows)].sort((a, b) => {
    if (a.issues_created !== b.issues_created) return b.issues_created - a.issues_created;
    if (a.issues_done !== b.issues_done) return b.issues_done - a.issues_done;
    return a.name.localeCompare(b.name);
  });
}

/** How many members the backlog trend plots. One line per identity, no more. */
export const TREND_SERIES_LIMIT = 8;

/**
 * Identity hues for the trend lines, in a fixed order from the plot's own
 * palette. Eight is the whole set: a ninth line would repeat a colour, so the
 * panel caps at eight and says so, instead of drawing two people in one hue.
 */
export const TREND_COLORS = [
  "var(--viz-aqua)",
  "var(--viz-blue)",
  "var(--viz-iris)",
  "var(--viz-amber)",
  "var(--viz-green)",
  "var(--viz-pink)",
  "var(--viz-red)",
  "var(--viz-muted)",
] as const;

export interface WorkloadTrendSeries {
  /** The series' data key: `__total__`, a project id, or `__no_project__`. */
  id: string;
  name: string;
  color: string;
}

export interface WorkloadTrendChart {
  series: WorkloadTrendSeries[];
  /** One row per day: `{ date, [seriesId]: remaining }`. */
  data: Array<Record<string, number | string>>;
  /** The largest remaining count plotted. */
  peak: number;
  /** Projects with open work in the window, plotted or not. */
  candidates: number;
}

/** The total line's series key; project keys are their ids. */
export const TREND_TOTAL_ID = "__total__";
export const TREND_NO_PROJECT_ID = "__no_project__";

export type WorkloadTrendGranularity = DashboardWorkloadGranularity;

export interface TrendAxis {
  ceiling: number;
  ticks: number[];
}

/**
 * Round count-axis ticks that use the plot's height: about five steps up to
 * the data peak, so a 60-peak series tops out at 60 instead of 100 and the
 * lines spread across the frame.
 */
export function trendAxisTicks(peak: number): TrendAxis {
  if (!Number.isFinite(peak) || peak <= 0) return { ceiling: 1, ticks: [0, 1] };
  const rough = peak / 5;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  let step = 10 * magnitude;
  for (const factor of [1, 2, 5, 10]) {
    if (factor * magnitude >= rough) {
      step = factor * magnitude;
      break;
    }
  }
  // Counts are whole numbers; never draw fractional ticks.
  step = Math.max(1, step);
  const ceiling = Math.ceil(peak / step) * step;
  const ticks: number[] = [];
  for (let value = 0; value <= ceiling; value += step) ticks.push(Math.round(value * 100) / 100);
  return { ceiling, ticks };
}

/**
 * X-axis tick indices for `count` buckets: every bucket when they fit, else
 * evenly spaced and always keeping both ends.
 */
export function trendXTickIndices(count: number, maxLabels: number): number[] {
  if (count <= 0) return [];
  const labels = Math.max(2, Math.min(count, maxLabels));
  if (labels >= count) return Array.from({ length: count }, (_, index) => index);
  const indices: number[] = [];
  for (let i = 0; i < labels; i++) {
    const index = Math.round((i * (count - 1)) / (labels - 1));
    if (indices[indices.length - 1] !== index) indices.push(index);
  }
  return indices;
}

/** X-axis label for a bucket date: `12-15` for a day, `14:00` for an hour. */
export function trendDateLabel(date: string, granularity: WorkloadTrendGranularity): string {
  return granularity === "hour" ? date.slice(11, 16) : date.slice(5);
}

/** Tooltip title for a bucket date: `12-15` for a day, `12-21 14:00` for an hour. */
export function trendDateTitle(date: string, granularity: WorkloadTrendGranularity): string {
  return granularity === "hour" ? `${date.slice(5, 10)} ${date.slice(11, 16)}` : date.slice(5);
}

function lastRemaining(trend: readonly DashboardWorkloadTrendPoint[]): number {
  const last = trend[trend.length - 1];
  return last ? last.remaining : 0;
}

/**
 * Builds the remaining-backlog chart from the workspace total and each
 * project's series.
 *
 * The total line always leads; the projects that finish the window with the
 * most open work follow, capped at the palette because a ninth hue would be a
 * repeat. Colour follows the project for as long as the plotted set stands.
 */
export function workloadTrendChart(
  input: {
    total: readonly DashboardWorkloadTrendPoint[];
    projects: readonly DashboardWorkloadProjectTrend[];
  },
  labels: { total: string; noProject: string },
  limit = TREND_SERIES_LIMIT,
): WorkloadTrendChart {
  const candidates = input.projects
    .filter((project) => (project.remaining_trend ?? []).some((point) => point.remaining > 0))
    .map((project) => {
      const trend = project.remaining_trend ?? [];
      return {
        id: project.project_id ?? TREND_NO_PROJECT_ID,
        name: project.name || labels.noProject,
        trend,
        last: lastRemaining(trend),
      };
    })
    .sort((a, b) => b.last - a.last || a.name.localeCompare(b.name));
  const plotted = candidates.slice(0, Math.max(0, Math.min(limit, TREND_COLORS.length)));
  const totalHasWork = input.total.some((point) => point.remaining > 0);

  if (!totalHasWork && plotted.length === 0) {
    return { series: [], data: [], peak: 0, candidates: candidates.length };
  }

  const dates = new Map<string, true>();
  for (const point of input.total) dates.set(point.date, true);
  for (const project of plotted) {
    for (const point of project.trend) dates.set(point.date, true);
  }
  const ordered = [...dates.keys()].sort();
  const totalByDate = new Map(input.total.map((point) => [point.date, point.remaining]));
  const data = ordered.map((date) => {
    const entry: Record<string, number | string> = { date, [TREND_TOTAL_ID]: totalByDate.get(date) ?? 0 };
    for (const project of plotted) {
      const point = project.trend.find((candidate) => candidate.date === date);
      entry[project.id] = point ? point.remaining : 0;
    }
    return entry;
  });
  const series: WorkloadTrendSeries[] = [
    { id: TREND_TOTAL_ID, name: labels.total, color: "var(--viz-ink)" },
    ...plotted.map((project, index) => ({
      id: project.id,
      name: project.name,
      color: TREND_COLORS[index % TREND_COLORS.length] ?? TREND_COLORS[0],
    })),
  ];
  let peak = 0;
  for (const row of data) {
    for (const item of series) {
      const value = Number(row[item.id] ?? 0);
      if (Number.isFinite(value) && value > peak) peak = value;
    }
  }
  return { series, data, peak, candidates: candidates.length };
}

/** The largest value of a metric, for scaling meters and bar widths. */
export function metricPeak(rows: readonly WorkloadRow[], key: WorkloadMetricKey): number {
  let peak = 0;
  for (const row of rows) {
    const value = row[key];
    if (typeof value === "number" && value > peak) peak = value;
  }
  return peak;
}

export function percentShare(value: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((value / total) * 100);
}

/**
 * Whether the repository code volume has figures worth showing. A workspace
 * with no connected repository, or one that did not answer, has no number to
 * show — the note explains which instead of a silent zero.
 */
export function workloadCodeVisible(
  rows: readonly WorkloadRow[],
  codeStatus: DashboardWorkloadCodeStatus | undefined,
): boolean {
  if (codeStatus !== "ok" && codeStatus !== "partial") return false;
  return rows.some((row) => (row.commits ?? 0) + (row.code_merges ?? 0) + row.codeLines + row.codeRepos > 0);
}

/** Why the code block has no figures to show, or null when it does. */
export type WorkloadCodeNote = "pending" | "none" | "project" | "unavailable" | "partial" | "truncated" | "empty";

/**
 * A partial block has two causes: a connected repository did not answer, or
 * every repository answered but at least one history stopped at the provider
 * page cap. The coverage pair tells them apart, so the note does not blame
 * repositories that were read.
 *
 * Repositories belong to the workspace, not to a project, so a project view
 * gets no code figures; it says so instead of claiming nothing is connected.
 */
export function workloadCodeNote(
  rows: readonly WorkloadRow[],
  codeStatus: DashboardWorkloadCodeStatus | undefined,
  coverage?: { connected: number; read: number },
  projectScoped = false,
): WorkloadCodeNote | null {
  if (codeStatus === "pending") return "pending";
  if (codeStatus === "none" || codeStatus === undefined) return projectScoped ? "project" : "none";
  if (codeStatus === "unavailable") return "unavailable";
  if (codeStatus === "partial") {
    return coverage && coverage.connected > 0 && coverage.read >= coverage.connected ? "truncated" : "partial";
  }
  return workloadCodeVisible(rows, codeStatus) ? null : "empty";
}

/**
 * Provider-reported spend in USD. `cost_usd_ticks` is the backend's fixed-point
 * unit (1e-10 USD per tick), the same scale `estimateCost` reads, so the
 * workload totals line up with the usage board's authoritative half.
 */
export function costUsdOf(ticks: number): number {
  return ticks / 10_000_000_000;
}

/** The same projection feeds the board, report preview and downloaded file. */
export function workloadSnapshot(data: DashboardWorkload, personId: string, unknownLabel: string) {
  const people = personId ? data.people.filter((row) => row.user_id === personId) : data.people;
  const usageRows = data.usage_by_model;
  const estimates = usageRows ? workloadCostEstimates(usageRows) : null;
  // Without the per-model breakdown, price what the server does carry: the
  // provider-reported sum (per person, project and in total).
  const byUser = estimates?.byUser ?? new Map<string, WorkloadCostEstimate>();
  if (!estimates) {
    for (const person of data.people) byUser.set(person.user_id, reportedEstimate(person));
    if (data.unattributed) byUser.set("", reportedEstimate(data.unattributed));
  }
  const rows = workloadRows(people, byUser);
  if (!personId && data.unattributed) {
    rows.push({
      ...toWorkloadRow({
        ...data.unattributed,
        member_id: "__unattributed__",
        user_id: "",
        name: unknownLabel,
        role: "",
        avatar_url: null,
        agents: 0,
      }, byUser.get("")),
      isUnattributed: true,
    });
  }
  const projects: WorkloadProjectCost[] | undefined = personId
    ? undefined
    : data.projects?.map((project) => ({
        ...project,
        ...(estimates
          ? (estimates.byProject.get(project.project_id) ?? EMPTY_COST_ESTIMATE)
          : reportedEstimate(project)),
      }));
  // The summary's reference cost is priced from the same usage rows, not by
  // merging row coverages: a member whose only usage has no rate reads
  // "unknown" alone but must still mark the team total "partial".
  const summary = summarizeWorkload(rows, personId ? undefined : data.totals);
  const summaryEstimate = estimates
    ? foldUsageRows(personId ? usageRows!.filter((row) => row.user_id === personId) : usageRows!)
    : null;
  return {
    rows,
    summary: summaryEstimate ? { ...summary, ...summaryEstimate } : summary,
    projects,
    daily: data.daily ?? [],
    projectTrends: personId ? [] : (data.project_trends ?? []),
    // Older servers omit the bucket size; a daily series is the default.
    granularity: data.granularity ?? "day",
    // Why the code block is empty matters: an unconnected workspace has no
    // number to show, and saying so beats a silent zero.
    codeStatus: data.code_status ?? "none",
    // Connected repositories versus the ones that answered. A board that read
    // one of three repositories shows its figures plus the gap, so a member
    // with no commits reads as "not in that repository" rather than "did
    // nothing".
    codeCoverage: {
      connected: data.code_repos_connected ?? 0,
      read: data.code_repos_read ?? 0,
    },
    // The code figures come from the server cache; its whole-hour refresh
    // time is what the board shows, not the moment the page was opened.
    codeRefreshedAt: data.code_refreshed_at ?? null,
  };
}

/**
 * The reference cost (参考费用) the way the usage & cost board shows it: a
 * dash when nothing could be priced, "<$0.01" for a sub-cent figure, and
 * formatUsd otherwise.
 */
export function referenceCost(cost: WorkloadCostEstimate): string {
  if (cost.costCoverage === "unknown") return "—";
  if (cost.estimatedCostUsd > 0 && cost.estimatedCostUsd < 0.01) return "<$0.01";
  return formatUsd(cost.estimatedCostUsd);
}

/** A reported zero is meaningful. An unpriced record has no dollar amount. */
export function reportedCost(cost: DashboardWorkloadCost, failed = false): string {
  const ticks = failed ? cost.failed_cost_usd_ticks : cost.cost_usd_ticks;
  const records = failed ? cost.failed_priced_records : cost.priced_records;
  if (ticks === undefined || (ticks === 0 && !records)) return "—";
  const amount = costUsdOf(ticks);
  if (amount > 0 && amount < 0.01) return "<$0.01";
  return "$" + amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export interface ReportDates {
  fromDate: string;
  toDate: string;
}

/** Monday through today, or the last complete Monday through Sunday. */
export function reportWeek(today: string, previous = false): ReportDates {
  const offset = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7;
  const monday = shiftCalendarDay(today, -offset);
  return previous
    ? { fromDate: shiftCalendarDay(monday, -7), toDate: shiftCalendarDay(monday, -1) }
    : { fromDate: monday, toDate: today };
}

/**
 * First of the month through today, or the whole previous month. Like
 * `reportWeek`, `previous` picks the complete range that ended just before
 * the current one.
 */
export function reportMonth(today: string, previous = false): ReportDates {
  const first = today.slice(0, 8) + "01";
  if (!previous) return { fromDate: first, toDate: today };
  const last = shiftCalendarDay(first, -1);
  return { fromDate: last.slice(0, 8) + "01", toDate: last };
}

function isoDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** Inclusive calendar inputs become [start, next midnight) in the viewer's zone. */
export function reportRange(
  fromDate: string,
  toDate: string,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  today?: string,
): { from: string; to: string } | null {
  if (!isoDay(fromDate) || !isoDay(toDate) || fromDate > toDate ||
      (today && toDate > today) || toDate > shiftCalendarDay(fromDate, 364)) return null;
  const calendar = calendarInZone(timeZone);
  const { since, until } = calendar.range(fromDate, toDate);
  if (calendar.date(Date.parse(since)) !== fromDate || calendar.date(Date.parse(until) - 1) !== toDate) return null;
  return { from: since, to: until };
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

/** Priority weights, mirrored from the server so a task's value reads the same. */
export const PRIORITY_WEIGHTS: Record<string, number> = {
  urgent: 5,
  high: 4,
  medium: 3,
  low: 2,
  none: 1,
};

export function priorityWeight(priority: string | null | undefined): number {
  return PRIORITY_WEIGHTS[priority ?? "none"] ?? 1;
}

/** One task's value row for the task-value list. */
export interface TaskValueRow {
  id: string;
  identifier: string;
  title: string;
  status: string;
  priority: string;
  weight: number;
  owner: string;
  updatedAt: string;
}

/** The most recently updated tasks across the roster, richest first. */
export function taskValueRows(rows: readonly WorkloadRow[], limit = 8): TaskValueRow[] {
  const tasks: TaskValueRow[] = [];
  for (const row of rows) {
    for (const issue of row.recent_issues ?? []) {
      tasks.push({
        id: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        status: issue.status,
        priority: issue.priority ?? "none",
        weight: issue.priority_weight ?? priorityWeight(issue.priority),
        owner: row.name,
        updatedAt: issue.updated_at,
      });
    }
  }
  return tasks
    .sort((a, b) => b.weight - a.weight || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

export type { DashboardWorkload };
