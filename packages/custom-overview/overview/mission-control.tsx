"use client";

import { useMemo, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Rows3,
  GitBranch,
  Layers,
  ListTree,
  Network,
  Users,
  Workflow,
} from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { MissionPlot } from "./visual/mission-plot";
import { MissionForest } from "./mission-forest";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { Card, CardContent, CardHeader, CardTitle } from "@multica/ui/components/ui/card";
import { cn } from "@multica/ui/lib/utils";
import type { Agent, Issue, Squad, SquadMember } from "@multica/core/types";
import { issueStatusCategory } from "@multica/core/issues";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { useWorkspaceId } from "@multica/core/hooks";
import { AppLink } from "@multica/views/navigation";
import { SegmentedToggle } from "@multica/views/common/segmented-toggle";
import { useBoardsT } from "@multica/views/boards/i18n";
import { useT } from "@multica/views/i18n";
import { BoardSelect } from "@multica/views/common/board-select";
import { useStatusLabel } from "@multica/views/issues/utils/status-label";
import { buildWorkspaceOverview } from "./model";
import { buildMissionOverview, type Mission, type MissionNode } from "./mission-model";
import { CollaborationNetwork } from "./collaboration-network";
import { issueOwner, useOwnerNames } from "./owner";
import { MISSION_SEARCH, useSearchState } from "./search-state";

interface MissionControlProps {
  issues: Issue[];
  agents: Agent[];
  squads: Squad[];
  memberships: Readonly<Record<string, readonly SquadMember[] | undefined>>;
  onlineAgentIds: ReadonlySet<string>;
}

function MissionListItem({
  mission,
  selected,
  onSelect,
}: {
  mission: Mission;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useT("overview");
  const open = mission.counts.total - mission.counts.done - mission.counts.closed;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "w-full rounded-lg border p-3 text-left transition-colors",
        selected ? "border-info/50 bg-info/5" : "border-transparent hover:border-border hover:bg-muted/40",
      )}
    >
      <span className="flex items-center gap-2">
        <span className="shrink-0 text-caption font-medium text-muted-foreground">
          {mission.root.identifier}
        </span>
        {open === 0 && (
          <CheckCircle2 className="ml-auto size-3.5 shrink-0 text-info" aria-label={t(($) => $.done)} />
        )}
      </span>
      <span className="mt-1 line-clamp-2 text-body font-medium">{mission.root.title}</span>
      <span className="mt-3 block h-1.5 overflow-hidden rounded-full bg-muted">
        <span className="block h-full bg-info" style={{ width: `${mission.completion}%` }} />
      </span>
      <span className="mt-2 flex items-center justify-between gap-2 text-caption text-muted-foreground">
        <span>{t(($) => $.subtask_count, { count: mission.counts.total })}</span>
        <span className="shrink-0 tabular-nums">{mission.completion}%</span>
      </span>
    </button>
  );
}

