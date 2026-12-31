import type { CollaborationIndex, TaskRow } from "../boards-model";
import { isStaleTask } from "./task-flow-stats";
import { median, stageEntriesForRow, stageTone } from "./task-stage-data";

/** One continuous stay in a stage, on the calendar. */
export type DeliveryStageSpan = {
  startedAt: string;
  endedAt: string;
  durationMs: number;
  inProgress: boolean;
};

/** One stage's share of a task's total duration, as the chart draws it. */
export type DeliveryStageSlice = {
  statusKey: string;
  durationMs: number;
  /** Whole-percent share of this task's total duration. */
  sharePct: number;
  /** The stage this task spent the most time in (ties go to workflow order). */
  longest: boolean;
  inProgress: boolean;
  enteredAt: string | null;
  leftAt: string | null;
  visits: number;
  /** Each visit's calendar interval; older servers get one interval per stage. */
  spans: DeliveryStageSpan[];
};

/** One task row: its stage slices, in workflow order, and its total duration. */
export type DeliveryChartRow = {
  id: string;
  issueId: string;
  identifier: string;
  title: string;
  totalMs: number;
  /** Only stages with time in them, in workflow order. */
  slices: DeliveryStageSlice[];
  longest: DeliveryStageSlice | null;
  currentStatusKey: string;
  stale: boolean;
};

/** One stage across every task in the current scope. */
export type DeliveryStageSummary = {
  statusKey: string;
  durationMs: number;
  /** Share of all stage time, 0..100. */
  sharePct: number;
  /** Average time per task that visited the stage. */
  avgMs: number;
  /** Number of tasks that visited the stage. */
  taskCount: number;
  /** Number of tasks whose longest stage is this one. */
  longestCount: number;
  bottleneck: boolean;
};

export type DeliveryChartSummary = {
  taskCount: number;
  /** Tasks with a duration greater than zero. */
  timedTaskCount: number;
  totalMs: number;
  avgMs: number;
  medianMs: number | null;
  stages: DeliveryStageSummary[];
  bottleneck: DeliveryStageSummary | null;
};

export type DeliveryChartData = {
  rows: DeliveryChartRow[];
  summary: DeliveryChartSummary;
};

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * A stage's calendar intervals. Newer servers send every visit; an older one
 * sends only the aggregate, which becomes one interval from its entry.
 */
function stageSpans(entry: ReturnType<typeof stageEntriesForRow>[number], nowIso: string): DeliveryStageSpan[] {
  if (entry.spans.length > 0) {
    return entry.spans
      .filter((span) => span.durationMs > 0)
      .map((span) => ({
        startedAt: span.startedAt,
        endedAt: span.endedAt,
        durationMs: span.durationMs,
        inProgress: span.inProgress,
      }));
  }
  if (!(entry.durationMs > 0)) return [];
  const entered = Date.parse(entry.enteredAt);
  const now = Date.parse(nowIso);
  const start = Number.isFinite(entered) ? entered : Number.isFinite(now) ? now - entry.durationMs : 0;
  const end = start + entry.durationMs;
  return [
    {
      startedAt: new Date(start).toISOString(),
      endedAt: new Date(end).toISOString(),
      durationMs: entry.durationMs,
      inProgress: entry.inProgress,
    },
  ];
}

/**
 * The rows the delivery chart draws. A task's slices keep the workflow's
 * order so the same stage takes the same colour on every row; a status the
 * workflow does not list is kept after the listed ones instead of dropped.
 */
