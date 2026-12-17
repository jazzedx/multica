"use client";

import type { DashboardWorkloadDailyPoint } from "@multica/core/types";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { useT } from "../../../i18n";

/**
 * The "每日" dimension: one row per calendar day with the number of tasks
 * created and the number completed, plus the open backlog and weighted score.
 * Newest day first — the reader opens this to see what moved today.
 */
export function DailyBreakdown({
  daily,
  days,
}: {
  daily: readonly DashboardWorkloadDailyPoint[];
  days: number;
}) {
  const { t } = useT("overview");
  const rows = [...daily].sort((a, b) => b.date.localeCompare(a.date));
  return (
    <Card className="shadow-none">
      <CardHeader className="pb-1">
        <CardTitle className="text-title-sm">{t(($) => $.wl_daily_title)}</CardTitle>
        <p className="text-caption text-muted-foreground">{t(($) => $.wl_daily_hint, { days })}</p>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {rows.length === 0 ? (
          <p className="py-6 text-center text-caption text-muted-foreground">{t(($) => $.wl_empty)}</p>
        ) : (
          <table className="w-full min-w-[40rem] border-collapse text-body">
            <thead>
              <tr className="border-b border-border/70 text-caption text-muted-foreground">
                <th scope="col" className="px-2 py-2 text-left font-medium">{t(($) => $.wl_daily_date)}</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_daily_created)}</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_daily_completed)}</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_daily_reopened)}</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_daily_blocked)}</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_daily_remaining)}</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">{t(($) => $.wl_daily_score)}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.date} className="border-b border-border/50">
                  <td className="px-2 py-2 tabular-nums">{row.date}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.created}</td>
                  <td className="px-2 py-2 text-right tabular-nums text-success">{row.completed}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.reopened || "—"}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.blocked || "—"}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.remaining}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{row.priority_score_completed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
