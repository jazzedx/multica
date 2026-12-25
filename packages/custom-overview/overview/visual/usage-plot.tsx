"use client";

import { useMemo, useState, type ReactNode } from "react";
import { arc, pie } from "d3-shape";
import { useQuery } from "@tanstack/react-query";
import { usageRunTimeDailyOptions } from "../../queries";
import { motion } from "motion/react";
import { useReducedMotion } from "@multica/core/appearance";
import type { DashboardUsageDaily } from "@multica/core/types";
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Clock,
  Coins,
  Layers,
  RotateCcw,
  Waves,
} from "@multica/ui/icons";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { UI_EASE_OUT, UI_MOTION_DURATION } from "@multica/ui/lib/motion";
import { useLocale, useT } from "@multica/views/i18n";
import { formatUsd } from "@multica/views/runtimes/utils";
import { formatTokenCount, type UsageFacts } from "../usage-model";
import { formatLatency } from "../time-model";
import { PlotButton, PlotFrame, PlotJump } from "@multica/views/common/plot-frame";
import { SegmentedToggle } from "@multica/views/common/segmented-toggle";
import { RangePlot } from "./range-plot";
import {
  metricAt,
  parts,
  selectedRuntime,
  summarizeSpan,
  usageSamples,
  type Metric,
  type Span,
} from "./usage-series";

const colors = {
  tokens: "var(--viz-aqua)",
  input: "var(--viz-aqua)",
  output: "var(--viz-iris)",
  cacheRead: "var(--viz-blue)",
  cacheWrite: "var(--viz-amber)",
  costUsd: "var(--viz-amber)",
};

export function formatUsageCost(cost: Pick<UsageFacts, "costUsd" | "costCoverage">) {
  if (cost.costCoverage === "unknown") return "—";
  if (cost.costUsd > 0 && cost.costUsd < 0.01) return "<$0.01";
  return formatUsd(cost.costUsd);
}

function costTick(amount: number) {
  if (!amount) return "$0";
  return (
    "$" +
    (amount < 0.01
      ? amount.toPrecision(2)
      : amount < 10
        ? Number(amount.toFixed(2))
        : formatTokenCount(Math.round(amount)))
  );
}

