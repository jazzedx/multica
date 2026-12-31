import type { IssueStatusCategory, IssueWorkflow } from "@multica/core/types";
import type { CollaborationIndex, IssueStageEntry, TaskRow } from "../boards-model";
import { isOpenTask } from "./task-flow-stats";
import { segmentsForRow, type DurationSegments } from "./task-stats-data";
import { workflowForScope, type WorkflowScope } from "./task-board-scope";

export type StatusCategoryLookup = (statusKey: string) => IssueStatusCategory;

const TERMINAL_CATEGORIES: ReadonlySet<string> = new Set(["done", "closed"]);

export function isTerminalStage(statusKey: string, categoryOf: StatusCategoryLookup): boolean {
  return TERMINAL_CATEGORIES.has(categoryOf(statusKey));
}

/**
 * The statuses the stage breakdown draws, in workflow order. Terminal
 * statuses are left out: the time after delivery is not a step of it. Any
 * status the data carries but the workflow does not list follows in first-seen
 * order, so no time silently disappears.
 */
export function stageOrder(
  scope: WorkflowScope,
  workflows: readonly IssueWorkflow[] | undefined,
  rows: readonly TaskRow[],
  index: CollaborationIndex,
  categoryOf: StatusCategoryLookup,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (key: string) => {
    if (!key || seen.has(key) || isTerminalStage(key, categoryOf)) return;
    seen.add(key);
    out.push(key);
  };
  const wf = workflowForScope(scope, workflows);
  if (wf) {
    for (const step of wf.steps) push(step.status_key);
  } else {
    const fallback = workflows?.find((w) => w.is_default) ?? workflows?.[0];
    for (const step of fallback?.steps ?? []) push(step.status_key);
  }
  const now = index.snapshot.generated_at;
  for (const row of rows) {
    for (const entry of stageEntriesForRow(row, index, now)) push(entry.statusKey);
  }
  return out;
}

/**
 * The stages one task went through. A server that predates `issue_stages`
 * has only the four overall bands: that time is attributed to the status the
 * issue is in, so the view still shows something instead of nothing.
 */
export function stageEntriesForRow(
  row: TaskRow,
  index: CollaborationIndex,
  nowIso: string,
): IssueStageEntry[] {
  const server = index.issueStagesById.get(row.issue.id);
  if (server && server.length > 0) return server;
  const segments = segmentsForRow(row, nowIso, index);
  const total = segments.agentMs + segments.humanMs + segments.runtimeMs + segments.queueMs;
  const open = isOpenTask(row);
  return [
    {
      statusKey: row.issue.status,
      enteredAt: row.issue.created_at,
      leftAt: open ? null : row.issue.updated_at || null,
      durationMs: total,
      agentMs: segments.agentMs,
      humanMs: segments.humanMs,
      runtimeMs: segments.runtimeMs,
      queueMs: segments.queueMs,
      visits: 1,
      inProgress: open,
      spans: [],
    },
  ];
}

export type StageAggregateRow = {
  statusKey: string;
  durationMs: number;
  /** Share of all stage time, 0..100. */
  sharePct: number;
  /** Average time per task that visited this stage. */
  avgMs: number;
  taskCount: number;
  taskIds: string[];
  reasons: DurationSegments;
  bottleneck: boolean;
};

export type StageTaskEntry = {
  statusKey: string;
  visited: boolean;
  enteredAt: string | null;
  leftAt: string | null;
  durationMs: number;
  sharePct: number;
  inProgress: boolean;
  avgMs: number | null;
  vsAvg: "below" | "near" | "above" | null;
};

const emptySegments = (): DurationSegments => ({ agentMs: 0, humanMs: 0, runtimeMs: 0, queueMs: 0 });

export function sumSegments(s: DurationSegments): number {
  return s.agentMs + s.humanMs + s.runtimeMs + s.queueMs;
}

/** A stage's time in whole percent; the five parts always add up to 100. */
export type StageReasonShares = Record<"agent" | "human" | "runtime" | "queue" | "idle", number>;

/**
 * Each reason's share of the stage's whole duration, with the time no reason
 * explains as `idle`. An older server can send reasons that overlap and add
 * up to more than the duration; their sum is the whole then. Rounding goes to
 * the largest remainders, so the parts of a row never read as 101%.
 */
