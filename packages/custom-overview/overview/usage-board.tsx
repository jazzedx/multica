"use client";

import { useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Activity, ArrowLeft, BarChart3, ChevronRight, Users } from "@multica/ui/icons";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { useBoardDay } from "@multica/views/boards/use-board-day";
import { SegmentedToggle } from "@multica/views/common/segmented-toggle";
import { useT } from "@multica/views/i18n";
import { BoardSelect } from "@multica/views/common/board-select";
import { UsagePlot, formatUsageCost } from "./visual/usage-plot";
import { CostHelpTip } from "../reference-rates";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { issueDetailOptions } from "@multica/core/issues/queries";
import { AppLink } from "@multica/views/navigation";
import type { Agent, AgentTask, Squad } from "@multica/core/types";
import {
  dashboardRunTimeOptions,
  dashboardUsageByAgentOptions,
  dashboardUsageByPersonOptions,
  dashboardUsageByProjectOptions,
  dashboardUsageDailyOptions,
  issueRunsOptions,
  issueUsageOptions,
  stageReceiptOptions,
  usageProjectListOptions,
  usageProjectIssuesOptions,
  useStageMessages,
  USAGE_PAGE_SIZE,
} from "../queries";
import {
  buildRunStages,
  buildStageRows,
  collectStageAdvice,
  isLiveRun,
  type StageAdviceId,
  type StageId,
  type StageRow,
  type StageSignal,
  type StageSignalId,
  type StageSource,
} from "./stage-model";
import {
  buildPhaseBreakdown,
  type PhaseBreakdownRow,
} from "./phase-model";
import {
  agentLabel,
  buildAgentDetailRows,
  buildPersonDetailRows,
  buildProjectDetailRows,
  filterUsageTable,
  foldRunsByRole,
  foldUsageByAgent,
  formatTokenCount,
  OTHER_PROJECTS_KEY,
  runCountsByAgent,
  runUsage,
  sortUsageTable,
  sumIssueUsage,
  summarizeUsageRows,
  usageTableModels,
  withRoleModels,
  type AgentLabels,
  type TokenBreakdown,
  type UsageFacts,
  type UsagePresence,
  type UsageTableRow,
  type UsageTableSortKey,
  type ModelUsageShare,
} from "./usage-model";
import { useOverviewUsageT } from "./i18n";
import {
  readUsageLocation,
  usageBreakdownSearch,
  usageDaysSearch,
  usageLevelSearch,
  useSearchState,
  USAGE_RANGES,
} from "./search-state";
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

/** Cross-task comparison is opt-in, so only a bounded sibling fan-out is paid. */
const STAGE_CROSS_TASK_LIMIT = 6;

/** Labels for agent ids the viewer cannot resolve to a name. */
function useAgentLabels(): AgentLabels {
  const { t } = useT("overview");
  const other = t(($) => $.usage_other_agents);
  const unavailable = t(($) => $.usage_deleted_agent);
  return useMemo(() => ({ other, unavailable }), [other, unavailable]);
}

/**
 * The 7/30/90-day toggle. A task's tiles, roles and runs come from all-time
 * endpoints, so inside a task the toggle is replaced by a static "All time".
 */
export function UsageRangeControl({ allTime, days, onDays }: {
  allTime: boolean;
  days: number;
  onDays: (days: number) => void;
}) {
  const { t } = useT("overview");
  if (allTime) {
    return (
      <span className="flex items-center gap-2 text-caption text-muted-foreground" title={t(($) => $.usage_all_time_hint)}>
        <span>{t(($) => $.usage_range)}</span>
        <span className="rounded-md bg-muted px-2 py-1 font-medium text-foreground">{t(($) => $.usage_all_time)}</span>
      </span>
    );
  }
  return (
    <SegmentedToggle
      size="board"
      label={t(($) => $.usage_range)}
      aria-label={t(($) => $.usage_range)}
      value={String(days)}
      options={USAGE_RANGES.map((value) => [String(value), t(($) => $.usage_days, { count: value })] as const)}
      onChange={(next) => onDays(Number(next))}
    />
  );
}

