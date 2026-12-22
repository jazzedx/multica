"use client";

import { useMemo, useState, type KeyboardEvent } from "react";
import { ArrowUpRight, Bot, Crown, Network } from "@multica/ui/icons";
import { ActorAvatar } from "@multica/ui/components/common/actor-avatar";
import { cn } from "@multica/ui/lib/utils";
import type { Squad } from "@multica/core/types";
import { useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";
import type { AgentExecution, CollaborationEdge } from "./model";

interface CollaborationNetworkProps {
  agents: AgentExecution[];
  edges: CollaborationEdge[];
  squads: Squad[];
  squadFilter: string | null;
  onlineAgentIds: ReadonlySet<string>;
}

interface Point {
  x: number;
  y: number;
}

const WIDTH = 960;
const HEIGHT = 520;
const CENTER = { x: WIDTH / 2, y: HEIGHT / 2 };

function shortName(name: string) {
  return name.length > 13 ? `${name.slice(0, 12)}…` : name;
}

export function CollaborationNetwork({ agents, edges, squads, squadFilter, onlineAgentIds }: CollaborationNetworkProps) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const visibleAgents = useMemo(() => {
    const filtered = squadFilter ? agents.filter((item) => item.squadIds.includes(squadFilter)) : agents;
    return filtered.filter((item) => item.issueCount > 0 || item.squadIds.length > 0).slice(0, 20);
  }, [agents, squadFilter]);
  const activeId = visibleAgents.some((item) => item.agent.id === selectedId)
    ? selectedId
    : visibleAgents[0]?.agent.id ?? null;
  const active = visibleAgents.find((item) => item.agent.id === activeId) ?? null;

  const positions = useMemo(() => {
    const map = new Map<string, Point>();
    const leaderIds = new Set(squads.map((squad) => squad.leader_id));
    const leaders = visibleAgents.filter((item) => leaderIds.has(item.agent.id));
    const members = visibleAgents.filter((item) => !leaderIds.has(item.agent.id));
    const place = (items: AgentExecution[], radiusX: number, radiusY: number, offset: number) => {
      items.forEach((item, index) => {
        const angle = offset + (index / Math.max(items.length, 1)) * Math.PI * 2;
        map.set(item.agent.id, {
          x: CENTER.x + Math.cos(angle) * radiusX,
          y: CENTER.y + Math.sin(angle) * radiusY,
        });
      });
    };
    const leader = leaders[0];
    if (squadFilter && leader) {
      map.set(leader.agent.id, CENTER);
      place(members, 350, 190, -Math.PI / 2);
    } else {
      place(leaders, 145, 88, -Math.PI / 2);
      place(members, 385, 190, -Math.PI / 2 + 0.12);
    }
    return map;
  }, [visibleAgents, squads, squadFilter]);

  const visibleIds = new Set(visibleAgents.map((item) => item.agent.id));
  const visibleEdges = edges.filter((edge) => visibleIds.has(edge.sourceId) && visibleIds.has(edge.targetId));
  const activeEdges = active
    ? visibleEdges.filter((edge) => edge.sourceId === active.agent.id || edge.targetId === active.agent.id)
    : [];
  const partners = activeEdges.map((edge) => {
    const id = edge.sourceId === active?.agent.id ? edge.targetId : edge.sourceId;
    return { agent: agents.find((item) => item.agent.id === id)?.agent, count: edge.count };
  }).filter((item) => item.agent).sort((a, b) => b.count - a.count);

  const selectOnKey = (event: KeyboardEvent<SVGGElement>, id: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    setSelectedId(id);
  };

  if (visibleAgents.length === 0) {
    return (
      <div className="flex min-h-72 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
        <Network className="size-7" aria-hidden="true" />
        <p className="text-body">{t(($) => $.no_agents)}</p>
      </div>
    );
  }

  return (
    <div className="grid min-w-0 @4xl/network:grid-cols-[minmax(0,1fr)_260px]">
      <div className="min-w-0 overflow-x-auto border-b @4xl/network:border-r @4xl/network:border-b-0">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="h-auto min-w-170 w-full"
          role="group"
          aria-label={t(($) => $.collaboration)}
        >
          <defs>
            <pattern id="overview-grid" width="32" height="32" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r="1" fill="var(--muted-foreground)" opacity="0.12" />
            </pattern>
            <radialGradient id="overview-center-glow">
              <stop offset="0%" stopColor="var(--info)" stopOpacity="0.09" />
              <stop offset="100%" stopColor="var(--info)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width={WIDTH} height={HEIGHT} fill="url(#overview-grid)" />
          <ellipse cx={CENTER.x} cy={CENTER.y} rx="350" ry="220" fill="url(#overview-center-glow)" />
          <ellipse
            cx={CENTER.x}
            cy={CENTER.y}
            rx="385"
            ry="190"
            fill="none"
            stroke="var(--border)"
            strokeDasharray="3 8"
          />
          {visibleEdges.map((edge, index) => {
            const source = positions.get(edge.sourceId);
            const target = positions.get(edge.targetId);
            if (!source || !target) return null;
            const connected = activeId === edge.sourceId || activeId === edge.targetId;
            const bend = index % 2 === 0 ? 0.16 : -0.16;
            const controlX = CENTER.x + (source.y - target.y) * bend;
            const controlY = CENTER.y + (target.x - source.x) * bend;
            return (
              <path
                key={`${edge.sourceId}:${edge.targetId}`}
                d={`M ${source.x} ${source.y} Q ${controlX} ${controlY} ${target.x} ${target.y}`}
                fill="none"
                stroke={connected ? "var(--info)" : "var(--muted-foreground)"}
                strokeOpacity={connected ? 0.8 : 0.22}
                strokeWidth={Math.min(5, 1 + edge.count * 0.45)}
              >
                <title>{t(($) => $.edge_title, { count: edge.count })}</title>
              </path>
            );
          })}
          {visibleAgents.map((item) => {
            const point = positions.get(item.agent.id);
            if (!point) return null;
            const isActive = item.agent.id === activeId;
            const isLeader = squads.some((squad) => squad.leader_id === item.agent.id);
            const connected = !activeId || isActive || activeEdges.some((edge) => edge.sourceId === item.agent.id || edge.targetId === item.agent.id);
            const radius = 20 + Math.min(12, Math.sqrt(item.issueCount) * 3.5);
            return (
              <g
                key={item.agent.id}
                transform={`translate(${point.x} ${point.y})`}
                role="button"
                tabIndex={0}
                aria-label={t(($) => $.agent_node, { name: item.agent.name, count: item.issueCount })}
                aria-pressed={isActive}
                onClick={() => setSelectedId(item.agent.id)}
                onKeyDown={(event) => selectOnKey(event, item.agent.id)}
                // Full opacity while focused, or the ring of a dimmed node
                // would be dimmed with it.
                className="group/node cursor-pointer outline-none focus-visible:opacity-100"
                opacity={connected ? 1 : 0.3}
              >
                <circle
                  data-slot="focus-ring"
                  r={radius + 4}
                  fill="none"
                  stroke="var(--ring)"
                  strokeWidth="2"
                  className="opacity-0 group-focus-visible/node:opacity-100"
                />
                {isActive && (
                  <circle r={radius + 9} fill="none" stroke="var(--info)" strokeWidth="1.5" strokeDasharray="3 4" />
                )}
                <circle
                  r={radius}
                  fill={isActive ? "var(--info)" : "var(--surface)"}
                  stroke={isActive ? "var(--info)" : isLeader ? "var(--warning)" : "var(--border)"}
                  strokeWidth={isLeader ? 2.5 : 1.5}
                  className="transition-[fill,stroke] duration-150"
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={isActive ? "var(--background)" : "var(--foreground)"}
                  fontSize={Math.min(15, radius * 0.65)}
                  fontWeight="600"
                  pointerEvents="none"
                >
                  {item.agent.name.slice(0, 1).toUpperCase()}
                </text>
                <text
                  y={radius + 18}
                  textAnchor="middle"
                  fill="var(--foreground)"
                  fontSize="12"
                  fontWeight={isActive ? 600 : 500}
                  pointerEvents="none"
                >
                  {shortName(item.agent.name)}
                </text>
                <text
                  y={radius + 34}
                  textAnchor="middle"
                  fill="var(--muted-foreground)"
                  fontSize="10"
                  pointerEvents="none"
                >
                  {t(($) => $.issue_count, { count: item.issueCount })}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {active && (
        <aside className="flex min-w-0 flex-col gap-5 p-5">
          <div className="flex items-start gap-3">
            <ActorAvatar
              name={active.agent.name}
              initials={active.agent.name.slice(0, 2).toUpperCase()}
              avatarUrl={active.agent.avatar_url}
              isAgent
              size="lg"
              className={cn("shrink-0", onlineAgentIds.has(active.agent.id) && "ring-2 ring-success/25")}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <h3 className="truncate text-title-sm font-medium">{active.agent.name}</h3>
                {squads.some((squad) => squad.leader_id === active.agent.id) && (
                  <Crown className="size-3.5 shrink-0 text-warning" aria-label={t(($) => $.leader)} />
                )}
              </div>
              <p className="mt-1 line-clamp-3 text-caption text-muted-foreground">
                {active.agent.description || t(($) => $.no_description)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 divide-x rounded-lg border bg-muted/25 py-3 text-center">
            <div><div className="text-title-sm font-medium">{active.issueCount}</div><div className="text-caption text-muted-foreground">{t(($) => $.tasks)}</div></div>
            <div><div className="text-title-sm font-medium">{active.partnerCount}</div><div className="text-caption text-muted-foreground">{t(($) => $.partners)}</div></div>
            <div><div className="text-title-sm font-medium">{active.squadIds.length}</div><div className="text-caption text-muted-foreground">{t(($) => $.squads)}</div></div>
          </div>

          <div className="min-h-0 flex-1">
            <h4 className="mb-2 text-label font-medium text-muted-foreground">{t(($) => $.top_partners)}</h4>
            {partners.length ? (
              <div className="space-y-1">
                {partners.slice(0, 5).map(({ agent, count }) => agent && (
                  <button
                    key={agent.id}
                    type="button"
                    onClick={() => setSelectedId(agent.id)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted"
                  >
                    <Bot className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-body">{agent.name}</span>
                    <span className="text-caption text-muted-foreground">{count}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-caption text-muted-foreground">{t(($) => $.no_partners)}</p>
            )}
          </div>

          <AppLink
            href={paths.agentDetail(active.agent.id)}
            className="inline-flex items-center gap-1 self-start text-label text-info hover:underline"
          >
            {t(($) => $.view_agent)}
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </AppLink>
        </aside>
      )}
    </div>
  );
}