function Breakdown({
  facts,
  selected,
  labels,
  choose,
}: {
  facts: UsageFacts | null;
  selected: Metric;
  labels: Record<Metric, string>;
  choose: (key: Metric) => void;
}) {
  const { t } = useT("overview");
  const [hover, setHover] = useState<Metric | null>(null);
  const active = hover ?? selected;
  const focus = active === "costUsd" ? "tokens" : active;
  const total = facts?.tokens ?? 0;
  const rings = pie<(typeof parts)[number]>()
    .value((key) => facts?.[key] ?? 0)
    .sort(null)
    .padAngle(0.045)([...parts]);
  const path = arc<(typeof rings)[number]>().innerRadius(63).outerRadius(79).cornerRadius(5);
  return (
    <div className="viz-split" role="group" aria-label={t(($) => $.viz_usage_mix)}>
      <svg width={176} height={176} viewBox="-88 -88 176 176" aria-hidden="true" className="viz-ring">
        <circle r="71" fill="none" stroke="var(--viz-line)" strokeWidth="16" />
        <circle r="55" fill="none" stroke="var(--viz-line)" strokeWidth="1" strokeDasharray="1 4" />
        {rings.map((piece) => {
          const { data: key, value } = piece;
          return (
            value > 0 && (
              <path
                key={key}
                d={path(piece) ?? ""}
                fill={colors[key]}
                className="viz-arc"
                style={{
                  transform: focus === key ? "scale(1.065)" : "scale(1)",
                  opacity: focus === "tokens" || focus === key ? 1 : 0.45,
                }}
                onPointerEnter={() => setHover(key)}
                onPointerLeave={() => setHover(null)}
                onClick={() => choose(key)}
              />
            )
          );
        })}
        <text y="-2" textAnchor="middle" fill="var(--viz-ink)" className="text-title-lg font-medium">
          {facts ? formatTokenCount(facts[focus]) : "—"}
        </text>
        <text y="18" textAnchor="middle" fill="var(--viz-muted)" className="text-caption">
          {focus === "tokens"
            ? t(($) => $.usage_col_tokens)
            : total
              ? Math.round((100 * (facts?.[focus] ?? 0)) / total) + "%"
              : "—"}
        </text>
      </svg>
      <div className="viz-breakdown">
        {parts.map((key) => (
          <button
            key={key}
            type="button"
            className="viz-breakdown-row"
            onPointerEnter={() => setHover(key)}
            onPointerLeave={() => setHover(null)}
            onFocus={() => setHover(key)}
            onBlur={() => setHover(null)}
            onClick={() => choose(key)}
            aria-pressed={selected === key}
            aria-label={labels[key]}
            title={facts ? labels[key] + " · " + facts[key].toLocaleString() : labels[key]}
          >
            <span className="viz-swatch" style={{ color: colors[key] }} />
            <span className="truncate">{labels[key]}</span>
            <b>{facts ? formatTokenCount(facts[key]) : "—"}</b>
            <span className="viz-muted">
              {total ? (((facts?.[key] ?? 0) / total) * 100).toFixed(1) + "%" : "—"}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function UsagePlot({
  wsId,
  projectId,
  rows,
  today,
  days,
  timeZone,
  runs,
  avgSeconds,
  title,
  onOpen,
  footer,
}: {
  wsId: string;
  projectId: string | null;
  rows: DashboardUsageDaily[];
  today: string;
  days: number;
  timeZone: string;
  runs: number | null;
  avgSeconds: number | null;
  /** Replaces the default trend title when the plot stands in for a whole card. */
  title?: string;
  /** Adds a jump to the full usage board in the toolbar. */
  onOpen?: () => void;
  /** Extra summary row drawn under the model mix. */
  footer?: ReactNode;
}) {
  const { t } = useT("overview");
  const locale = useLocale();
  const reduced = useReducedMotion();
  const [metric, setMetric] = useState<Metric>("tokens");
  const [bars, setBars] = useState(false);
  const [pinned, setPinned] = useState<Span | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const samples = useMemo(() => usageSamples(rows, today, days), [rows, today, days]);
  const summary = useMemo(() => summarizeSpan(samples, pinned), [samples, pinned]);
  const { facts } = summary;
  // Load one daily series on first selection. Dragging never changes its query key.
  const timing = useQuery({
    ...usageRunTimeDailyOptions(wsId, days, projectId, { calendar: { timeZone }, today }),
    enabled: !!pinned && !!wsId,
    staleTime: 30000,
  });
  const duration = pinned
    ? selectedRuntime(timing.isError ? undefined : timing.data, summary.start, summary.end)
    : { runs, avgSeconds };
  const labels: Record<Metric, string> = {
    tokens: t(($) => $.usage_total_tokens),
    costUsd: t(($) => $.usage_cost),
    input: t(($) => $.usage_input),
    output: t(($) => $.usage_output),
    cacheRead: t(($) => $.usage_cache_read),
    cacheWrite: t(($) => $.usage_cache_write),
  };
  const points = useMemo(
    () =>
      samples.map((sample) => {
        const value = metricAt(sample.facts, metric);
        return {
          date: sample.date,
          value,
          label:
            value === null
              ? sample.facts
                ? t(($) => $.usage_no_price)
                : t(($) => $.viz_no_record)
              : metric === "costUsd"
                ? formatUsageCost(sample.facts!)
                : value.toLocaleString(locale),
        };
      }),
    [samples, metric, t, locale],
  );
  const visibleFacts = hovered !== null && !pinned ? (samples[hovered]?.facts ?? null) : facts;
  const dateLabel = summary.start === summary.end ? summary.start : [summary.start, summary.end].join(" – ");
  const priceHint = facts
    ? {
        reported: t(($) => $.wl_cost),
        estimated: t(($) => $.usage_estimated),
        partial: t(($) => $.usage_incomplete),
        unknown: t(($) => $.usage_no_price),
      }[facts.costCoverage]
    : t(($) => $.viz_no_record);
  const choose = (key: Metric) => setMetric((prev) => (key === prev ? "tokens" : key));
  const tokenKey = metric === "costUsd" ? "tokens" : metric;
  const legendDate = hovered !== null && !pinned ? samples[hovered]?.date : null;
  return (
    <PlotFrame
      id="usage"
      title={title ?? t(($) => $.viz_trend)}
      icon={title ? <Coins /> : <Waves />}
      caption={<span className="viz-date viz-note">{dateLabel}</span>}
      tools={
        <>
          {pinned && (
            <PlotButton title={t(($) => $.viz_close)} onClick={() => setPinned(null)}>
              <RotateCcw />
              {t(($) => $.viz_period)}
            </PlotButton>
          )}
          <SegmentedToggle
            value={bars ? "bars" : "line"}
            aria-label={title ?? t(($) => $.viz_trend)}
            options={[
              ["line", <span key="line" title={t(($) => $.viz_line)}><Activity /></span>],
              ["bars", <span key="bars" title={t(($) => $.viz_bars)}><BarChart3 /></span>],
            ]}
            onChange={(next) => setBars(next === "bars")}
          />
          {onOpen && (
            <PlotJump title={t(($) => $.open_detail)} onJump={onOpen}>
              {t(($) => $.open_detail)}
              <ArrowUpRight />
            </PlotJump>
          )}
        </>
      }
    >
      <div className="viz-usage-body">
        <div className="viz-usage-chart">
          <div className="viz-stat-pair">
            <button
              type="button"
              onClick={() => setMetric("tokens")}
              aria-pressed={metric !== "costUsd"}
              aria-label={labels.tokens}
            >
              <span className="viz-row gap-1.5 viz-muted">
                <Layers />
                {labels[tokenKey]}
              </span>
              <strong style={{ color: metric === "costUsd" ? "var(--viz-ink)" : colors[tokenKey] }}>
                {facts ? <NumberFlow value={facts[tokenKey]} locales={locale} /> : "—"}
              </strong>
              <span className="viz-note">{t(($) => $.viz_coverage, { count: summary.reported })}</span>
            </button>
            <button
              type="button"
              onClick={() => choose("costUsd")}
              aria-pressed={metric === "costUsd"}
              aria-label={labels.costUsd}
            >
              <span className="viz-row gap-1.5 viz-muted">
                <Coins />
                {labels.costUsd}
              </span>
              <strong style={{ color: metric === "costUsd" ? colors.costUsd : "var(--viz-ink)" }}>
                {facts ? formatUsageCost(facts) : "—"}
              </strong>
              <span className="viz-note">{priceHint}</span>
            </button>
          </div>
          {rows.length ? (
            <RangePlot
              points={points}
              title={labels[metric]}
              color={colors[metric]}
              bars={bars}
              pinned={pinned}
              hovered={hovered}
              onHover={setHovered}
              onPin={setPinned}
              tick={metric === "costUsd" ? costTick : formatTokenCount}
            />
          ) : (
            <p className="viz-range viz-note grid place-items-center">{t(($) => $.usage_no_data)}</p>
          )}
          <div className="viz-plot-hint viz-note">
            <span>{pinned ? t(($) => $.viz_selection) + " · " + dateLabel : t(($) => $.viz_usage_hint)}</span>
            <span title={t(($) => $.usage_source_rollup)}>{timeZone}</span>
          </div>
        </div>
        <div className="viz-mix">
          <div className="viz-row flex-wrap justify-between gap-1">
            <h3 className="font-medium">{t(($) => $.viz_usage_mix)}</h3>
            <span className="viz-note">
              {legendDate || (pinned ? t(($) => $.viz_selection) : t(($) => $.viz_period))}
            </span>
          </div>
          <Breakdown facts={visibleFacts} selected={metric} labels={labels} choose={choose} />
        </div>
      </div>
      <div className="viz-usage-foot">
        <div className="viz-models">
          <span className="viz-note">{t(($) => $.viz_model_mix)}</span>
          {summary.models.length ? (
            summary.models.map((m) => (
              <span
                key={m.key}
                title={m.provider + " · " + m.model + " · " + m.facts.tokens.toLocaleString(locale)}
                className="viz-model"
              >
                <span className="truncate">{m.model || t(($) => $.usage_unreported)}</span>
                <b>{formatTokenCount(m.facts.tokens)}</b>
                <span className="viz-track">
                  <motion.span
                    initial={false}
                    animate={{ scaleX: facts?.tokens ? m.facts.tokens / facts.tokens : 0 }}
                    transition={{ duration: reduced ? 0 : UI_MOTION_DURATION.standard, ease: UI_EASE_OUT }}
                  />
                </span>
              </span>
            ))
          ) : (
            <span className="viz-note">{t(($) => $.viz_no_record)}</span>
          )}
        </div>
        <div className="viz-usage-runtime" title={t(($) => $.usage_bucket_hint)}>
          <span className="viz-note">{pinned ? t(($) => $.viz_selection) : t(($) => $.viz_period)}</span>
          <span className="viz-row gap-1.5">
            <Activity />
            {t(($) => $.usage_runs)}
            <b>{duration.runs ?? "—"}</b>
          </span>
          <span className="viz-row gap-1.5">
            <Clock />
            {t(($) => $.usage_avg_latency)}
            <b>{formatLatency(duration.avgSeconds)}</b>
          </span>
          {pinned && timing.isError && (
            <PlotButton title={t(($) => $.retry)} onClick={() => void timing.refetch()}>
              <RotateCcw />
              {t(($) => $.retry)}
            </PlotButton>
          )}
        </div>
        {footer}
      </div>
    </PlotFrame>
  );
}
