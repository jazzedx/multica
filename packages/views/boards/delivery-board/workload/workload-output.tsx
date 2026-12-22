"use client";

import { ListChecks } from "@multica/ui/icons";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import type { DashboardWorkloadDailyPoint } from "@multica/core/types";
import { useLocale } from "../../../i18n";
import { useBoardsT } from "../../i18n";
import { trendDateLabel, type WorkloadTrendGranularity } from "./workload-model";

function CountCell({ value, peak, color }: { value: number; peak: number; color: string }) {
  const locale = useLocale();
  return (
    <td className="px-2 py-1.5">
      <span className="flex items-center gap-2">
        <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <span
            className="block h-full rounded-full"
            style={{ width: `${peak > 0 ? (value / peak) * 100 : 0}%`, background: color }}
          />
        </span>
        <span className={value > 0 ? "min-w-6 text-right tabular-nums" : "min-w-6 text-right tabular-nums text-muted-foreground"}>
          {value.toLocaleString(locale)}
        </span>
      </span>
    </td>
  );
}

/**
 * What was created and completed in each day of the range, or each hour of
 * the single-day range, newest first. The server's `completed` counts moves
 * into a done status, not distinct tasks, so the column is named for that and
 * may add up to more than the "tasks completed" card.
 */
export function WorkloadOutputPanel({
  daily,
  granularity,
}: {
  daily: readonly DashboardWorkloadDailyPoint[];
  granularity: WorkloadTrendGranularity;
}) {
  const { t } = useBoardsT();
  const title = granularity === "hour" ? t(($) => $.delivery.workload.output.title_hour) : t(($) => $.delivery.workload.output.title_day);
  const peak = Math.max(0, ...daily.flatMap((point) => [point.created, point.completed]));
  return (
    <Card className="min-w-0 gap-2 shadow-none">
      <CardHeader className="gap-1">
        <CardTitle className="flex items-center gap-2">
          <ListChecks className="size-4 text-muted-foreground" aria-hidden="true" />
          {title}
        </CardTitle>
        <p className="text-caption text-muted-foreground">{t(($) => $.delivery.workload.output.note)}</p>
      </CardHeader>
      <CardContent className="min-w-0">
        {peak === 0 ? (
          <p className="py-10 text-center text-caption text-muted-foreground">
            {t(($) => $.delivery.workload.output.empty)}
          </p>
        ) : (
          <div className="max-h-64 overflow-y-auto" role="region" aria-label={title} tabIndex={0}>
            <table className="w-full table-fixed border-collapse text-caption">
              <thead className="sticky top-0 bg-card text-muted-foreground">
                <tr>
                  <th scope="col" className="w-16 px-2 py-1.5 text-left font-medium">{t(($) => $.delivery.workload.output.time)}</th>
                  <th scope="col" className="px-2 py-1.5 text-right font-medium">{t(($) => $.delivery.workload.output.created)}</th>
                  <th scope="col" className="px-2 py-1.5 text-right font-medium">{t(($) => $.delivery.workload.output.completions)}</th>
                </tr>
              </thead>
              <tbody>
                {[...daily].reverse().map((point) => (
                  <tr key={point.date} className="border-t border-border/50">
                    <th scope="row" className="px-2 py-1.5 text-left font-medium tabular-nums">
                      {trendDateLabel(point.date, granularity)}
                    </th>
                    <CountCell value={point.created} peak={peak} color="var(--chart-1)" />
                    <CountCell value={point.completed} peak={peak} color="var(--success)" />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