export function buildDeliveryChartRows(
  rows: readonly TaskRow[],
  index: CollaborationIndex,
  order: readonly string[],
  nowIso: string,
): DeliveryChartRow[] {
  const chartRows: DeliveryChartRow[] = [];

  for (const row of rows) {
    const entries = stageEntriesForRow(row, index, nowIso).filter((entry) => entry.durationMs > 0);
    const entryByKey = new Map(entries.map((entry) => [entry.statusKey, entry]));
    const ordered = order
      .map((key) => entryByKey.get(key))
      .filter((entry): entry is (typeof entries)[number] => entry != null);
    const listed = new Set(ordered.map((entry) => entry.statusKey));
    for (const entry of entries) {
      if (!listed.has(entry.statusKey)) ordered.push(entry);
    }

    const totalMs = ordered.reduce((sum, entry) => sum + entry.durationMs, 0);
    let longestKey: string | null = null;
    let longestMs = 0;
    for (const entry of ordered) {
      if (entry.durationMs > longestMs) {
        longestMs = entry.durationMs;
        longestKey = entry.statusKey;
      }
    }

    const slices: DeliveryStageSlice[] = ordered.map((entry) => ({
      statusKey: entry.statusKey,
      durationMs: entry.durationMs,
      sharePct: totalMs > 0 ? Math.round((entry.durationMs / totalMs) * 100) : 0,
      longest: entry.statusKey === longestKey,
      inProgress: entry.inProgress,
      enteredAt: entry.enteredAt || null,
      leftAt: entry.leftAt || null,
      visits: entry.visits,
      spans: stageSpans(entry, nowIso),
    }));

    chartRows.push({
      id: row.id,
      issueId: row.issue.id,
      identifier: row.issue.identifier,
      title: row.issue.title,
      totalMs,
      slices,
      longest: slices.find((slice) => slice.longest) ?? null,
      currentStatusKey: row.issue.status,
      stale: isStaleTask(row, nowIso),
    });
  }

  chartRows.sort(
    (a, b) =>
      b.totalMs - a.totalMs ||
      a.identifier.localeCompare(b.identifier, undefined, { numeric: true }) ||
      a.id.localeCompare(b.id),
  );
  return chartRows;
}

/** The stage totals the summary bar and legend draw. */
export function buildDeliveryChartSummary(
  chartRows: readonly DeliveryChartRow[],
  order: readonly string[],
): DeliveryChartSummary {
  const byKey = new Map<string, { durationMs: number; taskIds: Set<string>; longestCount: number }>();
  for (const key of order) byKey.set(key, { durationMs: 0, taskIds: new Set(), longestCount: 0 });
  const ensure = (key: string) => {
    let acc = byKey.get(key);
    if (!acc) {
      acc = { durationMs: 0, taskIds: new Set(), longestCount: 0 };
      byKey.set(key, acc);
    }
    return acc;
  };

  let totalMs = 0;
  const timedTotals: number[] = [];
  for (const row of chartRows) {
    if (row.totalMs > 0) timedTotals.push(row.totalMs);
    totalMs += row.totalMs;
    for (const slice of row.slices) {
      const acc = ensure(slice.statusKey);
      acc.durationMs += slice.durationMs;
      acc.taskIds.add(row.id);
    }
    if (row.longest) ensure(row.longest.statusKey).longestCount += 1;
  }

  let bottleneckKey: string | null = null;
  let bottleneckMs = 0;
  const keys = [...byKey.keys()];
  for (const key of keys) {
    const acc = byKey.get(key)!;
    if (acc.durationMs > bottleneckMs) {
      bottleneckMs = acc.durationMs;
      bottleneckKey = key;
    }
  }

  const stages: DeliveryStageSummary[] = keys.map((statusKey) => {
    const acc = byKey.get(statusKey)!;
    return {
      statusKey,
      durationMs: acc.durationMs,
      sharePct: totalMs > 0 ? Math.round((acc.durationMs / totalMs) * 100) : 0,
      avgMs: acc.taskIds.size > 0 ? acc.durationMs / acc.taskIds.size : 0,
      taskCount: acc.taskIds.size,
      longestCount: acc.longestCount,
      bottleneck: statusKey === bottleneckKey,
    };
  });

  return {
    taskCount: chartRows.length,
    timedTaskCount: timedTotals.length,
    totalMs,
    avgMs: timedTotals.length > 0 ? totalMs / timedTotals.length : 0,
    medianMs: median(timedTotals),
    stages,
    bottleneck: stages.find((stage) => stage.bottleneck) ?? null,
  };
}

export function buildDeliveryChart(
  rows: readonly TaskRow[],
  index: CollaborationIndex,
  order: readonly string[],
  nowIso: string,
): DeliveryChartData {
  const chartRows = buildDeliveryChartRows(rows, index, order, nowIso);
  return { rows: chartRows, summary: buildDeliveryChartSummary(chartRows, order) };
}

/**
 * Colour by how much time a stage takes across the current scope: the stages
 * that dominate get the eight categorical hues and the tail takes neutral
 * ink. The aggregate bar and the legend are read in the same order.
 */
