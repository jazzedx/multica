"use client";

import { useLocale } from "../../i18n/use-locale";
import { formatActivityChartDay } from "../../resources/activity-time";
import { useBoardsT } from "../i18n";
import type { DeliveryDayBucket } from "./task-stats-data";

export function TaskStatsTrendChart({
  buckets,
  embedded = false,
}: {
  buckets: DeliveryDayBucket[];
  embedded?: boolean;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const maxTotal = Math.max(1, ...buckets.map((b) => b.completed + b.failed));

  const body = (
    <>
      {!embedded ? (
        <div className="px-4 pt-3">
          <h3 className="text-label font-semibold">{t(($) => $.task.stats.trend_title)}</h3>
          <p className="pb-2 text-caption text-muted-foreground">{t(($) => $.task.stats.trend_cap)}</p>
        </div>
      ) : null}
      {buckets.length === 0 ? (
        <p
          className={
            embedded ? "px-4 pb-6 pt-3 text-center text-caption text-muted-foreground" : "px-4 pb-6 text-center text-caption text-muted-foreground"
          }
        >
          {t(($) => $.task.empty)}
        </p>
      ) : (
        <>
          <div
            className={embedded ? "grid h-[9.375rem] items-end gap-2.5 px-4 pt-3 pb-1" : "grid h-[9.375rem] items-end gap-2.5 px-4 pb-1"}
            style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}
          >
            {buckets.map((bucket) => {
              const total = bucket.completed + bucket.failed;
              const okH = bucket.completed
                ? Math.max(4, (bucket.completed / maxTotal) * 112)
                : 0;
              const badH = bucket.failed ? Math.max(4, (bucket.failed / maxTotal) * 112) : 0;
              const label = formatActivityChartDay(bucket.date, locale);
              return (
                <div
                  key={bucket.date}
                  className="flex min-w-0 flex-col items-center justify-end gap-0.5"
                >
                  <span className="font-mono text-caption font-medium tabular-nums text-muted-foreground">
                    {total > 0 ? total : ""}
                  </span>
                  <TrendDayBar badH={badH} okH={okH} bucket={bucket} t={t} />
                  <span className="h-[18px] truncate text-caption text-muted-foreground">{label}</span>
                </div>
              );
            })}
          </div>
          <ul className="m-0 flex list-none gap-3.5 px-4 pb-3 pt-1 text-caption text-muted-foreground">
            <li className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-[3px] bg-brand" />
              {t(($) => $.task.stats.legend_completed)}
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-[3px] bg-destructive" />
              {t(($) => $.task.stats.legend_failed)}
            </li>
          </ul>
        </>
      )}
    </>
  );

  if (embedded) return <div>{body}</div>;
  return <section className="overflow-hidden rounded-xl border bg-card">{body}</section>;
}

function TrendDayBar({
  okH,
  badH,
  bucket,
  t,
}: {
  okH: number;
  badH: number;
  bucket: DeliveryDayBucket;
  t: ReturnType<typeof useBoardsT>["t"];
}) {
  return (
    <div
      className="flex w-full max-w-[2.75rem] flex-col justify-end overflow-hidden rounded-t-[5px] bg-muted"
      role="img"
      tabIndex={0}
      aria-label={t(($) => $.task.stats.trend_day_tip, {
        completed: bucket.completed,
        failed: bucket.failed,
      })}
      title={t(($) => $.task.stats.trend_day_tip, {
        completed: bucket.completed,
        failed: bucket.failed,
      })}
    >
      {badH > 0 ? <span className="w-full bg-destructive" style={{ height: badH }} /> : null}
      {okH > 0 ? <span className="w-full bg-brand" style={{ height: okH }} /> : null}
      {okH === 0 && badH === 0 ? (
        <span className="h-1 w-full bg-border" aria-hidden />
      ) : null}
    </div>
  );
}