"use client";

import { cn } from "@multica/ui/lib/utils";
import { useLocale } from "../../i18n/use-locale";
import { formatActivityChartDay } from "../../resources/activity-time";
import { useBoardsT } from "../i18n";
import { barHeight, monotonePath } from "../pipeline-board/pipeline-daily-chart";
import type { DeliveryDayBucket } from "./task-stats-data";

/** Bar area height in px; matches the pipeline board's daily chart. */
const BAR_AREA = 96;

type LinePoint = { x: number; y: number; value: number };

export function trendLinePoints(buckets: DeliveryDayBucket[], max: number): LinePoint[] {
  const count = buckets.length;
  if (count === 0) return [];
  return buckets.map((bucket, index) => {
    const value = bucket.completed + bucket.failed;
    return {
      x: ((index + 0.5) / count) * 100,
      y: BAR_AREA - barHeight(value, max),
      value,
    };
  });
}

export function TaskStatsTrendChart({
  buckets,
  allTime,
}: {
  buckets: DeliveryDayBucket[];
  /** The board covers the whole history; the chart still draws only its latest days. */
  allTime: boolean;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const maxTotal = Math.max(1, ...buckets.map((b) => b.completed + b.failed));
  const line = trendLinePoints(buckets, maxTotal);
  const step = buckets.length > 16 ? 5 : 1;

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="px-4 pt-3">
        <h3 className="text-label font-medium">{t(($) => $.task.stats.trend_title)}</h3>
        <p className="text-caption text-muted-foreground">
          {allTime
            ? t(($) => $.task.stats.trend_cap_all, { days: buckets.length })
            : t(($) => $.task.stats.trend_cap)}
        </p>
      </div>
      {buckets.length === 0 ? (
        <p className="px-4 pb-6 pt-3 text-center text-caption text-muted-foreground">
          {t(($) => $.task.empty)}
        </p>
      ) : (
        <>
          <div className="px-4 pb-2 pt-2">
            <div className="relative">
              <svg
                className="pointer-events-none absolute inset-x-0 top-0 h-24 w-full overflow-visible"
                viewBox={`0 0 100 ${BAR_AREA}`}
                preserveAspectRatio="none"
                aria-hidden
              >
                {line.length > 1 ? (
                  <path
                    d={monotonePath(line)}
                    fill="none"
                    className="stroke-foreground"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                ) : null}
              </svg>
              {/* Nodes are round HTML dots: a circle inside the stretched SVG
                  would be drawn as a wide ellipse. */}
              <div className="pointer-events-none absolute inset-x-0 top-0 z-1 h-24" aria-hidden>
                {line.map((point, index) =>
                  point.value > 0 ? (
                    <span
                      key={`node-${buckets[index]?.date ?? index}`}
                      className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground ring-2 ring-card"
                      style={{ left: `${point.x}%`, top: `${point.y}px` }}
                    />
                  ) : null,
                )}
              </div>
              <div
                className="relative grid items-end gap-2.5"
                style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}
              >
                {buckets.map((bucket, index) => {
                  const total = bucket.completed + bucket.failed;
                  const totalH = barHeight(total, maxTotal);
                  const badH = total > 0 ? (totalH * bucket.failed) / total : 0;
                  const okH = totalH - badH;
                  const label = formatActivityChartDay(bucket.date, locale);
                  const showLabel = index % step === 0 || index === buckets.length - 1;
                  const tip = t(($) => $.task.stats.trend_day_tip, {
                    completed: bucket.completed,
                    failed: bucket.failed,
                  });
                  return (
                    <div
                      key={bucket.date}
                      className="flex min-w-0 flex-col items-center justify-end gap-1"
                    >
                      <div className="flex h-24 w-full flex-col items-center justify-end">
                        <span className="mb-0.5 font-mono text-caption font-medium leading-none tabular-nums text-muted-foreground">
                          {total > 0 ? total : ""}
                        </span>
                        <div
                          className="flex w-[64%] max-w-5 flex-col justify-end overflow-hidden rounded-t-md bg-muted"
                          role="img"
                          tabIndex={0}
                          aria-label={tip}
                          title={tip}
                          style={{ height: totalH > 0 ? totalH : 2 }}
                        >
                          {badH > 0 ? <span className="w-full bg-destructive" style={{ height: badH }} /> : null}
                          {okH > 0 ? <span className="w-full bg-brand" style={{ height: okH }} /> : null}
                        </div>
                      </div>
                      <span
                        className={cn(
                          "h-4 truncate text-caption tabular-nums text-muted-foreground",
                          !showLabel && "invisible",
                        )}
                      >
                        {label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <ul className="m-0 flex list-none flex-wrap gap-3.5 px-4 pb-3 pt-1 text-caption text-muted-foreground">
            <li className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-xs bg-brand" />
              {t(($) => $.task.stats.legend_completed)}
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-xs bg-destructive" />
              {t(($) => $.task.stats.legend_failed)}
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0.5 w-3 rounded-full bg-foreground" />
              {t(($) => $.task.stats.legend_total)}
            </li>
          </ul>
        </>
      )}
    </section>
  );
}
