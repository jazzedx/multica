"use client";

import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { DeliveryKpis } from "./delivery-model";

/**
 * The five cells above the table. Every cell counts the rows currently on
 * screen, not the workspace's projects, so filtering changes them — the copy
 * says so, because a number that moves when you filter looks broken otherwise.
 */
export function DeliveryKpiStrip({ kpis }: { kpis: DeliveryKpis }) {
  const { t } = useBoardsT();

  const cells: { key: string; label: string; value: number; warn: boolean; tip?: string }[] = [
    { key: "rows", label: t(($) => $.delivery.kpi.rows), value: kpis.rows, warn: false },
    {
      key: "risky",
      label: t(($) => $.delivery.kpi.risky),
      value: kpis.risky,
      warn: kpis.risky > 0,
    },
    {
      key: "blocked",
      label: t(($) => $.delivery.kpi.blocked),
      value: kpis.blocked,
      warn: kpis.blocked > 0,
      tip: t(($) => $.delivery.kpi.tip_blocked),
    },
    {
      key: "unlinked",
      label: t(($) => $.delivery.kpi.unlinked),
      value: kpis.unlinked,
      warn: kpis.unlinked > 0,
      tip: t(($) => $.delivery.kpi.tip_unlinked),
    },
    {
      key: "overdue",
      label: t(($) => $.delivery.kpi.overdue),
      value: kpis.overdue,
      warn: kpis.overdue > 0,
      tip: t(($) => $.delivery.kpi.tip_overdue),
    },
  ];

  return (
    <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {cells.map((cell) => (
        <div
          key={cell.key}
          className={cn(
            "rounded-lg border border-border bg-surface px-3 py-2.5",
            cell.warn && "border-warning/30",
          )}
          title={cell.tip}
        >
          <span className="block text-caption text-muted-foreground">{cell.label}</span>
          <span
            className={cn(
              "block text-title-sm font-semibold tabular-nums",
              cell.warn && "text-warning-ink",
            )}
          >
            {cell.value}
          </span>
        </div>
      ))}
    </div>
  );
}
