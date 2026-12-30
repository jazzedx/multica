"use client";

import { cn } from "@multica/ui/lib/utils";
import type { PipelineDayBucket } from "./pipeline-board-model";
import { formatActivityChartDay } from "../../resources/activity-time";
import { useLocale } from "../../i18n/use-locale";
import { useBoardsT } from "../i18n";
import { ORIGIN_STYLE } from "./pipeline-origin";
import { PipelineOriginLegend } from "./pipeline-origin-chip";

/** Bar area height in px; the value labels sit in the space above each bar. */
export const BAR_AREA = 96;
/** Height kept free above the tallest bar for its value label. */
export const LABEL_SPACE = 18;
const PLOT_HEIGHT = BAR_AREA - LABEL_SPACE;

type LinePoint = { x: number; y: number; value: number };

export function barHeight(value: number, max: number): number {
  if (value <= 0) return 0;
  return Math.max(6, (value / max) * PLOT_HEIGHT);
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
    dx.push(b.x - a.x);
    slope.push((b.y - a.y) / (b.x - a.x || 1));
  }
  const tangent: number[] = [slope[0] ?? 0];
  for (let i = 1; i < n - 1; i++) {
    const prev = slope[i - 1];
    const next = slope[i];
    tangent.push(prev == null || next == null || prev * next <= 0 ? 0 : (prev + next) / 2);
  }
  tangent.push(slope[n - 2] ?? 0);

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

/** The two families for one day: Multica vs everything else. */
function dayCounts(bucket: PipelineDayBucket): { multica: number; other: number } {
  if (!bucket.origin) return { multica: 0, other: bucket.commits };
  return {
    multica: bucket.origin.multica + bucket.origin.multica_inferred,
    other: bucket.origin.ai_outside + bucket.origin.other,
  };
}

export function PipelineDailyChart({ buckets, loading }: { buckets: PipelineDayBucket[]; loading?: boolean }) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const counts = buckets.map(dayCounts);
  const max = Math.max(1, ...counts.map((c) => Math.max(c.multica, c.other)));
  const step = buckets.length > 16 ? 5 : 1;
  const totalMultica = counts.reduce((s, c) => s + c.multica, 0);
  const totalOther = counts.reduce((s, c) => s + c.other, 0);
  const lineFor = (pick: (c: { multica: number; other: number }) => number): LinePoint[] =>
    counts.map((c, index) => ({
      x: ((index + 0.5) / buckets.length) * 100,
      y: BAR_AREA - barHeight(pick(c), max),
      value: pick(c),
    }));
  const multicaLine = lineFor((c) => c.multica);
  const otherLine = lineFor((c) => c.other);

  return (
    <section className="rounded-xl border bg-card">
      <div className="px-4 pt-3">
        <h3 className="text-label font-medium">{t(($) => $.pipeline.daily_title)}</h3>
        {buckets.length > 0 ? (
          <p className="pb-1 text-caption tabular-nums text-muted-foreground">
            {t(($) => $.pipeline.daily_window_total, { commits: totalMultica + totalOther })}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-x-4 gap-y-1 pb-2">
          <PipelineOriginLegend origin="multica" />
          <PipelineOriginLegend origin="other" />
        </div>
      </div>
      {buckets.length === 0 ? (
        <p className="px-4 pb-6 text-center text-caption text-muted-foreground">
          {loading ? t(($) => $.pipeline.activity_loading) : t(($) => $.pipeline.daily_empty)}
        </p>
      ) : (
        <div className="px-4 pb-2">
          <div className="relative">
            <svg
              className="pointer-events-none absolute inset-x-0 top-0 h-24 w-full overflow-visible"
              viewBox={`0 0 100 ${BAR_AREA}`}
              preserveAspectRatio="none"
              aria-hidden
            >
              <path d={monotonePath(multicaLine)} fill="none" className="stroke-brand" strokeWidth={1.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              <path d={monotonePath(otherLine)} fill="none" className="stroke-muted-foreground" strokeWidth={1.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
            <div className="pointer-events-none absolute inset-x-0 top-0 z-1 h-24" aria-hidden>
              {multicaLine.map((p, i) => p.value > 0 ? (
                <span key={`ma-${i}`} className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand ring-2 ring-card" style={{ left: `${p.x}%`, top: `${p.y}px` }} />
              ) : null)}
              {otherLine.map((p, i) => p.value > 0 ? (
                <span key={`mo-${i}`} className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground ring-2 ring-card" style={{ left: `${p.x}%`, top: `${p.y}px` }} />
              ) : null)}
            </div>
            <div className="relative grid items-end" style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}>
              {buckets.map((bucket, index) => {
                const c = counts[index]!;
                const label = formatActivityChartDay(bucket.date, locale);
                const showLabel = index % step === 0 || index === buckets.length - 1;
                const aH = barHeight(c.multica, max);
                const bH = barHeight(c.other, max);
                return (
                  <div key={bucket.date} className="flex min-w-0 flex-col items-center justify-end gap-1">
                    <div className="flex h-24 w-full items-end justify-center gap-px">
                      <div className="flex h-full w-[30%] max-w-3 flex-col items-center justify-end" title={t(($) => $.pipeline.origin.multica)}>
                        {c.multica > 0 ? (
                          <>
                            <span className="relative z-2 mb-0.5 rounded-sm bg-card px-0.5 text-caption font-mono font-medium leading-none tabular-nums text-muted-foreground">{c.multica}</span>
                            <div className={cn("w-full rounded-t-md", ORIGIN_STYLE.multica.bar)} style={{ height: aH }} />
                          </>
                        ) : (
                          <span className="h-0 w-full border-b-2 border-border" />
                        )}
                      </div>
                      <div className="flex h-full w-[30%] max-w-3 flex-col items-center justify-end" title={t(($) => $.pipeline.origin.other)}>
                        {c.other > 0 ? (
                          <>
                            <span className="relative z-2 mb-0.5 rounded-sm bg-card px-0.5 text-caption font-mono font-medium leading-none tabular-nums text-muted-foreground">{c.other}</span>
                            <div className={cn("w-full rounded-t-md", ORIGIN_STYLE.other.bar)} style={{ height: bH }} />
                          </>
                        ) : (
                          <span className="h-0 w-full border-b-2 border-border" />
                        )}
                      </div>
                    </div>
                    <span className={cn("h-4 truncate text-caption tabular-nums text-muted-foreground", !showLabel && "invisible")}>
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
