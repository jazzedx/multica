"use client";

import { useMemo, useState } from "react";
import { motion } from "motion/react";
import { useReducedMotion } from "@multica/core/appearance";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { ArrowUpRight, Bot, CheckCheck, Coins, Gauge, GitBranch, Layers, Pin, Users, X } from "@multica/ui/icons";
import type { DashboardWorkloadCodeStatus } from "@multica/core/types";
import { UI_EASE_OUT, UI_MOTION_DURATION } from "@multica/ui/lib/motion";
import { useT, useLocale } from "../../../i18n";
import { formatTokenCount } from "../../../common/format-token-count";
import {
  activeWorkloadRows,
  referenceCost,
  sortWorkloadRows,
  workloadCodeNote,
  workloadCodeVisible,
  workloadCompletedHint,
  workloadCreatedHint,
  type WorkloadRow,
  type WorkloadSummary,
} from "./workload-model";
import { PlotFrame, PlotButton, PlotJump } from "../../../common/plot-frame";
import { MetricDefinition, useMetricDefinition } from "./metric-definition";
import { ratios, workSegments, type WorkloadMode } from "./workload-series";

const colors = {
  aqua: "var(--chart-1)",
  blue: "var(--chart-2)",
  iris: "var(--chart-3)",
  muted: "var(--muted-foreground)",
  red: "var(--destructive)",
  green: "var(--success)",
  amber: "var(--chart-4)",
};
const gaugeKeys = ["issues_created", "runs", "tokens"] as const;
type GaugeKey = (typeof gaugeKeys)[number];
const pigments = { issues_created: colors.aqua, runs: colors.iris, tokens: colors.amber };
const arcSize = 0.76;
const arcStart = 90 + 180 * (1 - arcSize);

