"use client";

import { useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Activity, ArrowLeft, BarChart3, Users } from "@multica/ui/icons";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "@multica/views/i18n";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "@multica/views/navigation";
import type { Agent, AgentTask, Issue, Squad } from "@multica/core/types";
import {
  dashboardRunTimeOptions,
  dashboardUsageByAgentOptions,
  dashboardUsageDailyOptions,
  issueRunsOptions,
  issueUsageOptions,
  usageProjectListOptions,
  viewerTimeZone,
} from "../queries";
import {
  buildProjectUsage,
  dailyTrend,
  foldRunsByRole,
  foldUsageByAgent,
  formatTokenCount,
  runUsage,
  sumDailyUsage,
  sumIssueUsage,
  withRoleModels,
  type TokenBreakdown,
} from "./usage-model";
import {
  dailyRunTimeTrend,
  foldRunTimesByRole,
  formatDuration,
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
}: {
  totals: TokenBreakdown;
  runs: number | null;
  runLabel: string;
  coverage?: string;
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
  ];
  return (
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" aria-label={t(($) => $.usage_total_tokens)}>
      {tiles.map((tile) => (
        <Card key={tile.label} size="sm" className="relative gap-2 overflow-hidden shadow-none">
          <div className={cn(
            "absolute inset-y-0 left-0 w-0.5",
            tile.tone === "info" && "bg-info",
            tile.tone === "success" && "bg-success",
            !tile.tone && "bg-muted-foreground/40",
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

function TimeTrendCard({ points, noData }: { points: DailyTimePoint[]; noData: boolean }) {
  const { t } = useT("overview");
  const max = Math.max(1, ...points.map((point) => point.seconds));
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
          <div className="flex h-32 items-end gap-1" role="img" aria-label={t(($) => $.usage_time_trend)}>
            {points.map((point) => (
              <div key={point.date} className="group flex min-w-0 flex-1 flex-col items-center justify-end gap-1">
                <span
                  className="w-full rounded-t-sm bg-success/80 transition-colors group-hover:bg-success"
                  style={{ height: `${Math.max(2, (point.seconds / max) * 100)}%` }}
                  title={`${point.date}: ${formatDuration(point.seconds)} · ${point.runs}`}
                />
                <span className="w-full truncate text-center text-[9px] text-muted-foreground">
                  {point.date.slice(5)}
                </span>
              </div>
            ))}
          </div>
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

function TrendCard({ points, noData }: { points: ReturnType<typeof dailyTrend>; noData: boolean }) {
  const { t } = useT("overview");
  const max = Math.max(1, ...points.map((point) => point.tokens));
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
          <div className="flex h-44 items-end gap-1" role="img" aria-label={t(($) => $.usage_trend)}>
            {points.map((point) => (
              <div key={point.date} className="group flex min-w-0 flex-1 flex-col items-center justify-end gap-1">
                <span
                  className="w-full rounded-t-sm bg-info/80 transition-colors group-hover:bg-info"
                  style={{ height: `${Math.max(2, (point.tokens / max) * 100)}%` }}
                  title={`${point.date}: ${formatTokenCount(point.tokens)}`}
                />
                <span className="w-full truncate text-center text-[9px] text-muted-foreground">
                  {point.date.slice(5)}
                </span>
              </div>
            ))}
          </div>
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

export function UsageBoard({ wsId, issues, agents, squads }: {
  wsId: string;
  issues: Issue[];
  agents: Agent[];
  squads: Squad[];
}) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  const [days, setDays] = useState<number>(30);
  const [state, setState] = useState<UsageState>({ projectId: null, issueId: null, showRoles: false });

  const dailyQuery = useQuery(dashboardUsageDailyOptions(wsId, days, state.projectId));
  const byAgentQuery = useQuery(dashboardUsageByAgentOptions(wsId, days, state.projectId));
  const runTimeQuery = useQuery(dashboardRunTimeOptions(wsId, days, state.projectId));
  const projectsQuery = useQuery(usageProjectListOptions(wsId));
  const issueUsageQuery = useQuery(issueUsageOptions(state.issueId ?? ""));
  const issueRunsQuery = useQuery(issueRunsOptions(state.issueId ?? ""));

  const projects = useMemo(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const projectQueries = useQueries({
    queries: state.projectId === null
      ? projects.slice(0, MAX_SCOPED_ROWS).map((project) => dashboardUsageDailyOptions(wsId, days, project.id))
      : [],
  });

  const projectTotals = useMemo(() => {
    const map = new Map<string, TokenBreakdown>();
    if (state.projectId !== null) return map;
    projects.slice(0, MAX_SCOPED_ROWS).forEach((project, index) => {
      const rows = projectQueries[index]?.data;
      if (rows?.length) map.set(project.id, sumDailyUsage(rows));
    });
    return map;
  }, [projects, projectQueries, state.projectId]);

  const projectIssues = useMemo(
    () => issues.filter((issue) => issue.project_id === state.projectId).slice(0, MAX_SCOPED_ROWS),
    [issues, state.projectId],
  );
  const issueUsageQueries = useQueries({
    queries: state.issueId === null && state.projectId !== null
      ? projectIssues.map((issue) => issueUsageOptions(issue.id))
      : [],
  });

  const agentNames = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents]);
  const squadNames = useMemo(() => new Map(squads.map((squad) => [squad.id, squad.name])), [squads]);
  const projectName = projects.find((project) => project.id === state.projectId)?.title ?? "";
  const selectedIssue = issues.find((issue) => issue.id === state.issueId) ?? null;
  const runTasks = useMemo(
    () => (issueRunsQuery.data ?? []) as AgentTask[],
    [issueRunsQuery.data],
  );
  const roles = useMemo(
    () => withRoleModels(foldRunsByRole(runTasks.map(runUsage)), runTasks),
    [runTasks],
  );
  const runTimes = useMemo<RunTimeRow[]>(() => runTasks.map(runTime), [runTasks]);
  const timeSummary = useMemo(() => summarizeRunTimes(runTimes), [runTimes]);
  const timeByAgent = useMemo(() => foldRunTimesByRole(runTimes), [runTimes]);
  const timeTrend = useMemo(() => dailyRunTimeTrend(runTimes, viewerTimeZone()), [runTimes]);
  const timeCoverage = t(($) => $.usage_time_coverage, {
    metered: timeSummary.reportedRuns,
    unreported: timeSummary.unreportedRuns,
    inflight: timeSummary.inFlightRuns,
  });

  const dailyRows = dailyQuery.data ?? [];
  const totals = sumDailyUsage(dailyRows);
  const trend = dailyTrend(dailyRows);
  const agentRows = foldUsageByAgent(byAgentQuery.data ?? []);
  const runCount = runTimeQuery.data
    ? runTimeQuery.data.reduce((sum, row) => sum + row.task_count, 0)
    : null;
  const issueTotals = sumIssueUsage(issueUsageQuery.data);
  const issueCoverage = issueUsageQuery.data
    ? t(($) => $.usage_coverage, {
        metered: issueUsageQuery.data.metered_task_count ?? issueUsageQuery.data.task_count,
        unreported: issueUsageQuery.data.unreported_task_count ?? 0,
      })
    : undefined;

  const anyError = dailyQuery.isError || byAgentQuery.isError || projectsQuery.isError;
  const loading = dailyQuery.isLoading || projectsQuery.isLoading;

  const goGlobal = () => setState({ projectId: null, issueId: null, showRoles: false });
  const goProject = () => setState({ projectId: state.projectId, issueId: null, showRoles: false });
  const goTask = () => setState({ projectId: state.projectId, issueId: state.issueId, showRoles: false });

  const breadcrumb = (
    <div className="flex flex-wrap items-center gap-1 text-label">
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
      <span className="px-2 text-caption text-muted-foreground">{t(($) => $.usage_range)}</span>
      {RANGES.map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={days === value}
          onClick={() => setDays(value)}
          className={cn(
            "rounded-md px-2.5 py-1 text-caption transition-colors",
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
          <CardContent className="p-5 text-body text-destructive">{t(($) => $.usage_load_error)}</CardContent>
        </Card>
      ) : loading ? (
        <div className="space-y-5" aria-label={t(($) => $.loading)}>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {[0, 1, 2, 3, 4].map((item) => <Skeleton key={item} className="h-24 rounded-lg" />)}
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
                    className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-caption hover:bg-muted"
                  >
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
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
                      className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-caption hover:bg-muted"
                    >
                      <ArrowLeft className="size-3.5" aria-hidden="true" />
                      {t(($) => $.usage_back_project)}
                    </button>
                    <button
                      type="button"
                      disabled={runTasks.length === 0}
                      onClick={() => setState({ ...state, showRoles: true })}
                      className="rounded-md bg-foreground px-2.5 py-1 text-caption text-background disabled:opacity-40"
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
                      <div key={task.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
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
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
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
              />
              <TrendCard points={trend} noData={dailyRows.length === 0} />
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
                      const summary = issueUsageQueries[index]?.data;
                      const usage = sumIssueUsage(summary);
                      return (
                        <button
                          key={issue.id}
                          type="button"
                          onClick={() => setState({ projectId: state.projectId, issueId: issue.id, showRoles: false })}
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
                            {summary ? formatTokenCount(usage.tokens) : t(($) => $.usage_unreported)}
                          </span>
                        </button>
                      );
                    })}
                  </CardContent>
                </Card>
              </div>
              {projectIssues.length === MAX_SCOPED_ROWS && (
                <p className="text-caption text-muted-foreground">
                  {t(($) => $.usage_truncated, { count: MAX_SCOPED_ROWS })}
                </p>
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
              />
              <TrendCard points={trend} noData={dailyRows.length === 0} />
              <div className="grid items-start gap-5 xl:grid-cols-2">
                <RankCard
                  title={t(($) => $.usage_by_project)}
                  hint={t(($) => $.usage_by_project_hint)}
                  rows={buildProjectUsage(projects, projectTotals).map((row) => ({
                    key: row.projectId,
                    label: row.project?.title ?? t(($) => $.usage_no_project),
                    tokens: row.tokens,
                  }))}
                  noData={t(($) => $.usage_no_projects)}
                  onRow={(projectId) => setState({ projectId, issueId: null, showRoles: false })}
                />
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
              </div>
              {projects.length > MAX_SCOPED_ROWS && (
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
