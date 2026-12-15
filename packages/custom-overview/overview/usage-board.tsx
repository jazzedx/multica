"use client";

import { useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { Activity, ArrowLeft, BarChart3, Users } from "@multica/ui/icons";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@multica/ui/components/ui/chart";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import { calendarInZone } from "@multica/core/calendar";
import { useBoardDay } from "@multica/views/boards/use-board-day";
import { useLocale, useT } from "@multica/views/i18n";
import { formatUsd } from "@multica/views/runtimes/utils";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "@multica/views/navigation";
import type { Agent, AgentTask, Squad } from "@multica/core/types";
import {
  dashboardRunTimeOptions,
  dashboardUsageByAgentOptions,
  dashboardUsageDailyOptions,
  issueRunsOptions,
  issueUsageOptions,
  stageMessagesOptions,
  stageReceiptOptions,
  usageProjectListOptions,
  usageProjectIssuesOptions,
  USAGE_PAGE_SIZE,
} from "../queries";
import {
  buildRunStages,
  buildStageRows,
  collectStageAdvice,
  type StageAdviceId,
  type StageId,
  type StageRow,
  type StageSignal,
  type StageSignalId,
  type StageSource,
} from "./stage-model";
import {
  buildPhaseBreakdown,
  phaseBreakdownReported,
  type PhaseBreakdownRow,
} from "./phase-model";
import {
  buildProjectUsage,
  dailyTrend,
  filterUsageTable,
  foldRunsByRole,
  foldUsageByAgent,
  formatTokenCount,
  runUsage,
  sortUsageTable,
  sumIssueUsage,
  summarizeUsageRows,
  usageTableModels,
  withRoleModels,
  type TokenBreakdown,
  type UsageFacts,
  type UsagePresence,
  type UsageTableRow,
  type UsageTableSortKey,
} from "./usage-model";
import {
  dailyRunTimeTrend,
  foldRunTimesByRole,
  formatDuration,
  formatLatency,
  runTime,
  summarizeRunTimes,
  type DailyTimePoint,
  type RoleTimeRow,
  type RunTimeRow,
  type RunTimeSummary,
} from "./time-model";

const RANGES = [7, 30, 90] as const;
/** Guard against a pathological number of issues/projects fanning out queries. */
const MAX_SCOPED_ROWS = 100;
/** Cross-task comparison is opt-in, so only a bounded sibling fan-out is paid. */
const STAGE_CROSS_TASK_LIMIT = 6;

const STAGE_IDS: StageId[] = ["queue", "dispatch", "context", "execution"];

type UsageState = {
  projectId: string | null;
  issueId: string | null;
  showRoles: boolean;
};

function formatUsageCost(cost: Pick<UsageFacts, "costUsd" | "costCoverage">) {
  if (cost.costCoverage === "unknown") return "—";
  if (cost.costUsd > 0 && cost.costUsd < 0.01) return "<$0.01";
  return formatUsd(cost.costUsd);
}

export function TokenTiles({
  totals,
  runs,
  runLabel,
  coverage,
  cost,
  avgSeconds,
}: {
  totals: TokenBreakdown;
  runs: number | null;
  runLabel: string;
  coverage?: string;
  cost: Pick<UsageFacts, "costUsd" | "costCoverage">;
  avgSeconds: number | null;
}) {
  const { t } = useT("overview");
  const tiles: Array<{ label: string; value: string; detail?: string; tone?: "info" | "warning" | "success" }> = [
    { label: t(($) => $.usage_total_tokens), value: formatTokenCount(totals.tokens), tone: "info" },
    { label: t(($) => $.usage_input), value: formatTokenCount(totals.input) },
    { label: t(($) => $.usage_output), value: formatTokenCount(totals.output) },
    {
      label: t(($) => $.usage_cache),
      value: formatTokenCount(totals.cacheRead + totals.cacheWrite),
      detail: `${formatTokenCount(totals.cacheRead)} / ${formatTokenCount(totals.cacheWrite)}`,
    },
    {
      label: runLabel,
      value: runs === null ? "—" : formatTokenCount(runs),
      detail: coverage,
      tone: "success",
    },
    {
      label: t(($) => $.usage_cost),
      value: formatUsageCost(cost),
      detail: {
        reported: t(($) => $.wl_cost),
        estimated: t(($) => $.usage_estimated),
        partial: t(($) => $.usage_incomplete),
        unknown: t(($) => $.usage_no_price),
      }[cost.costCoverage],
      tone: "warning",
    },
    { label: t(($) => $.usage_avg_latency), value: formatLatency(avgSeconds) },
  ];
  return (
    <section className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label={t(($) => $.usage_total_tokens)}>
      {tiles.map((tile) => (
        <Card key={tile.label} size="sm" className="relative gap-1 overflow-hidden py-2 shadow-none">
          <div className={cn(
            "absolute inset-y-0 left-0 w-0.5",
            tile.tone === "info" && "bg-info",
            tile.tone === "success" && "bg-success",
            tile.tone === "warning" && "bg-warning",
            !tile.tone && "bg-muted-foreground/40",
          )} />
          <CardHeader className="px-3 pb-0">
            <span className="text-caption text-muted-foreground">{tile.label}</span>
          </CardHeader>
          <CardContent className="px-3">
            <span className="block font-heading text-title-lg font-semibold tabular-nums leading-none">{tile.value}</span>
            {tile.detail && <span className="mt-1 block text-caption text-muted-foreground">{tile.detail}</span>}
          </CardContent>
        </Card>
      ))}
    </section>
  );
}

function TimeTiles({ summary, coverage }: { summary: RunTimeSummary; coverage: string }) {
  const { t } = useT("overview");
  const tiles: Array<{ label: string; value: string; detail?: string; tone?: "info" | "success" }> = [
    {
      label: t(($) => $.usage_time_total),
      value: formatDuration(summary.totalSeconds),
      tone: "info",
    },
    {
      label: t(($) => $.usage_runs),
      value: formatTokenCount(summary.reportedRuns),
      detail: t(($) => $.usage_time_metered_runs),
      tone: "success",
    },
  ];
  return (
    <section className="space-y-1.5" aria-label={t(($) => $.usage_time_spent)}>
      <div className="grid gap-3 sm:grid-cols-2">
        {tiles.map((tile) => (
          <Card key={tile.label} size="sm" className="relative gap-2 overflow-hidden shadow-none">
            <div className={cn(
              "absolute inset-y-0 left-0 w-0.5",
              tile.tone === "info" && "bg-info",
              tile.tone === "success" && "bg-success",
            )} />
            <CardHeader className="pb-0">
              <span className="text-label text-muted-foreground">{tile.label}</span>
            </CardHeader>
            <CardContent className="flex items-end justify-between gap-2">
              <span className="font-heading text-2xl font-semibold tabular-nums">{tile.value}</span>
              {tile.detail && <span className="pb-1 text-caption text-muted-foreground">{tile.detail}</span>}
            </CardContent>
          </Card>
        ))}
      </div>
      <p className="text-caption text-muted-foreground">{coverage}</p>
    </section>
  );
}

const TREND_PLOT_HEIGHT = 148;

function BarTrend({
  label,
  points,
  color,
  formatValue,
}: {
  label: string;
  points: Array<{ date: string; value: number; title: string }>;
  color: string;
  formatValue: (value: number) => string;
}) {
  const max = Math.max(0, ...points.map((point) => point.value));
  const levels = [1, 0.75, 0.5, 0.25, 0];
  return (
    <div role="img" aria-label={label}>
      <div className="flex gap-2">
        <div className="relative w-14 shrink-0" style={{ height: TREND_PLOT_HEIGHT }}>
          {levels.map((level) => (
            <span
              key={level}
              className={cn(
                "absolute right-0 text-[10px] leading-none tabular-nums text-muted-foreground",
                level === 1 && "top-0",
                level === 0 && "bottom-0",
                level !== 1 && level !== 0 && "-translate-y-1/2",
              )}
              style={level === 1 || level === 0 ? undefined : { top: `${(1 - level) * 100}%` }}
            >
              {formatValue(max * level)}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1" style={{ height: TREND_PLOT_HEIGHT }}>
          {levels.map((level) => (
            <div
              key={level}
              className="pointer-events-none absolute inset-x-0 border-t border-border/70"
              style={{ top: `${(1 - level) * 100}%` }}
            />
          ))}
          <div className="absolute inset-0 flex items-end gap-1 px-0.5">
            {points.map((point) => {
              const height = max > 0 && point.value > 0
                ? Math.max(3, Math.round((point.value / max) * TREND_PLOT_HEIGHT))
                : 0;
              return (
                <div key={point.date} className="flex h-full min-w-0 flex-1 items-end" title={point.title}>
                  <span className="block w-full rounded-t-sm" style={{ height, backgroundColor: color }} />
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="mt-1 flex gap-1 pl-16">
        {points.map((point) => (
          <span key={point.date} className="min-w-0 flex-1 truncate text-center text-[9px] text-muted-foreground">
            {point.date.slice(5)}
          </span>
        ))}
      </div>
    </div>
  );
}

function TimeTrendCard({ points, noData }: { points: DailyTimePoint[]; noData: boolean }) {
  const { t } = useT("overview");
  return (
    <Card className="gap-2 shadow-none">
      <CardHeader className="flex flex-row items-center justify-between gap-3 pb-1">
        <CardTitle className="flex items-center gap-2">
          <BarChart3 className="size-4 text-muted-foreground" aria-hidden="true" />
          {t(($) => $.usage_time_trend)}
        </CardTitle>
        <span className="text-caption text-muted-foreground">{t(($) => $.usage_time_source)}</span>
      </CardHeader>
      <CardContent>
        {noData ? (
          <div className="flex min-h-32 items-center justify-center text-body text-muted-foreground">
            {t(($) => $.usage_time_no_data)}
          </div>
        ) : (
          <BarTrend
            label={t(($) => $.usage_time_trend)}
            color="var(--chart-2)"
            formatValue={(value) => formatDuration(Math.round(value))}
            points={points.map((point) => ({
              date: point.date,
              value: point.seconds,
              title: `${point.date}: ${formatDuration(point.seconds)} · ${point.runs}`,
            }))}
          />
        )}
      </CardContent>
    </Card>
  );
}

function AgentTimeCard({
  rows,
  agentNames,
  squadNames,
  noData,
}: {
  rows: RoleTimeRow[];
  agentNames: Map<string, string>;
  squadNames: Map<string, string>;
  noData: string;
}) {
  const { t } = useT("overview");
  const max = Math.max(1, ...rows.map((row) => row.seconds));
  return (
    <Card className="gap-2 shadow-none">
      <CardHeader className="pb-1">
        <CardTitle>{t(($) => $.usage_time_by_agent)}</CardTitle>
        <p className="text-caption text-muted-foreground">{t(($) => $.usage_time_source)}</p>
      </CardHeader>
      <CardContent className="divide-y divide-border/60">
        {rows.length === 0 ? (
          <div className="flex min-h-24 items-center justify-center text-body text-muted-foreground">{noData}</div>
        ) : rows.map((row) => (
          <div key={row.agentId} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium">
                {agentNames.get(row.agentId) ?? row.agentId}
              </span>
              <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                {t(($) => $.usage_run_count, { count: row.reportedRuns })}
                {row.unreportedRuns > 0
                  ? ` · ${t(($) => $.usage_unreported)} ${row.unreportedRuns}`
                  : ""}
                {row.inFlightRuns > 0
                  ? ` · ${t(($) => $.usage_time_in_flight)} ${row.inFlightRuns}`
                  : ""}
                {row.squadIds.length
                  ? ` · ${row.squadIds.map((id) => squadNames.get(id) ?? id).join(", ")}`
                  : ""}
              </span>
            </span>
            <span className="hidden w-20 shrink-0 sm:block">
              <span className="block h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full rounded-full bg-success/70"
                  style={{ width: `${Math.round((row.seconds / max) * 100)}%` }}
                />
              </span>
            </span>
            <span className="w-24 shrink-0 text-right text-body font-semibold tabular-nums">
              {row.reportedRuns > 0 ? formatDuration(row.seconds) : t(($) => $.usage_unreported)}
            </span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function stageSignalValue(signal: StageSignal, unreported: string): string {
  if (!signal.reported) return unreported;
  if (signal.id === "prompt_bytes" || signal.id === "brief_bytes" || signal.id === "context_bytes") {
    return `${formatTokenCount(Number(signal.value))} B`;
  }
  return signal.value;
}

/**
 * The measured phase breakdown — the answer to "why did this run take 34
 * minutes". Every row is a daemon measurement; a run that never reported phases
 * shows the historical notice instead of a fabricated zero breakdown.
 */
function PhaseBreakdownCard({ rows, reported }: { rows: PhaseBreakdownRow[]; reported: boolean }) {
  const { t } = useT("overview");
  const unreported = t(($) => $.usage_unreported);
  const phaseLabel = (phase: string): string => {
    switch (phase) {
      case "prepare": return t(($) => $.usage_phase_prepare);
      case "waiting": return t(($) => $.usage_phase_waiting);
      case "reasoning": return t(($) => $.usage_phase_reasoning);
      case "tool": return t(($) => $.usage_phase_tool);
      case "finalize": return t(($) => $.usage_phase_finalize);
      // A newer daemon's phase is real measurement; show its raw name rather
      // than hiding it.
      default: return phase;
    }
  };
  const phaseHint = (phase: string): string => {
    switch (phase) {
      case "prepare": return t(($) => $.usage_phase_prepare_hint);
      case "waiting": return t(($) => $.usage_phase_waiting_hint);
      case "reasoning": return t(($) => $.usage_phase_reasoning_hint);
      case "tool": return t(($) => $.usage_phase_tool_hint);
      case "finalize": return t(($) => $.usage_phase_finalize_hint);
      default: return "";
    }
  };

  return (
    <Card className="gap-2 shadow-none" data-testid="phase-breakdown">
      <CardHeader className="pb-1">
        <CardTitle>{t(($) => $.usage_phase_title)}</CardTitle>
        <p className="text-caption text-muted-foreground">{t(($) => $.usage_phase_hint)}</p>
      </CardHeader>
      <CardContent className="space-y-2">
        {!reported ? (
          <p className="rounded-md border border-dashed p-3 text-caption text-muted-foreground" data-testid="phase-unreported">
            {t(($) => $.usage_phase_historical)}
          </p>
        ) : rows.map((row) => (
          <div key={row.phase} className="rounded-lg border p-3" data-testid={`phase-row-${row.phase}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-body font-medium">{phaseLabel(row.phase)}</p>
                {phaseHint(row.phase) && (
                  <p className="text-caption text-muted-foreground">{phaseHint(row.phase)}</p>
                )}
              </div>
              <div className="flex shrink-0 gap-4 text-right">
                <div>
                  <span className="block text-caption text-muted-foreground">{t(($) => $.usage_time_spent)}</span>
                  <span className="font-semibold tabular-nums">
                    {row.seconds === null ? unreported : formatDuration(row.seconds)}
                  </span>
                </div>
                <div>
                  <span className="block text-caption text-muted-foreground">{t(($) => $.usage_total_tokens)}</span>
                  <span className="font-semibold tabular-nums">
                    {row.tokens === null ? unreported : formatTokenCount(row.tokens.tokens)}
                  </span>
                  {row.tokenScope === "phase" && (
                    <span className="block text-caption text-muted-foreground">
                      {t(($) => $.usage_phase_tokens_metered)}
                    </span>
                  )}
                </div>
              </div>
            </div>
            {row.models.length > 0 && (
              <p className="mt-2 text-caption text-muted-foreground">
                {t(($) => $.usage_stage_signal_models)}: {row.models.join(", ")}
              </p>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function StageBreakdownCard({
  rows,
  messagesLoaded,
  messagesError,
  receiptLoaded,
  receiptError,
  onClose,
}: {
  rows: StageRow[];
  messagesLoaded: boolean;
  messagesError: boolean;
  receiptLoaded: boolean;
  receiptError: boolean;
  onClose: () => void;
}) {
  const { t } = useT("overview");
  const stageLabels: Record<StageId, string> = {
    queue: t(($) => $.usage_stage_queue),
    dispatch: t(($) => $.usage_stage_dispatch),
    context: t(($) => $.usage_stage_context),
    execution: t(($) => $.usage_stage_execution),
  };
  const stageHints: Record<StageId, string> = {
    queue: t(($) => $.usage_stage_queue_hint),
    dispatch: t(($) => $.usage_stage_dispatch_hint),
    context: t(($) => $.usage_stage_context_hint),
    execution: t(($) => $.usage_stage_execution_hint),
  };
  const signalLabel = (id: StageSignalId): string => {
    switch (id) {
      case "status": return t(($) => $.usage_stage_signal_status);
      case "attempt": return t(($) => $.usage_stage_signal_attempt);
      case "failure": return t(($) => $.usage_stage_signal_failure);
      case "runtime": return t(($) => $.usage_stage_signal_runtime);
      case "prompt_bytes": return t(($) => $.usage_stage_signal_prompt_bytes);
      case "brief_bytes": return t(($) => $.usage_stage_signal_brief_bytes);
      case "context_bytes": return t(($) => $.usage_stage_signal_context_bytes);
      case "context_sources": return t(($) => $.usage_stage_signal_context_sources);
      case "mcp_servers": return t(($) => $.usage_stage_signal_mcp_servers);
      case "session": return t(($) => $.usage_stage_signal_session);
      case "recorded_at": return t(($) => $.usage_stage_signal_recorded_at);
      case "models": return t(($) => $.usage_stage_signal_models);
      case "tool_calls": return t(($) => $.usage_stage_signal_tool_calls);
      case "tool_results": return t(($) => $.usage_stage_signal_tool_results);
      case "tool_latency": return t(($) => $.usage_stage_signal_tool_latency);
      case "thinking": return t(($) => $.usage_stage_signal_thinking);
      case "errors": return t(($) => $.usage_stage_signal_errors);
      case "token_scope": return t(($) => $.usage_stage_signal_token_scope);
    }
  };
  const adviceLabel = (id: StageAdviceId): string => {
    switch (id) {
      case "none": return t(($) => $.usage_stage_advice_none);
      case "queue_backlog": return t(($) => $.usage_stage_advice_queue_backlog);
      case "retry": return t(($) => $.usage_stage_advice_retry);
      case "context_size": return t(($) => $.usage_stage_advice_context_size);
      case "context_sources": return t(($) => $.usage_stage_advice_context_sources);
      case "session_reuse": return t(($) => $.usage_stage_advice_session_reuse);
      case "failures": return t(($) => $.usage_stage_advice_failures);
      case "tools": return t(($) => $.usage_stage_advice_tools);
      case "tool_latency": return t(($) => $.usage_stage_advice_tool_latency);
      case "models": return t(($) => $.usage_stage_advice_models);
    }
  };
  const sourceLabel = (id: StageSource): string => {
    switch (id) {
      case "task_timestamps": return t(($) => $.usage_stage_source_task_timestamps);
      case "context_receipt": return t(($) => $.usage_stage_source_context_receipt);
      case "task_messages": return t(($) => $.usage_stage_source_task_messages);
      case "task_usage": return t(($) => $.usage_stage_source_task_usage);
    }
  };
  const advice = collectStageAdvice(rows);
  const unreported = t(($) => $.usage_unreported);

  return (
    <Card className="gap-2 shadow-none" data-testid="stage-breakdown">
      <CardHeader className="flex flex-row items-start justify-between gap-3 pb-1">
        <div>
          <CardTitle>{t(($) => $.usage_stage_title)}</CardTitle>
          <p className="text-caption text-muted-foreground">{t(($) => $.usage_stage_hint)}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border px-2.5 py-1 text-body hover:bg-muted"
        >
          {t(($) => $.usage_stage_close)}
        </button>
      </CardHeader>
      <CardContent className="space-y-3">
        {(messagesError || receiptError) && (
          <p className="rounded-md bg-destructive/10 p-2 text-caption text-destructive">
            {t(($) => $.usage_stage_detail_error)}
          </p>
        )}
        {!messagesLoaded && !messagesError && (
          <p className="text-caption text-muted-foreground">{t(($) => $.usage_stage_messages_loading)}</p>
        )}
        {!receiptLoaded && !receiptError && (
          <p className="text-caption text-muted-foreground">{t(($) => $.usage_stage_receipt_loading)}</p>
        )}
        <div className="rounded-lg bg-muted/30 p-3">
          <p className="text-body font-medium">{t(($) => $.usage_stage_advice_title)}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-caption">
            {advice.map((id) => <li key={id}>{adviceLabel(id)}</li>)}
          </ul>
        </div>
        {STAGE_IDS.map((id) => {
          const row = rows.find((stage) => stage.id === id);
          if (!row) return null;
          return (
            <div key={id} className="rounded-lg border p-3" data-testid={`stage-row-${id}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium">{stageLabels[id]}</p>
                  <p className="text-caption text-muted-foreground">{stageHints[id]}</p>
                </div>
                <div className="flex shrink-0 gap-4 text-right">
                  <div>
                    <span className="block text-caption text-muted-foreground">{t(($) => $.usage_time_spent)}</span>
                    <span className="font-semibold tabular-nums">
                      {row.seconds === null ? unreported : formatDuration(row.seconds)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-caption text-muted-foreground">{t(($) => $.usage_total_tokens)}</span>
                    <span className="font-semibold tabular-nums">
                      {row.tokens === null ? unreported : formatTokenCount(row.tokens.tokens)}
                    </span>
                    {row.tokenScope === "run" && (
                      <span className="block text-caption text-muted-foreground">
                        {t(($) => $.usage_stage_tokens_run_level)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {row.signals.map((signal) => (
                  <span
                    key={signal.id}
                    className={cn(
                      "rounded border px-1.5 py-0.5 text-caption",
                      signal.reported ? "bg-muted/40" : "border-dashed text-muted-foreground",
                    )}
                  >
                    {signalLabel(signal.id)}: {stageSignalValue(signal, unreported)}
                  </span>
                ))}
              </div>
              {row.advice.length > 0 && (
                <p className="mt-2 text-caption text-info">
                  {row.advice.map((id) => adviceLabel(id)).join(" · ")}
                </p>
              )}
              <p className="mt-2 text-caption text-muted-foreground">
                {t(($) => $.usage_stage_source)}: {row.sources.map((source) => sourceLabel(source)).join(", ")}
              </p>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function StageComparisonCard({
  rows,
  scope,
  onScope,
  crossLoading,
}: {
  rows: ReturnType<typeof buildRunStages>;
  scope: "runs" | "cross";
  onScope: (scope: "runs" | "cross") => void;
  crossLoading: boolean;
}) {
  const { t } = useT("overview");
  const cells = (row: ReturnType<typeof buildRunStages>[number]) => [
    row.queueSeconds === null ? t(($) => $.usage_unreported) : formatDuration(row.queueSeconds),
    row.dispatchSeconds === null ? t(($) => $.usage_unreported) : formatDuration(row.dispatchSeconds),
    row.executionSeconds === null ? t(($) => $.usage_unreported) : formatDuration(row.executionSeconds),
    row.tokens === null ? t(($) => $.usage_unreported) : formatTokenCount(row.tokens),
  ];
  return (
    <Card className="gap-2 shadow-none" data-testid="stage-comparison">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-1">
        <div>
          <CardTitle>{t(($) => $.usage_stage_compare)}</CardTitle>
          <p className="text-caption text-muted-foreground">{t(($) => $.usage_stage_compare_hint)}</p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border bg-surface p-1" role="group" aria-label={t(($) => $.usage_stage_compare)}>
          {(["runs", "cross"] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={scope === value}
              onClick={() => onScope(value)}
              className={cn(
                "rounded-md px-2.5 py-1 text-body transition-colors",
                scope === value ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted",
              )}
            >
              {value === "runs" ? t(($) => $.usage_stage_compare_same) : t(($) => $.usage_stage_compare_cross)}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-1">
        <div className="flex flex-wrap gap-2 border-b pb-1 text-caption text-muted-foreground">
          <span className="min-w-24 flex-1">{t(($) => $.usage_stage_col_run)}</span>
          <span className="w-16 text-right">{t(($) => $.usage_stage_col_queue)}</span>
          <span className="w-16 text-right">{t(($) => $.usage_stage_col_dispatch)}</span>
          <span className="w-16 text-right">{t(($) => $.usage_stage_col_execution)}</span>
          <span className="w-16 text-right">{t(($) => $.usage_stage_col_tokens)}</span>
        </div>
        {rows.length === 0 ? (
          <div className="flex min-h-20 items-center justify-center text-body text-muted-foreground">
            {t(($) => $.usage_no_runs)}
          </div>
        ) : rows.map((row) => {
          const [queue, dispatch, execution, tokens] = cells(row);
          return (
            <div key={row.taskId} className="flex flex-wrap items-center gap-2 py-1.5">
              <span className="min-w-24 flex-1 truncate text-caption">
                {row.issueLabel ? `${row.issueLabel} · ` : ""}{row.taskId.slice(0, 8)}
                {row.isRetry ? ` · ${t(($) => $.usage_stage_retry)}` : ""}
                {row.models.length ? ` · ${row.models.join(", ")}` : ""}
              </span>
              <span className="w-16 text-right text-caption tabular-nums">{queue}</span>
              <span className="w-16 text-right text-caption tabular-nums">{dispatch}</span>
              <span className="w-16 text-right text-caption tabular-nums text-success">{execution}</span>
              <span className="w-16 text-right text-caption tabular-nums">{tokens}</span>
            </div>
          );
        })}
        {scope === "cross" && (
          <p className="text-caption text-muted-foreground">
            {crossLoading
              ? t(($) => $.usage_stage_cross_loading)
              : t(($) => $.usage_stage_cross_note, { count: STAGE_CROSS_TASK_LIMIT })}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function trendTooltipDay(iso: string, locale: string, timeZone: string): string {
  const [year, month, day] = iso.split("-");
  const label = `${year}/${month}/${day}`;
  try {
    const offset = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "shortOffset" })
      .formatToParts(calendarInZone(timeZone).start(iso))
      .find((part) => part.type === "timeZoneName")?.value;
    return offset ? `${label} (${offset})` : label;
  } catch {
    return label;
  }
}

export function TokenTrend({ points, timeZone }: { points: ReturnType<typeof dailyTrend>; timeZone: string }) {
  const { t } = useT("overview");
  const locale = useLocale();
  const tokenLabel = t(($) => $.usage_col_tokens);
  const lineLabel = t(($) => $.usage_trend_line);
  const data = useMemo(
    () => points.map((point) => ({
      date: point.date,
      label: point.date.slice(5).replace("-", "/"),
      tokens: point.tokens,
      trend: point.tokens,
    })),
    [points],
  );
  const config = useMemo((): ChartConfig => ({
    tokens: { label: tokenLabel, color: "var(--chart-2)" },
    trend: { label: lineLabel, color: "var(--chart-4)" },
  }), [lineLabel, tokenLabel]);
  return (
    <ChartContainer config={config} className="aspect-[3/1] h-56 w-full min-w-0" aria-label={t(($) => $.usage_trend)}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={10} interval="preserveStartEnd" minTickGap={24} />
        <YAxis
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          width="auto"
          allowDecimals={false}
          tickFormatter={formatTokenCount}
        />
        <ChartTooltip
          cursor={{ stroke: "var(--border)", strokeWidth: 1, strokeDasharray: "4 4" }}
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) => {
                const row = payload?.[0]?.payload as { date?: string } | undefined;
                return row?.date ? trendTooltipDay(row.date, locale, timeZone) : null;
              }}
              formatter={(value, name) => {
                const series = config[String(name)]?.label ?? String(name);
                const formatted = typeof value === "number" ? value.toLocaleString(locale) : String(value);
                return `${formatted} ${series}`;
              }}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar
          dataKey="tokens"
          fill="var(--color-tokens)"
          radius={[4, 4, 0, 0]}
          maxBarSize={28}
          isAnimationActive={false}
        />
        <Line
          type="monotone"
          dataKey="trend"
          stroke="var(--color-trend)"
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 5, strokeWidth: 2, fill: "var(--background)", stroke: "var(--color-trend)" }}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ChartContainer>
  );
}

function TrendCard({ points, noData, timeZone }: { points: ReturnType<typeof dailyTrend>; noData: boolean; timeZone: string }) {
  const { t } = useT("overview");
  return (
    <Card className="gap-2 shadow-none">
      <CardHeader className="flex flex-row items-center justify-between gap-3 pb-1">
        <CardTitle className="flex items-center gap-2">
          <BarChart3 className="size-4 text-muted-foreground" aria-hidden="true" />
          {t(($) => $.usage_trend)}
        </CardTitle>
        <span className="text-caption text-muted-foreground">{t(($) => $.usage_source_rollup)}</span>
      </CardHeader>
      <CardContent>
        {noData ? (
          <div className="flex min-h-40 items-center justify-center text-body text-muted-foreground">
            {t(($) => $.usage_no_data)}
          </div>
        ) : (
          <TokenTrend points={points} timeZone={timeZone} />
        )}
      </CardContent>
    </Card>
  );
}

function RankRow({
  label,
  detail,
  tokens,
  max,
  onSelect,
  testId,
}: {
  label: string;
  detail?: string;
  tokens: number;
  max: number;
  onSelect?: () => void;
  testId?: string;
}) {
  const share = max > 0 ? Math.round((tokens / max) * 100) : 0;
  const content = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-medium">{label}</span>
        {detail && <span className="mt-0.5 block truncate text-caption text-muted-foreground">{detail}</span>}
      </span>
      <span className="hidden w-24 shrink-0 sm:block">
        <span className="block h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full bg-info/70" style={{ width: `${share}%` }} />
        </span>
      </span>
      <span className="w-20 shrink-0 text-right text-body font-semibold tabular-nums">{formatTokenCount(tokens)}</span>
      <span className="w-10 shrink-0 text-right text-caption tabular-nums text-muted-foreground">{share}%</span>
    </>
  );
  if (!onSelect) return <div className="flex items-center gap-3 px-3 py-2.5">{content}</div>;
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onSelect}
      className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-muted/45"
    >
      {content}
    </button>
  );
}

function RankCard({
  title,
  hint,
  rows,
  noData,
  onRow,
}: {
  title: string;
  hint?: string;
  rows: Array<{ key: string; label: string; detail?: string; tokens: number }>;
  noData: string;
  onRow?: (key: string) => void;
}) {
  const total = rows.reduce((sum, row) => sum + row.tokens, 0);
  return (
    <Card className="gap-2 shadow-none">
      <CardHeader className="pb-1">
        <CardTitle>{title}</CardTitle>
        {hint && <p className="text-caption text-muted-foreground">{hint}</p>}
      </CardHeader>
      <CardContent className="divide-y divide-border/60">
        {rows.length === 0 ? (
          <div className="flex min-h-32 items-center justify-center text-body text-muted-foreground">{noData}</div>
        ) : rows.map((row) => (
          <RankRow
            key={row.key}
            label={row.label}
            detail={row.detail}
            tokens={row.tokens}
            max={total}
            onSelect={onRow ? () => onRow(row.key) : undefined}
          />
        ))}
      </CardContent>
    </Card>
  );
}

function UsageDetailTable({
  tab,
  onTab,
  pending,
  unavailable,
  retry,
  rows,
  onOpen,
}: {
  tab: "project" | "agent";
  onTab: (tab: "project" | "agent") => void;
  pending: boolean;
  unavailable: number;
  retry: () => void;
  rows: UsageTableRow[];
  onOpen?: (key: string) => void;
}) {
  const { t } = useT("overview");
  const [search, setSearch] = useState("");
  const [model, setModel] = useState("");
  const [usage, setUsage] = useState<UsagePresence>("all");
  const [sort, setSort] = useState<{ key: UsageTableSortKey; dir: "asc" | "desc" }>({ key: "tokens", dir: "desc" });
  const models = useMemo(() => usageTableModels(rows), [rows]);
  const visible = useMemo(
    () => sortUsageTable(filterUsageTable(rows, { search, model, usage }), sort.key, sort.dir),
    [rows, search, model, usage, sort],
  );
  const totalTokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  const chooseSort = (key: UsageTableSortKey) => {
    setSort((current) => current.key === key
      ? { key, dir: current.dir === "desc" ? "asc" : "desc" }
      : { key, dir: key === "label" ? "asc" : "desc" });
  };
  const header = (key: UsageTableSortKey, label: string) => {
    const active = sort.key === key;
    return (
      <th className="px-2 py-1.5 text-right font-medium whitespace-nowrap" aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
        <button type="button" onClick={() => chooseSort(key)} className="inline-flex items-center gap-1 hover:text-foreground">
          {label}
          {active && <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span>}
        </button>
      </th>
    );
  };
  const cell = "px-2 py-2 text-right tabular-nums whitespace-nowrap";
  return (
    <Card className="gap-2 shadow-none">
      <CardHeader className="gap-2 pb-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{t(($) => $.usage_detail)}</CardTitle>
          <div className="flex items-center gap-1 rounded-lg border bg-surface p-1" role="group" aria-label={t(($) => $.usage_detail)}>
            {(["agent", "project"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={tab === value}
                onClick={() => onTab(value)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-body transition-colors",
                  tab === value ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {value === "project" ? t(($) => $.usage_by_project) : t(($) => $.usage_by_agent)}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t(($) => $.usage_search_placeholder)}
            aria-label={t(($) => $.usage_search)}
            className="h-8 min-w-40 flex-1 rounded-md border bg-transparent px-2 text-body outline-none focus:border-foreground"
          />
          <label className="flex items-center gap-1 text-caption text-muted-foreground">
            <span>{t(($) => $.usage_filter_model)}</span>
            <select
              value={model}
              onChange={(event) => setModel(event.target.value)}
              aria-label={t(($) => $.usage_filter_model)}
              className="h-8 rounded-md border bg-transparent px-2 text-body text-foreground"
            >
              <option value="">{t(($) => $.usage_filter_all_models)}</option>
              {models.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1 text-caption text-muted-foreground">
            <span>{t(($) => $.usage_filter_usage)}</span>
            <select
              value={usage}
              onChange={(event) => setUsage(event.target.value as UsagePresence)}
              aria-label={t(($) => $.usage_filter_usage)}
              className="h-8 rounded-md border bg-transparent px-2 text-body text-foreground"
            >
              <option value="all">{t(($) => $.usage_filter_all)}</option>
              <option value="with">{t(($) => $.usage_filter_with_usage)}</option>
              <option value="without">{t(($) => $.usage_filter_without_usage)}</option>
            </select>
          </label>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto px-2 pb-2">
        {unavailable > 0 && <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 px-2 text-label text-warning">
          {t(($) => $.usage_partial_rows, { total: unavailable })}
          <Button size="sm" variant="outline" onClick={retry}>{t(($) => $.retry)}</Button>
        </div>}
        {pending ? <Skeleton className="h-32" aria-label={t(($) => $.loading)} /> : rows.length === 0 && unavailable > 0 ? null : rows.length === 0 ? (
          <div className="flex min-h-32 items-center justify-center text-body text-muted-foreground">
            {tab === "project" ? t(($) => $.usage_no_projects) : t(($) => $.usage_no_data)}
          </div>
        ) : visible.length === 0 ? (
          <div className="flex min-h-32 items-center justify-center text-body text-muted-foreground">
            {t(($) => $.usage_no_matches)}
          </div>
        ) : (
          <table className="w-full min-w-[72rem] border-collapse text-caption">
            <thead className="text-muted-foreground">
              <tr className="border-b">
                <th className="px-2 py-1.5 text-left font-medium" aria-sort={sort.key === "label" ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                  <button type="button" onClick={() => chooseSort("label")} className="inline-flex items-center gap-1 hover:text-foreground">
                    {t(($) => $.usage_col_name)}
                    {sort.key === "label" && <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span>}
                  </button>
                </th>
                {header("runs", t(($) => $.usage_col_runs))}
                {header("failed", t(($) => $.usage_col_failed))}
                {header("cancelled", t(($) => $.usage_col_cancelled))}
                <th className="px-2 py-1.5 text-left font-medium">{t(($) => $.usage_col_model)}</th>
                <th className="px-2 py-1.5 text-left font-medium">{t(($) => $.usage_col_provider)}</th>
                {header("input", t(($) => $.usage_input))}
                {header("output", t(($) => $.usage_output))}
                {header("cacheRead", t(($) => $.usage_cache_read))}
                {header("cacheWrite", t(($) => $.usage_cache_write))}
                {header("avgSeconds", t(($) => $.usage_col_latency))}
                {header("costUsd", t(($) => $.usage_cost))}
                {header("tokens", t(($) => $.usage_col_tokens))}
                <th className="px-2 py-1.5 text-right font-medium">{t(($) => $.usage_col_share)}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const share = totalTokens > 0 ? Math.round((row.tokens / totalTokens) * 100) : 0;
                const open = onOpen ? () => onOpen(row.key) : undefined;
                return (
                  <tr
                    key={row.key}
                    className={cn("border-b border-border/60", open && "cursor-pointer hover:bg-muted/45")}
                    onClick={open}
                  >
                    <td className="max-w-48 px-2 py-2">
                      {open ? (
                        <button
                          type="button"
                          className="block max-w-full truncate text-left font-medium hover:underline"
                          title={row.label}
                          onClick={(event) => { event.stopPropagation(); open(); }}
                        >
                          {row.label}
                        </button>
                      ) : <span className="block truncate font-medium" title={row.label}>{row.label}</span>}
                    </td>
                    <td className={cell}>{formatTokenCount(row.runs)}</td>
                    <td className={cell}>{formatTokenCount(row.failed)}</td>
                    <td className={cell}>{formatTokenCount(row.cancelled)}</td>
                    <td className="max-w-40 px-2 py-2">
                      <span className="block truncate" title={row.models.join(", ")}>{row.models.join(", ") || "—"}</span>
                    </td>
                    <td className="max-w-32 px-2 py-2">
                      <span className="block truncate" title={row.providers.join(", ")}>{row.providers.join(", ") || "—"}</span>
                    </td>
                    <td className={cell}>{formatTokenCount(row.input)}</td>
                    <td className={cell}>{formatTokenCount(row.output)}</td>
                    <td className={cell}>{formatTokenCount(row.cacheRead)}</td>
                    <td className={cell}>{formatTokenCount(row.cacheWrite)}</td>
                    <td className={cell}>{formatLatency(row.avgSeconds)}</td>
                    <td className={cell}>
                      {formatUsageCost(row)}
                      {row.costCoverage === "partial" && <span className="block text-caption text-warning">{t(($) => $.usage_incomplete)}</span>}
                      {row.costCoverage === "estimated" && <span className="block text-caption text-muted-foreground">{t(($) => $.usage_estimated)}</span>}
                    </td>
                    <td className={cn(cell, "font-semibold")}>{formatTokenCount(row.tokens)}</td>
                    <td className={cell}>{share}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

export function UsageBoard({ wsId, agents, squads }: {
  wsId: string;
  agents: Agent[];
  squads: Squad[];
}) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  const day = useBoardDay();
  const { timeZone } = day.calendar;
  const [issuePage, setIssuePage] = useState(0);
  const [days, setDays] = useState<number>(30);
  const [state, setState] = useState<UsageState>({ projectId: null, issueId: null, showRoles: false });
  const [breakdown, setBreakdown] = useState<"project" | "agent">("agent");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [stageScope, setStageScope] = useState<"runs" | "cross">("runs");

  const stageMessagesQuery = useQuery(stageMessagesOptions(selectedRunId ?? ""));
  const stageReceiptQuery = useQuery(stageReceiptOptions(wsId, selectedRunId ?? ""));

  const dailyQuery = useQuery(dashboardUsageDailyOptions(wsId, days, state.projectId, day));
  const byAgentQuery = useQuery(dashboardUsageByAgentOptions(wsId, days, state.projectId, day));
  const runTimeQuery = useQuery(dashboardRunTimeOptions(wsId, days, state.projectId, day));
  const byProject = breakdown === "project";
  const projectsQuery = useQuery({ ...usageProjectListOptions(wsId), enabled: !!wsId && byProject });
  const scopedIssues = useQuery(usageProjectIssuesOptions(wsId, state.projectId, issuePage));
  const issueUsageQuery = useQuery(issueUsageOptions(state.issueId ?? ""));
  const issueRunsQuery = useQuery(issueRunsOptions(state.issueId ?? ""));

  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const projectQueries = useQueries({
    queries: state.projectId === null && byProject
      ? projects.slice(0, MAX_SCOPED_ROWS).map((project) => dashboardUsageDailyOptions(wsId, days, project.id, day))
      : [],
  });

  const projectRuntimeQueries = useQueries({
    queries: state.projectId === null && breakdown === "project"
      ? projects.slice(0, MAX_SCOPED_ROWS).map((project) => dashboardRunTimeOptions(wsId, days, project.id, day))
      : [],
  });

  const projectIssues = useMemo(() => scopedIssues.data?.issues ?? [], [scopedIssues.data]);
  const totalIssues = scopedIssues.data?.total ?? 0;
  const incompleteProjects = new Set<number>();
  for (const [index, query] of projectQueries.entries()) {
    if (query.isError || projectRuntimeQueries[index]?.isError) incompleteProjects.add(index);
  }
  const retryMissingProjects = () => {
    for (const index of incompleteProjects) {
      if (projectQueries[index]?.isError) void projectQueries[index]?.refetch();
      if (projectRuntimeQueries[index]?.isError) void projectRuntimeQueries[index]?.refetch();
    }
  };
  const issueUsageQueries = useQueries({
    queries: state.issueId === null && state.projectId !== null
      ? projectIssues.map((issue) => issueUsageOptions(issue.id))
      : [],
  });

  const agentNames = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents]);
  const squadNames = useMemo(() => new Map(squads.map((squad) => [squad.id, squad.name])), [squads]);
  const projectName = projects.find((project) => project.id === state.projectId)?.title ?? "";
  const selectedIssue = projectIssues.find((issue) => issue.id === state.issueId) ?? null;
  const runTasks = useMemo(
    () => (issueRunsQuery.data ?? []) as AgentTask[],
    [issueRunsQuery.data],
  );

  // Stage drill-down is opt-in per run; the two expensive detail endpoints
  // are only fetched for the selected run, never for every row.
  const selectedRun = useMemo(
    () => runTasks.find((task) => task.id === selectedRunId) ?? null,
    [runTasks, selectedRunId],
  );
  const stageRows = useMemo(
    () => selectedRun
      ? buildStageRows(selectedRun, {
          messages: stageMessagesQuery.data,
          receipt: stageReceiptQuery.data,
        })
      : [],
    [selectedRun, stageMessagesQuery.data, stageReceiptQuery.data],
  );
  const phaseRows = useMemo(
    () => (selectedRun ? buildPhaseBreakdown(selectedRun) : []),
    [selectedRun],
  );
  const phaseReported = selectedRun ? phaseBreakdownReported(selectedRun) : false;
  const siblingIssues = useMemo(
    () => projectIssues
      .filter((issue) => issue.project_id === state.projectId && issue.id !== state.issueId)
      .slice(0, STAGE_CROSS_TASK_LIMIT),
    [projectIssues, state.projectId, state.issueId],
  );
  const siblingRunQueries = useQueries({
    queries: stageScope === "cross"
      ? siblingIssues.map((issue) => issueRunsOptions(issue.id))
      : [],
  });
  const comparisonTasks = useMemo(() => {
    const own = runTasks.map((task) => ({
      ...task,
      issue_identifier: selectedIssue?.identifier ?? task.issue_identifier ?? "",
    }));
    if (stageScope !== "cross") return own;
    const others = siblingRunQueries.flatMap((query, index) =>
      (query.isSuccess ? query.data : []).map((task) => ({
        ...task,
        issue_identifier: siblingIssues[index]?.identifier ?? "",
      })),
    );
    return [...own, ...others];
  }, [runTasks, selectedIssue, stageScope, siblingRunQueries, siblingIssues]);
  const comparisonRows = useMemo(() => buildRunStages(comparisonTasks), [comparisonTasks]);
  const failedComparisons = siblingRunQueries.filter((query) => query.isError);
  const stageCrossLoading = stageScope === "cross" && siblingRunQueries.some((query) => query.isLoading);

  const roles = useMemo(
    () => withRoleModels(foldRunsByRole(runTasks.map(runUsage)), runTasks),
    [runTasks],
  );
  const runTimes = useMemo<RunTimeRow[]>(() => runTasks.map(runTime), [runTasks]);
  const timeSummary = useMemo(() => summarizeRunTimes(runTimes), [runTimes]);
  const timeByAgent = useMemo(() => foldRunTimesByRole(runTimes), [runTimes]);
  const timeTrend = useMemo(() => dailyRunTimeTrend(runTimes, timeZone), [runTimes, timeZone]);
  const timeCoverage = t(($) => $.usage_time_coverage, {
    metered: timeSummary.reportedRuns,
    unreported: timeSummary.unreportedRuns,
    inflight: timeSummary.inFlightRuns,
  });

  const dailyRows = dailyQuery.data ?? [];
  const totals = summarizeUsageRows(dailyRows);
  const trend = dailyTrend(dailyRows);
  const agentRows = useMemo(() => foldUsageByAgent(byAgentQuery.data ?? []), [byAgentQuery.data]);
  const runCount = runTimeQuery.data
    ? runTimeQuery.data.reduce((sum, row) => sum + row.task_count, 0)
    : null;
  const scopedSeconds = runTimeQuery.data?.reduce((sum, row) => sum + row.total_seconds, 0) ?? 0;
  const scopedAvg = runCount ? scopedSeconds / runCount : null;
  const issueCost = useMemo(
    () => summarizeUsageRows(runTasks.flatMap((task) => task.usage ?? [])),
    [runTasks],
  );
  const issueAvg = timeSummary.reportedRuns > 0 ? timeSummary.totalSeconds / timeSummary.reportedRuns : null;
  const detailRows = useMemo(() => {
    if (breakdown === "agent") {
      const runtime = new Map((runTimeQuery.data ?? []).map((row) => [row.agent_id, row]));
      return agentRows.map((row): UsageTableRow => {
        const time = runtime.get(row.agentId);
        const runs = time?.task_count ?? row.bucketTaskCount;
        return {
          key: row.agentId,
          label: agentNames.get(row.agentId) ?? row.agentId,
          models: row.models,
          providers: row.providers,
          runs,
          failed: time?.failed_count ?? 0,
          cancelled: time?.cancelled_count ?? 0,
          input: row.input,
          output: row.output,
          cacheRead: row.cacheRead,
          cacheWrite: row.cacheWrite,
          tokens: row.tokens,
          avgSeconds: time && time.task_count > 0 ? time.total_seconds / time.task_count : null,
          costUsd: row.costUsd,
          costCoverage: row.costCoverage,
        };
      });
    }
    const totals = new Map<string, UsageFacts>();
    const candidates = projects.slice(0, MAX_SCOPED_ROWS);
    const runtimeByProject = new Map(candidates.map((project, index) => [project.id, projectRuntimeQueries[index]?.data]));
    const listed = candidates.filter((project, index) => {
      const usage = projectQueries[index];
      const runtime = projectRuntimeQueries[index];
      if (!usage?.isSuccess || !runtime?.isSuccess) return false;
      totals.set(project.id, summarizeUsageRows(usage.data));
      return true;
    });
    return buildProjectUsage(listed, totals).map((row): UsageTableRow => {
      const timeRows = runtimeByProject.get(row.projectId);
      const time = timeRows?.reduce(
        (acc, item) => ({
          seconds: acc.seconds + item.total_seconds,
          runs: acc.runs + item.task_count,
          failed: acc.failed + item.failed_count,
          cancelled: acc.cancelled + item.cancelled_count,
        }),
        { seconds: 0, runs: 0, failed: 0, cancelled: 0 },
      );
      return {
        key: row.projectId,
        label: row.project?.title ?? t(($) => $.usage_no_project),
        models: row.models,
        providers: row.providers,
        runs: time ? time.runs : row.bucketTaskCount,
        failed: time?.failed ?? 0,
        cancelled: time?.cancelled ?? 0,
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite: row.cacheWrite,
        tokens: row.tokens,
        avgSeconds: time && time.runs > 0 ? time.seconds / time.runs : null,
        costUsd: row.costUsd,
        costCoverage: row.costCoverage,
      };
    });
  }, [agentNames, agentRows, breakdown, projectRuntimeQueries, projectQueries, projects, runTimeQuery.data, t]);
  const issueTotals = sumIssueUsage(issueUsageQuery.data);
  const issueCoverage = issueUsageQuery.data
    ? t(($) => $.usage_coverage, {
        metered: issueUsageQuery.data.metered_task_count ?? issueUsageQuery.data.task_count,
        unreported: issueUsageQuery.data.unreported_task_count ?? 0,
      })
    : undefined;

  const required: Array<{ isError: boolean; isLoading: boolean; refetch: () => Promise<unknown> }> = state.issueId
    ? [issueUsageQuery, issueRunsQuery]
    : [dailyQuery, byAgentQuery, runTimeQuery];
  if (byProject) required.push(projectsQuery);
  if (state.projectId) required.push(scopedIssues);
  const anyError = required.some((query) => query.isError);
  const loading = required.some((query) => query.isLoading);

  const resetStageDrill = () => {
    setSelectedRunId(null);
    setStageScope("runs");
  };
  const goGlobal = () => { setIssuePage(0); resetStageDrill(); setState({ projectId: null, issueId: null, showRoles: false }); };
  const goProject = () => { resetStageDrill(); setState({ projectId: state.projectId, issueId: null, showRoles: false }); };
  const goTask = () => { resetStageDrill(); setState({ projectId: state.projectId, issueId: state.issueId, showRoles: false }); };

  const breadcrumb = (
    <div className="flex flex-wrap items-center gap-1 text-body">
      <button type="button" onClick={goGlobal} className={cn(
        "rounded-md px-2 py-1",
        state.projectId === null ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted",
      )}>
        {t(($) => $.usage_level_global)}
      </button>
      {state.projectId && (
        <>
          <span className="text-muted-foreground">/</span>
          <button type="button" onClick={goProject} className={cn(
            "max-w-48 truncate rounded-md px-2 py-1",
            state.issueId === null ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted",
          )}>
            {projectName || state.projectId.slice(0, 8)}
          </button>
        </>
      )}
      {state.issueId && (
        <>
          <span className="text-muted-foreground">/</span>
          <button type="button" onClick={goTask} className={cn(
            "max-w-48 truncate rounded-md px-2 py-1",
            !state.showRoles ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted",
          )}>
            {selectedIssue?.identifier ?? state.issueId.slice(0, 8)}
          </button>
        </>
      )}
      {state.showRoles && (
        <>
          <span className="text-muted-foreground">/</span>
          <span className="rounded-md bg-foreground px-2 py-1 text-background">{t(($) => $.usage_by_role)}</span>
        </>
      )}
    </div>
  );

  const rangePicker = (
    <div className="flex items-center gap-1 rounded-lg border bg-surface p-1" role="group" aria-label={t(($) => $.usage_range)}>
      <span className="px-2 text-body text-muted-foreground">{t(($) => $.usage_range)}</span>
      {RANGES.map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={days === value}
          onClick={() => setDays(value)}
          className={cn(
            "rounded-md px-2.5 py-1 text-body transition-colors",
            days === value ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          {t(($) => $.usage_days, { count: value })}
        </button>
      ))}
    </div>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {breadcrumb}
        {rangePicker}
      </div>

      {anyError ? (
        <Card className="shadow-none">
          <CardContent role="alert" className="flex items-center gap-2 p-5 text-body text-destructive">
            {t(($) => $.usage_load_error)}
            <Button variant="outline" size="sm" onClick={() => { for (const query of required) if (query.isError) void query.refetch(); }}>
              {t(($) => $.retry)}
            </Button>
            {byProject && <Button variant="ghost" size="sm" onClick={() => { goGlobal(); setBreakdown("agent"); }}>
              {t(($) => $.usage_by_agent)}
            </Button>}
          </CardContent>
        </Card>
      ) : loading ? (
        <div className="space-y-5" aria-label={t(($) => $.loading)}>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {[0, 1, 2, 3, 4, 5, 6].map((item) => <Skeleton key={item} className="h-16 rounded-lg" />)}
          </div>
          <Skeleton className="h-64 rounded-xl" />
        </div>
      ) : (
        <>
          {state.showRoles ? (
            <>
              <TokenTiles
                totals={issueTotals}
                runs={issueUsageQuery.data?.task_count ?? null}
                runLabel={t(($) => $.usage_runs)}
                coverage={issueCoverage}
                cost={issueCost}
                avgSeconds={issueAvg}
              />
              <Card className="gap-2 shadow-none">
                <CardHeader className="flex flex-row items-center justify-between gap-3 pb-1">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Users className="size-4 text-muted-foreground" aria-hidden="true" />
                      {t(($) => $.usage_by_role)}
                    </CardTitle>
                    <p className="text-caption text-muted-foreground">{t(($) => $.usage_role_hint)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={goTask}
                    className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-body hover:bg-muted"
                  >
                    <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
                    {t(($) => $.usage_back_task)}
                  </button>
                </CardHeader>
                <CardContent className="divide-y divide-border/60">
                  {roles.length === 0 ? (
                    <div className="flex min-h-32 items-center justify-center text-body text-muted-foreground">
                      {t(($) => $.usage_no_runs)}
                    </div>
                  ) : roles.map((role) => (
                    <div key={role.agentId} className="flex flex-wrap items-center gap-3 px-3 py-3">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-label font-semibold">
                        {(agentNames.get(role.agentId) ?? role.agentId).slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium">
                          {agentNames.get(role.agentId) ?? role.agentId}
                        </span>
                        <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                          {t(($) => $.usage_run_count, { count: role.runCount })}
                          {role.squadIds.length
                            ? ` · ${role.squadIds.map((id) => squadNames.get(id) ?? id).join(", ")}`
                            : ""}
                          {role.models.length ? ` · ${role.models.join(", ")}` : ""}
                        </span>
                      </span>
                      <span className="text-right">
                        <span className="block text-body font-semibold tabular-nums">{formatTokenCount(role.tokens)}</span>
                        <span className="block text-caption text-muted-foreground">
                          {role.reportedRunCount < role.runCount
                            ? t(($) => $.usage_partial_report, {
                                reported: role.reportedRunCount,
                                total: role.runCount,
                              })
                            : t(($) => $.usage_input_output, {
                                input: formatTokenCount(role.input),
                                output: formatTokenCount(role.output),
                              })}
                        </span>
                      </span>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </>
          ) : state.issueId ? (
            <>
              <TokenTiles
                totals={issueTotals}
                runs={issueUsageQuery.data?.task_count ?? null}
                runLabel={t(($) => $.usage_runs)}
                coverage={issueCoverage}
                cost={issueCost}
                avgSeconds={issueAvg}
              />
              <TimeTiles summary={timeSummary} coverage={timeCoverage} />
              <Card className="gap-2 shadow-none">
                <CardHeader className="flex flex-row items-center justify-between gap-3 pb-1">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Activity className="size-4 text-muted-foreground" aria-hidden="true" />
                      {t(($) => $.usage_time_run_detail)}
                    </CardTitle>
                    <p className="text-caption text-muted-foreground">{t(($) => $.usage_time_compare_hint)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={goProject}
                      className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-body hover:bg-muted"
                    >
                      <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
                      {t(($) => $.usage_back_project)}
                    </button>
                    <button
                      type="button"
                      disabled={runTasks.length === 0}
                      onClick={() => setState({ ...state, showRoles: true })}
                      className="rounded-md bg-foreground px-2.5 py-1 text-body text-background disabled:opacity-40"
                    >
                      {t(($) => $.usage_drill_role)}
                    </button>
                  </div>
                </CardHeader>
                <CardContent className="divide-y divide-border/60">
                  {runTasks.length === 0 ? (
                    <div className="flex min-h-32 items-center justify-center text-body text-muted-foreground">
                      {t(($) => $.usage_no_runs)}
                    </div>
                  ) : runTasks.map((task) => {
                    const usage = runUsage(task);
                    const run = runTime(task);
                    return (
                      <div key={task.id} className={cn(
                        "flex flex-wrap items-center gap-3 px-3 py-2.5",
                        selectedRunId === task.id && "bg-muted/40",
                      )}>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body font-medium">
                            {agentNames.get(task.agent_id) ?? task.agent_id}
                          </span>
                          <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                            {task.status} · {task.id.slice(0, 8)}
                            {task.squad_id ? ` · ${squadNames.get(task.squad_id) ?? task.squad_id}` : ""}
                          </span>
                        </span>
                        <span className="w-20 shrink-0 text-right">
                          <span className="block text-body font-semibold tabular-nums">
                            {usage.reported ? formatTokenCount(usage.tokens) : t(($) => $.usage_unreported)}
                          </span>
                          <span className="block text-caption text-muted-foreground">
                            {usage.models} {t(($) => $.usage_models).toLowerCase()}
                          </span>
                        </span>
                        <span className="w-24 shrink-0 text-right">
                          <span className="block text-body font-semibold tabular-nums text-success">
                            {run.inFlight
                              ? t(($) => $.usage_time_in_flight)
                              : run.seconds === null
                                ? t(($) => $.usage_unreported)
                                : formatDuration(run.seconds)}
                          </span>
                          <span className="block text-caption text-muted-foreground">
                            {t(($) => $.usage_time_spent)}
                          </span>
                        </span>
                        <button
                          type="button"
                          aria-pressed={selectedRunId === task.id}
                          onClick={() => setSelectedRunId((current) => current === task.id ? null : task.id)}
                          className="shrink-0 rounded-md border px-2 py-1 text-caption text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          {t(($) => $.usage_stage_drill)}
                        </button>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
              {!selectedRun && (
                <p className="text-caption text-muted-foreground">{t(($) => $.usage_stage_select_hint)}</p>
              )}
              {selectedRun && (
                <>
                  <PhaseBreakdownCard rows={phaseRows} reported={phaseReported} />
                  <StageBreakdownCard
                    rows={stageRows}
                    messagesLoaded={!!stageMessagesQuery.data}
                    messagesError={stageMessagesQuery.isError}
                    receiptLoaded={!!stageReceiptQuery.data}
                    receiptError={stageReceiptQuery.isError}
                    onClose={() => setSelectedRunId(null)}
                  />
                </>
              )}
              {failedComparisons.length > 0 && (
                <div role="alert" className="flex items-center gap-2 text-label text-warning">
                  {t(($) => $.usage_partial_rows, { total: failedComparisons.length })}
                  <Button variant="outline" size="sm" onClick={() => {
                    for (const query of failedComparisons) void query.refetch();
                  }}>{t(($) => $.retry)}</Button>
                </div>
              )}
              <StageComparisonCard
                rows={comparisonRows}
                scope={stageScope}
                onScope={setStageScope}
                crossLoading={stageCrossLoading}
              />
              <div className="grid items-start gap-5 xl:grid-cols-2">
                <TimeTrendCard points={timeTrend} noData={timeSummary.reportedRuns === 0} />
                <AgentTimeCard
                  rows={timeByAgent}
                  agentNames={agentNames}
                  squadNames={squadNames}
                  noData={t(($) => $.usage_time_no_data)}
                />
              </div>
              {selectedIssue && (
                <AppLink
                  href={paths.issueDetail(issueRouteRef(selectedIssue))}
                  className="inline-block text-caption text-info hover:underline"
                >
                  {t(($) => $.usage_open_task)} →
                </AppLink>
              )}
            </>
          ) : state.projectId ? (
            <>
              <TokenTiles
                totals={totals}
                runs={runCount}
                runLabel={t(($) => $.usage_runs)}
                coverage={t(($) => $.usage_bucket_hint)}
                cost={totals}
                avgSeconds={scopedAvg}
              />
              <TrendCard points={trend} noData={dailyRows.length === 0} timeZone={timeZone} />
              <div className="grid items-start gap-5 xl:grid-cols-2">
                <RankCard
                  title={t(($) => $.usage_by_agent)}
                  rows={agentRows.map((row) => ({
                    key: row.agentId,
                    label: agentNames.get(row.agentId) ?? row.agentId,
                    detail: t(($) => $.usage_run_count, { count: row.bucketTaskCount }),
                    tokens: row.tokens,
                  }))}
                  noData={t(($) => $.usage_no_data)}
                />
                <Card className="gap-2 shadow-none">
                  <CardHeader className="pb-1">
                    <CardTitle>{t(($) => $.usage_by_issue)}</CardTitle>
                    <p className="text-caption text-muted-foreground">{t(($) => $.usage_source_issue)}</p>
                  </CardHeader>
                  <CardContent className="divide-y divide-border/60">
                    {projectIssues.length === 0 ? (
                      <div className="flex min-h-32 items-center justify-center text-body text-muted-foreground">
                        {t(($) => $.usage_no_issues)}
                      </div>
                    ) : projectIssues.map((issue, index) => {
                      const query = issueUsageQueries[index];
                      if (query?.isError) return (
                        <div key={issue.id} className="flex items-center gap-2 px-3 py-2 text-label">
                          <span className="min-w-0 flex-1 truncate">{issue.title}</span>
                          <span className="text-warning">{t(($) => $.usage_load_error)}</span>
                          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>{t(($) => $.retry)}</Button>
                        </div>
                      );
                      const summary = query?.data;
                      const usage = sumIssueUsage(summary);
                      return (
                        <button
                          key={issue.id}
                          type="button"
                          onClick={() => {
                            resetStageDrill();
                            setState({ projectId: state.projectId, issueId: issue.id, showRoles: false });
                          }}
                          className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-muted/45"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-body font-medium">{issue.title}</span>
                            <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                              {issue.identifier}
                              {summary ? ` · ${t(($) => $.usage_metered_runs, { count: summary.metered_task_count ?? summary.task_count })}` : ""}
                            </span>
                          </span>
                          <span className="w-20 shrink-0 text-right text-body font-semibold tabular-nums">
                            {query?.isPending ? "…" : summary ? formatTokenCount(usage.tokens) : t(($) => $.usage_unreported)}
                          </span>
                        </button>
                      );
                    })}
                  </CardContent>
                </Card>
              </div>
              {(totalIssues > USAGE_PAGE_SIZE || issuePage > 0) && (
                <div className="flex items-center justify-end gap-2 text-caption text-muted-foreground">
                  <Button variant="outline" size="sm" disabled={!issuePage} onClick={() => setIssuePage(issuePage - 1)}>
                    {t(($) => $.usage_previous)}
                  </Button>
                  <span className="tabular-nums">{issuePage + 1} / {Math.max(1, Math.ceil(totalIssues / USAGE_PAGE_SIZE))}</span>
                  <Button variant="outline" size="sm" disabled={(issuePage + 1) * USAGE_PAGE_SIZE >= totalIssues}
                    onClick={() => setIssuePage(issuePage + 1)}>{t(($) => $.usage_next)}</Button>
                </div>
              )}
              <button
                type="button"
                onClick={goGlobal}
                className="inline-flex items-center gap-1 text-caption text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" aria-hidden="true" />
                {t(($) => $.usage_back_global)}
              </button>
            </>
          ) : (
            <>
              <TokenTiles
                totals={totals}
                runs={runCount}
                runLabel={t(($) => $.usage_runs)}
                coverage={t(($) => $.usage_bucket_hint)}
                cost={totals}
                avgSeconds={scopedAvg}
              />
              <TrendCard points={trend} noData={dailyRows.length === 0} timeZone={timeZone} />
              <UsageDetailTable
                key={breakdown}
                tab={breakdown}
                onTab={setBreakdown}
                pending={projectQueries.some((q) => q.isLoading) || projectRuntimeQueries.some((q) => q.isLoading)}
                unavailable={incompleteProjects.size}
                retry={retryMissingProjects}
                rows={detailRows}
                onOpen={breakdown === "project"
                  ? (projectId) => setState({ projectId, issueId: null, showRoles: false })
                  : undefined}
              />
              {byProject && projects.length > MAX_SCOPED_ROWS && (
                <p className="text-caption text-muted-foreground">
                  {t(($) => $.usage_truncated, { count: MAX_SCOPED_ROWS })}
                </p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
