"use client";

import { useMemo, useState } from "react";
import type { RepositoryActivity } from "@multica/core/resources";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useLocale } from "../i18n/use-locale";
import { useViewingTimezone } from "../common/use-viewing-timezone";
import { shiftCalendarDay, calendarDateInTz } from "./activity-time";
import { ActivityTrendChart } from "./activity-trend-chart";
import type { RepoData } from "./repository-activity";
import { panel, useResourceText } from "./shared";

type Metrics = RepositoryActivity["summary"];
type Metric = keyof Metrics;

const modes = ["trend_events", "trend_lines"] as const;
type Mode = (typeof modes)[number];

const eventKeys = ["commits"] as const;
const additionKeys = ["commit_additions"] as const;
const deletionKeys = ["commit_deletions"] as const;

const cards = [
  { keys: eventKeys, title: "commit_count", color: "bg-chart-2" },
  { keys: additionKeys, title: "lines_added", color: "bg-success" },
  { keys: deletionKeys, title: "lines_deleted", color: "bg-destructive" },
] as const;

const series = {
  trend_events: [{ keys: eventKeys, label: "events", color: "bg-chart-2" }],
  trend_lines: [
    { keys: additionKeys, label: "added", color: "bg-success" },
    { keys: deletionKeys, label: "removed", color: "bg-destructive" },
  ],
} as const;

function sumReported(values: (number | null)[]) {
  if (values.length === 0) return null;
  let sum = 0;
  for (const value of values) {
    if (value === null) return null;
    sum += value;
  }
  return sum;
}

export function dailyMetric(data: RepositoryActivity, date: string, key: Metric) {
  const bucket = data.buckets.find((b) => b.date === date);
  if (bucket) return bucket[key];
  // A window that reports day buckets simply had no activity on this day.
  // Returning null for a partial window made the trend line break on those
  // days while bucket days still plotted zero, leaving disconnected segments.
  if (!data.buckets.length && data.summary[key] !== 0) return null;
  return 0;
}

function aggregateKeys(
  rows: RepoData[],
  keys: readonly Metric[],
  date?: string,
) {
  return sumReported(
    rows.map(({ data }) =>
      sumReported(
        keys.map((key) =>
          date ? dailyMetric(data, date, key) : data.summary[key],
        ),
      ),
    ),
  );
}

const formatValue = (n: number | null) => n?.toLocaleString() ?? "—";

function trendTotal(values: (number | null)[]) {
  return sumReported(values.map((v) => (v == null ? null : v)));
}

export function ActivityMetrics({
  rows,
  repositoryCount,
  days,
  since,
}: {
  rows: RepoData[];
  repositoryCount?: number;
  days: number;
  since: string;
}) {
  const t = useResourceText();
  const locale = useLocale();
  const viewTZ = useViewingTimezone();
  const [mode, setMode] = useState<Mode>("trend_events");
  const metrics = series[mode];
  const points = useMemo(
    () => {
      const firstDay = calendarDateInTz(since, viewTZ);
      return Array.from({ length: days }, (_, i) => {
        const date = shiftCalendarDay(firstDay, i);
        const values = metrics.map(({ keys }) =>
          aggregateKeys(rows, keys, date),
        );
        return { date, values, total: trendTotal(values) };
      });
    },
    [days, metrics, rows, since, viewTZ],
  );

  const partial =
    rows.some(({ data }) => data.partial) ||
    (rows.length > 0 &&
      repositoryCount !== undefined &&
      rows.length < repositoryCount);
  const refreshedAt = useMemo(() => {
    let latest = 0;
    for (const { data } of rows) {
      const at = data.refreshed_at ? Date.parse(data.refreshed_at) : NaN;
      if (Number.isFinite(at) && at > latest) latest = at;
    }
    return latest || null;
  }, [rows]);
  const refreshedLabel =
    refreshedAt === null
      ? null
      : new Date(refreshedAt).toLocaleString(locale, {
          timeZone: viewTZ,
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });
  return (
    <section aria-label={t("activity")} className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1">
        <h2 className="text-title-sm font-medium">{t("activity")}</h2>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-caption text-muted-foreground">
          <span>
            {t("activity_coverage")} · {rows.length} / {repositoryCount ?? "—"}
          </span>
          {refreshedLabel && (
            <span>
              {t("refreshed_at")} {refreshedLabel}
            </span>
          )}
        </div>
      </div>
      <dl
        aria-label={t("activity")}
        className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3"
      >
        {cards.map(({ keys, title, color }) => (
          <div key={title} className={cn(panel, "min-w-0 space-y-2 p-3 sm:p-4")}>
            <dt className="flex items-baseline gap-2 text-body text-muted-foreground">
              <span
                aria-hidden="true"
                className={cn("size-2 shrink-0 rounded-sm", color)}
              />
              {t(title)}
            </dt>
            <dd className="break-all text-title font-medium leading-tight tabular-nums lg:text-display">
              {formatValue(aggregateKeys(rows, keys))}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-caption text-muted-foreground">
        {t("activity_scope")}{" "}
        {partial && (
          <strong className="font-medium text-foreground">
            {t("partial")} · {t("partial_activity")}
          </strong>
        )}
      </p>
      <section
        className={cn(panel, "min-w-0 space-y-4 p-4 sm:p-5")}
        aria-label={t("activity_trend")}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-title-sm font-medium">{t("activity_trend")}</h3>
          <div
            className="flex max-w-full flex-wrap gap-1"
            role="group"
            aria-label={t("activity_trend")}
          >
            {modes.map((m) => (
              <Button
                key={m}
                size="sm"
                type="button"
                variant={mode === m ? "brandSubtle" : "outline"}
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
              >
                {t(m)}
              </Button>
            ))}
          </div>
        </div>
        <ActivityTrendChart
          mode={mode}
          points={points}
          locale={locale}
          timeZone={viewTZ}
          labels={{
            events: t("events"),
            added: t("added"),
            removed: t("removed"),
            trend: t("trend_total"),
            trendLine: t("trend_line"),
            unknown: t("unknown"),
          }}
        />
      </section>
    </section>
  );
}