export function buildStageTones(
  order: readonly string[],
  stages: readonly Pick<DeliveryStageSummary, "statusKey" | "durationMs">[],
): Map<string, string> {
  const durationByKey = new Map(stages.map((stage) => [stage.statusKey, stage.durationMs]));
  const rank = new Map(order.map((key, position) => [key, position]));
  const keys = [...order];
  for (const stage of stages) {
    if (!keys.includes(stage.statusKey)) keys.push(stage.statusKey);
  }
  const ranked = [...keys].sort(
    (a, b) =>
      (durationByKey.get(b) ?? 0) - (durationByKey.get(a) ?? 0) ||
      (rank.get(a) ?? keys.length) - (rank.get(b) ?? keys.length),
  );
  return new Map(ranked.map((key, position) => [key, stageTone(position)]));
}

export type StageCellAllocation = {
  statusKey: string;
  cells: number;
};

/**
 * Whole cells per stage for the dot-matrix share chart. Fractions are split
 * by the largest remainder so the cells add up to exactly `totalCells`.
 */
export function allocateStageCells(
  stages: readonly Pick<DeliveryStageSummary, "statusKey" | "durationMs">[],
  totalCells: number,
): StageCellAllocation[] {
  if (!(totalCells > 0)) return [];
  const total = stages.reduce((sum, stage) => sum + stage.durationMs, 0);
  if (!(total > 0)) return [];
  const parts = stages.map((stage, index) => {
    const exact = (stage.durationMs / total) * totalCells;
    const floor = Math.floor(exact);
    return { statusKey: stage.statusKey, index, cells: floor, rest: exact - floor };
  });
  let remaining = totalCells - parts.reduce((sum, part) => sum + part.cells, 0);
  const byRest = [...parts].sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (let i = 0; i < byRest.length && remaining > 0; i += 1, remaining -= 1) {
    byRest[i]!.cells += 1;
  }
  return parts.map(({ statusKey, cells }) => ({ statusKey, cells }));
}

/** One status key per dot cell (null for an empty cell), in stage order. */
export function buildStageCells(
  stages: readonly Pick<DeliveryStageSummary, "statusKey" | "durationMs">[],
  totalCells: number,
): (string | null)[] {
  const cells: (string | null)[] = [];
  for (const { statusKey, cells: count } of allocateStageCells(stages, totalCells)) {
    for (let i = 0; i < count; i += 1) cells.push(statusKey);
  }
  while (cells.length < totalCells) cells.push(null);
  return cells;
}

/** Display order for the aggregate bar and legend: biggest share first. */
export function sortStagesByDuration(
  stages: readonly DeliveryStageSummary[],
  order: readonly string[],
): DeliveryStageSummary[] {
  const rank = new Map(order.map((key, position) => [key, position]));
  return [...stages].sort(
    (a, b) =>
      b.durationMs - a.durationMs ||
      (rank.get(a.statusKey) ?? order.length) - (rank.get(b.statusKey) ?? order.length),
  );
}

export function deliveryStageMs(row: DeliveryChartRow, statusKey: string): number {
  return row.slices.find((slice) => slice.statusKey === statusKey)?.durationMs ?? 0;
}

/** Focus order: the focused stage's time first, then total duration. */
export function sortDeliveryRowsByStage(
  rows: readonly DeliveryChartRow[],
  statusKey: string,
): DeliveryChartRow[] {
  return [...rows].sort(
    (a, b) =>
      deliveryStageMs(b, statusKey) - deliveryStageMs(a, statusKey) ||
      b.totalMs - a.totalMs ||
      a.identifier.localeCompare(b.identifier, undefined, { numeric: true }) ||
      a.id.localeCompare(b.id),
  );
}

const TICK_STEPS = [
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  3 * DAY,
  5 * DAY,
  7 * DAY,
  10 * DAY,
  14 * DAY,
  21 * DAY,
  30 * DAY,
  60 * DAY,
  90 * DAY,
  180 * DAY,
  365 * DAY,
] as const;

/** Axis ticks from 0 to a round bound at or above the longest task. */
export function niceTimeTicks(maxMs: number): number[] {
  if (!(maxMs > 0)) return [0];
  const step = TICK_STEPS.find((candidate) => maxMs / candidate <= 5) ?? TICK_STEPS[TICK_STEPS.length - 1]!;
  const count = Math.ceil(maxMs / step);
  return Array.from({ length: count + 1 }, (_, position) => position * step);
}

export function formatAxisTick(ms: number): string {
  if (ms <= 0) return "0";
  if (ms % DAY === 0) return `${ms / DAY}d`;
  if (ms % HOUR === 0) return `${ms / HOUR}h`;
  return `${Math.round(ms / MINUTE)}m`;
}
