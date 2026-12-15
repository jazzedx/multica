"use client";

import { useEffect, useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3,
  Coins,
  GitBranch,
  LayoutDashboard,
  Network,
  Users,
  Workflow,
} from "@multica/ui/icons";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentWorkspace } from "@multica/core/paths";
import { useWorkspacePresenceMap } from "@multica/core/agents";
import { agentListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { squadMembersOptions, workspaceOverviewIssuesOptions } from "../queries";
import type { SquadMember } from "@multica/core/types";
import { useOptionalNavigation } from "@multica/views/navigation";
import { PAGE_GUTTER, PageHeader } from "@multica/views/layout/page-header";
import { useT } from "@multica/views/i18n";
import { buildWorkspaceOverview } from "./model";
import { ArtifactBoard } from "./artifact-board";
import { MissionControl } from "./mission-control";
import { OverviewDashboard } from "./overview-dashboard";
import { UsageBoard } from "./usage-board";
import { WorkloadBoard } from "./workload-board";

type OverviewView = "overview" | "agents" | "squads" | "tasks" | "usage" | "workload" | "missions";
type BoardsScope = "workspace" | "global";

function boardView(value: string | null): OverviewView | null {
  if (value === "agents" || value === "squads" || value === "tasks" || value === "usage" || value === "workload" || value === "missions") return value;
  return null;
}

export function OverviewPage() {
  const { t } = useT("overview");
  const wsId = useWorkspaceId();
  const client = useQueryClient();
  const workspace = useCurrentWorkspace();
  const workspaceName = workspace?.name ?? t(($) => $.view_workspace);
  const navigation = useOptionalNavigation();
  const agentsQuery = useQuery(agentListOptions(wsId));
  const { byAgent: presenceByAgent, loading: presenceLoading } = useWorkspacePresenceMap(wsId);
  const urlBoardView = boardView(navigation?.searchParams.get("board") ?? null);
  const [view, setView] = useState<OverviewView>(urlBoardView ?? "overview");
  useEffect(() => {
    setView(urlBoardView ?? "overview");
  }, [urlBoardView]);
  const changeView = (next: OverviewView) => {
    setView(next);
    if (!navigation) return;
    const params = new URLSearchParams(navigation.searchParams);
    if (next !== "squads") params.delete("squad");
    if (next === "overview") params.delete("board");
    else params.set("board", next);
    const query = params.toString();
    navigation.replace(`${navigation.pathname}${query ? `?${query}` : ""}`);
  };
  const urlScope: BoardsScope = navigation?.searchParams.get("scope") === "global" ? "global" : "workspace";
  const [scope, setScope] = useState<BoardsScope>(urlScope);
  useEffect(() => {
    setScope(urlScope);
  }, [urlScope]);
  const changeScope = (next: BoardsScope) => {
    setScope(next);
    if (!navigation) return;
    const params = new URLSearchParams(navigation.searchParams);
    if (next === "global") params.set("scope", "global");
    else params.delete("scope");
    const query = params.toString();
    navigation.replace(`${navigation.pathname}${query ? `?${query}` : ""}`);
  };
  const scopeParam = scope === "global" ? "scope=global" : `ws=${encodeURIComponent(wsId)}`;
  const focusedSquad = view === "squads" ? navigation?.searchParams.get("squad") : null;
  const squadParam = focusedSquad ? `&squad=${encodeURIComponent(focusedSquad)}` : "";
  const scopeLabels: Record<BoardsScope, string> = {
    workspace: t(($) => $.scope_workspace),
    global: t(($) => $.scope_global),
  };
  const views: Array<{ key: OverviewView; label: string; icon: typeof LayoutDashboard }> = [
    { key: "overview", label: t(($) => $.nav_overview), icon: LayoutDashboard },
    { key: "agents", label: t(($) => $.board_tab_agents), icon: Network },
    { key: "squads", label: t(($) => $.board_tab_squads), icon: Users },
    { key: "tasks", label: t(($) => $.board_tab_tasks), icon: GitBranch },
    { key: "usage", label: t(($) => $.board_tab_usage), icon: Coins },
    { key: "workload", label: t(($) => $.board_tab_workload), icon: BarChart3 },
    { key: "missions", label: t(($) => $.view_missions), icon: Workflow },
  ];
  const htmlBoard = view === "agents" || view === "squads" || view === "tasks";
  const needsGraph = view === "overview" || view === "missions";
  const needsSquads = needsGraph || view === "usage";
  const issuesQuery = useQuery({ ...workspaceOverviewIssuesOptions(wsId), enabled: !!wsId && needsGraph });
  const squadsQuery = useQuery({ ...squadListOptions(wsId), enabled: !!wsId && needsSquads });
  const squads = useMemo(
    () => (squadsQuery.data ?? []).filter((squad) => !squad.archived_at),
    [squadsQuery.data],
  );
  const agents = useMemo(() => (agentsQuery.data ?? []).filter((agent) => !agent.archived_at), [agentsQuery.data]);
  const onlineAgentIds = useMemo(() => new Set(agents
    .filter((agent) => presenceByAgent.get(agent.id)?.availability === "online")
    .map((agent) => agent.id)), [agents, presenceByAgent]);

  const { memberships, missingTeams, teamsPending } = useQueries({
    queries: needsGraph ? squads.map((squad) => squadMembersOptions(wsId, squad.id)) : [],
    combine: (results) => {
      const memberships: Record<string, readonly SquadMember[] | undefined> = {};
      const missingTeams: string[] = [];
      results.forEach((result, index) => {
        const id = squads[index]?.id;
        if (!id) return;
        memberships[id] = result.data;
        if (result.isError) missingTeams.push(id);
      });
      return { memberships, missingTeams, teamsPending: results.some((query) => query.isPending) };
    },
  });
  const model = useMemo(() => view === "overview" && !teamsPending && issuesQuery.data
    ? buildWorkspaceOverview(issuesQuery.data.issues, squads, agents, memberships)
    : null, [view, teamsPending, issuesQuery.data, squads, agents, memberships]);
  const loading = (needsGraph && (presenceLoading || teamsPending || issuesQuery.isLoading)) ||
    (needsSquads && (agentsQuery.isLoading || squadsQuery.isLoading));
  const failed = (needsGraph && issuesQuery.isError) ||
    (needsSquads && (agentsQuery.isError || squadsQuery.isError));
  const active = views.find((item) => item.key === view) ?? {
    key: "overview" as const,
    label: t(($) => $.nav_overview),
    icon: LayoutDashboard,
  };
  const ActiveIcon = active.icon;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader>
        <div className="flex min-w-0 flex-1 items-center">
          <h1 className="flex min-w-0 items-center gap-2 text-body font-medium">
            <ActiveIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate">{active.label}</span>
          </h1>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {htmlBoard && (
            <div className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label={t(($) => $.scope_switcher)}>
              {(["workspace", "global"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={scope === option}
                  onClick={() => changeScope(option)}
                  className={cn(
                    "rounded-sm px-2.5 py-1 text-body font-medium transition-colors",
                    scope === option ? "bg-background text-foreground shadow-surface" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {scopeLabels[option]}
                </button>
              ))}
            </div>
          )}
          <div className="hidden items-center gap-2 text-caption text-muted-foreground sm:flex">
            <span className={cn("size-1.5 rounded-full", onlineAgentIds.size > 0 ? "bg-success" : "bg-muted-foreground/40")} />
            <span>{t(($) => $.online_count, { online: onlineAgentIds.size, total: agents.length })}</span>
          </div>
        </div>
      </PageHeader>

      <div className={cn("min-h-0 flex-1 bg-page-canvas", htmlBoard ? "overflow-hidden" : "overflow-y-auto")}>
          {htmlBoard ? (
            <div className={cn("flex h-full min-h-0 flex-col py-3", PAGE_GUTTER)}>
              {view === "agents" ? (
                <ArtifactBoard view="agents" src={`/boards/agent-relations?full=1&${scopeParam}`} title={t(($) => $.board_tab_agents)} />
              ) : view === "squads" ? (
                <ArtifactBoard
                  view="squads"
                  focusedSquad={focusedSquad ?? undefined}
                  src={`/boards/squad-roundtable?full=1&${scopeParam}${squadParam}`}
                  title={t(($) => $.board_tab_squads)}
                  emptyMessage={focusedSquad ? t(($) => $.graph_squad_unavailable) : undefined}
                />
              ) : (
                <ArtifactBoard view="tasks" src={`/boards/task-river?full=1&${scopeParam}`} title={t(($) => $.board_tab_tasks)} />
              )}
            </div>
          ) : (
            <div className={cn("py-4 md:py-6", PAGE_GUTTER)}>
              {needsGraph && issuesQuery.data?.partial && (
                <p role="status" className="mb-3 text-label text-warning">
                  {t(($) => $.overview_partial, { loaded: issuesQuery.data.issues.length, total: issuesQuery.data.total })}
                </p>
              )}
              {needsGraph && missingTeams.length > 0 && (
                <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-label text-warning">
                  {t(($) => $.overview_teams_partial, { total: missingTeams.length })}
                  <button type="button" className="text-brand underline" onClick={() => {
                    for (const id of missingTeams) void client.refetchQueries({ queryKey: squadMembersOptions(wsId, id).queryKey, exact: true });
                  }}>{t(($) => $.retry)}</button>
                </div>
              )}
              {failed ? (
                <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-body">
                  <p>{t(($) => $.load_error)}</p>
                  <button
                    type="button"
                    className="mt-3 rounded-md border bg-surface px-3 py-1.5 text-label hover:bg-muted"
                    onClick={() => { if (needsGraph) void issuesQuery.refetch(); void agentsQuery.refetch(); void squadsQuery.refetch(); }}
                  >
                    {t(($) => $.retry)}
                  </button>
                </div>
              ) : loading ? (
                <div className="space-y-4" aria-label={t(($) => $.loading)}>
                  <Skeleton className="h-40 rounded-xl" />
                  <div className="grid gap-4 xl:grid-cols-2">
                    <Skeleton className="h-64 rounded-xl" />
                    <Skeleton className="h-64 rounded-xl" />
                    <Skeleton className="h-64 rounded-xl" />
                    <Skeleton className="h-64 rounded-xl" />
                  </div>
                  <Skeleton className="h-56 rounded-xl" />
                </div>
              ) : view === "missions" ? (
                <MissionControl
                  issues={issuesQuery.data?.issues ?? []}
                  agents={agentsQuery.data ?? []}
                  squads={squads}
                  memberships={memberships}
                  onlineAgentIds={onlineAgentIds}
                />
              ) : view === "usage" ? (
                <UsageBoard
                  key={wsId}
                  wsId={wsId}
                  agents={agentsQuery.data ?? []}
                  squads={squads}
                />
              ) : view === "workload" ? (
                <WorkloadBoard key={wsId} wsId={wsId} workspaceName={workspaceName} />
              ) : model ? (
                <OverviewDashboard
                  wsId={wsId}
                  model={model}
                  issues={issuesQuery.data?.issues ?? []}
                  agents={agentsQuery.data ?? []}
                  squads={squads}
                  online={onlineAgentIds.size}
                  onOpen={changeView}
                />
              ) : null}
            </div>
          )}
      </div>
    </div>
  );
}
