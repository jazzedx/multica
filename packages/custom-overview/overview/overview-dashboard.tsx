"use client";

import { useBoardDay } from "@multica/views/boards/use-board-day";
import { useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpRight,
  Coins,
  GitBranch,
  Network,
  Users,
  Workflow,
} from "@multica/ui/icons";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { issueStatusCategory } from "@multica/core/issues";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { Agent, Issue, Squad } from "@multica/core/types";
import { AppLink } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";
import { dashboardRunTimeOptions, dashboardUsageByAgentOptions, dashboardUsageDailyOptions } from "../queries";
import { buildMissionOverview } from "./mission-model";
import type { WorkspaceOverview } from "./model";
import { TokenTiles, TokenTrend } from "./usage-board";
import { dailyTrend, foldUsageByAgent, formatTokenCount, summarizeUsageRows } from "./usage-model";

const TOKEN_DAYS = 30;

type DetailView = "agents" | "squads" | "tasks" | "usage" | "missions";

const STATUS_COLORS = {
  unstarted: "var(--muted-foreground)",
  started: "var(--warning)",
  done: "var(--info)",
  closed: "color-mix(in srgb, var(--muted-foreground) 28%, var(--background))",
  blocked: "var(--destructive)",
} as const;

function Ring({ value, tone = "var(--info)" }: { value: number; tone?: string }) {
  const r = 42;
  const c = 2 * Math.PI * r;
  const shown = Math.max(0, Math.min(100, value));
  return (
    <svg viewBox="0 0 108 108" width="96" height="96" style={{ width: 96, height: 96 }} className="shrink-0" aria-hidden="true">
      <circle cx="54" cy="54" r={r} fill="none" stroke="var(--muted)" strokeWidth="8" />
      <circle
        cx="54"
        cy="54"
        r={r}
        fill="none"
        stroke={tone}
        strokeWidth="8"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - shown / 100)}
        transform="rotate(-90 54 54)"
      />
      <text x="54" y="54" textAnchor="middle" dominantBaseline="central" fill="currentColor" fontSize="20" fontWeight="600">
        {shown}%
      </text>
    </svg>
  );
}

function Donut({ parts }: { parts: Array<{ value: number; color: string }> }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const r = 15.5;
  const c = 2 * Math.PI * r;
  let cursor = 0;
  const slices = total === 0
    ? [{ value: 1, color: "var(--muted)", len: c, offset: 0 }]
    : parts.filter((part) => part.value > 0).map((part) => {
      const len = (part.value / total) * c;
      const slice = { ...part, len, offset: cursor };
      cursor += len;
      return slice;
    });
  return (
    <svg viewBox="0 0 42 42" width="112" height="112" style={{ width: 112, height: 112 }} className="shrink-0 -rotate-90" aria-hidden="true">
      {slices.map((slice) => (
        <circle
          key={slice.color + slice.offset}
          cx="21"
          cy="21"
          r={r}
          fill="none"
          stroke={slice.color}
          strokeWidth="6"
          strokeDasharray={`${slice.len} ${c - slice.len}`}
          strokeDashoffset={-slice.offset}
        />
      ))}
    </svg>
  );
}

function Meter({ value, max, color }: { value: number; max: number; color: string }) {
  const width = max > 0 ? Math.max(value > 0 ? 4 : 0, (value / max) * 100) : 0;
  return (
    <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full" style={{ width: `${Math.min(100, width)}%`, background: color }} />
    </div>
  );
}

function DetailButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-body text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      {label}
      <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
    </button>
  );
}

function Panel({
  title,
  icon: Icon,
  onOpen,
  action,
  children,
  className,
}: {
  title: string;
  icon: typeof Network;
  onOpen: () => void;
  action: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn("gap-3 shadow-none", className)}>
      <CardHeader className="pb-0">
        <CardTitle className="flex items-center gap-2">
          <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
          {title}
        </CardTitle>
        <CardAction>
          <DetailButton label={action} onClick={onOpen} />
        </CardAction>
      </CardHeader>
      <CardContent className="min-w-0">{children}</CardContent>
    </Card>
  );
}

