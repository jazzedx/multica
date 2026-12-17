"use client";

import { useMemo, useState } from "react";
import type { DashboardWorkloadDailyPoint } from "@multica/core/types";
import { Activity } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import { SegmentedToggle } from "../../../common/segmented-toggle";
import { useT } from "../../../i18n";
import {
  bucketDaily,
  trendChangePoints,
  type TrendBucket,
  type TrendChangePoint,
  type TrendGranularity,
} from "./workload-model";

const GRANULARITIES: TrendGranularity[] = ["day", "week", "month"];

const METRIC_LABEL = {
  created: "wl_trend_metric_created",
  completed: "wl_trend_metric_completed",
  scoreCompleted: "wl_trend_metric_scoreCompleted",
  remaining: "wl_trend_metric_remaining",
  reopened: "wl_trend_metric_reopened",
  blocked: "wl_trend_metric_blocked",
} as const;

function bucketLabel(bucket: TrendBucket, granularity: TrendGranularity): string {
  if (granularity === "day") return bucket.key.slice(5);
  if (granularity === "month") return bucket.key;
  return `${bucket.from.slice(5)}~${bucket.to.slice(5)}`;
}

/** A compact SVG bar chart: created and completed side by side per bucket. */
function TrendBars({
  buckets,
  granularity,
  createdLabel,
  completedLabel,
}: {
  buckets: TrendBucket[];
  granularity: TrendGranularity;
  createdLabel: string;
  completedLabel: string;
}) {
  const width = 640;
  const height = 190;
  const left = 34;
  const bottom = 26;
  const top = 12;
  const plotWidth = width - left - 10;
  const base = height - bottom;
  const peak = Math.max(1, ...buckets.map((bucket) => Math.max(bucket.created, bucket.completed)));
  const slot = plotWidth / Math.max(1, buckets.length);
  const barWidth = Math.max(3, Math.min(16, slot * 0.32));
  const yOf = (value: number) => base - (value / peak) * (base - top);
  return (
    <div className="overflow-x-auto">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${createdLabel} / ${completedLabel}`}
        className="max-w-full"
      >
        {[0, 0.5, 1].map((fraction) => {
          const y = base - (base - top) * fraction;
          return (
            <g key={fraction}>
              <line x1={left} x2={width - 10} y1={y} y2={y} stroke="var(--border)" strokeDasharray={fraction ? "3 5" : undefined} />
              <text x={left - 8} y={y} dy=".32em" textAnchor="end" className="fill-muted-foreground text-[10px]">
                {Math.round(peak * fraction)}
              </text>
            </g>
          );
        })}
        {buckets.map((bucket, index) => {
          const center = left + slot * index + slot / 2;
          const showLabel =
            buckets.length <= 12 || index % Math.ceil(buckets.length / 10) === 0 || index === buckets.length - 1;
          return (
            <g key={bucket.key}>
              <rect
                x={center - barWidth - 1}
                y={yOf(bucket.created)}
                width={barWidth}
                height={base - yOf(bucket.created)}
                rx={2}
                fill="var(--chart-1)"
              />
              <rect
                x={center + 1}
                y={yOf(bucket.completed)}
                width={barWidth}
                height={base - yOf(bucket.completed)}
                rx={2}
                fill="var(--chart-2)"
              />
              {showLabel ? (
                <text x={center} y={height - 8} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                  {bucketLabel(bucket, granularity)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function ChangePointLine({ point }: { point: TrendChangePoint }) {
  const { t } = useT("overview");
  const metric = t(($) => $[METRIC_LABEL[point.metric]]);
  if (point.kind === "status") {
    return (
      <li className="flex flex-wrap items-center gap-2 text-caption">
        <span className="rounded-full bg-warning/15 px-2 py-0.5 text-warning">{t(($) => $.wl_trend_status_change)}</span>
        <span className="tabular-nums text-muted-foreground">{point.bucket}</span>
        <span>
          {point.metric === "reopened"
            ? t(($) => $.wl_trend_reopened_n, { count: point.current })
            : t(($) => $.wl_trend_blocked_n, { count: point.current })}
        </span>
      </li>
    );
  }
  return (
    <li className="flex flex-wrap items-center gap-2 text-caption">
      <span
        className={
          point.kind === "up"
            ? "rounded-full bg-success/15 px-2 py-0.5 text-success"
            : "rounded-full bg-destructive/15 px-2 py-0.5 text-destructive"
        }
      >
        {metric}
      </span>
      <span className="tabular-nums text-muted-foreground">{point.bucket}</span>
      <span>
        {point.kind === "up"
          ? t(($) => $.wl_trend_change_up, { delta: point.delta })
          : t(($) => $.wl_trend_change_down, { delta: Math.abs(point.delta) })}
      </span>
    </li>
  );
}

function TrendBody({ daily }: { daily: readonly DashboardWorkloadDailyPoint[] }) {
  const { t } = useT("overview");
  const [granularity, setGranularity] = useState<TrendGranularity>("day");
  const buckets = useMemo(() => bucketDaily(daily, granularity), [daily, granularity]);
  const changes = useMemo(() => trendChangePoints(buckets), [buckets]);
  const totals = useMemo(() => {
    const created = buckets.reduce((sum, bucket) => sum + bucket.created, 0);
    const completed = buckets.reduce((sum, bucket) => sum + bucket.completed, 0);
    const score = buckets.reduce((sum, bucket) => sum + bucket.scoreCompleted, 0);
    return { created, completed, score, rate: created > 0 ? Math.round((completed / created) * 100) : null };
  }, [buckets]);

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Activity className="size-4 text-muted-foreground" aria-hidden="true" />
          {t(($) => $.wl_trend_dialog_title)}
        </DialogTitle>
        <DialogDescription>{t(($) => $.wl_trend_dialog_hint)}</DialogDescription>
      </DialogHeader>
      <div className="min-w-0 space-y-4">
        <SegmentedToggle
          size="board"
          aria-label={t(($) => $.wl_trend_granularity)}
          value={granularity}
          options={GRANULARITIES.map((option) => [option, t(($) => $[`wl_trend_${option}`])] as const)}
          onChange={(next) => setGranularity(next as TrendGranularity)}
        />
        {buckets.length === 0 ? (
          <p className="rounded-lg bg-muted/50 p-4 text-caption text-muted-foreground">{t(($) => $.wl_trend_empty)}</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                [t(($) => $.wl_trend_total_created), totals.created],
                [t(($) => $.wl_trend_total_completed), totals.completed],
                [t(($) => $.wl_trend_total_score), totals.score],
                [t(($) => $.wl_trend_rate), totals.rate === null ? "—" : `${totals.rate}%`],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg border bg-card px-3 py-2">
                  <div className="text-caption text-muted-foreground">{label}</div>
                  <div className="text-title font-semibold tabular-nums">{value}</div>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-sm bg-[var(--chart-1)]" aria-hidden="true" />
                {t(($) => $.wl_trend_created)}
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-sm bg-[var(--chart-2)]" aria-hidden="true" />
                {t(($) => $.wl_trend_completed)}
              </span>
            </div>
            <TrendBars
              buckets={buckets}
              granularity={granularity}
              createdLabel={t(($) => $.wl_trend_created)}
              completedLabel={t(($) => $.wl_trend_completed)}
            />
            <section className="space-y-2">
              <h3 className="text-label font-medium">{t(($) => $.wl_trend_changes)}</h3>
              {changes.length === 0 ? (
                <p className="text-caption text-muted-foreground">{t(($) => $.wl_trend_changes_empty)}</p>
              ) : (
                <ul className="space-y-1.5">
                  {changes.map((point, index) => (
                    <ChangePointLine key={`${point.bucket}-${point.metric}-${index}`} point={point} />
                  ))}
                </ul>
              )}
            </section>
            <section className="overflow-x-auto">
              <table className="w-full min-w-[36rem] border-collapse text-body">
                <thead>
                  <tr className="border-b text-caption text-muted-foreground">
                    <th scope="col" className="px-2 py-2 text-left font-medium">{t(($) => $.wl_trend_bucket)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_trend_created)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_trend_completed)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_trend_net)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_trend_rate)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_trend_reopened)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_trend_blocked)}</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_trend_remaining)}</th>
                  </tr>
                </thead>
                <tbody>
                  {buckets.map((bucket) => {
                    const net = bucket.completed - bucket.created;
                    return (
                      <tr key={bucket.key} className="border-b border-border/50">
                        <td className="px-2 py-2 tabular-nums">{bucketLabel(bucket, granularity)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{bucket.created}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{bucket.completed}</td>
                        <td className={cnNet(net)}>{net > 0 ? `+${net}` : net}</td>
                        <td className="px-2 py-2 text-right tabular-nums">
                          {bucket.completionRate === null ? "—" : `${bucket.completionRate}%`}
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums">{bucket.reopened}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{bucket.blocked}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{bucket.remaining}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          </>
        )}
      </div>
    </DialogContent>
  );
}

function cnNet(net: number) {
  return `px-2 py-2 text-right tabular-nums ${
    net > 0 ? "text-success" : net < 0 ? "text-destructive" : "text-muted-foreground"
  }`;
}

export function TrendAnalysisDialog({ daily }: { daily: readonly DashboardWorkloadDailyPoint[] }) {
  const { t } = useT("overview");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Activity className="size-4" aria-hidden="true" />
        {t(($) => $.wl_trend_button)}
      </Button>
      {open && <TrendBody daily={daily} />}
    </Dialog>
  );
}
