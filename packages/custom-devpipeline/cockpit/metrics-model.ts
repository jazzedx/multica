import type { StageState } from "./stage-model";

/**
 * Metrics for the pipeline cockpit.
 *
 * Every number is derived from issues already in the pipeline's columns. The
 * cycle time is an approximation and says so in the UI: the platform records
 * no "entered the terminal column" timestamp, so the last update of a
 * delivered issue stands in for it.
 */

export interface MetricIssue {
  id: string;
  state: StageState;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineMetrics {
  /** Issues in a pipeline column that is not the terminal one. */
  active: number;
  /** Issues with an agent run going right now. */
  aiRunning: number;
  /** Issues on a gate column, waiting for a person. */
  waitingHuman: number;
  /** Delivered issues whose last update falls on the viewer's today. */
  deliveredToday: number;
  /** Every delivered issue, the sample the median cycle comes from. */
  deliveredTotal: number;
  /** Median of `updatedAt − createdAt` over delivered issues; null when unknown. */
  medianCycleMs: number | null;
}

export interface DurationParts {
  days: number;
  hours: number;
  minutes: number;
}

/** Median of a sample; null when the sample is empty. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Whole days, hours and minutes of a duration; a negative one reads as zero. */
export function splitDuration(ms: number): DurationParts {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  const minutes = Math.floor(total / 60_000);
  return {
    days: Math.floor(minutes / (60 * 24)),
    hours: Math.floor(minutes / 60) % 24,
    minutes: minutes % 60,
  };
}

function parseTime(value: string): number | null {
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

function isSameLocalDay(time: number, now: Date): boolean {
  const date = new Date(time);
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

export function buildPipelineMetrics(
  issues: readonly MetricIssue[],
  runningIssueIds: ReadonlySet<string>,
  now: Date,
): PipelineMetrics {
  let active = 0;
  let aiRunning = 0;
  let waitingHuman = 0;
  let deliveredToday = 0;
  let deliveredTotal = 0;
  const cycles: number[] = [];

  for (const issue of issues) {
    if (runningIssueIds.has(issue.id)) aiRunning += 1;
    if (issue.state === "waiting") waitingHuman += 1;
    if (issue.state !== "done") {
      active += 1;
      continue;
    }
    deliveredTotal += 1;
    const created = parseTime(issue.createdAt);
    const updated = parseTime(issue.updatedAt);
    if (created === null || updated === null) continue;
    if (isSameLocalDay(updated, now)) deliveredToday += 1;
    // A clock skew that puts the update before the creation is not a cycle.
    if (updated >= created) cycles.push(updated - created);
  }

  return {
    active,
    aiRunning,
    waitingHuman,
    deliveredToday,
    deliveredTotal,
    medianCycleMs: median(cycles),
  };
}
