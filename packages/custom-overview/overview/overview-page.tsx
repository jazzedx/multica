"use client";

import { useEffect, useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowUpRight,
  CircleDot,
  Coins,
  Gauge,
  GitBranch,
  LayoutDashboard,
  Network,
  Users,
  Workflow,
} from "@multica/ui/icons";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePresenceMap } from "@multica/core/agents";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { issueStatusCategory } from "@multica/core/issues";
import { agentListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { squadMembersOptions, workspaceOverviewIssuesOptions } from "../queries";
import type { Issue, SquadMember } from "@multica/core/types";
import { AppLink, useOptionalNavigation } from "@multica/views/navigation";
import { PageHeader } from "@multica/views/layout/page-header";
import { useTimeAgo, useT } from "@multica/views/i18n";
import { buildWorkspaceOverview, type SquadExecution } from "./model";
import { ArtifactBoard } from "./artifact-board";
import { CollaborationNetwork } from "./collaboration-network";
import { MissionControl } from "./mission-control";
import { UsageBoard } from "./usage-board";

type OverviewView = "workspace" | "agents" | "squads" | "tasks" | "usage" | "missions";
type BoardsScope = "workspace" | "global";

/** The boards deep-link through `?board=`; the other views stay local. */
function boardView(value: string | null): OverviewView | null {
  return value === "agents" || value === "squads" || value === "tasks" || value === "usage" ? value : null;
}

function MetricCard({ icon: Icon, label, value, detail, tone }: {
  icon: typeof Activity;
  label: string;
  value: string | number;
  detail: string;
  tone?: "info" | "warning" | "success";
}) {
  return (
    <Card size="sm" className="relative gap-3 overflow-hidden shadow-none">
      <div className={cn(
        "absolute inset-y-0 left-0 w-0.5",
        tone === "info" && "bg-info",
        tone === "warning" && "bg-warning",
        tone === "success" && "bg-success",
        !tone && "bg-muted-foreground/40",
      )} />
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <span className="text-label text-muted-foreground">{label}</span>
        <Icon className={cn(
          "size-4",
          tone === "info" && "text-info",
          tone === "warning" && "text-warning",
          tone === "success" && "text-success",
          !tone && "text-muted-foreground",
        )} aria-hidden="true" />
      </CardHeader>
      <CardContent className="flex items-end justify-between gap-2">
        <span className="font-heading text-3xl font-semibold tracking-tight tabular-nums">{value}</span>
        <span className="pb-1 text-caption text-muted-foreground">{detail}</span>
      </CardContent>
    </Card>
  );
}

function ExecutionTrack({ execution }: { execution: SquadExecution }) {
  const { counts } = execution;
  const segments = [
    { key: "done", value: counts.done, className: "bg-info" },
    { key: "started", value: counts.started, className: "bg-warning" },
    { key: "unstarted", value: counts.unstarted, className: "bg-muted-foreground/35" },
    { key: "closed", value: counts.closed, className: "bg-muted" },
  ];
  return (
    <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted/60" aria-hidden="true">
      {segments.map((segment) => segment.value > 0 && (
        <div
          key={segment.key}
          className={cn("h-full", segment.className)}
          style={{ width: `${(segment.value / Math.max(counts.total, 1)) * 100}%` }}
        />
      ))}
    </div>
  );
}

function SquadRow({ execution, selected, onSelect }: {
  execution: SquadExecution;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  const { squad, counts } = execution;
  return (
    <div className={cn(
      "group flex items-center gap-2 rounded-xl border px-3 py-3 transition-colors",
      selected ? "border-info/50 bg-info/5" : "border-transparent hover:border-border hover:bg-muted/30",
    )}>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className="grid min-w-0 flex-1 gap-3 text-left md:grid-cols-[minmax(150px,1fr)_minmax(170px,1.3fr)_76px] md:items-center md:gap-5"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-lg text-label font-semibold",
            selected ? "bg-info text-info-foreground" : "bg-muted text-muted-foreground",
          )}>
            {squad.name.slice(0, 1).toUpperCase()}
          </span>
          <span className="min-w-0">
            <span className="block truncate text-body font-medium">{squad.name}</span>
            <span className="mt-0.5 block truncate text-caption text-muted-foreground">
              {t(($) => $.issue_count, { count: counts.total })}
              {counts.blocked > 0 ? ` · ${t(($) => $.blocked_count, { count: counts.blocked })}` : ""}
            </span>
          </span>
        </div>
        <div className="min-w-0">
          <ExecutionTrack execution={execution} />
          <div className="mt-2 flex items-center gap-3 text-caption text-muted-foreground">
            <span className="text-info">{t(($) => $.done_count, { count: counts.done })}</span>
            <span className="text-warning">{t(($) => $.started_count, { count: counts.started })}</span>
            <span>{t(($) => $.todo_count, { count: counts.unstarted })}</span>
          </div>
        </div>
        <div className="text-left md:text-right">
          <div className="text-title-sm font-semibold tabular-nums">{execution.completion}%</div>
          <div className="text-caption text-muted-foreground">{t(($) => $.completion)}</div>
        </div>
      </button>
      <AppLink
        href={paths.squadDetail(squad.id)}
        aria-label={t(($) => $.view_squad, { name: squad.name })}
        className="rounded-md p-1.5 text-muted-foreground opacity-60 hover:bg-muted hover:text-foreground group-hover:opacity-100"
      >
        <ArrowUpRight className="size-4" aria-hidden="true" />
      </AppLink>
    </div>
  );
}