function WorkGauges({
  subject,
  baseline,
  mode,
  choose,
}: {
  subject: WorkloadRow | WorkloadSummary;
  baseline?: WorkloadSummary;
  mode: WorkloadMode;
  choose: (key: WorkloadMode) => void;
}) {
  const { t } = useT("overview");
  const data = ratios(subject);
  const team = baseline ? ratios(baseline) : null;
  const [hover, setHover] = useState<GaugeKey | null>(null);
  const active = hover ?? (mode === "issues_completed" ? "issues_created" : mode);
  const labels = {
    issues_created: t(($) => $.wl_completion),
    runs: t(($) => $.wl_success),
    tokens: t(($) => $.viz_priced),
  };
  const percentage = (key: GaugeKey) => (data[key] ? Math.round(data[key].fraction * 100) + "%" : "—");
  const ratio = (key: GaugeKey) => (data[key] ? [data[key].top, data[key].total].join(" / ") : "—");
  return (
    <div className="viz-work-gauge">
      <svg className="viz-gauge-dial" viewBox="-124 -123 248 220" aria-hidden="true">
        <g fill="none" transform={`rotate(${arcStart})`}>
          {Array.from({ length: 51 }, (_, i) => (
            <line
              key={i}
              x1={i % 5 === 0 ? 111 : 115}
              x2="119"
              stroke="var(--viz-muted)"
              strokeOpacity={i % 5 === 0 ? 0.62 : 0.3}
              strokeWidth={i % 5 === 0 ? 1.4 : 1}
              transform={`rotate(${(i / 50) * 360 * arcSize})`}
            />
          ))}
          {gaugeKeys.map((key, i) => {
            const r = 99 - i * 18;
            const c = 2 * Math.PI * r;
            const portion = (data[key]?.fraction ?? 0) * arcSize;
            const color = pigments[key];
            return (
              <g
                key={key}
                strokeWidth={12}
                strokeLinecap="round"
                className="viz-gauge-stroke"
                onPointerEnter={() => setHover(key)}
                onPointerLeave={() => setHover(null)}
                onClick={() => choose(key)}
              >
                <circle r={r} stroke="var(--viz-line)" strokeDasharray={`${c * arcSize} ${c}`} />
                <circle
                  r={r}
                  stroke={color}
                  className="viz-gauge-meter"
                  opacity={portion ? 1 : 0}
                  strokeDasharray={`${portion * c} ${c}`}
                />
                <g
                  className="viz-gauge-needle"
                  style={{ transform: `rotate(${portion * 360}deg)`, opacity: portion ? 1 : 0 }}
                >
                  <circle cx={r} r={10} fill={color} fillOpacity=".21" />
                  <circle cx={r} r={3.5} fill="var(--viz-bg)" stroke={color} strokeWidth="1.5" />
                </g>
                {team?.[key] && (
                  <line
                    x1={r - 6}
                    x2={r + 6}
                    stroke="var(--viz-ink)"
                    strokeWidth="2"
                    transform={`rotate(${team[key].fraction * 360 * arcSize})`}
                  />
                )}
              </g>
            );
          })}
        </g>
        <circle r={52} fill={pigments[active]} fillOpacity=".05" />
        <text y={4} className="viz-gauge-value font-medium" textAnchor="middle" fill={pigments[active]}>
          {percentage(active)}
        </text>
        <text y={23} className="text-caption" textAnchor="middle" fill="var(--viz-muted)">
          {ratio(active)}
        </text>
        {gaugeKeys.map((key, i) => (
          <circle
            key={key}
            r={key === active ? 3.6 : 2.4}
            cx={(i - 1) * 13}
            cy={73}
            fill={pigments[key]}
            opacity={key === active ? 1 : 0.5}
          />
        ))}
      </svg>
      <div className="viz-ratios">
        {gaugeKeys.map((key) => (
          <button
            type="button"
            key={key}
            className="viz-ratio"
            aria-label={labels[key]}
            aria-pressed={key === active}
            title={labels[key] + " · " + ratio(key)}
            onPointerEnter={() => setHover(key)}
            onPointerLeave={() => setHover(null)}
            onClick={() => choose(key)}
          >
            <span className="viz-swatch" style={{ color: pigments[key] }} />
            <span className="truncate">{labels[key]}</span>
            <b>{percentage(key)}</b>
            {team && (
              <span className="viz-benchmark">
                {t(($) => $.wl_report_all)} {team[key] ? Math.round(team[key].fraction * 100) + "%" : "—"}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

export function WorkloadPlot({
  rows,
  summary,
  codeStatus,
  codeCoverage,
  codeProjectScoped = false,
  selected,
  onSelect,
  onDetails,
}: {
  rows: WorkloadRow[];
  summary: WorkloadSummary;
  codeStatus?: DashboardWorkloadCodeStatus;
  codeCoverage?: { connected: number; read: number };
  codeProjectScoped?: boolean;
  selected: WorkloadRow | undefined;
  onSelect: (id: string | null) => void;
  onDetails: (row: WorkloadRow) => void;
}) {
  const { t } = useT("overview");
  const locale = useLocale();
  const reduced = useReducedMotion();
  const [hover, setHover] = useState<string | null>(null);
  const [mode, setMode] = useState<WorkloadMode>("issues_created");
  const ranked = useMemo(() => sortWorkloadRows(activeWorkloadRows(rows), mode), [rows, mode]);
  const max = ranked[0]?.[mode] || 1;
  const person = selected ?? (hover ? ranked.find((d) => d.member_id === hover) : undefined);
  const target = person ?? summary;
  const legends: Record<WorkloadMode, Array<[string, string]>> = {
    issues_created: [
      [t(($) => $.wl_status_done), colors.aqua],
      [t(($) => $.wl_status_active), colors.blue],
      [t(($) => $.wl_status_closed), colors.muted],
    ],
    issues_completed: [
      [t(($) => $.viz_in_window), colors.green],
      [t(($) => $.viz_earlier), colors.blue],
    ],
    runs: [
      [t(($) => $.viz_succeeded), colors.iris],
      [t(($) => $.viz_failed), colors.red],
      [t(($) => $.viz_remaining), colors.muted],
    ],
    tokens: [
      [t(($) => $.viz_token_rest), colors.amber],
      [t(($) => $.viz_include_failed), colors.red],
    ],
  };
  const [highlight, setHighlight] = useState<number | null>(null);
  const segments = workSegments(target, mode);
  const choose = (next: WorkloadMode) => {
    setMode(next);
    setHighlight(null);
  };
  const indicators = [
    {
      key: "issues_created",
      title: t(($) => $.wl_created),
      icon: <Layers />,
      hint: workloadCreatedHint(t(($) => $.wl_created_cap), t(($) => $.wl_done), summary),
    },
    {
      key: "issues_completed",
      title: t(($) => $.wl_completed),
      icon: <CheckCheck />,
      hint: workloadCompletedHint(t(($) => $.wl_completed_cap), summary, (total) =>
        t(($) => $.wl_carried, { total }),
      ),
    },
    {
      key: "runs",
      title: t(($) => $.wl_runs),
      icon: <Bot />,
      hint: t(($) => $.wl_success) + " " + (summary.success === null ? "—" : summary.success + "%"),
    },
    {
      key: "tokens",
      title: t(($) => $.wl_tokens),
      icon: <Coins />,
      hint: t(($) => $.wl_reference_cost) + " " + referenceCost(summary),
    },
  ] as const;
  const current = indicators.find((i) => i.key === mode)!;
  const currentDefinition = useMetricDefinition(mode);
  const value = (v: number | undefined) =>
    v === undefined ? "—" : mode === "tokens" ? formatTokenCount(v) : v.toLocaleString(locale);
  const name = person?.name ?? t(($) => $.wl_report_all);
  const outcome = (row: WorkloadSummary | WorkloadRow) =>
    row.runs > 0 &&
    row.runs_succeeded !== undefined &&
    row.runs_cancelled !== undefined &&
    row.runs_running !== undefined &&
    row.runs_queued !== undefined
      ? t(($) => $.wl_run_mix, {
          succeeded: row.runs_succeeded,
          failed: row.runs_failed,
          cancelledCount: row.runs_cancelled,
          running: row.runs_running,
          queued: row.runs_queued,
        })
      : null;
  const codeVisible = workloadCodeVisible(rows, codeStatus);
  const codeNoteKey = workloadCodeNote(rows, codeStatus, codeCoverage, codeProjectScoped);
  const coverage = codeCoverage && codeCoverage.connected > 0 ? codeCoverage : null;
  const coverageNote = coverage
    ? t(($) => $.wl_code_read, { read: coverage.read, total: coverage.connected })
    : null;
  const codeNote =
    codeNoteKey === "pending" ? t(($) => $.wl_loading)
      : codeNoteKey === "none" ? t(($) => $.wl_code_none)
      : codeNoteKey === "project" ? t(($) => $.wl_code_project)
      : codeNoteKey === "unavailable" ? t(($) => $.wl_code_unavailable)
        : codeNoteKey === "partial" ? t(($) => $.wl_code_partial)
          : codeNoteKey === "truncated" ? t(($) => $.wl_code_truncated)
            : codeNoteKey === "empty" ? t(($) => $.wl_code_empty)
              : null;
  return (
    <PlotFrame
      title={t(($) => $.viz_work)}
      icon={<Gauge />}
      id="workload"
      caption={<span className="viz-note viz-date">{t(($) => $.viz_work_hint)}</span>}
      tools={
        selected ? (
          <PlotButton title={t(($) => $.viz_close)} onClick={() => onSelect(null)}>
            <X />
            {t(($) => $.wl_report_all)}
          </PlotButton>
        ) : null
      }
    >
      <div className="viz-kpis viz-kpis-workload">
        <MetricDefinition
          metric="people"
          render={<div className="viz-kpi" role="group" tabIndex={0} aria-label={t(($) => $.wl_people)} />}
        >
          <span>
            <Users />
            {t(($) => $.wl_people)}
          </span>
          <b>
            <NumberFlow value={summary.activeMembers} locales={locale} />
          </b>
          <small>{t(($) => $.wl_of_members, { total: summary.members })}</small>
        </MetricDefinition>
        {indicators.map(({ key, title, icon, hint }) => (
          <MetricDefinition
            key={key}
            metric={key}
            render={
              <button
                type="button"
                className="viz-kpi"
                onClick={() => choose(key)}
                aria-pressed={mode === key}
                aria-label={title}
              />
            }
          >
            <span>
              {icon}
              {title}
            </span>
            <b>
              {key === "tokens" ? (
                formatTokenCount(summary.tokens)
              ) : summary[key] === undefined ? (
                "—"
              ) : (
                <NumberFlow value={summary[key]} locales={locale} />
              )}
            </b>
            <small>{hint}</small>
          </MetricDefinition>
        ))}
        {/* Repository code volume is a workspace total (it comes from connected
            repositories, not from task-linked pull requests), so it reads as
            one more headline card rather than a per-member column. */}
        <MetricDefinition
          metric="code"
          render={
            <div className="viz-kpi viz-kpi-code" role="group" tabIndex={0} aria-label={t(($) => $.wl_code_title)} />
          }
          detail={codeVisible
            ? t(($) => $.wl_code_title) + " · "
              + t(($) => $.wl_commits) + " " + (summary.commits ?? 0) + " · "
              + t(($) => $.wl_code_merges) + " " + (summary.code_merges ?? 0) + " · "
              + t(($) => $.wl_code) + " +" + (summary.code_additions ?? 0) + " −" + (summary.code_deletions ?? 0)
              + (coverageNote ? " · " + coverageNote : "")
              + (codeNote ? " · " + codeNote : "")
            : codeNote ?? undefined}
        >
          <span>
            <GitBranch />
            {t(($) => $.wl_code_title)}
          </span>
          {codeVisible ? (
            <>
              <b className="viz-code-volume">
                <span>+{(summary.code_additions ?? 0).toLocaleString(locale)}</span>
                <span>−{(summary.code_deletions ?? 0).toLocaleString(locale)}</span>
              </b>
              <small>
                {t(($) => $.wl_commits)} <b className="font-medium text-foreground tabular-nums">{summary.commits ?? 0}</b>
                {" · "}
                {t(($) => $.wl_code_merges)} <b className="font-medium text-foreground tabular-nums">{summary.code_merges ?? 0}</b>
                {coverageNote ? " · " + coverageNote : null}
              </small>
            </>
          ) : (
            <>
              <b>—</b>
              <small>
                {coverageNote}
                {coverageNote && codeNote ? " · " : null}
                {codeNote}
              </small>
            </>
          )}
        </MetricDefinition>
      </div>
      <div className="viz-work-body">
        <div className="viz-work-rings">
          <div className="viz-row justify-center gap-1.5">
            {selected && <Pin className="size-3.5" />}
            <strong className="truncate font-medium" title={name}>
              {name}
            </strong>
          </div>
          <WorkGauges baseline={person ? summary : undefined} subject={target} mode={mode} choose={choose} />
        </div>
        <div className="viz-work-bars">
          <div className="viz-row flex-wrap justify-between gap-2">
            <h3 className="font-medium">{current.title}</h3>
            <div className="viz-work-legend">
              {legends[mode].map(([label, color], index) => (
                <button
                  key={index}
                  type="button"
                  aria-pressed={highlight === index}
                  disabled={!segments}
                  onClick={() => setHighlight(highlight === index ? null : index)}
                >
                  <span className="viz-swatch" style={{ color }} />
                  {label}
                  <b>{value(segments?.[index])}</b>
                </button>
              ))}
            </div>
          </div>
          {/* Tooltips need a pointer or a keyboard, and stay behind a full-screen
              plot; the selected metric is also explained in place. */}
          <p className="viz-note">{currentDefinition}</p>
          <div className="viz-lanes" role="group" aria-label={current.title}>
            {!ranked.length && <p className="viz-muted self-center text-center">{t(($) => $.wl_empty)}</p>}
            {ranked.map((row, i) => {
              const id = row.member_id;
              const series = workSegments(row, mode);
              const total = row[mode];
              const focused = person?.member_id === id;
              const caption = series
                ?.map((n, index) => legends[mode][index]![0] + " " + n.toLocaleString(locale))
                .join(" · ");
              return (
                <motion.button
                  type="button"
                  key={id}
                  className="viz-lane"
                  layout={reduced || ranked.length > 80 ? false : "position"}
                  transition={{ duration: UI_MOTION_DURATION.standard, ease: UI_EASE_OUT }}
                  data-focus={focused || undefined}
                  aria-pressed={selected?.member_id === id}
                  aria-label={row.name + " · " + current.title + " " + value(total)}
                  title={[row.name, caption].filter(Boolean).join(" · ")}
                  onPointerEnter={(e) => {
                    if (e.pointerType !== "touch") setHover(id);
                  }}
                  onPointerLeave={() => setHover(null)}
                  onFocus={() => setHover(id)}
                  onBlur={() => setHover(null)}
                  onClick={() => {
                    onSelect(selected?.member_id === id ? null : id);
                    setHover(null);
                  }}
                >
                  <span className="viz-lane-name">
                    <span
                      className="viz-initial"
                      style={{ color: [colors.aqua, colors.blue, colors.iris, colors.amber][i % 4] }}
                    >
                      {selected?.member_id === id ? <Pin className="size-3.5" /> : Array.from(row.name)[0]}
                    </span>
                    <span className="truncate">{row.name}</span>
                  </span>
                  <span className="viz-lane-stack">
                    {(series ?? [total ?? 0]).map((n, i) => {
                      const color = series ? legends[mode][i]![1] : colors.muted;
                      return (
                        <span
                          key={i}
                          style={{
                            width: (100 * n) / max + "%",
                            color,
                            opacity: highlight === null || highlight === i ? 1 : 0.2,
                          }}
                        />
                      );
                    })}
                  </span>
                  <b>{value(highlight === null ? total : series?.[highlight])}</b>
                </motion.button>
              );
            })}
          </div>
          <div className="viz-work-detail">
            <div className="viz-work-detail-line">
              <b className="truncate" title={name}>
                {name}
              </b>
              <span>
                {t(($) => $.wl_completed)} <b>{target.issues_completed ?? "—"}</b>
              </span>
              <span>
                {t(($) => $.wl_tokens)} <b>{formatTokenCount(target.tokens)}</b>
              </span>
              <span>
                {t(($) => $.wl_reference_cost)} {referenceCost(target)}
              </span>
            </div>
            <div className="viz-row justify-between flex-wrap gap-1.5">
              <span className="viz-note">{outcome(target) ?? t(($) => $.wl_no_result)}</span>
              {selected && (
                <PlotJump title={t(($) => $.viz_inspect)} onJump={() => onDetails(selected)}>
                  {t(($) => $.viz_inspect)}
                  <ArrowUpRight />
                </PlotJump>
              )}
            </div>
          </div>
        </div>
      </div>
    </PlotFrame>
  );
}