function MissionTaskCard({
  node,
  mission,
  issuesById,
  agent,
  highlighted,
  dimmed,
  onAgentSelect,
}: {
  node: MissionNode;
  mission: Mission;
  issuesById: ReadonlyMap<string, Issue>;
  agent: Agent | null;
  highlighted: boolean;
  dimmed: boolean;
  onAgentSelect: (id: string | null) => void;
}) {
  const { t } = useT("overview");
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const statusLabel = useStatusLabel(wsId);
  const ownerNames = useOwnerNames(wsId);
  const { issue } = node;
  const category = issueStatusCategory(issue);
  const parent = issue.parent_issue_id ? issuesById.get(issue.parent_issue_id) : undefined;
  const predecessors = (issue.blocked_by ?? [])
    .filter((blocker) => mission.nodeById.has(blocker.id))
    .map((blocker) => mission.nodeById.get(blocker.id)!.issue.identifier);
  const assignedAgent = agent?.id ?? null;
  const canFilter = !!assignedAgent;

  return (
    <article
      className={cn(
        "rounded-lg border bg-surface p-3 shadow-surface transition-[opacity,border-color]",
        highlighted && "border-info/45 ring-1 ring-info/15",
        dimmed && "opacity-35",
      )}
    >
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            issue.status === "blocked"
              ? "bg-destructive"
              : category === "done"
                ? "bg-info"
                : category === "started"
                  ? "bg-warning"
                  : "bg-muted-foreground/35",
          )}
        />
        <AppLink
          href={paths.issueDetail(issueRouteRef(issue))}
          className="text-caption font-medium text-muted-foreground hover:text-info hover:underline"
        >
          {issue.identifier}
        </AppLink>
        <span className="ml-auto shrink-0 text-caption text-muted-foreground">
          {statusLabel(issue.status)}
        </span>
      </div>
      <AppLink
        href={paths.issueDetail(issueRouteRef(issue))}
        className="mt-2 line-clamp-2 text-body font-medium hover:text-info"
      >
        {issue.title}
      </AppLink>

      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
        <span className="inline-flex items-center gap-1 rounded-md bg-muted/70 px-1.5 py-0.5">
          <ListTree className="size-3" aria-hidden="true" />
          {t(($) => $.hierarchy_level, { count: node.depth + 1 })}
        </span>
        {issue.stage !== null && (
          <span className="rounded-md bg-muted/70 px-1.5 py-0.5">
            {t(($) => $.stage, { count: issue.stage })}
          </span>
        )}
      </div>

      {parent && (
        <div className="mt-2 flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
          <GitBranch className="size-3 shrink-0" aria-hidden="true" />
          <span className="shrink-0">{t(($) => $.split_from)}</span>
          <span className="truncate">{parent.identifier}</span>
        </div>
      )}
      {predecessors.length > 0 && (
        <div className="mt-1.5 truncate text-caption text-warning" title={predecessors.join(", ")}>
          {t(($) => $.viz_before)} · {predecessors.join(", ")}
        </div>
      )}
      {node.externalBlockers.length > 0 && (
        <div
          className="mt-1.5 truncate text-caption text-destructive"
          title={node.externalBlockers.join(", ")}
        >
          {t(($) => $.external_blockers, { identifiers: node.externalBlockers.join(", ") })}
        </div>
      )}

      <div className="mt-3 border-t pt-2">
        {canFilter && agent ? (
          <button
            type="button"
            onClick={() => onAgentSelect(assignedAgent)}
            className="flex w-full items-center gap-2 rounded-md text-left hover:bg-muted/60"
            aria-pressed={highlighted}
            aria-label={t(($) => $.highlight_agent, { name: agent.name })}
          >
            <ActorAvatar
              name={agent.name}
              initials={agent.name.slice(0, 2).toUpperCase()}
              avatarUrl={agent.avatar_url}
              isAgent
              size="xs"
              className="shrink-0"
            />
            <span className="truncate text-caption font-medium">{agent.name}</span>
          </button>
        ) : (
          <span className="flex items-center gap-2 text-caption text-muted-foreground">
            <Users className="size-3.5 shrink-0" aria-hidden="true" />
            {issueOwner(issue, ownerNames, {
              unassigned: t(($) => $.unassigned),
              member: t(($) => $.member),
              agent: t(($) => $.viz_agent),
              squad: t(($) => $.viz_squad),
            }).label}
          </span>
        )}
      </div>
    </article>
  );
}

