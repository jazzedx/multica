import { shiftCalendarDay } from "@multica/core/calendar";
import {
  reportMonth,
  reportWeek,
  type ReportDates,
  type WorkloadRow,
  type WorkloadSummary,
} from "./workload-model";

/**
 * Pure view model for the split-screen comparison.
 *
 * Both sides are ordinary workload snapshots, one per time range. Everything
 * here only compares the two snapshots: no figure is invented, and a metric
 * that one side does not report is left null instead of being read as zero.
 */

/** Quick ranges offered above the split view. */
export type ComparePreset = "today-yesterday" | "this-week-last-week" | "this-month-last-month";

export interface CompareRanges {
  /** Baseline, the earlier range — the left half of the split. */
  left: ReportDates;
  /** Compared range — the right half of the split. */
  right: ReportDates;
}

/**
 * The current week and month are still running, so each baseline covers the
 * same elapsed span of the previous period: Monday through the same weekday,
 * or the first of the month through the same day of the month (capped at the
 * end of a shorter month). A full previous period against a partial current
 * one would read as a drop on every card. Ranges are whole days, so today is
 * still compared with the whole of yesterday.
 */
export function comparePresetRanges(preset: ComparePreset, today: string): CompareRanges {
  switch (preset) {
    case "today-yesterday": {
      const yesterday = shiftCalendarDay(today, -1);
      return {
        left: { fromDate: yesterday, toDate: yesterday },
        right: { fromDate: today, toDate: today },
      };
    }
    case "this-week-last-week": {
      const right = reportWeek(today, false);
      return {
        left: { fromDate: shiftCalendarDay(right.fromDate, -7), toDate: shiftCalendarDay(today, -7) },
        right,
      };
    }
    case "this-month-last-month": {
      const right = reportMonth(today, false);
      const previous = reportMonth(today, true);
      const sameDay = previous.fromDate.slice(0, 8) + today.slice(8, 10);
      return {
        left: { fromDate: previous.fromDate, toDate: sameDay < previous.toDate ? sameDay : previous.toDate },
        right,
      };
    }
  }
}

/** The preset that matches the range selected on the regular board. */
export function defaultComparePreset(range: "daily" | 7 | 30 | 90): ComparePreset {
  if (range === "daily") return "today-yesterday";
  if (range === 7) return "this-week-last-week";
  return "this-month-last-month";
}

export interface MetricDiff {
  key: string;
  left: number | null;
  right: number | null;
  /** right − left, null when either side is missing. */
  delta: number | null;
  /** Rounded percent change from left to right; null when left is zero or missing. */
  percent: number | null;
}

export function metricDiff(
  key: string,
  left: number | null | undefined,
  right: number | null | undefined,
): MetricDiff {
  const l = left === undefined ? null : left;
  const r = right === undefined ? null : right;
  if (l === null || r === null) return { key, left: l, right: r, delta: null, percent: null };
  const delta = r - l;
  const percent = l !== 0 ? Math.round((delta / Math.abs(l)) * 100) : null;
  return { key, left: l, right: r, delta, percent };
}

export const SUMMARY_DIFF_METRICS = [
  "activeMembers",
  "issues_created",
  "issues_done",
  "issues_completed",
  "issues_reopened",
  "priorityScoreCompleted",
  "runs",
  "tokens",
  "codeLines",
  "prs_merged",
  "comments",
  "completion",
  "success",
] as const;

export type SummaryDiffMetric = (typeof SUMMARY_DIFF_METRICS)[number];

export function summaryDiffs(left: WorkloadSummary, right: WorkloadSummary): MetricDiff[] {
  return SUMMARY_DIFF_METRICS.map((key) => metricDiff(key, left[key], right[key]));
}

export const MEMBER_DIFF_METRICS = [
  "issues_created",
  "issues_completed",
  "priorityScoreCompleted",
  "runs",
  "tokens",
  "codeLines",
] as const;

export type MemberDiffMetric = (typeof MEMBER_DIFF_METRICS)[number];