const STAGE_IDS: StageId[] = ["queue", "dispatch", "context", "execution"];

type UsageState = {
  projectId: string | null;
  issueId: string | null;
  showRoles: boolean;
};

function TokenTiles({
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
  const tiles: Array<{ label: string; value: string; detail?: string; help?: string; tone?: "info" | "warning" | "success" }> = [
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
      help: t(($) => $.wl_cost_hint),
      tone: "warning",
    },
    { label: t(($) => $.usage_avg_latency), value: formatLatency(avgSeconds) },
  ];
  return (
    <section className="grid grid-cols-2 gap-2 @3xl/overview:grid-cols-4" aria-label={t(($) => $.usage_total_tokens)}>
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
            <span className="flex items-center gap-1 text-caption text-muted-foreground">
              {tile.label}
              {tile.help ? <CostHelpTip text={tile.help} /> : null}
            </span>
          </CardHeader>
          <CardContent className="px-3">
            <span className="block font-heading text-title-lg font-medium tabular-nums leading-none">{tile.value}</span>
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
      <div className="grid gap-3 @md/overview:grid-cols-2">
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
              <span className="font-heading text-2xl font-medium tabular-nums">{tile.value}</span>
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
                "absolute right-0 text-micro leading-none tabular-nums text-muted-foreground",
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
          <span key={point.date} className="min-w-0 flex-1 truncate text-center text-micro text-muted-foreground">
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
  const agentLabels = useAgentLabels();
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
          <div key={row.agentId} className="flex flex-wrap items-center gap-3 px-3 py-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium">
                {agentLabel(row.agentId, agentNames, agentLabels)}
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
            <span className="w-24 shrink-0 text-right text-body font-medium tabular-nums">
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
 * minutes". Every row is a daemon measurement. The board leaves the card out
 * for a run that reported no phases, which today is every run: no daemon sends
 * them yet.
 */
function PhaseBreakdownCard({ rows }: { rows: PhaseBreakdownRow[] }) {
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
        {rows.map((row) => (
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
                  <span className="font-medium tabular-nums">
                    {row.seconds === null ? unreported : formatDuration(row.seconds)}
                  </span>
                </div>
                <div>
                  <span className="block text-caption text-muted-foreground">{t(($) => $.usage_total_tokens)}</span>
                  <span className="font-medium tabular-nums">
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
                    <span className="font-medium tabular-nums">
                      {row.seconds === null ? unreported : formatDuration(row.seconds)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-caption text-muted-foreground">{t(($) => $.usage_total_tokens)}</span>
                    <span className="font-medium tabular-nums">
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
                      "rounded-sm border px-1.5 py-0.5 text-caption",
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
        <SegmentedToggle
          size="board"
          aria-label={t(($) => $.usage_stage_compare)}
          value={scope}
          options={[
            ["runs", t(($) => $.usage_stage_compare_same)],
            ["cross", t(($) => $.usage_stage_compare_cross)],
          ]}
          onChange={onScope}
        />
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
      <span className="w-20 shrink-0 text-right text-body font-medium tabular-nums">{formatTokenCount(tokens)}</span>
      <span className="w-10 shrink-0 text-right text-caption tabular-nums text-muted-foreground">{share}%</span>
    </>
  );
  if (!onSelect) return <div className="flex items-center gap-3 px-3 py-2">{content}</div>;
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onSelect}
      className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted/45"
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

function PersonModelDistribution({ models }: { models: readonly ModelUsageShare[] }) {
  const { t: tUsage } = useOverviewUsageT();
  if (models.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <div
      className="flex max-w-3xl flex-wrap gap-x-4 gap-y-2 whitespace-normal"
      aria-label={tUsage(($) => $.model_distribution)}
      data-testid="person-model-distribution"
    >
      {models.map((model) => {
        const label = model.model || model.provider || "—";
        const percent = Math.round(model.share * 100);
        return (
          <div
            key={model.key}
            className="grid max-w-64 min-w-0 grid-cols-[minmax(0,auto)_auto] items-baseline gap-x-1.5 gap-y-0.5"
            title={`${model.provider ? `${model.provider} · ` : ""}${label} · ${formatTokenCount(model.tokens)} · ${percent}%`}
            data-testid={`person-model-${model.key}`}
            data-share={percent}
          >
            <span className="truncate text-foreground">{label}</span>
            <span className="tabular-nums text-muted-foreground">
              {formatTokenCount(model.tokens)} · {percent}%
            </span>
            <span aria-hidden="true" className="col-span-2 block h-1 overflow-hidden rounded-sm bg-muted">
              <span
                className="block h-full rounded-sm bg-info"
                style={{ width: `${percent}%` }}
              />
            </span>
          </div>
        );
      })}
    </div>
  );
}

function PersonUsageTable({
  rows,
  sort,
  onSort,
}: {
  rows: readonly UsageTableRow[];
  sort: { key: UsageTableSortKey; dir: "asc" | "desc" };
  onSort: (key: UsageTableSortKey) => void;
}) {
  const { t } = useT("overview");
  const { t: tUsage } = useOverviewUsageT();
  const cell = "px-2 py-2 text-right tabular-nums whitespace-nowrap";
  const header = (key: UsageTableSortKey, label: string) => {
    const active = sort.key === key;
    return (
      <th
        className="px-2 py-1.5 text-right font-medium whitespace-nowrap"
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      >
        <button type="button" onClick={() => onSort(key)} className="inline-flex items-center gap-1 hover:text-foreground">
          {label}
          {active && <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span>}
        </button>
      </th>
    );
  };
  return (
    <table className="w-full min-w-288 border-collapse text-caption">
      <thead className="text-muted-foreground">
        <tr className="border-b">
          <th
            className="px-2 py-1.5 text-left font-medium"
            aria-sort={sort.key === "label" ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
          >
            <button type="button" onClick={() => onSort("label")} className="inline-flex items-center gap-1 hover:text-foreground">
              {tUsage(($) => $.member)}
              {sort.key === "label" && <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span>}
            </button>
          </th>
          <th className="px-2 py-1.5 text-left font-medium">{tUsage(($) => $.model_distribution)}</th>
          {header("runs", tUsage(($) => $.runs))}
          {header("tokens", tUsage(($) => $.tokens))}
          {header("costUsd", tUsage(($) => $.cost))}
          {header("input", t(($) => $.usage_input))}
          {header("output", t(($) => $.usage_output))}
          {header("cacheRead", t(($) => $.usage_cache_read))}
          {header("cacheWrite", t(($) => $.usage_cache_write))}
          {header("avgSeconds", t(($) => $.usage_col_latency))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="border-b border-border/60" data-testid={`person-row-${row.key}`}>
            <td className="max-w-48 px-2 py-2 font-medium">
              <span className="block truncate" title={row.label}>{row.label}</span>
            </td>
            <td className="px-2 py-2">
              <PersonModelDistribution models={row.modelUsage ?? []} />
            </td>
            <td className={cell}>{row.runs === null ? "—" : formatTokenCount(row.runs)}</td>
            <td className={cn(cell, "font-medium")}>{formatTokenCount(row.tokens)}</td>
            <td className={cell}>
              {formatUsageCost(row)}
              {row.costCoverage === "partial" && <span className="block text-caption text-warning">{t(($) => $.usage_incomplete)}</span>}
              {row.costCoverage === "estimated" && <span className="block text-caption text-muted-foreground">{t(($) => $.usage_estimated)}</span>}
            </td>
            <td className={cell}>{formatTokenCount(row.input)}</td>
            <td className={cell}>{formatTokenCount(row.output)}</td>
            <td className={cell}>{formatTokenCount(row.cacheRead)}</td>
            <td className={cell}>{formatTokenCount(row.cacheWrite)}</td>
            <td className={cell}>
              {formatLatency(row.avgSeconds)}
              {row.totalSeconds !== null && (
                <span className="block text-caption text-muted-foreground">
                  {t(($) => $.usage_col_total_latency, { value: formatDuration(row.totalSeconds) })}
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function UsageDetailTable({
  tab,
  onTab,
  pending,
  rows,
  onOpen,
  canOpen,
}: {
  tab: "project" | "agent" | "person";
  onTab: (tab: "project" | "agent" | "person") => void;
  pending: boolean;
  rows: UsageTableRow[];
  onOpen?: (key: string) => void;
  canOpen?: (key: string) => boolean;
}) {
  const { t } = useT("overview");
  const { t: tUsage } = useOverviewUsageT();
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
          <CardTitle className="flex items-baseline gap-2">
            {t(($) => $.usage_detail)}
            <span className="text-caption font-normal text-muted-foreground">{t(($) => $.viz_period)}</span>
          </CardTitle>
          <SegmentedToggle
            size="board"
            aria-label={t(($) => $.usage_detail)}
            value={tab}
            options={[
              ["agent", t(($) => $.usage_by_agent)],
              ["person", tUsage(($) => $.by_person)],
              ["project", t(($) => $.usage_by_project)],
            ]}
            onChange={onTab}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t(($) => $.usage_search_placeholder)}
            aria-label={t(($) => $.usage_search)}
            className="h-7 min-w-40 flex-1 md:text-label"
          />
          <label className="flex items-center gap-1 text-caption text-muted-foreground">
            <span>{t(($) => $.usage_filter_model)}</span>
            <BoardSelect
              ariaLabel={t(($) => $.usage_filter_model)}
              className="w-40 text-foreground"
              value={model}
              onChange={setModel}
              options={[
                { value: "", label: t(($) => $.usage_filter_all_models) },
                ...models.map((item) => ({ value: item, label: item })),
              ]}
            />
          </label>
          <label className="flex items-center gap-1 text-caption text-muted-foreground">
            <span>{t(($) => $.usage_filter_usage)}</span>
            <BoardSelect
              ariaLabel={t(($) => $.usage_filter_usage)}
              className="w-32 text-foreground"
              value={usage}
              onChange={(next) => setUsage(next as UsagePresence)}
              options={[
                { value: "all", label: t(($) => $.usage_filter_all) },
                { value: "with", label: t(($) => $.usage_filter_with_usage) },
                { value: "without", label: t(($) => $.usage_filter_without_usage) },
              ]}
            />
          </label>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto px-2 pb-2">
        {pending ? <Skeleton className="h-32" aria-label={t(($) => $.loading)} /> : rows.length === 0 ? (
          <div className="flex min-h-32 items-center justify-center text-body text-muted-foreground">
            {tab === "project"
              ? t(($) => $.usage_no_projects)
              : tab === "person"
                ? tUsage(($) => $.empty)
                : t(($) => $.usage_no_data)}
          </div>
        ) : visible.length === 0 ? (
          <div className="flex min-h-32 items-center justify-center text-body text-muted-foreground">
            {t(($) => $.usage_no_matches)}
          </div>
        ) : tab === "person" ? (
          <PersonUsageTable
            rows={visible}
            sort={sort}
            onSort={chooseSort}
          />
        ) : (
          <table className="w-full min-w-288 border-collapse text-caption">
            <thead className="text-muted-foreground">
              <tr className="border-b">
                <th className="px-2 py-1.5 text-left font-medium" aria-sort={sort.key === "label" ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                  <button type="button" onClick={() => chooseSort("label")} className="inline-flex items-center gap-1 hover:text-foreground">
                    {t(($) => $.usage_col_name)}
                    {sort.key === "label" && <span aria-hidden="true">{sort.dir === "asc" ? "↑" : "↓"}</span>}
                  </button>
                </th>
                {header("tokens", t(($) => $.usage_col_tokens))}
                <th className="px-2 py-1.5 text-right font-medium">{t(($) => $.usage_col_share)}</th>
                {header("costUsd", t(($) => $.usage_cost))}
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
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const share = totalTokens > 0 ? Math.round((row.tokens / totalTokens) * 100) : 0;
                const open = onOpen && (canOpen?.(row.key) ?? true) ? () => onOpen(row.key) : undefined;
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
                    <td className={cn(cell, "font-medium")}>{formatTokenCount(row.tokens)}</td>
                    <td className={cell}>{share}%</td>
                    <td className={cell}>
                      {formatUsageCost(row)}
                      {row.costCoverage === "partial" && <span className="block text-caption text-warning">{t(($) => $.usage_incomplete)}</span>}
                      {row.costCoverage === "estimated" && <span className="block text-caption text-muted-foreground">{t(($) => $.usage_estimated)}</span>}
                    </td>
                    <td className={cell}>{row.runs === null ? "—" : formatTokenCount(row.runs)}</td>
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
                    <td className={cell}>
                      {formatLatency(row.avgSeconds)}
                      {row.totalSeconds !== null && (
                        <span className="block text-caption text-muted-foreground">
                          {t(($) => $.usage_col_total_latency, { value: formatDuration(row.totalSeconds) })}
                        </span>
                      )}
                    </td>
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
  const { t: tUsage } = useOverviewUsageT();
  const paths = useWorkspacePaths();
  const day = useBoardDay();
  const { timeZone } = day.calendar;
  // The drill-down lives in the URL: each step is a history entry, so Back
  // goes up one level, and reload or a shared link lands on the same view.
  const search = useSearchState();
  const location = readUsageLocation(search.params);
  const { days, breakdown } = location;
  const state: UsageState = { projectId: location.projectId, issueId: location.issueId, showRoles: location.showRoles };
  const setState = (next: UsageState) => search.update(usageLevelSearch(next), "push");
  const setDays = (next: number) => search.update(usageDaysSearch(next), "replace");
  const setBreakdown = (next: "project" | "agent" | "person") => search.update(usageBreakdownSearch(next), "replace");
  // The issue page belongs to the project it was picked in.
  const [issuePaging, setIssuePaging] = useState<{ projectId: string | null; page: number }>({ projectId: null, page: 0 });
  const issuePage = issuePaging.projectId === state.projectId ? issuePaging.page : 0;
  const setIssuePage = (page: number) => setIssuePaging({ projectId: state.projectId, page });
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [stageScope, setStageScope] = useState<"runs" | "cross">("runs");

  const stageReceiptQuery = useQuery(stageReceiptOptions(wsId, selectedRunId ?? ""));

  const dailyQuery = useQuery(dashboardUsageDailyOptions(wsId, days, state.projectId, day));
  const byAgentQuery = useQuery(dashboardUsageByAgentOptions(wsId, days, state.projectId, day));
  const runTimeQuery = useQuery(dashboardRunTimeOptions(wsId, days, state.projectId, day));
  const byProject = breakdown === "project";
  const byPerson = breakdown === "person";
  const projectsQuery = useQuery({ ...usageProjectListOptions(wsId), enabled: !!wsId && byProject });
  const scopedIssues = useQuery(usageProjectIssuesOptions(wsId, state.projectId, issuePage));
  const issueUsageQuery = useQuery(issueUsageOptions(state.issueId ?? ""));
  const issueRunsQuery = useQuery(issueRunsOptions(state.issueId ?? ""));

  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const byProjectQuery = useQuery({
    ...dashboardUsageByProjectOptions(wsId, days, day),
    enabled: !!wsId && byProject && state.projectId === null,
  });
  const byPersonQuery = useQuery({
    ...dashboardUsageByPersonOptions(wsId, days, state.projectId, day),
    enabled: !!wsId && byPerson,
  });

  const projectIssues = useMemo(() => scopedIssues.data?.issues ?? [], [scopedIssues.data]);
  const totalIssues = scopedIssues.data?.total ?? 0;
  const issueUsageQueries = useQueries({
    queries: state.issueId === null && state.projectId !== null
      ? projectIssues.map((issue) => issueUsageOptions(issue.id))
      : [],
  });

  const agentNames = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents]);
  const agentLabels = useAgentLabels();
  const squadNames = useMemo(() => new Map(squads.map((squad) => [squad.id, squad.name])), [squads]);
  const projectName = projects.find((project) => project.id === state.projectId)?.title ?? "";
  // The issue page is local state, so after a reload or from a shared link
  // the selected issue may not be on the loaded page; read it by id then.
  const pageIssue = projectIssues.find((issue) => issue.id === state.issueId) ?? null;
  const issueDetailQuery = useQuery({
    ...issueDetailOptions(wsId, state.issueId ?? ""),
    enabled: !!wsId && !!state.issueId && !pageIssue,
  });
  const selectedIssue = pageIssue ?? (issueDetailQuery.data?.id === state.issueId ? issueDetailQuery.data : null);
  const issueCrumb = selectedIssue?.identifier || t(($) => $.usage_task_crumb);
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
  const stageMessagesQuery = useStageMessages(
    selectedRun ?? { id: "", completed_at: null },
    !!selectedRun && isLiveRun(selectedRun),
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

  const agentRows = useMemo(() => foldUsageByAgent(byAgentQuery.data ?? []), [byAgentQuery.data]);
  const runCounts = useMemo(() => runCountsByAgent(runTimeQuery.data ?? []), [runTimeQuery.data]);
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
      return buildAgentDetailRows(
        agentRows,
        runTimeQuery.data ?? [],
        (id) => agentLabel(id, agentNames, agentLabels),
      );
    }
    if (breakdown === "person") {
      return buildPersonDetailRows(byPersonQuery.data ?? [], tUsage(($) => $.unattributed));
    }
    return buildProjectDetailRows(projects, byProjectQuery.data ?? [], t(($) => $.usage_other_projects));
  }, [agentLabels, agentNames, agentRows, breakdown, byPersonQuery.data, byProjectQuery.data, projects, runTimeQuery.data, t, tUsage]);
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
  if (byProject && !state.projectId && !state.issueId) required.push(byProjectQuery);
  if (byPerson) required.push(byPersonQuery);
  if (state.projectId) required.push(scopedIssues);
  const anyError = required.some((query) => query.isError);
  const loading = required.some((query) => query.isLoading);

  const resetStageDrill = () => {
    setSelectedRunId(null);
    setStageScope("runs");
  };
  const goGlobal = () => { resetStageDrill(); setState({ projectId: null, issueId: null, showRoles: false }); };
  const goProject = () => { resetStageDrill(); setState({ projectId: state.projectId, issueId: null, showRoles: false }); };
  const goTask = () => { resetStageDrill(); setState({ projectId: state.projectId, issueId: state.issueId, showRoles: false }); };

  // Drill-down path drawn as text: ancestors are muted links, the current
  // level is plain foreground text. Hidden while only the root level exists.
  const crumbLink = "max-w-48 truncate text-muted-foreground transition-colors hover:text-foreground";
  const crumbHere = "max-w-48 truncate font-medium text-foreground";
  const crumbSep = <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
  const breadcrumb = state.projectId ? (
    <nav aria-label={t(($) => $.usage_breadcrumb)} className="flex min-w-0 flex-wrap items-center gap-1.5 text-body">
      <button type="button" onClick={goGlobal} className={crumbLink}>
        {t(($) => $.usage_level_global)}
      </button>
      {crumbSep}
      {state.issueId ? (
        <button type="button" onClick={goProject} className={crumbLink}>
          {projectName || state.projectId.slice(0, 8)}
        </button>
      ) : (
        <span className={crumbHere} aria-current="page">{projectName || state.projectId.slice(0, 8)}</span>
      )}
      {state.issueId && (
        <>
          {crumbSep}
          {state.showRoles ? (
            <button type="button" onClick={goTask} className={crumbLink}>
              {issueCrumb}
            </button>
          ) : (
            <span className={crumbHere} aria-current="page">{issueCrumb}</span>
          )}
        </>
      )}
      {state.showRoles && (
        <>
          {crumbSep}
          <span className={crumbHere} aria-current="page">{t(($) => $.usage_by_role)}</span>
        </>
      )}
    </nav>
  ) : (
    <span />
  );

  const rangePicker = (
    <UsageRangeControl allTime={!!state.issueId} days={days} onDays={setDays} />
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
            {byProject && <Button variant="ghost" size="sm" onClick={() => {
              resetStageDrill();
              search.update({
                ...usageLevelSearch({ projectId: null, issueId: null, showRoles: false }),
                ...usageBreakdownSearch("agent"),
              }, "replace");
            }}>
              {t(($) => $.usage_by_agent)}
            </Button>}
          </CardContent>
        </Card>
      ) : loading ? (
        <div role="status" className="space-y-5">
          <span className="sr-only">{t(($) => $.loading)}</span>
          <div className="grid grid-cols-2 gap-2 @3xl/overview:grid-cols-4">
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
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-label font-medium">
                        {agentLabel(role.agentId, agentNames, agentLabels).slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-medium">
                          {agentLabel(role.agentId, agentNames, agentLabels)}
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
                        <span className="block text-body font-medium tabular-nums">{formatTokenCount(role.tokens)}</span>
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
                        "flex flex-wrap items-center gap-3 px-3 py-2",
                        selectedRunId === task.id && "bg-muted/40",
                      )}>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body font-medium">
                            {agentLabel(task.agent_id, agentNames, agentLabels)}
                          </span>
                          <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                            {task.status} · {task.id.slice(0, 8)}
                            {task.squad_id ? ` · ${squadNames.get(task.squad_id) ?? task.squad_id}` : ""}
                          </span>
                        </span>
                        <span className="w-20 shrink-0 text-right">
                          <span className="block text-body font-medium tabular-nums">
                            {usage.reported ? formatTokenCount(usage.tokens) : t(($) => $.usage_unreported)}
                          </span>
                          <span className="block text-caption text-muted-foreground">
                            {usage.models} {t(($) => $.usage_models).toLowerCase()}
                          </span>
                        </span>
                        <span className="w-24 shrink-0 text-right">
                          <span className="block text-body font-medium tabular-nums text-success">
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
                  {phaseRows.length > 0 && <PhaseBreakdownCard rows={phaseRows} />}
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
              <div className="grid items-start gap-5 @4xl/overview:grid-cols-2">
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
              <UsagePlot
                key={[state.projectId, day.today, days, timeZone].join("/")}
                wsId={wsId}
                projectId={state.projectId}
                rows={dailyRows}
                today={day.today}
                days={days}
                timeZone={timeZone}
                runs={runCount}
                avgSeconds={scopedAvg}
              />
              <div className="grid items-start gap-5 @4xl/overview:grid-cols-2">
                <RankCard
                  title={t(($) => $.usage_by_agent)}
                  rows={agentRows.map((row) => ({
                    key: row.agentId,
                    label: agentLabel(row.agentId, agentNames, agentLabels),
                    detail: runCounts.has(row.agentId)
                      ? t(($) => $.usage_run_count, { count: runCounts.get(row.agentId) ?? 0 })
                      : undefined,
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
                          className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted/45"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-body font-medium">{issue.title}</span>
                            <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                              {issue.identifier}
                              {summary ? ` · ${t(($) => $.usage_metered_runs, { count: summary.metered_task_count ?? summary.task_count })}` : ""}
                            </span>
                          </span>
                          <span className="w-20 shrink-0 text-right text-body font-medium tabular-nums">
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
              <UsagePlot
                key={[state.projectId, day.today, days, timeZone].join("/")}
                wsId={wsId}
                projectId={state.projectId}
                rows={dailyRows}
                today={day.today}
                days={days}
                timeZone={timeZone}
                runs={runCount}
                avgSeconds={scopedAvg}
              />
              <UsageDetailTable
                key={breakdown}
                tab={breakdown}
                onTab={setBreakdown}
                pending={byProject && byProjectQuery.isLoading}
                rows={detailRows}
                onOpen={breakdown === "project"
                  ? (projectId) => setState({ projectId, issueId: null, showRoles: false })
                  : undefined}
                canOpen={(key) => key !== OTHER_PROJECTS_KEY}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}
