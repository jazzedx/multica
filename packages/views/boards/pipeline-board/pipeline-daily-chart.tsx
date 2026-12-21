"use client";

import type { PipelineDayBucket } from "./pipeline-board-model";
import { formatActivityChartDay } from "../../resources/activity-time";
import { useLocale } from "../../i18n/use-locale";
import { useBoardsT } from "../i18n";
import { cn } from "@multica/ui/lib/utils";

/** Bar area height in px; the value labels sit in the space above each bar. */
const BAR_AREA = 96;
/** Height kept free above the tallest bar for its value label. */
const LABEL_SPACE = 18;
const PLOT_HEIGHT = BAR_AREA - LABEL_SPACE;

type LinePoint = { x: number; y: number; value: number };

export function barHeight(value: number, max: number): number {
  if (value <= 0) return 0;
  return Math.max(6, (value / max) * PLOT_HEIGHT);
}

function linePoints(
  buckets: PipelineDayBucket[],
  pick: (bucket: PipelineDayBucket) => number,
  max: number,
): LinePoint[] {
  const count = buckets.length;
  if (count === 0) return [];
  return buckets.map((bucket, index) => {
    const value = pick(bucket);
    return {
      x: ((index + 0.5) / count) * 100,
      // Same scale as the bars, so a point sits on the top of its bar and the
      // curve stays below the value labels instead of crossing them.
      y: BAR_AREA - barHeight(value, max),
      value,
    };
  });
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Smooth SVG path through `points` using monotone cubic interpolation
 * (Fritsch-Carlson). Monotone means the curve never overshoots past its data
 * points, so it cannot bulge up into the value labels between two bars.
 */
export function monotonePath(points: LinePoint[]): string {
  const n = points.length;
  const first = points[0];
  if (!first) return "";
  if (n === 1) return `M ${round(first.x)} ${round(first.y)}`;

  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const step = b.x - a.x;
    dx[i] = step;
    slope[i] = step === 0 ? 0 : (b.y - a.y) / step;
  }

  const tangent: number[] = new Array<number>(n).fill(0);
  tangent[0] = slope[0] ?? 0;
  tangent[n - 1] = slope[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i++) {
    const prev = slope[i - 1] ?? 0;
    const next = slope[i] ?? 0;
    const dxi = dx[i] ?? 0;
    const dxPrev = dx[i - 1] ?? 0;
    if (prev * next <= 0) {
      tangent[i] = 0;
    } else {
      const w1 = 2 * dxi + dxPrev;
      const w2 = dxi + 2 * dxPrev;
      tangent[i] = (w1 + w2) / (w1 / prev + w2 / next);
    }
  }

  // Fritsch-Carlson limiter keeps each segment monotone.
  for (let i = 0; i < n - 1; i++) {
    const si = slope[i] ?? 0;
    if (si === 0) {
      tangent[i] = 0;
      tangent[i + 1] = 0;
      continue;
    }
    const a = (tangent[i] ?? 0) / si;
    const b = (tangent[i + 1] ?? 0) / si;
    const sum = a * a + b * b;
    if (sum > 9) {
      const scale = 3 / Math.sqrt(sum);
      tangent[i] = scale * a * si;
      tangent[i + 1] = scale * b * si;
    }
  }

  let d = `M ${round(first.x)} ${round(first.y)}`;
  for (let i = 0; i < n - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const h = (dx[i] ?? 0) / 3;
    const c1x = a.x + h;
    const c1y = a.y + (tangent[i] ?? 0) * h;
    const c2x = b.x - h;
    const c2y = b.y - (tangent[i + 1] ?? 0) * h;
    d += ` C ${round(c1x)} ${round(c1y)}, ${round(c2x)} ${round(c2y)}, ${round(b.x)} ${round(b.y)}`;
  }
  return d;
}