export interface MemberDiff {
  id: string;
  name: string;
  state: "both" | "left-only" | "right-only";
  left?: WorkloadRow;
  right?: WorkloadRow;
  metrics: Record<MemberDiffMetric, MetricDiff>;
  /** Sum of absolute deltas, so the biggest movers lead the list. */
  magnitude: number;
}

function indexActive(rows: readonly WorkloadRow[]): Map<string, WorkloadRow> {
  const map = new Map<string, WorkloadRow>();
  for (const row of rows) {
    if (row.active) map.set(row.member_id, row);
  }
  return map;
}

/** Members who drove anything on either side, biggest change first. */
export function compareMembers(left: readonly WorkloadRow[], right: readonly WorkloadRow[]): MemberDiff[] {
  const leftBy = indexActive(left);
  const rightBy = indexActive(right);
  const ids = new Set([...leftBy.keys(), ...rightBy.keys()]);
  const out: MemberDiff[] = [];
  for (const id of ids) {
    const l = leftBy.get(id);
    const r = rightBy.get(id);
    const metrics = Object.fromEntries(
      MEMBER_DIFF_METRICS.map((key) => [key, metricDiff(key, l?.[key], r?.[key])]),
    ) as Record<MemberDiffMetric, MetricDiff>;
    const magnitude = MEMBER_DIFF_METRICS.reduce(
      (sum, key) => sum + Math.abs(metrics[key].delta ?? 0),
      0,
    );
    out.push({
      id,
      name: (r ?? l)?.name ?? "",
      state: l && r ? "both" : l ? "left-only" : "right-only",
      left: l,
      right: r,
      metrics,
      magnitude,
    });
  }
  return out.sort((a, b) => b.magnitude - a.magnitude || a.name.localeCompare(b.name));
}

export interface CompareTask {
  id: string;
  identifier: string;
  title: string;
  status: string;
  statusCategory: string;
  priority: string;
  owner: string;
}

export type TaskChangeKind = "added" | "changed" | "removed";
export type TaskChangeField = "status" | "priority" | "owner";

export interface TaskChange {
  id: string;
  identifier: string;
  title: string;
  kind: TaskChangeKind;
  left?: CompareTask;
  right?: CompareTask;
  fields: TaskChangeField[];
}

function collectTasks(rows: readonly WorkloadRow[]): Map<string, CompareTask> {
  const map = new Map<string, CompareTask>();
  for (const row of rows) {
    for (const issue of row.recent_issues ?? []) {
      if (map.has(issue.id)) continue;
      map.set(issue.id, {
        id: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        status: issue.status,
        statusCategory: issue.status_category ?? "",
        priority: issue.priority ?? "none",
        owner: row.name,
      });
    }
  }
  return map;
}

const KIND_ORDER: Record<TaskChangeKind, number> = { added: 0, changed: 1, removed: 2 };

/**
 * Compares the two ranges' task lists by task id: a task only on the right is
 * added, only on the left is removed, and a task on both sides is listed when
 * its status, priority or driver moved.
 */
export function diffTasks(left: readonly WorkloadRow[], right: readonly WorkloadRow[]): TaskChange[] {
  const leftTasks = collectTasks(left);
  const rightTasks = collectTasks(right);
  const changes: TaskChange[] = [];
  for (const [id, task] of leftTasks) {
    const other = rightTasks.get(id);
    if (!other) {
      changes.push({ id, identifier: task.identifier, title: task.title, kind: "removed", left: task, fields: [] });
      continue;
    }
    const fields: TaskChangeField[] = [];
    if (task.status !== other.status || task.statusCategory !== other.statusCategory) fields.push("status");
    if (task.priority !== other.priority) fields.push("priority");
    if (task.owner !== other.owner) fields.push("owner");
    if (fields.length > 0) {
      changes.push({
        id,
        identifier: other.identifier,
        title: other.title,
        kind: "changed",
        left: task,
        right: other,
        fields,
      });
    }
  }
  for (const [id, task] of rightTasks) {
    if (!leftTasks.has(id)) {
      changes.push({ id, identifier: task.identifier, title: task.title, kind: "added", right: task, fields: [] });
    }
  }
  return changes.sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.identifier.localeCompare(b.identifier),
  );
}
