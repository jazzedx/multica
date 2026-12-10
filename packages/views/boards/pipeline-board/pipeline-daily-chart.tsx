"use client";

import type { PipelineDayBucket } from "./pipeline-board-model";
import { formatActivityChartDay } from "../../resources/activity-time";
import { useLocale } from "../../i18n/use-locale";
import { useBoardsT } from "../i18n";
import { cn } from "@multica/ui/lib/utils";

export function PipelineDailyChart({ buckets }: { buckets: PipelineDayBucket[] }) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const maxCommits = Math.max(1, ...buckets.map((b) => b.commits));
  const maxMerges = Math.max(1, ...buckets.map((b) => b.merges));
  const step = buckets.length > 16 ? 5 : 1;
  const totalCommits = buckets.reduce((sum, b) => sum + b.commits, 0);
  const totalMerges = buckets.reduce((sum, b) => sum + b.merges, 0);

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
        <div
          className="grid h-[168px] items-end gap-0.5 px-4 pb-2"
          style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}
        >
          {buckets.map((bucket, index) => {
            const commitHeight = bucket.commits
              ? Math.max(8, (bucket.commits / maxCommits) * 112)
              : 0;
            const mergeHeight = bucket.merges ? Math.max(8, (bucket.merges / maxMerges) * 112) : 0;
            const label = formatActivityChartDay(bucket.date, locale);
            const showLabel = index % step === 0 || index === buckets.length - 1;
            return (
              <div key={bucket.date} className="flex min-w-0 flex-col items-center justify-end gap-1">
                <div className="flex h-[112px] w-full items-end justify-center gap-px">
                  {bucket.commits > 0 ? (
                    <div
                      title={t(($) => $.pipeline.daily_tip_commits, { count: bucket.commits })}
                      className="w-[30%] max-w-[11px] rounded-t-md bg-brand/35"
                      style={{ height: commitHeight }}
                    />
                  ) : (
                    <span className="h-0 w-[30%] max-w-[11px] border-b-2 border-border" />
                  )}
                  {bucket.merges > 0 ? (
                    <div
                      title={t(($) => $.pipeline.daily_tip_merges, { count: bucket.merges })}
                      className="w-[30%] max-w-[11px] rounded-t-md bg-brand"
                      style={{ height: mergeHeight }}
                    />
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
      )}
    </section>
  );
}

function DailyChartLegends({ t }: { t: ReturnType<typeof useBoardsT>["t"] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 pb-2 text-caption text-muted-foreground">
      <span>
        <span className="mr-1.5 inline-block h-2.5 w-2 rounded-sm bg-brand/35 align-middle" aria-hidden />
        {t(($) => $.pipeline.daily_legend_commits)}
      </span>
      <span>
        <span className="mr-1.5 inline-block h-2.5 w-2 rounded-sm bg-brand align-middle" aria-hidden />
        {t(($) => $.pipeline.daily_legend_merges)}
      </span>
    </div>
  );
}