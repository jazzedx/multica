import { shiftCalendarDay } from "@multica/core/calendar";
import type { DashboardRunTimeDaily, DashboardUsageDaily } from "@multica/core/types";
import { summarizeUsageRows, type UsageFacts } from "../usage-model";

export const parts = ["input", "output", "cacheRead", "cacheWrite"] as const;
export type Segment = (typeof parts)[number];
export type Metric = Segment | "tokens" | "costUsd";
export type Span = { anchor: number; end: number };
export type UsageSample = { date: string; rows: DashboardUsageDaily[]; facts: UsageFacts | null };

// A missing day is a gap. A measured zero still draws a point on the axis.
export function usageSamples(rows: DashboardUsageDaily[], today: string, days: number): UsageSample[] {
  const bins = new Map<string, DashboardUsageDaily[]>();
  for (const row of rows) {
    const values = bins.get(row.date);
    if (values) values.push(row);
    else bins.set(row.date, [row]);
  }
  return Array.from({ length: days }, (_, index) => {
    const date = shiftCalendarDay(today, index - days + 1);
    const bucket = bins.get(date) ?? [];
    return { date, rows: bucket, facts: bucket.length ? summarizeUsageRows(bucket) : null };
  });
}

export function metricAt(facts: UsageFacts | null, key: Metric) {
  if (!facts || (key === "costUsd" && facts.costCoverage === "unknown")) return null;
  return facts[key];
}

export function spanEdges(range: Span, length: number) {
  const clamp = (value: number) => Math.max(0, Math.min(length - 1, value));
  return [clamp(Math.min(range.anchor, range.end)), clamp(Math.max(range.anchor, range.end))] as const;
}

export function summarizeSpan(items: readonly UsageSample[], range: Span | null) {
  const [start, end] = range ? spanEdges(range, items.length) : [0, items.length - 1];
  const selected = items.slice(start, end + 1);
  const rows = selected.flatMap((sample) => sample.rows);
  const byModel = new Map<string, DashboardUsageDaily[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.provider, row.model]);
    const values = byModel.get(key);
    if (values) values.push(row);
    else byModel.set(key, [row]);
  }
  const models = Array.from(byModel, ([key, group]) => ({
    key,
    model: group[0]!.model,
    provider: group[0]!.provider,
    facts: summarizeUsageRows(group),
  })).sort((a, b) => b.facts.tokens - a.facts.tokens);
  return {
    start: selected[0]?.date ?? "",
    end: selected.at(-1)?.date ?? "",
    reported: selected.filter((item) => item.facts).length,
    facts: rows.length ? summarizeUsageRows(rows) : null,
    models,
  };
}

export function nextSpan(key: string, length: number, current: Span | null, extend: boolean): Span | null {
  if (key === "Escape" || !length) return null;
  const last = length - 1;
  const prev = current?.end ?? last;
  const step = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  const end = key === "Home" ? 0 : key === "End" ? last : Math.max(0, Math.min(last, prev + step));
  return { anchor: extend ? (current?.anchor ?? prev) : end, end };
}

export function selectedRuntime(
  rows: readonly DashboardRunTimeDaily[] | undefined,
  start: string,
  end: string,
) {
  if (!rows) return { runs: null, avgSeconds: null };
  let runs = 0;
  let totalSeconds = 0;
  for (const row of rows) {
    if (row.date < start || row.date > end) continue;
    runs += row.task_count;
    totalSeconds += row.total_seconds;
  }
  return { runs, avgSeconds: runs ? totalSeconds / runs : null };
}

export function axisCeiling(max: number) {
  if (max <= 0 || !Number.isFinite(max)) return 1;
  const unit = 10 ** Math.floor(Math.log10(max));
  return (Math.ceil((max / unit) * 2) * unit) / 2;
}
