"use client";

import type { AiDeliveryKpi } from "./ai-delivery-board-model";
import { KPI_ICONS } from "./icons";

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

function KpiCell({ kpi }: { kpi: AiDeliveryKpi }) {
  const Icon = KPI_ICONS[kpi.icon] ?? KPI_ICONS.agents!;
  const ring = kpi.ring;
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 border-border p-3 @4xl:border-l @4xl:first:border-l-0"
      data-kpi={kpi.key}
    >
      <dt className="flex min-w-0 items-center gap-1.5 text-caption font-medium text-muted-foreground">
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate" title={kpi.label}>
          {kpi.label}
        </span>
        {kpi.hint ? <span className="truncate font-normal">· {kpi.hint}</span> : null}
      </dt>
      <dd className="m-0 flex items-baseline gap-1.5 text-display-sm font-medium tabular-nums">
        <span className="kpi-value truncate">{kpi.value}</span>
        {kpi.unit ? (
          <span className="kpi-unit text-caption font-normal text-muted-foreground">{kpi.unit}</span>
        ) : null}
        {ring != null ? (
          <span className="kpi-ring relative ml-auto inline-flex size-9 shrink-0 items-center justify-center">
            <svg viewBox="0 0 36 36" className="size-9" aria-hidden="true">
              <circle cx="18" cy="18" r="14" fill="none" stroke="var(--border)" strokeWidth="3" />
              <circle
                cx="18"
                cy="18"
                r="14"
                fill="none"
                stroke="var(--brand)"
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray={`${(ring / 100) * 88} 88`}
                transform="rotate(-90 18 18)"
              />
            </svg>
            <span className="absolute inset-0 grid place-items-center text-caption font-medium text-foreground">
              {ring}%
            </span>
          </span>
        ) : null}
      </dd>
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
    </div>
  );
}

export function KpiRow({ kpis, ariaLabel }: { kpis: AiDeliveryKpi[]; ariaLabel: string }) {
  return (
    <dl
      className="grid grid-cols-1 overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-2 md:grid-cols-3 @4xl:grid-cols-6"
      aria-label={ariaLabel}
    >
      {kpis.map((kpi) => (
        <KpiCell key={kpi.key} kpi={kpi} />
      ))}
    </dl>
  );
}