export function stageReasonShares(row: Pick<StageAggregateRow, "durationMs" | "reasons">): StageReasonShares | null {
  const explained = sumSegments(row.reasons);
  const whole = Math.max(row.durationMs, explained);
  if (!(whole > 0)) return null;
  const shares: StageReasonShares = {
    agent: row.reasons.agentMs,
    human: row.reasons.humanMs,
    runtime: row.reasons.runtimeMs,
    queue: row.reasons.queueMs,
    idle: whole - explained,
  };
  const remainders: { part: keyof StageReasonShares; rest: number }[] = [];
  let missing = 100;
  for (const part of ["agent", "human", "runtime", "queue", "idle"] as const) {
    const exact = (shares[part] / whole) * 100;
    shares[part] = Math.floor(exact);
    missing -= shares[part];
    remainders.push({ part, rest: exact - shares[part] });
  }
  remainders.sort((a, b) => b.rest - a.rest);
  for (const { part } of remainders.slice(0, missing)) shares[part] += 1;
  return shares;
}

export function buildStageAggregates(
  rows: readonly TaskRow[],
  index: CollaborationIndex,
  order: readonly string[],
  nowIso: string,
): StageAggregateRow[] {
  const byKey = new Map<string, { durationMs: number; taskIds: string[]; reasons: DurationSegments }>();
  for (const key of order) {
    byKey.set(key, { durationMs: 0, taskIds: [], reasons: emptySegments() });
  }
  let total = 0;
  for (const row of rows) {
    for (const entry of stageEntriesForRow(row, index, nowIso)) {
      const acc = byKey.get(entry.statusKey);
      if (!acc) continue;
      acc.durationMs += entry.durationMs;
      acc.taskIds.push(row.id);
      acc.reasons.agentMs += entry.agentMs;
      acc.reasons.humanMs += entry.humanMs;
      acc.reasons.runtimeMs += entry.runtimeMs;
      acc.reasons.queueMs += entry.queueMs;
      total += entry.durationMs;
    }
  }
  let bottleneckKey: string | null = null;
  let bottleneckMs = 0;
  for (const key of order) {
    const acc = byKey.get(key)!;
    if (acc.durationMs > bottleneckMs) {
      bottleneckMs = acc.durationMs;
      bottleneckKey = key;
    }
  }
  return order.map((statusKey) => {
    const acc = byKey.get(statusKey)!;
    const taskCount = acc.taskIds.length;
    return {
      statusKey,
      durationMs: acc.durationMs,
      sharePct: total > 0 ? Math.round((acc.durationMs / total) * 100) : 0,
      avgMs: taskCount > 0 ? acc.durationMs / taskCount : 0,
      taskCount,
      taskIds: acc.taskIds,
      reasons: acc.reasons,
      bottleneck: statusKey === bottleneckKey && bottleneckMs > 0,
    };
  });
}

export function buildSingleTaskStages(
  row: TaskRow,
  index: CollaborationIndex,
  order: readonly string[],
  aggregates: readonly StageAggregateRow[],
  nowIso: string,
): StageTaskEntry[] {
  const entries = new Map(stageEntriesForRow(row, index, nowIso).map((e) => [e.statusKey, e]));
  const total = order.reduce((sum, key) => sum + (entries.get(key)?.durationMs ?? 0), 0);
  const aggByKey = new Map(aggregates.map((a) => [a.statusKey, a]));
  return order.map((statusKey) => {
    const entry = entries.get(statusKey);
    const agg = aggByKey.get(statusKey);
    if (!entry) {
      return {
        statusKey,
        visited: false,
        enteredAt: null,
        leftAt: null,
        durationMs: 0,
        sharePct: 0,
        inProgress: false,
        avgMs: agg && agg.taskCount > 0 ? agg.avgMs : null,
        vsAvg: null,
      };
    }
    let vsAvg: StageTaskEntry["vsAvg"] = null;
    if (agg && agg.avgMs > 0) {
      const ratio = entry.durationMs / agg.avgMs;
      vsAvg = ratio < 0.85 ? "below" : ratio > 1.15 ? "above" : "near";
    }
    return {
      statusKey,
      visited: true,
      enteredAt: entry.enteredAt || null,
      leftAt: entry.inProgress ? null : entry.leftAt,
      durationMs: entry.durationMs,
      sharePct: total > 0 ? Math.round((entry.durationMs / total) * 100) : 0,
      inProgress: entry.inProgress,
      avgMs: agg && agg.taskCount > 0 ? agg.avgMs : null,
      vsAvg,
    };
  });
}

