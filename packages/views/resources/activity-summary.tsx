"use client";

import { useState } from "react";
import type { RepositoryActivity } from "@multica/core/resources";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import type { RepoData } from "./repository-activity";
import { panel, useResourceText } from "./shared";

type Metrics = RepositoryActivity["summary"];
type Metric = keyof Metrics;
const modes = [
  "trend_events",
  "trend_commit_lines",
  "trend_merge_lines",
] as const;
type Mode = (typeof modes)[number];
const series = {
  trend_events: [
    { key: "commits", label: "commits", color: "bg-chart-2" },
    { key: "merges", label: "merges", color: "bg-chart-4" },
  ],
  trend_commit_lines: [
    { key: "commit_additions", label: "added", color: "bg-success" },
    { key: "commit_deletions", label: "removed", color: "bg-destructive" },
  ],
  trend_merge_lines: [
    { key: "merge_additions", label: "added", color: "bg-success" },
    { key: "merge_deletions", label: "removed", color: "bg-destructive" },
  ],
} as const;

const cardGroups = [
  {
    label: "commits",
    cards: [
      { ...series.trend_events[0], title: "commit_count" },
      { ...series.trend_commit_lines[0], title: "commit_lines_added" },
      { ...series.trend_commit_lines[1], title: "commit_lines_deleted" },
    ],
  },
  {
    label: "merges",
    cards: [
      { ...series.trend_events[1], title: "merge_count" },
      { ...series.trend_merge_lines[0], title: "merge_lines_added" },
      { ...series.trend_merge_lines[1], title: "merge_lines_deleted" },
    ],
  },
] as const;

