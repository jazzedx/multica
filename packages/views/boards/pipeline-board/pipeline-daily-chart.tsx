"use client";

import type { PipelineDayBucket } from "./pipeline-board-model";
import { formatActivityChartDay } from "../../resources/activity-time";
import { useLocale } from "../../i18n/use-locale";
import { useBoardsT } from "../i18n";
import { cn } from "@multica/ui/lib/utils";

/** Bar area height in px; the rest of the 168px chart holds the value labels. */
const BAR_AREA = 96;

type LinePoint = { x: number; y: number; value: number };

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
      y: BAR_AREA - (value / max) * BAR_AREA,
      value,
    };
  });
}

function polyline(points: LinePoint[]): string {
  return points.map((point) => `${point.x},${point.y}`).join(" ");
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
                <polyline
                  points={polyline(commitLine)}
                  fill="none"
                  className="stroke-brand"
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              {hasMerges && mergeLine.length > 1 ? (
                <polyline
                  points={polyline(mergeLine)}
                  fill="none"
                  className="stroke-pr-merged"
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              {hasCommits
                ? commitLine
                    .filter((point) => point.value > 0)
                    .map((point, index) => (
                      <circle
                        key={`c-${index}`}
                        cx={point.x}
                        cy={point.y}
                        r={1.2}
                        className="fill-brand"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))
                : null}
              {hasMerges
                ? mergeLine
                    .filter((point) => point.value > 0)
                    .map((point, index) => (
                      <circle
                        key={`m-${index}`}
                        cx={point.x}
                        cy={point.y}
                        r={1.2}
                        className="fill-pr-merged"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))
                : null}
            </svg>
            <div
              className="relative grid items-end gap-0.5"
              style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}
            >
              {buckets.map((bucket, index) => {
                const commitHeight = bucket.commits
                  ? Math.max(6, (bucket.commits / maxCommits) * (BAR_AREA - 18))
                  : 0;
                const mergeHeight = bucket.merges
                  ? Math.max(6, (bucket.merges / maxMerges) * (BAR_AREA - 18))
                  : 0;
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
                          <span className="pb-0.5 text-[10px] leading-none tabular-nums text-brand">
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
                          <span className="pb-0.5 text-[10px] leading-none tabular-nums text-pr-merged">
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