/** Total delivery time of a task: every stage it went through, up to the snapshot. */
export function taskDeliveryMs(row: TaskRow, index: CollaborationIndex, nowIso: string): number {
  return stageEntriesForRow(row, index, nowIso).reduce((sum, entry) => sum + entry.durationMs, 0);
}

/**
 * When a done task was completed: the moment it last left a stage. Terminal
 * statuses are not stages, so for a task reopened and completed again this is
 * the second completion. A task with no recorded stage exit falls back to its
 * last update.
 */
export function taskCompletedAtMs(row: TaskRow, index: CollaborationIndex): number | null {
  if (row.issue.status_category !== "done") return null;
  const exits = (index.issueStagesById.get(row.issue.id) ?? [])
    .map((entry) => (entry.leftAt ? Date.parse(entry.leftAt) : Number.NaN))
    .filter(Number.isFinite);
  const at = exits.length > 0 ? Math.max(...exits) : Date.parse(row.issue.updated_at);
  return Number.isFinite(at) ? at : null;
}

/**
 * The done tasks completed inside the snapshot's window. A row is on the board
 * because something ran in the window, which says nothing about when the task
 * was completed. window_hours 0 is the whole history and keeps every done task.
 */
export function rowsCompletedInWindow(rows: readonly TaskRow[], index: CollaborationIndex): TaskRow[] {
  const done = rows.filter((row) => row.issue.status_category === "done");
  const hours = index.snapshot.window_hours;
  if (hours === 0) return done;
  const since = Date.parse(index.snapshot.generated_at) - hours * 3_600_000;
  return done.filter((row) => {
    const at = taskCompletedAtMs(row, index);
    return at != null && at >= since;
  });
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2 : (sorted[mid] ?? 0);
}

/** The stacked bar's categorical palette, in fixed workflow order.
 *
 * Stages are identities, not magnitudes, so they take the categorical
 * `--chart-cat-*` tokens rather than the sequential `--chart-1..5` ramp. The
 * eight hues come first, then four neutral ink steps so a workflow of up to
 * twelve stages still gives every stage its own tone; beyond that the neutral
 * steps repeat. */
const STAGE_TONES = [
  "bg-chart-cat-1/55",
  "bg-chart-cat-3/55",
  "bg-chart-cat-4/50",
  "bg-chart-cat-7/50",
  "bg-chart-cat-5/50",
  "bg-chart-cat-6/50",
  "bg-chart-cat-2/50",
  "bg-chart-cat-8/50",
] as const;

const STAGE_OVERFLOW_TONES = [
  "bg-muted-foreground/35",
  "bg-muted-foreground/25",
  "bg-muted-foreground/18",
  "bg-muted-foreground/12",
] as const;

export function stageTone(index: number): string {
  if (index < STAGE_TONES.length) return STAGE_TONES[index]!;
  return STAGE_OVERFLOW_TONES[(index - STAGE_TONES.length) % STAGE_OVERFLOW_TONES.length]!;
}

/** Whether a value sits above or below the average of its column. */
export type ValueTone = "above" | "below" | "near";

export function columnAverage(values: readonly (number | null | undefined)[]): number | null {
  let sum = 0;
  let count = 0;
  for (const value of values) {
    if (value == null || !Number.isFinite(value)) continue;
    sum += value;
    count += 1;
  }
  return count > 0 ? sum / count : null;
}

/** Compares a value to its column average; an empty or zero average is neutral. */
export function valueTone(value: number, average: number | null): ValueTone | null {
  if (average == null || !Number.isFinite(average) || average <= 0) return null;
  if (value > average) return "above";
  if (value < average) return "below";
  return "near";
}