function FocusIssue({ issue, assignee }: { issue: Issue; assignee: string }) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  const timeAgo = useTimeAgo();
  const category = issueStatusCategory(issue);
  return (
    <AppLink
      href={paths.issueDetail(issueRouteRef(issue))}
      className="group flex gap-3 rounded-lg px-2 py-3 hover:bg-muted/45"
    >
      <span className={cn(
        "mt-1.5 size-2 shrink-0 rounded-full",
        issue.status === "blocked" ? "bg-destructive" : category === "started" ? "bg-warning" : "bg-muted-foreground/40",
      )} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="shrink-0 text-caption font-medium text-muted-foreground">{issue.identifier}</span>
          <span className="truncate text-body font-medium group-hover:text-info">{issue.title}</span>
        </span>
        <span className="mt-1 flex items-center gap-1.5 truncate text-caption text-muted-foreground">
          <span className="truncate">{assignee}</span>
          <span>·</span>
          <span className="shrink-0">{timeAgo(issue.updated_at)}</span>
        </span>
      </span>
      <span className={cn(
        "shrink-0 self-center rounded-full px-2 py-0.5 text-caption",
        issue.status === "blocked" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
      )}>
        {issue.status === "blocked" ? t(($) => $.blocked) : category === "started" ? t(($) => $.started) : t(($) => $.todo)}
      </span>
    </AppLink>
  );
}