function sumReported(values: (number | null)[]) {
  if (values.length === 0) return null;
  let sum = 0;
  for (const value of values) {
    if (value === null) return null;
    sum += value;
  }
  return sum;
}
function dailyMetric(data: RepositoryActivity, date: string, key: Metric) {
  const bucket = data.buckets.find((b) => b.date === date);
  if (bucket) return bucket[key];
  // The API omits inactive days. An absent series on a nonempty history is unknown.
  if (data.partial || (!data.buckets.length && data.summary[key] !== 0))
    return null;
  return 0;
}
const formatValue = (n: number | null) => n?.toLocaleString() ?? "—";
function utcDay(date: string) {
  return `${date} (UTC)`;
}
function axisTop(value: number) {
  if (value <= 1) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return (
    ([1, 2, 5, 10].find((step) => step * magnitude >= value) ?? 10) * magnitude
  );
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
  const [mode, setMode] = useState<Mode>("trend_events");
  const [selectedDate, setSelectedDate] = useState("");
  const metrics = series[mode];
  const summary = (key: Metric) =>
    sumReported(rows.map(({ data }) => data.summary[key]));
  const points = Array.from({ length: days }, (_, i) => {
    const day = new Date(since);
    day.setUTCDate(day.getUTCDate() + i);
    const date = day.toISOString().slice(0, 10);
    return {
      date,
      values: metrics.map(({ key }) =>
        sumReported(rows.map(({ data }) => dailyMetric(data, date, key))),
      ),
    };
  });
  function dayLabel(date: string, values: (number | null)[]) {
    return [
      utcDay(date),
      ...metrics.map(({ label }, i) => {
        const value = values[i];
        return `${t(label)} ${value == null ? t("unknown") : formatValue(value)}`;
      }),
    ].join(" · ");
  }
  const active =
    points.find(({ date }) => date === selectedDate) ??
    points[points.length - 1]!;
  const top = axisTop(
    Math.max(0, ...points.flatMap(({ values }) => values.map((v) => v ?? 0))),
  );
  const partial =
    rows.some(({ data }) => data.partial) ||
    (rows.length > 0 &&
      repositoryCount !== undefined &&
      rows.length < repositoryCount);
  const axisFormat = new Intl.NumberFormat(undefined, { notation: "compact" });

  return (
    <section aria-label={t("activity")} className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1">
        <h2 className="text-title-sm font-semibold">{t("activity")}</h2>
        <span className="text-caption text-muted-foreground">
          {t("activity_coverage")} · {rows.length} / {repositoryCount ?? "—"}
        </span>
      </div>
      {cardGroups.map(({ label, cards }) => (
        <dl
          key={label}
          aria-label={t(label)}
          className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3"
        >
          {cards.map(({ key, title, color }) => (
            <div
              key={key}
              className={cn(
                panel,
                "min-w-0 space-y-2 p-3 first:col-span-2 sm:p-4 sm:first:col-span-1",
              )}
            >
              <dt className="flex items-baseline gap-2 text-body text-muted-foreground">
                <span
                  aria-hidden="true"
                  className={cn("size-2 shrink-0 rounded-sm", color)}
                />
                {t(title)}
              </dt>
              <dd className="break-all text-title font-semibold leading-tight tabular-nums lg:text-display">
                {formatValue(summary(key))}
              </dd>
            </div>
          ))}
        </dl>
      ))}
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
          <h3 className="text-title-sm font-semibold">{t("activity_trend")}</h3>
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
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
          {metrics.map(({ key, label, color }) => (
            <span className="inline-flex items-center gap-1.5" key={key}>
              <i className={cn("size-2 rounded-sm", color)} />
              {t(label)}
            </span>
          ))}
        </div>
        <div className="min-w-0 overflow-x-auto p-1">
          <div
            className="flex gap-2"
            style={{ minWidth: `${days * 2.7 + 2.8}rem` }}
          >
            <div
              aria-hidden="true"
              className="relative flex h-32 shrink-0 flex-col justify-between text-right text-caption tabular-nums text-muted-foreground"
            >
              <span>{axisFormat.format(top)}</span>
              {top > 1 && <span>{axisFormat.format(top / 2)}</span>}
              <span>0</span>
            </div>
            <div className="relative flex min-w-0 flex-1">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 flex h-32 flex-col justify-between"
              >
                <i className="border-t border-dashed" />
                {top > 1 && <i className="border-t border-dashed" />}
                <i className="border-t" />
              </div>
              {points.map(({ date, values }) => (
                <button
                  type="button"
                  key={date}
                  aria-pressed={active.date === date}
                  aria-label={dayLabel(date, values)}
                  onFocus={() => setSelectedDate(date)}
                  onClick={() => setSelectedDate(date)}
                  className="relative min-w-0 flex-1 rounded-sm text-center focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span
                    aria-hidden="true"
                    className="flex h-32 items-end justify-center gap-1"
                  >
                    {metrics.map(({ key, color }, i) => {
                      const value = values[i];
                      return value == null ? (
                        <span
                          className="w-1/4 max-w-8 text-caption text-muted-foreground"
                          key={key}
                        >
                          —
                        </span>
                      ) : (
                        <span
                          key={key}
                          className={cn("w-1/4 max-w-8 rounded-t-sm", color)}
                          style={{
                            height:
                              value === 0
                                ? 2
                                : `max(3px, ${(value / top) * 100}%)`,
                          }}
                        />
                      );
                    })}
                  </span>
                  <span
                    className={cn(
                      "mt-2 block text-caption tabular-nums",
                      active.date === date
                        ? "font-semibold underline underline-offset-4"
                        : "text-muted-foreground",
                    )}
                  >
                    {date.slice(5)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
        <div
          aria-live="polite"
          aria-atomic="true"
          className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-3 text-body tabular-nums"
        >
          <time className="font-medium" dateTime={active.date}>
            {utcDay(active.date)}
          </time>
          {metrics.map(({ key, label }, i) => (
            <span key={key} className="break-all">
              {t(label)} <b>{formatValue(active.values[i] ?? null)}</b>
            </span>
          ))}
        </div>
      </section>
    </section>
  );
}