export function OverviewDashboard({
  wsId,
  model,
  issues,
  agents,
  squads,
  online,
  onOpen,
}: {
  wsId: string;
  model: WorkspaceOverview;
  issues: Issue[];
  agents: Agent[];
  squads: Squad[];
  online: number;
  onOpen: (view: DetailView) => void;
}) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  const day = useBoardDay();
  const usageQuery = useQuery(dashboardUsageDailyOptions(wsId, TOKEN_DAYS, null, day));
  const agentUsageQuery = useQuery(dashboardUsageByAgentOptions(wsId, TOKEN_DAYS, null, day));
  const runTimeQuery = useQuery(dashboardRunTimeOptions(wsId, TOKEN_DAYS, null, day));
  const usageRequests = [usageQuery, agentUsageQuery, runTimeQuery];
  const trend = useMemo(() => dailyTrend(usageQuery.data ?? []), [usageQuery.data]);
  const totals = useMemo(() => summarizeUsageRows(usageQuery.data ?? []), [usageQuery.data]);
  const runCount = runTimeQuery.data
    ? runTimeQuery.data.reduce((sum, row) => sum + row.task_count, 0)
    : null;
  const scopedSeconds = runTimeQuery.data?.reduce((sum, row) => sum + row.total_seconds, 0) ?? 0;
  const avgSeconds = runCount ? scopedSeconds / runCount : null;
  const agentNames = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents]);
  const squadNames = useMemo(() => new Map(squads.map((squad) => [squad.id, squad.name])), [squads]);
  const topAgents = useMemo(
    () => model.agents.filter((item) => item.handoffCount > 0).slice(0, 6),
    [model.agents],
  );
  const usageLeaders = useMemo(
    () => foldUsageByAgent(agentUsageQuery.data ?? []).slice(0, 4),
    [agentUsageQuery.data],
  );
  const missionOverview = useMemo(() => buildMissionOverview(issues), [issues]);
  const missions = missionOverview.missions.slice(0, 4);
  const missionAvg = missionOverview.missions.length
    ? Math.round(missionOverview.missions.reduce((sum, mission) => sum + mission.completion, 0) / missionOverview.missions.length)
    : 0;
  const focusIssues = useMemo(() => [...issues]
    .filter((issue) => {
      const category = issueStatusCategory(issue);
      return category === "started" || category === "unstarted";
    })
    .sort((a, b) => {
      const attention = (issue: Issue) => (issue.status === "blocked" ? 0 : issue.priority === "urgent" ? 1 : issue.priority === "high" ? 2 : 3);
      return attention(a) - attention(b) || b.updated_at.localeCompare(a.updated_at);
    })
    .slice(0, 4), [issues]);
  const handoffs = model.edges.reduce((sum, edge) => sum + edge.count, 0);
  const open = model.summary.unstarted + model.summary.started;
  const mix = [
    { key: "unstarted", label: t(($) => $.todo), value: model.summary.unstarted, color: STATUS_COLORS.unstarted },
    { key: "started", label: t(($) => $.started), value: model.summary.started, color: STATUS_COLORS.started },
    { key: "done", label: t(($) => $.done), value: model.summary.done, color: STATUS_COLORS.done },
    { key: "closed", label: t(($) => $.closed), value: model.summary.closed, color: STATUS_COLORS.closed },
  ];
  const handoffPeak = Math.max(1, ...topAgents.map((item) => item.handoffCount));
  const usagePeak = Math.max(1, ...usageLeaders.map((row) => row.tokens));

  const assigneeOf = (issue: Issue) => {
    if (!issue.assignee_id) return t(($) => $.unassigned);
    if (issue.assignee_type === "agent") return agentNames.get(issue.assignee_id) ?? issue.assignee_id;
    if (issue.assignee_type === "squad") return squadNames.get(issue.assignee_id) ?? issue.assignee_id;
    return t(($) => $.member);
  };

  return (
    <div className="space-y-4">
      <section aria-label={t(($) => $.pulse)}>
        <Card className="shadow-none">
          <CardContent className="flex flex-col gap-5">
            <div className="flex flex-col gap-5 lg:flex-row lg:items-center">
              <div className="flex shrink-0 items-center gap-4">
                <Ring value={model.summary.completion} />
                <div className="min-w-0">
                  <div className="text-label font-medium">{t(($) => $.completion)}</div>
                  <div className="mt-0.5 text-caption text-muted-foreground">
                    {t(($) => $.done_count, { count: model.summary.done })}
                  </div>
                </div>
              </div>
              <div className="grid min-w-0 flex-1 grid-cols-2 gap-x-6 gap-y-4 border-border sm:grid-cols-4 lg:border-l lg:pl-6">
                {[
                  { label: t(($) => $.open_issues), value: open, hint: t(($) => $.total_issues, { count: model.summary.total }) },
                  { label: t(($) => $.in_progress), value: model.summary.started, hint: t(($) => $.blocked_count, { count: model.summary.blocked }) },
                  { label: t(($) => $.handoffs), value: handoffs, hint: t(($) => $.connected_pairs, { count: model.edges.length }) },
                  { label: t(($) => $.agents), value: `${online}/${model.agents.length}`, hint: t(($) => $.squad_count, { count: model.squads.length }) },
                ].map((item) => (
                  <div key={item.label} className="min-w-0">
                    <div className="truncate text-caption text-muted-foreground">{item.label}</div>
                    <div className="mt-1 font-heading text-2xl font-semibold tracking-tight tabular-nums">{item.value}</div>
                    <div className="mt-1 truncate text-caption text-muted-foreground">{item.hint}</div>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                {mix.map((part) => part.value > 0 && (
                  <div
                    key={part.key}
                    style={{ width: `${(part.value / Math.max(model.summary.total, 1)) * 100}%`, background: part.color }}
                  />
                ))}
              </div>
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-caption text-muted-foreground">
                {mix.map((part) => (
                  <span key={part.key} className="inline-flex items-center gap-1.5">
                    <span className="size-2 shrink-0 rounded-full" style={{ background: part.color }} />
                    {part.label}
                    <span className="tabular-nums text-foreground">{part.value}</span>
                  </span>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-4 xl:grid-cols-2">
        <Panel title={t(($) => $.board_tab_agents)} icon={Network} action={t(($) => $.open_detail)} onOpen={() => onOpen("agents")}>
          {topAgents.length === 0 ? (
            <p className="flex min-h-36 items-center justify-center text-body text-muted-foreground">{t(($) => $.dash_no_collab)}</p>
          ) : (
            <div>
              <div className="mb-3 text-caption text-muted-foreground">{t(($) => $.dash_top_agents)}</div>
              <ul className="space-y-2.5">
                {topAgents.map((item, index) => (
                  <li key={item.agent.id} className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_2.5rem] items-center gap-3">
                    <span className="truncate text-label">{item.agent.name}</span>
                    <Meter value={item.handoffCount} max={handoffPeak} color={`var(--chart-${(index % 5) + 1})`} />
                    <span className="text-right text-caption tabular-nums text-muted-foreground">{item.handoffCount}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>

        <Panel title={t(($) => $.board_tab_tasks)} icon={GitBranch} action={t(($) => $.open_detail)} onOpen={() => onOpen("tasks")}>
          <div className="grid items-center gap-4 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
            <div className="relative mx-auto size-28">
              <Donut parts={mix.map((part) => ({ value: part.value, color: part.color }))} />
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="font-heading text-title-lg font-semibold tabular-nums">{model.summary.total}</span>
              </div>
            </div>
            <ul className="divide-y divide-border/70">
              {focusIssues.length === 0 ? (
                <li className="py-6 text-center text-body text-muted-foreground">{t(($) => $.no_active)}</li>
              ) : focusIssues.map((issue) => {
                const category = issueStatusCategory(issue);
                return (
                  <li key={issue.id}>
                    <AppLink href={paths.issueDetail(issueRouteRef(issue))} className="flex items-center gap-2 py-2 hover:text-info">
                      <span
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ background: issue.status === "blocked" ? STATUS_COLORS.blocked : category === "started" ? STATUS_COLORS.started : STATUS_COLORS.unstarted }}
                      />
                      <span className="w-16 shrink-0 text-caption text-muted-foreground">{issue.identifier}</span>
                      <span className="min-w-0 flex-1 truncate text-label">{issue.title}</span>
                      <span className="hidden max-w-28 shrink-0 truncate text-caption text-muted-foreground sm:inline">{assigneeOf(issue)}</span>
                    </AppLink>
                  </li>
                );
              })}
            </ul>
          </div>
        </Panel>

        <Panel title={t(($) => $.board_tab_squads)} icon={Users} action={t(($) => $.open_detail)} onOpen={() => onOpen("squads")}>
          {model.squads.length === 0 ? (
            <p className="flex min-h-36 items-center justify-center text-center text-body text-muted-foreground">{t(($) => $.no_squads)}</p>
          ) : (
            <ul className="space-y-3">
              {model.squads.slice(0, 6).map((execution) => {
                const { counts } = execution;
                const segments = [
                  { key: "done", value: counts.done, color: STATUS_COLORS.done },
                  { key: "started", value: counts.started, color: STATUS_COLORS.started },
                  { key: "unstarted", value: counts.unstarted, color: STATUS_COLORS.unstarted },
                  { key: "closed", value: counts.closed, color: STATUS_COLORS.closed },
                ];
                return (
                  <li key={execution.squad.id} className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-3">
                    <div className="min-w-0">
                      <div className="mb-1.5 flex items-baseline justify-between gap-2">
                        <AppLink href={paths.squadDetail(execution.squad.id)} className="truncate text-label font-medium hover:text-info">
                          {execution.squad.name}
                        </AppLink>
                        <span className="shrink-0 text-caption text-muted-foreground">{t(($) => $.issue_count, { count: counts.total })}</span>
                      </div>
                      <div className="flex h-2 overflow-hidden rounded-full bg-muted">
                        {segments.map((segment) => segment.value > 0 && (
                          <div
                            key={segment.key}
                            style={{ width: `${(segment.value / Math.max(counts.total, 1)) * 100}%`, background: segment.color }}
                          />
                        ))}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-title-sm font-semibold tabular-nums">{execution.completion}%</div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel title={t(($) => $.view_missions)} icon={Workflow} action={t(($) => $.open_detail)} onOpen={() => onOpen("missions")}>
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <div className="font-heading text-display-sm font-semibold tabular-nums">{missionOverview.missions.length}</div>
              <div className="text-caption text-muted-foreground">{t(($) => $.dash_mission_groups)}</div>
            </div>
            <div className="text-right">
              <div className="font-heading text-display-sm font-semibold tabular-nums">{missionAvg}%</div>
              <div className="text-caption text-muted-foreground">{t(($) => $.dash_avg_completion)}</div>
            </div>
          </div>
          {missions.length === 0 ? (
            <p className="text-body text-muted-foreground">{t(($) => $.no_missions)}</p>
          ) : (
            <ul className="space-y-2.5">
              {missions.map((mission) => (
                <li key={mission.root.id}>
                  <AppLink href={paths.issueDetail(issueRouteRef(mission.root))} className="group block">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate text-label group-hover:text-info">{mission.root.title}</span>
                      <span className="shrink-0 text-caption tabular-nums text-muted-foreground">{mission.completion}%</span>
                    </span>
                    <span className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-muted">
                      <span className="h-full bg-info" style={{ width: `${mission.completion}%` }} />
                    </span>
                  </AppLink>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </section>

      <Panel title={t(($) => $.board_tab_usage)} icon={Coins} action={t(($) => $.open_detail)} onOpen={() => onOpen("usage")}>
        <div className="mb-3 text-caption text-muted-foreground">{t(($) => $.dash_token_window, { count: TOKEN_DAYS })}</div>
        {usageRequests.some((query) => query.isError) ? (
          <div role="alert" className="flex items-center gap-2 text-label text-warning">
            {t(($) => $.usage_load_error)}
            <Button variant="outline" size="sm" onClick={() => {
              for (const query of usageRequests) if (query.isError) void query.refetch();
            }}>{t(($) => $.retry)}</Button>
          </div>
        ) : usageRequests.some((query) => query.isLoading) ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              {[0, 1, 2, 3, 4, 5, 6].map((item) => <Skeleton key={item} className="h-16 rounded-lg" />)}
            </div>
            <Skeleton className="h-56 rounded-lg" />
          </div>
        ) : trend.length === 0 || totals.tokens === 0 ? (
          <p className="flex h-28 items-center justify-center text-body text-muted-foreground">{t(($) => $.dash_token_empty)}</p>
        ) : (
          <div className="space-y-4">
            <TokenTiles
              totals={totals}
              runs={runCount}
              runLabel={t(($) => $.usage_runs)}
              cost={totals}
              avgSeconds={avgSeconds}
            />
            <div>
              <div className="mb-1 flex items-center justify-between gap-3">
                <span className="text-label font-medium">{t(($) => $.usage_trend)}</span>
                <span className="text-caption text-muted-foreground">{t(($) => $.usage_source_rollup)}</span>
              </div>
              <TokenTrend points={trend} timeZone={day.calendar.timeZone} />
            </div>
            <div>
              <div className="mb-2 text-caption text-muted-foreground">{t(($) => $.dash_top_usage)}</div>
              {usageLeaders.length === 0 ? (
                <p className="text-body text-muted-foreground">{t(($) => $.dash_token_empty)}</p>
              ) : (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {usageLeaders.map((row) => {
                    const share = usagePeak > 0 ? Math.round((row.tokens / usagePeak) * 100) : 0;
                    return (
                      <li key={row.agentId} className="flex items-center gap-3">
                        <span className="min-w-0 flex-1 truncate text-label">{agentNames.get(row.agentId) ?? row.agentId}</span>
                        <span className="hidden w-24 sm:flex">
                          <Meter value={row.tokens} max={usagePeak} color="var(--chart-2)" />
                        </span>
                        <span className="w-16 shrink-0 text-right text-caption tabular-nums">{formatTokenCount(row.tokens)}</span>
                        <span className="w-10 shrink-0 text-right text-caption tabular-nums text-muted-foreground">{share}%</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