export function OverviewPage() {
  const { t } = useT("overview");
  const wsId = useWorkspaceId();
  const navigation = useOptionalNavigation();
  const issuesQuery = useQuery(workspaceOverviewIssuesOptions(wsId));
  const agentsQuery = useQuery(agentListOptions(wsId));
  const squadsQuery = useQuery(squadListOptions(wsId));
  const { byAgent: presenceByAgent, loading: presenceLoading } = useWorkspacePresenceMap(wsId);
  const squads = useMemo(
    () => (squadsQuery.data ?? []).filter((squad) => !squad.archived_at),
    [squadsQuery.data],
  );
  const memberQueries = useQueries({
    queries: squads.map((squad) => squadMembersOptions(wsId, squad.id)),
  });
  const memberships: Record<string, readonly SquadMember[] | undefined> = {};
  squads.forEach((squad, index) => { memberships[squad.id] = memberQueries[index]?.data; });
  const model = buildWorkspaceOverview(
    issuesQuery.data ?? [],
    squads,
    agentsQuery.data ?? [],
    memberships,
  );
  const urlBoardView = boardView(navigation?.searchParams.get("board") ?? null);
  const [view, setView] = useState<OverviewView>(urlBoardView ?? "workspace");
  useEffect(() => {
    if (urlBoardView) setView(urlBoardView);
  }, [urlBoardView]);
  const changeView = (next: OverviewView) => {
    setView(next);
    if (!navigation) return;
    const params = new URLSearchParams(navigation.searchParams);
    if (next === "agents" || next === "squads" || next === "tasks" || next === "usage") params.set("board", next);
    else params.delete("board");
    const query = params.toString();
    navigation.replace(`${navigation.pathname}${query ? `?${query}` : ""}`);
  };
  const urlScope: BoardsScope = navigation?.searchParams.get("scope") === "global" ? "global" : "workspace";
  const [scope, setScope] = useState<BoardsScope>(urlScope);
  useEffect(() => {
    setScope(urlScope);
  }, [urlScope]);
  const isBoardView = view === "agents" || view === "squads" || view === "tasks" || view === "usage";
  const changeScope = (next: BoardsScope) => {
    setScope(next);
    if (!isBoardView) setView("agents");
    if (!navigation) return;
    const params = new URLSearchParams(navigation.searchParams);
    if (!isBoardView) params.set("board", "agents");
    if (next === "global") params.set("scope", "global");
    else params.delete("scope");
    const query = params.toString();
    navigation.replace(`${navigation.pathname}${query ? `?${query}` : ""}`);
  };
  const scopeParam = scope === "global" ? "scope=global" : `ws=${encodeURIComponent(wsId)}`;
  const scopeLabels: Record<BoardsScope, string> = {
    workspace: t(($) => $.scope_workspace),
    global: t(($) => $.scope_global),
  };
  const views: Array<{ key: OverviewView; label: string; icon: typeof LayoutDashboard }> = [
    { key: "workspace", label: t(($) => $.view_workspace), icon: LayoutDashboard },
    { key: "agents", label: t(($) => $.board_tab_agents), icon: Network },
    { key: "squads", label: t(($) => $.board_tab_squads), icon: Users },
    { key: "tasks", label: t(($) => $.board_tab_tasks), icon: GitBranch },
    { key: "usage", label: t(($) => $.board_tab_usage), icon: Coins },
    { key: "missions", label: t(($) => $.view_missions), icon: Workflow },
  ];
  const [squadFilter, setSquadFilter] = useState<string | null>(null);
  const activeFilter = squads.some((squad) => squad.id === squadFilter) ? squadFilter : null;
  const handoffTotal = model.edges.reduce((sum, edge) => sum + edge.count, 0);
  const onlineAgentIds = new Set(model.agents
    .filter((item) => presenceByAgent.get(item.agent.id)?.availability === "online")
    .map((item) => item.agent.id));
  const agentNames = new Map(model.agents.map((item) => [item.agent.id, item.agent.name]));
  const squadNames = new Map(squads.map((squad) => [squad.id, squad.name]));
  const focusIssues = [...(issuesQuery.data ?? [])]
    .filter((issue) => issueStatusCategory(issue) === "started" || issueStatusCategory(issue) === "unstarted")
    .sort((a, b) => {
      const attention = (issue: Issue) => (issue.status === "blocked" ? 0 : issue.priority === "urgent" ? 1 : issue.priority === "high" ? 2 : 3);
      return attention(a) - attention(b) || b.updated_at.localeCompare(a.updated_at);
    })
    .slice(0, 6);
  const loading = presenceLoading || issuesQuery.isLoading || agentsQuery.isLoading || squadsQuery.isLoading;
  const failed = issuesQuery.isError || agentsQuery.isError || squadsQuery.isError;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader>
        <div className="flex min-w-0 flex-1 items-center gap-2 px-2">
          <LayoutDashboard className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <h1 className="truncate text-body font-medium">{t(($) => $.title)}</h1>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-caption text-muted-foreground">
          <span className={cn("size-1.5 rounded-full", onlineAgentIds.size > 0 ? "bg-success" : "bg-muted-foreground/40")} />
          <span>{t(($) => $.online_count, { online: onlineAgentIds.size, total: model.agents.length })}</span>
        </div>
      </PageHeader>

      <div className="flex-1 overflow-y-auto bg-page-canvas">
        <div className="mx-auto w-full max-w-[1440px] space-y-5 p-4 md:p-6">
          {failed ? (
            <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-body">
              <p>{t(($) => $.load_error)}</p>
              <button
                type="button"
                className="mt-3 rounded-md border bg-surface px-3 py-1.5 text-label hover:bg-muted"
                onClick={() => { void issuesQuery.refetch(); void agentsQuery.refetch(); void squadsQuery.refetch(); }}
              >
                {t(($) => $.retry)}
              </button>
            </div>
          ) : loading ? (
            <div className="space-y-5" aria-label={t(($) => $.loading)}>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {[0, 1, 2, 3].map((item) => <Skeleton key={item} className="h-28 rounded-lg" />)}
              </div>
              <Skeleton className="h-80 rounded-xl" />
              <Skeleton className="h-[520px] rounded-xl" />
            </div>
          ) : (
            <>
              <div className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-lg border bg-surface p-1" role="tablist" aria-label={t(($) => $.view_switcher)}>
                {views.map(({ key, label, icon: Icon }) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={view === key}
                    onClick={() => changeView(key)}
                    className={cn(
                      "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-label transition-colors",
                      view === key ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </div>

              {view !== "usage" && (
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t(($) => $.scope_switcher)}>
                  <span className="text-caption text-muted-foreground">{t(($) => $.scope_switcher)}</span>
                  {(["workspace", "global"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={scope === option}
                      onClick={() => changeScope(option)}
                      className={cn(
                        "rounded-md border px-2.5 py-1 text-caption transition-colors",
                        scope === option
                          ? "border-foreground bg-surface text-foreground"
                          : "border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      {scopeLabels[option]}
                    </button>
                  ))}
                </div>
              )}

              {view === "missions" ? (
                <MissionControl
                  issues={issuesQuery.data ?? []}
                  agents={agentsQuery.data ?? []}
                  squads={squads}
                  memberships={memberships}
                  onlineAgentIds={onlineAgentIds}
                />
              ) : view === "agents" ? (
                <ArtifactBoard
                  src={`/boards/agent-relations?full=1&${scopeParam}`}
                  title={t(($) => $.board_tab_agents)}
                />
              ) : view === "squads" ? (
                <ArtifactBoard
                  src={`/boards/squad-roundtable?full=1&${scopeParam}`}
                  title={t(($) => $.board_tab_squads)}
                />
              ) : view === "tasks" ? (
                <ArtifactBoard
                  src={`/boards/task-river?full=1&${scopeParam}`}
                  title={t(($) => $.board_tab_tasks)}
                />
              ) : view === "usage" ? (
                <UsageBoard
                  wsId={wsId}
                  issues={issuesQuery.data ?? []}
                  agents={agentsQuery.data ?? []}
                  squads={squads}
                />
              ) : (
                <>
              <section aria-label={t(($) => $.pulse)} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <MetricCard
                  icon={CircleDot}
                  label={t(($) => $.open_issues)}
                  value={model.summary.unstarted + model.summary.started}
                  detail={t(($) => $.total_issues, { count: model.summary.total })}
                />
                <MetricCard
                  icon={Activity}
                  label={t(($) => $.in_progress)}
                  value={model.summary.started}
                  detail={t(($) => $.blocked_count, { count: model.summary.blocked })}
                  tone="warning"
                />
                <MetricCard
                  icon={Gauge}
                  label={t(($) => $.completion)}
                  value={`${model.summary.completion}%`}
                  detail={t(($) => $.done_count, { count: model.summary.done })}
                  tone="info"
                />
                <MetricCard
                  icon={Network}
                  label={t(($) => $.handoffs)}
                  value={handoffTotal}
                  detail={t(($) => $.connected_pairs, { count: model.edges.length })}
                  tone="success"
                />
              </section>

              <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.65fr)_minmax(300px,.75fr)]">
                <Card className="gap-2 shadow-none">
                  <CardHeader className="flex flex-row items-center justify-between gap-3 pb-2">
                    <div>
                      <CardTitle className="flex items-center gap-2">
                        <Users className="size-4 text-muted-foreground" aria-hidden="true" />
                        {t(($) => $.squad_execution)}
                      </CardTitle>
                      <p className="mt-1 text-caption text-muted-foreground">{t(($) => $.squad_hint)}</p>
                    </div>
                    <span className="rounded-full bg-muted px-2.5 py-1 text-caption text-muted-foreground">
                      {t(($) => $.squad_count, { count: model.squads.length })}
                    </span>
                  </CardHeader>
                  <CardContent className="space-y-1">
                    {model.squads.length ? model.squads.map((execution) => (
                      <SquadRow
                        key={execution.squad.id}
                        execution={execution}
                        selected={activeFilter === execution.squad.id}
                        onSelect={() => setSquadFilter(activeFilter === execution.squad.id ? null : execution.squad.id)}
                      />
                    )) : (
                      <div className="flex min-h-48 flex-col items-center justify-center gap-2 text-center">
                        <Users className="size-6 text-muted-foreground" aria-hidden="true" />
                        <p className="text-body text-muted-foreground">{t(($) => $.no_squads)}</p>
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card className="gap-2 shadow-none">
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center gap-2">
                      <Activity className="size-4 text-muted-foreground" aria-hidden="true" />
                      {t(($) => $.in_flight)}
                    </CardTitle>
                    <p className="text-caption text-muted-foreground">{t(($) => $.focus_hint)}</p>
                  </CardHeader>
                  <CardContent className="divide-y divide-border/60">
                    {focusIssues.length ? focusIssues.map((issue) => (
                      <FocusIssue
                        key={issue.id}
                        issue={issue}
                        assignee={issue.assignee_id
                          ? issue.assignee_type === "agent"
                            ? agentNames.get(issue.assignee_id) ?? issue.assignee_id
                            : issue.assignee_type === "squad"
                              ? squadNames.get(issue.assignee_id) ?? issue.assignee_id
                              : t(($) => $.member)
                          : t(($) => $.unassigned)}
                      />
                    )) : (
                      <div className="flex min-h-48 items-center justify-center text-body text-muted-foreground">
                        {t(($) => $.no_active)}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>

              <Card className="gap-0 overflow-hidden shadow-none">
                <CardHeader className="gap-3 border-b pb-4">
                  <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
                    <div>
                      <CardTitle className="flex items-center gap-2">
                        <Network className="size-4 text-muted-foreground" aria-hidden="true" />
                        {t(($) => $.collaboration)}
                      </CardTitle>
                      <p className="mt-1 max-w-2xl text-caption text-muted-foreground">{t(($) => $.collaboration_hint)}</p>
                    </div>
                    <div className="flex max-w-full flex-wrap gap-1.5" aria-label={t(($) => $.filter_by_squad)}>
                      <button
                        type="button"
                        aria-pressed={activeFilter === null}
                        onClick={() => setSquadFilter(null)}
                        className={cn(
                          "rounded-md border px-3 py-1 text-caption transition-colors",
                          activeFilter === null ? "border-foreground bg-foreground text-background" : "hover:bg-muted",
                        )}
                      >
                        {t(($) => $.all_squads)}
                      </button>
                      {model.squads.map(({ squad }) => (
                        <button
                          key={squad.id}
                          type="button"
                          aria-pressed={activeFilter === squad.id}
                          onClick={() => setSquadFilter(squad.id)}
                          className={cn(
                            "max-w-48 truncate rounded-md border px-3 py-1 text-caption transition-colors",
                            activeFilter === squad.id ? "border-info bg-info/10 text-info" : "hover:bg-muted",
                          )}
                        >
                          {squad.name}
                        </button>
                      ))}
                    </div>
                  </div>
                </CardHeader>
                <CollaborationNetwork
                  agents={model.agents}
                  edges={model.edges}
                  squads={squads}
                  squadFilter={activeFilter}
                  onlineAgentIds={onlineAgentIds}
                />
                <div className="flex flex-wrap gap-x-5 gap-y-2 border-t px-4 py-3 text-caption text-muted-foreground">
                  <span className="flex items-center gap-1.5"><span className="size-2 rounded-full border-2 border-warning" />{t(($) => $.leader_node)}</span>
                  <span className="flex items-center gap-1.5"><span className="h-0.5 w-5 bg-muted-foreground/40" />{t(($) => $.edge_legend)}</span>
                  <span>{t(($) => $.node_legend)}</span>
                </div>
              </Card>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