export function PipelineDailyChart({ buckets }: { buckets: PipelineDayBucket[] }) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const maxCommits = Math.max(1, ...buckets.map((b) => b.commits));
  const maxMerges = Math.max(1, ...buckets.map((b) => b.merges));
  const step = buckets.length > 16 ? 5 : 1;
  const totalCommits = buckets.reduce((sum, b) => sum + b.commits, 0);
  const totalMerges = buckets.reduce((sum, b) => sum + b.merges, 0);
  const hasCommits = buckets.some((b) => b.commits > 0);
  const hasMerges = buckets.some((b) => b.merges > 0);
  const commitLine = linePoints(buckets, (b) => b.commits, maxCommits);
  const mergeLine = linePoints(buckets, (b) => b.merges, maxMerges);

  return (
    <section className="rounded-xl border bg-card">
      <div className="px-4 pt-3">
        <h3 className="text-label font-semibold">{t(($) => $.pipeline.daily_title)}</h3>
        {buckets.length > 0 ? (
          <p className="pb-1 text-caption tabular-nums text-muted-foreground">
            {t(($) => $.pipeline.daily_window_totals, {
              commits: totalCommits,
              merges: totalMerges,
            })}
          </p>
        ) : null}
        <DailyChartLegends t={t} />
      </div>
      {buckets.length === 0 ? (
        <p className="px-4 pb-6 text-center text-caption text-muted-foreground">
          {t(($) => $.pipeline.daily_empty)}
        </p>
      ) : (
        <div className="px-4 pb-2">
          <div className="relative">
            <svg
              className="pointer-events-none absolute inset-x-0 top-0 h-[96px] w-full overflow-visible"
              viewBox={`0 0 100 ${BAR_AREA}`}
              preserveAspectRatio="none"
              aria-hidden
            >
              {hasCommits && commitLine.length > 1 ? (
                <path
                  d={monotonePath(commitLine)}
                  fill="none"
                  className="stroke-brand"
                  strokeWidth={1.5}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              {hasMerges && mergeLine.length > 1 ? (
                <path
                  d={monotonePath(mergeLine)}
                  fill="none"
                  className="stroke-pr-merged"
                  strokeWidth={1.5}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
            </svg>
            {/* Nodes are round HTML dots: a circle inside the stretched SVG
                would be drawn as a wide ellipse. */}
            <div
              className="pointer-events-none absolute inset-x-0 top-0 z-1 h-[96px]"
              aria-hidden
            >
              {commitLine.map((point, index) =>
                point.value > 0 ? (
                  <span
                    key={`c-node-${index}`}
                    className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand ring-2 ring-card"
                    style={{ left: `${point.x}%`, top: `${point.y}px` }}
                  />
                ) : null,
              )}
              {mergeLine.map((point, index) =>
                point.value > 0 ? (
                  <span
                    key={`m-node-${index}`}
                    className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-pr-merged ring-2 ring-card"
                    style={{ left: `${point.x}%`, top: `${point.y}px` }}
                  />
                ) : null,
              )}
            </div>
            <div
              className="relative grid items-end"
              style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}
            >
              {buckets.map((bucket, index) => {
                const commitHeight = barHeight(bucket.commits, maxCommits);
                const mergeHeight = barHeight(bucket.merges, maxMerges);
                const label = formatActivityChartDay(bucket.date, locale);
                const showLabel = index % step === 0 || index === buckets.length - 1;
                return (
                  <div key={bucket.date} className="flex min-w-0 flex-col items-center justify-end gap-1">
                    <div className="flex h-[96px] w-full items-end justify-center gap-px">
                      {bucket.commits > 0 ? (
                        <div
                          title={t(($) => $.pipeline.daily_tip_commits, { count: bucket.commits })}
                          className="flex h-full w-[30%] max-w-[11px] flex-col items-center justify-end"
                        >
                          <span className="relative z-2 mb-0.5 rounded-sm bg-card px-0.5 text-[10px] leading-none tabular-nums text-brand">
                            {bucket.commits}
                          </span>
                          <div
                            className="w-full rounded-t-md bg-brand"
                            style={{ height: commitHeight }}
                          />
                        </div>
                      ) : (
                        <span className="h-0 w-[30%] max-w-[11px] border-b-2 border-border" />
                      )}
                      {bucket.merges > 0 ? (
                        <div
                          title={t(($) => $.pipeline.daily_tip_merges, { count: bucket.merges })}
                          className="flex h-full w-[30%] max-w-[11px] flex-col items-center justify-end"
                        >
                          <span className="relative z-2 mb-0.5 rounded-sm bg-card px-0.5 text-[10px] leading-none tabular-nums text-pr-merged">
                            {bucket.merges}
                          </span>
                          <div
                            className="w-full rounded-t-md bg-pr-merged"
                            style={{ height: mergeHeight }}
                          />
                        </div>
                      ) : (
                        <span className="h-0 w-[30%] max-w-[11px] border-b-2 border-border" />
                      )}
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
      )}
    </section>
  );
}

function DailyChartLegends({ t }: { t: ReturnType<typeof useBoardsT>["t"] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 pb-2 text-caption text-muted-foreground">
      <span>
        <span className="mr-1.5 inline-block h-2.5 w-2 rounded-sm bg-brand align-middle" aria-hidden />
        {t(($) => $.pipeline.daily_legend_commits)}
      </span>
      <span>
        <span className="mr-1.5 inline-block h-2.5 w-2 rounded-sm bg-pr-merged align-middle" aria-hidden />
        {t(($) => $.pipeline.daily_legend_merges)}
      </span>
    </div>
  );
}