function MissionSingleView({
  issues,
  agents,
  squads,
  memberships,
  onlineAgentIds,
  selectedId,
  onSelect,
}: MissionControlProps & {
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { t } = useT("overview");
  const { t: tBoards } = useBoardsT();
  const paths = useWorkspacePaths();
  const [cards, setCards] = useState(false);
  const setSelectedId = onSelect;
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  const model = useMemo(() => buildMissionOverview(issues), [issues]);
  const active =
    model.missionById.get(selectedId ?? "") ??
    model.missions.find((mission) => mission.nodeById.has(selectedId ?? "")) ??
    model.missions[0];
  const issuesById = useMemo(() => new Map(issues.map((issue) => [issue.id, issue])), [issues]);
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);

  const collaboration = useMemo(() => {
    if (!active) return null;
    return buildWorkspaceOverview(
      [active.root, ...active.nodes.map((node) => node.issue)],
      squads,
      agents,
      memberships,
    );
  }, [active, squads, agents, memberships]);
  const participants = useMemo(
    () => collaboration?.agents.filter((item) => item.issueCount > 0) ?? [],
    [collaboration],
  );
  const activeAgentId = participants.some((item) => item.agent.id === agentFilter) ? agentFilter : null;
  const handoffs = collaboration?.edges.reduce((sum, edge) => sum + edge.count, 0) ?? 0;

  if (!active || !collaboration) {
    return (
      <Card className="min-h-96 items-center justify-center gap-3 text-center shadow-none">
        <Workflow className="size-8 text-muted-foreground" aria-hidden="true" />
        <CardTitle>{t(($) => $.no_missions)}</CardTitle>
        <p className="max-w-md text-body text-muted-foreground">{t(($) => $.no_missions_hint)}</p>
      </Card>
    );
  }

  const selectMission = (id: string) => {
    setSelectedId(id);
    setAgentFilter(null);
  };

  const index = model.missions.indexOf(active);
  return (
    <div className="space-y-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 grow items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t(($) => $.viz_previous)}
            disabled={index === 0}
            onClick={() => selectMission(model.missions[index - 1]!.root.id)}
          >
            <ChevronLeft />
          </Button>
          <BoardSelect
            ariaLabel={t(($) => $.mission_list)}
            className="w-80 flex-1 font-medium"
            value={active.root.id}
            onChange={selectMission}
            options={model.missions.map(({ root }) => ({
              value: root.id,
              label: `${root.identifier} · ${root.title}`,
            }))}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t(($) => $.viz_next)}
            disabled={index === model.missions.length - 1}
            onClick={() => selectMission(model.missions[index + 1]!.root.id)}
          >
            <ChevronRight />
          </Button>
          <span className="shrink-0 text-caption tabular-nums text-muted-foreground">
            {index + 1} / {model.missions.length}
          </span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SegmentedToggle
            size="board"
            aria-label={tBoards(($) => $.mission_view_label)}
            value={cards ? "cards" : "graph"}
            options={[
              ["graph", <><Workflow className="size-3.5" />{t(($) => $.viz_graph)}</>],
              ["cards", <><Rows3 className="size-3.5" />{t(($) => $.viz_cards)}</>],
            ]}
            onChange={(next) => setCards(next === "cards")}
          />
          <AppLink
            href={paths.issueDetail(issueRouteRef(active.root))}
            className="inline-flex items-center gap-1 rounded-md border bg-surface px-2.5 py-1.5 text-label hover:bg-muted"
          >
            {t(($) => $.open_root)}
            <ArrowUpRight className="size-3.5" />
          </AppLink>
        </div>
      </div>
      {!cards && (
        <MissionPlot
          mission={active}
          agents={participants}
          squads={squads}
          agentId={activeAgentId}
          chooseAgent={setAgentFilter}
        />
      )}
      <div className={cards ? "grid items-start gap-5 @3xl/mission:grid-cols-[280px_minmax(0,1fr)]" : "min-w-0"}>
        {cards && (
          <Card className="gap-2 overflow-hidden shadow-none">
            <CardHeader className="border-b pb-3">
              <CardTitle className="flex items-center gap-2">
                <ListTree className="size-4 text-muted-foreground" aria-hidden="true" />
                {t(($) => $.mission_list)}
              </CardTitle>
              <p className="text-caption text-muted-foreground">
                {t(($) => $.mission_count, { count: model.missions.length })}
              </p>
            </CardHeader>
            <CardContent className="max-h-72 space-y-1 overflow-y-auto @3xl/mission:max-h-190">
              {model.missions.map((mission) => (
                <MissionListItem
                  key={mission.root.id}
                  mission={mission}
                  selected={mission.root.id === active.root.id}
                  onSelect={() => selectMission(mission.root.id)}
                />
              ))}
            </CardContent>
          </Card>
        )}

        <div className="min-w-0 space-y-5">
          {cards && (
            <>
              <Card className="overflow-hidden shadow-none">
                <div className="h-1 bg-muted">
                  <div
                    className="h-full bg-info transition-[width]"
                    style={{ width: `${active.completion}%` }}
                  />
                </div>
                <CardHeader className="gap-4 pb-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-caption text-muted-foreground">
                      <Workflow className="size-3.5 text-info" aria-hidden="true" />
                      {t(($) => $.root_task)}
                      <span>·</span>
                      {active.root.identifier}
                    </div>
                    <CardTitle className="mt-1 text-title-sm">{active.root.title}</CardTitle>
                  </div>
                  <div className="grid grid-cols-2 gap-3 @md/card-header:grid-cols-4">
                    {[
                      { label: t(($) => $.subtasks), value: active.counts.total, icon: ListTree },
                      { label: t(($) => $.waves), value: active.waves.length, icon: Layers },
                      { label: t(($) => $.agents), value: participants.length, icon: Bot },
                      { label: t(($) => $.viz_relationships), value: handoffs, icon: Network },
                    ].map(({ label, value, icon: Icon }) => (
                      <div key={label} className="rounded-lg bg-muted/35 p-3">
                        <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        <div className="mt-2 text-title-sm font-medium tabular-nums">{value}</div>
                        <div className="text-caption text-muted-foreground">{label}</div>
                      </div>
                    ))}
                  </div>
                </CardHeader>
              </Card>

              <Card className="gap-0 overflow-hidden shadow-none">
                <CardHeader className="gap-3 border-b pb-4">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Layers className="size-4 text-muted-foreground" aria-hidden="true" />
                      {t(($) => $.execution_flow)}
                    </CardTitle>
                    <p className="mt-1 text-caption text-muted-foreground">{t(($) => $.flow_hint)}</p>
                  </div>
                  <div className="flex max-w-full flex-wrap gap-1.5" aria-label={t(($) => $.filter_agents)}>
                    <button
                      type="button"
                      aria-pressed={activeAgentId === null}
                      onClick={() => setAgentFilter(null)}
                      className={cn(
                        "rounded-md border px-2.5 py-1 text-body transition-colors",
                        activeAgentId === null
                          ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      {t(($) => $.all_agents)}
                    </button>
                    {participants.map((item) => (
                      <button
                        key={item.agent.id}
                        type="button"
                        aria-pressed={activeAgentId === item.agent.id}
                        onClick={() => setAgentFilter(activeAgentId === item.agent.id ? null : item.agent.id)}
                        className={cn(
                          "inline-flex max-w-48 items-center gap-1.5 truncate rounded-md border px-2.5 py-1 text-body transition-colors",
                          activeAgentId === item.agent.id
                            ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            onlineAgentIds.has(item.agent.id) ? "bg-success" : "bg-muted-foreground/35",
                          )}
                        />
                        <span className="truncate">{item.agent.name}</span>
                        <span className="text-muted-foreground">{item.issueCount}</span>
                      </button>
                    ))}
                  </div>
                </CardHeader>
                <CardContent className="overflow-x-auto bg-muted/15 p-4">
                  <div className="flex min-w-max items-stretch gap-3">
                    {active.waves.map((wave, waveIndex) => (
                      <div key={waveIndex} className="contents">
                        {waveIndex > 0 && (
                          <div className="flex w-5 shrink-0 items-center justify-center text-muted-foreground/45">
                            <ArrowRight className="size-4" aria-hidden="true" />
                          </div>
                        )}
                        <section
                          className="flex w-64 shrink-0 flex-col gap-2"
                          aria-label={t(($) => $.wave, { count: waveIndex + 1 })}
                        >
                          <div className="flex items-center justify-between px-1 py-1">
                            <h3 className="text-label font-medium">
                              {t(($) => $.wave, { count: waveIndex + 1 })}
                            </h3>
                            <span className="text-caption text-muted-foreground">
                              {t(($) => $.issue_count, { count: wave.length })}
                            </span>
                          </div>
                          {wave.map((node) => {
                            const issue = node.issue;
                            const assignedAgent =
                              issue.assignee_type === "agent"
                                ? issue.assignee_id
                                : issue.assignee_type === "squad"
                                  ? (squads.find((squad) => squad.id === issue.assignee_id)?.leader_id ??
                                    null)
                                  : null;
                            return (
                              <MissionTaskCard
                                key={issue.id}
                                node={node}
                                mission={active}
                                issuesById={issuesById}
                                agent={assignedAgent ? (agentsById.get(assignedAgent) ?? null) : null}
                                highlighted={!!activeAgentId && assignedAgent === activeAgentId}
                                dimmed={!!activeAgentId && assignedAgent !== activeAgentId}
                                onAgentSelect={setAgentFilter}
                              />
                            );
                          })}
                        </section>
                      </div>
                    ))}
                  </div>
                </CardContent>
                {active.hasCycles && (
                  <div className="border-t bg-warning/5 px-4 py-2 text-caption text-warning">
                    {t(($) => $.cycle_warning)}
                  </div>
                )}
              </Card>
            </>
          )}

          <Card className="@container/network gap-0 overflow-hidden shadow-none">
            <CardHeader className="border-b pb-4">
              <CardTitle className="flex items-center gap-2">
                <Network className="size-4 text-muted-foreground" aria-hidden="true" />
                {t(($) => $.mission_collaboration)}
              </CardTitle>
              <p className="text-caption text-muted-foreground">{t(($) => $.mission_collaboration_hint)}</p>
            </CardHeader>
            <CollaborationNetwork
              agents={participants}
              edges={collaboration.edges}
              squads={squads}
              squadFilter={null}
              onlineAgentIds={onlineAgentIds}
            />
          </Card>
        </div>
      </div>
    </div>
  );
}

type MissionMode = "forest" | "single";

export function MissionControl(props: MissionControlProps) {
  const { t } = useT("overview");
  // The selected task is in the URL so reload and links keep it.
  const search = useSearchState();
  const selectedId = search.params.get(MISSION_SEARCH);
  const setSelectedId = (id: string | null) => search.update({ [MISSION_SEARCH]: id }, "replace");
  const [mode, setMode] = useState<MissionMode>("forest");
  const model = useMemo(() => buildMissionOverview(props.issues), [props.issues]);
  const changeMode = (next: MissionMode) => {
    if (next === "single" && selectedId) {
      const mission =
        model.missionById.get(selectedId) ??
        model.missions.find((item) => item.nodeById.has(selectedId));
      if (mission && mission.root.id !== selectedId) setSelectedId(mission.root.id);
    }
    setMode(next);
  };
  return (
    <div className="@container/mission space-y-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <SegmentedToggle
            size="board"
            aria-label={t(($) => $.mission_mode_label)}
            value={mode}
            options={[
              [
                "forest",
                <>
                  <ListTree className="size-3.5" />
                  {t(($) => $.mission_mode_forest)}
                </>,
              ],
              [
                "single",
                <>
                  <Workflow className="size-3.5" />
                  {t(($) => $.mission_mode_single)}
                </>,
              ],
            ]}
            onChange={(next) => changeMode(next === "single" ? "single" : "forest")}
          />
          <span className="text-caption text-muted-foreground">
            {t(($) => $.mission_count, { count: model.missions.length })}
          </span>
        </div>
      </div>
      {mode === "forest" ? (
        <MissionForest
          issues={props.issues}
          agents={props.agents}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onOpenSingle={(rootId) => {
            setSelectedId(rootId);
            setMode("single");
          }}
        />
      ) : (
        <MissionSingleView {...props} selectedId={selectedId} onSelect={setSelectedId} />
      )}
    </div>
  );
}
