"use client";

import type { AiDeliveryKpi } from "./ai-delivery-board-model";
import { KPI_ICONS } from "./icons";
import { ProgressRing } from "./progress-ring";
import { CostHelpTip } from "../reference-rates";
import "./kpi-row.css";

function Sparkline({ label, values }: { label: string; values?: number[] }) {
  const series = values && values.length > 1 ? values : [0, 0, 0, 0, 0, 0, 0];
  const max = Math.max(...series, 1);
  return (
    <div className="flex flex-col gap-1">
      <span>{label}</span>
      <div className="flex h-8 items-end gap-1" aria-hidden="true">
        {series.map((value, index) => (
          <i
            key={index}
            className="block w-1.5 rounded-sm bg-brand/30 last:bg-brand"
            style={{ height: `${Math.max(12, Math.round((value / max) * 100))}%` }}
          />
        ))}
      </div>
    </div>
  );
}

function KpiCell({ kpi, costHelp }: { kpi: AiDeliveryKpi; costHelp?: string }) {
  const Icon = KPI_ICONS[kpi.icon] ?? KPI_ICONS.agents!;
  const ring = kpi.ring;
  return (
    <div
      className="kpi-cell flex min-w-0 flex-col gap-1.5 p-3"
      data-kpi={kpi.key}
      data-testid={`kpi-${kpi.key}`}
    >
      <dt className="flex min-w-0 items-center gap-1.5 text-caption font-medium text-muted-foreground">
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate" title={kpi.label}>
          {kpi.label}
        </span>
        {kpi.key === "cost" && costHelp ? <CostHelpTip text={costHelp} /> : null}
        {kpi.hint ? <span className="truncate font-normal">· {kpi.hint}</span> : null}
      </dt>
      <dd className="m-0 flex items-baseline gap-1.5 text-display-sm font-medium tabular-nums">
        <span className="kpi-value truncate">{kpi.value}</span>
        {kpi.unit ? (
          <span className="kpi-unit text-caption font-normal text-muted-foreground">{kpi.unit}</span>
        ) : null}
        {ring != null ? (
          <ProgressRing value={ring} size={48} className="ml-auto self-center" />
        ) : null}
      </dd>
      {kpi.side.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
          {kpi.side.map((side, index) =>
            side.tone === "spark" ? (
              <Sparkline key={index} label={side.label} values={kpi.spark} />
            ) : (
              <span key={index} className="inline-flex items-baseline gap-1 whitespace-nowrap">
                <span>{side.label}</span>
                {side.value ? (
                  <span className="font-medium text-foreground">{side.value}</span>
                ) : null}
              </span>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

export function KpiRow({
  kpis,
  ariaLabel,
  costHelp,
}: {
  kpis: AiDeliveryKpi[];
  ariaLabel: string;
  costHelp?: string;
}) {
  return (
    <div className="kpi-band-wrap">
      <dl
        className="kpi-band grid overflow-hidden rounded-lg border border-border bg-card"
        aria-label={ariaLabel}
        data-testid="kpi-band"
      >
        {kpis.map((kpi) => (
          <KpiCell key={kpi.key} kpi={kpi} costHelp={costHelp} />
        ))}
      </dl>
    </div>
  );
}
