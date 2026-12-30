"use client";

import type { CSSProperties } from "react";
import type { AiDeliveryKpi } from "./ai-delivery-board-model";
import { KPI_ICONS } from "./icons";

function Sparkline({ label, values }: { label: string; values?: number[] }) {
  const series = values && values.length > 1 ? values : [0, 0, 0, 0, 0, 0, 0];
  const max = Math.max(...series, 1);
  const points = series.map((value, index) => {
    const x = series.length > 1 ? 1 + (index / (series.length - 1)) * 62 : 32;
    const y = 20 - (value / max) * 16;
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  const line = points.map((point, index) => `${index === 0 ? "M" : "L"}${point}`).join(" ");
  return (
    <div className="kpi-side spark-wrap">
      <span className="kpi-side-label">{label}</span>
      <svg className="spark" viewBox="0 0 64 22" preserveAspectRatio="none" aria-hidden="true">
        <path d={line} fill="none" stroke="var(--teal)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        <path d={`${line} L63 22 L1 22Z`} fill="url(#ai-spark-fill)" />
        <defs>
          <linearGradient id="ai-spark-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--teal)" stopOpacity="0.18" />
            <stop offset="1" stopColor="var(--teal)" stopOpacity="0" />
          </linearGradient>
        </defs>
      </svg>
    </div>
  );
}

function KpiCard({ kpi }: { kpi: AiDeliveryKpi }) {
  const Icon = KPI_ICONS[kpi.icon] ?? KPI_ICONS.agents!;
  const ring = kpi.ring;
  return (
    <article className={`kpi-card tone-${kpi.tone}`} data-kpi={kpi.key}>
      <div className="kpi-icon">
        <Icon aria-hidden="true" />
      </div>
      <div className="kpi-main">
        <div className="kpi-label">
          {kpi.label}
          {kpi.hint ? <span className="kpi-hint">· {kpi.hint}</span> : null}
        </div>
        <div className="kpi-value-row">
          <span className="kpi-value">{kpi.value}</span>
          {kpi.unit ? <span className="kpi-unit">{kpi.unit}</span> : null}
          {ring != null ? (
            <div className="kpi-ring" style={{ "--pct": ring } as CSSProperties}>
              <svg viewBox="0 0 44 44" aria-hidden="true">
                <circle cx="22" cy="22" r="17" fill="none" stroke="var(--border)" strokeWidth="4" />
                <circle
                  cx="22"
                  cy="22"
                  r="17"
                  fill="none"
                  stroke="var(--purple)"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeDasharray={`${(ring / 100) * 106.8} 106.8`}
                  transform="rotate(-90 22 22)"
                />
              </svg>
              <span>{ring}%</span>
            </div>
          ) : null}
        </div>
      </div>
      <div className="kpi-side-wrap">
        {kpi.side.map((side, index) =>
          side.tone === "spark" ? (
            <Sparkline key={index} label={side.label} values={kpi.spark} />
          ) : (
            <div key={index} className={`kpi-side ${side.tone === "green" ? "is-green" : ""}`}>
              <span className="kpi-side-label">{side.label}</span>
              {side.value ? <span className="kpi-side-value">{side.value}</span> : null}
            </div>
          ),
        )}
      </div>
    </article>
  );
}

export function KpiRow({ kpis, ariaLabel }: { kpis: AiDeliveryKpi[]; ariaLabel: string }) {
  return (
    <section className="kpi-row" aria-label={ariaLabel}>
      {kpis.map((kpi) => (
        <KpiCard key={kpi.key} kpi={kpi} />
      ))}
    </section>
  );
}
