"use client";

import { useState, type ReactNode } from "react";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { ArrowUpRight, Bot, CheckCheck, Coins, Gauge, GitBranch, Layers, Pin, Users, X } from "@multica/ui/icons";
import type { DashboardWorkloadCodeStatus } from "@multica/core/types";
import { useT, useLocale } from "../../../i18n";
import { formatTokenCount } from "../../../common/format-token-count";
import {
  referenceCost,
  workloadCodeNote,
  workloadCodeVisible,
  workloadCompletedHint,
  workloadCreatedHint,
  type WorkloadRow,
  type WorkloadSummary,
} from "./workload-model";
import { PlotFrame, PlotButton, PlotJump } from "../../../common/plot-frame";
import { MetricDefinition, useMetricDefinition } from "./metric-definition";
import { ratios, type WorkloadMode } from "./workload-series";

const colors = {
  aqua: "var(--chart-1)",
  iris: "var(--chart-3)",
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
  projects,
  codeRefreshed,
  loading = false,
}: {
  rows: WorkloadRow[];
  summary: WorkloadSummary;
  codeStatus?: DashboardWorkloadCodeStatus;
  codeCoverage?: { connected: number; read: number };
  codeProjectScoped?: boolean;
  /** When the repository code figures were last refreshed, shown in the code card. */
  codeRefreshed?: string;
  selected: WorkloadRow | undefined;
  onSelect: (id: string | null) => void;
  onDetails: (row: WorkloadRow) => void;
  /** The project delivery section, shown beside the gauge in place of the member lanes. */
  projects?: ReactNode;
  /** Show the frame's loading placeholders while the project section stays live. */
  loading?: boolean;
}) {
  const { t } = useT("overview");
  const locale = useLocale();
  const [mode, setMode] = useState<WorkloadMode>("issues_created");
  const person = selected;
  const target = person ?? summary;
  const choose = (next: WorkloadMode) => setMode(next);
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
  const currentDefinition = useMetricDefinition(mode);
  const name = person?.name ?? t(($) => $.wl_report_all);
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
      {loading ? (
        <>
          <div className="viz-kpis viz-kpis-workload" aria-hidden="true">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="viz-kpi">
                <Skeleton className="h-4 w-20" />
                <Skeleton className="my-1 h-7 w-24" />
                <Skeleton className="h-3 w-28" />
              </div>
            ))}
          </div>
          <div className="viz-work-body">
            <div className="viz-work-rings" aria-hidden="true">
              <Skeleton className="mx-auto h-64 w-64 max-w-full rounded-full" />
            </div>
            <div className="viz-work-projects">{projects}</div>
          </div>
        </>
      ) : (
        <>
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
              {codeRefreshed ? <small>{codeRefreshed}</small> : null}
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
              {/* Tooltips need a pointer or a keyboard, and stay behind a full-screen
                  plot; the selected metric is also explained in place. */}
              <p className="viz-note text-center">{currentDefinition}</p>
              {selected && (
                <div className="viz-row justify-center">
                  <PlotJump title={t(($) => $.viz_inspect)} onJump={() => onDetails(selected)}>
                    {t(($) => $.viz_inspect)}
                    <ArrowUpRight />
                  </PlotJump>
                </div>
              )}
            </div>
            <div className="viz-work-projects">{projects}</div>
          </div>
        </>
      )}
    </PlotFrame>
  );
}
