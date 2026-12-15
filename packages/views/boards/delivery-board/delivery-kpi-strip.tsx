"use client";

import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { DeliveryKpis, DeliveryFocus } from "./delivery-model";

export function DeliveryKpiStrip({
  kpis,
  focus,
  onSelect,
}: {
  kpis: DeliveryKpis;
  focus: DeliveryFocus;
  onSelect: (next: DeliveryFocus) => void;
}) {
  const { t } = useBoardsT();
  const cells = [
    ["rows", t(($) => $.delivery.kpi.rows), "text-foreground"],
    ["mine", t(($) => $.delivery.kpi.mine), "text-brand"],
    ["overdue", t(($) => $.delivery.kpi.overdue), "text-destructive"],
    ["blocked", t(($) => $.delivery.kpi.blocked), "text-warning"],
  ] as const;
  return (
    <div
      className="grid grid-cols-2 gap-2 @xl:grid-cols-4"
      role="group"
      aria-label={t(($) => $.delivery.kpi.group)}
    >
      {cells.map(([key, label, color]) => {
        const selected = focus === key;
        const unknown = kpis.incomplete && (key === "mine" || key === "blocked");
        return (
          <button
            type="button"
            key={key}
            onClick={() => onSelect(selected ? "rows" : key)}
            aria-pressed={selected}
            aria-label={label + " " + (unknown ? "—" : kpis[key])}
            className={cn(
              "flex min-w-0 items-center justify-between gap-2 rounded-xl border px-3 py-3 text-left text-caption font-medium transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none @2xl:px-4",
              selected ? "border-brand/60 bg-brand/5 text-foreground" : "bg-card text-muted-foreground",
            )}
          >
            {label}
            <span className={cn("text-title-lg font-semibold tabular-nums", kpis[key] > 0 && color)}>
              {unknown ? "—" : <NumberFlow value={kpis[key]} />}
            </span>
          </button>
        );
      })}
    </div>
  );
}
