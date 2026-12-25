"use client";

import { useMemo, useState } from "react";
import { useReducedMotion } from "@multica/core/appearance";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { Issue, Squad } from "@multica/core/types";
import {
  ArrowUpRight,
  Bot,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Layers,
  ListTree,
  Pin,
  Workflow,
  X,
} from "@multica/ui/icons";
import { AppLink } from "@multica/views/navigation";
import { useT } from "@multica/views/i18n";
import { useStatusLabel } from "@multica/views/issues/utils/status-label";
import type { Mission } from "../mission-model";
import { issueOwner, useOwnerNames } from "../owner";
import type { AgentExecution } from "../model";
import { PlotButton, PlotFrame } from "@multica/views/common/plot-frame";
import { SegmentedToggle } from "@multica/views/common/segmented-toggle";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { PlotSearch } from "./plot-controls";
import { Playback, usePlayback } from "./playback";
import { MapViewport } from "./map-viewport";
import {
  CARD,
  connector,
  inFrame,
  missionScene,
  tracePlan,
  type PlanMode,
  type PlanPoint,
  type PlanScene,
} from "./mission-scene";

type Props = {
  mission: Mission;
  agents: AgentExecution[];
  squads: Squad[];
  agentId: string | null;
  chooseAgent: (id: string | null) => void;
};

function MissionInspector({
  point,
  plan,
  onSelect,
  mission,
}: {
  point?: PlanPoint;
  plan: PlanScene;
  onSelect: (point: PlanPoint) => void;
  mission: Mission;
}) {
  const { t } = useT("overview");
  const paths = useWorkspacePaths();
  const issue = point?.issue;
  if (!issue)
    return (
      <div className="viz-plan-inspector viz-note">
        <span className="viz-row gap-2">
          <Workflow />
          {t(($) => $.viz_mission_hint)}
        </span>
        <span>{t(($) => $.flow_hint)}</span>
      </div>
    );
  const dependencies = [
    [plan.mode === "tree" ? t(($) => $.root_task) : t(($) => $.viz_before), plan.incoming.get(issue.id)],
    [plan.mode === "tree" ? t(($) => $.subtasks) : t(($) => $.viz_after), plan.outgoing.get(issue.id)],
  ] as const;
  const ext = mission.nodeById.get(issue.id)?.externalBlockers;
  return (
    <div className="viz-plan-inspector">
      <div className="viz-row min-w-0 gap-2">
        <Pin />
        <span className="viz-note">{issue.identifier}</span>
        <AppLink href={paths.issueDetail(issueRouteRef(issue))} className="viz-jump" title={issue.title}>
          <span className="truncate">{issue.title}</span>
          <ArrowUpRight />
        </AppLink>
      </div>
      <div className="viz-plan-links">
        {dependencies.map(([label, links]) => (
          <div className="viz-related" key={label}>
            <span className="viz-note">
              {label} · {links?.size ?? 0}
            </span>
            {Array.from(links ?? []).map((id) => {
              const p = plan.points.get(id)!;
              return (
                <button type="button" key={id} title={p.issue.title} onClick={() => onSelect(p)}>
                  <span className="viz-swatch" style={{ color: p.color }} />
                  {p.issue.identifier}
                </button>
              );
            })}
          </div>
        ))}
        {!!ext?.length && (
          <span style={{ color: "var(--viz-amber)" }}>
            {t(($) => $.external_blockers, { identifiers: ext.join(", ") })}
          </span>
        )}
      </div>
    </div>
  );
}

export function MissionPlot(props: Props) {
  const { t } = useT("overview");
  const [mode, setMode] = useState<PlanMode>("dependencies");
  const { mission } = props;
  const { total, done, closed } = mission.counts;
  return (
    <PlotFrame
      title={t(($) => $.execution_flow)}
      id="missions"
      icon={<Workflow />}
      caption={
        <span className="viz-note viz-mission-name truncate">
          {mission.root.identifier} · {mission.root.title}
        </span>
      }
      tools={
        <SegmentedToggle
          value={mode}
          aria-label={t(($) => $.execution_flow)}
          options={[
            ["dependencies", <><GitBranch />{t(($) => $.viz_dependencies)}</>],
            ["tree", <><ListTree />{t(($) => $.viz_hierarchy)}</>],
          ]}
          onChange={setMode}
        />
      }
    >
      <div
        className="viz-track viz-plan-progress"
        aria-label={t(($) => $.completion)}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={total - closed || 1}
        aria-valuenow={done}
      >
        <span style={{ width: mission.completion + "%" }} />
      </div>
      <Plan key={mission.root.id + "/" + mode} mode={mode} {...props} />
    </PlotFrame>
  );
}

function Plan({ mode, mission, agents, squads, agentId, chooseAgent }: Props & { mode: PlanMode }) {
  const { t } = useT("overview");
  const reduced = useReducedMotion();
  const wsId = useWorkspaceId();
  const statusLabel = useStatusLabel(wsId);
  const [pinned, setPinned] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [hit, setHit] = useState(0);
  const plan = useMemo(() => missionScene(mission, mode), [mission, mode]);
  const play = usePlayback(plan.columns.length, 2200);
  const points = useMemo(() => Array.from(plan.points.values()), [plan]);
  const term = query.trim().toLowerCase();
  const matches = useMemo(
    () =>
      term
        ? points.filter(({ issue }) => (issue.identifier + " " + issue.title).toLowerCase().includes(term))
        : [],
    [points, term],
  );
  const ownerNames = useOwnerNames(wsId);
  const leaderIds = useMemo(() => new Map(squads.map((s) => [s.id, s.leader_id])), [squads]);
  const assignee = (issue: Issue) =>
    issue.assignee_type === "agent"
      ? issue.assignee_id
      : issue.assignee_type === "squad" && issue.assignee_id
        ? leaderIds.get(issue.assignee_id)
        : null;
  const label = (issue: Issue) => issueOwner(issue, ownerNames, {
    unassigned: t(($) => $.unassigned),
    member: t(($) => $.member),
    agent: t(($) => $.viz_agent),
    squad: t(($) => $.viz_squad),
  }).label;
  const current = matches.length ? matches[hit % matches.length] : undefined;
  const focused = (pinned && plan.points.get(pinned)) || current || null;
  const traced = focused || (play.index === null && hover ? plan.points.get(hover) : null);
  const route = useMemo(() => (traced ? tracePlan(plan, traced.issue.id) : null), [plan, traced]);
  const wave = play.index === null ? null : plan.columns[play.index];
  const [center, setCenter] = useState<string | null>(null);
  const locate = center ? plan.points.get(center) : current;
  const target = locate
    ? { ...locate, key: locate.issue.id, minimum: 0.93 }
    : wave
      ? { ...wave, key: "wave-" + wave.index }
      : null;
  const stepTitle = (i: number) =>
    mode === "dependencies"
      ? t(($) => $.wave, { count: i + 1 })
      : i === 0
        ? t(($) => $.root_task)
        : t(($) => $.hierarchy_level, { count: i });
  const clear = () => {
    setHover(null);
    setCenter(null);
    setPinned(null);
    setQuery("");
    setHit(0);
  };
  const reset = () => {
    clear();
    play.seek(null);
  };
  const focus = (p: PlanPoint, move: boolean) => {
    const id = p.issue.id;
    reset();
    if (!move && focused?.issue.id === id) return;
    setPinned(id);
    if (move) setCenter(id);
  };
  const selectedLabel = focused ? t(($) => $.viz_close) : t(($) => $.viz_locate);
  const { total, done, closed } = mission.counts;
  return (
    <>
      <div className="viz-plan-row">
        <div className="viz-row gap-4 flex-wrap">
          <span className="viz-row gap-2">
            <strong className="viz-percent">{total > closed ? mission.completion + "%" : "—"}</strong>
            <span className="viz-note">
              {t(($) => $.done)} {done}/{total - closed}
            </span>
          </span>
          <span className="viz-row gap-1.5">
            <ListTree />
            {t(($) => $.subtasks)} <b>{total}</b>
          </span>
          <span className="viz-row gap-1.5">
            <Layers />
            {t(($) => $.waves)} <b>{mission.waves.length}</b>
          </span>
        </div>
        <div className="viz-plan-options">
          <Select
            items={[
              { value: "", label: `${t(($) => $.all_agents)} · ${agents.length}` },
              ...agents.map(({ agent, issueCount }) => ({
                value: agent.id,
                label: `${agent.name} · ${issueCount}`,
              })),
            ]}
            value={agentId ?? ""}
            onValueChange={(next) => {
              reset();
              chooseAgent(next || null);
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-auto max-w-45"
              aria-label={t(($) => $.filter_agents)}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start" className="w-auto min-w-(--anchor-width)">
              <SelectGroup>
                <SelectItem value="">{t(($) => $.all_agents)} · {agents.length}</SelectItem>
                {agents.map(({ agent, issueCount }) => (
                  <SelectItem key={agent.id} value={agent.id}>
                    {agent.name} · {issueCount}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <PlotSearch
            className="w-44 min-w-25 flex-auto"
            query={query}
            onChange={(s) => {
              reset();
              setQuery(s);
            }}
            label={t(($) => $.viz_search)}
          />
          {term ? (
            <div className="viz-row gap-1">
              <span className="viz-note">
                {matches.length ? (hit % matches.length) + 1 + " / " + matches.length : t(($) => $.viz_none)}
              </span>
              {matches.length > 1 && (
                <>
                  <PlotButton
                    title={t(($) => $.viz_previous)}
                    onClick={() => setHit((hit + matches.length - 1) % matches.length)}
                  >
                    <ChevronLeft />
                  </PlotButton>
                  <PlotButton title={t(($) => $.viz_next)} onClick={() => setHit((hit + 1) % matches.length)}>
                    <ChevronRight />
                  </PlotButton>
                </>
              )}
            </div>
          ) : (
            <PlotButton title={selectedLabel} disabled={!focused} onClick={reset}>
              {focused ? <X /> : <Pin />}
            </PlotButton>
          )}
        </div>
      </div>
      <MapViewport
        scene={plan.scene}
        target={target}
        origin={plan.origin}
        markers={points}
        title={t(($) => $.execution_flow)}
        minScale={0.76}
        maxScale={1.12}
        onClear={focused || play.index !== null ? reset : undefined}
      >
        {(bounds) => {
          const { cols, nodes, links } = inFrame(plan, bounds);
          const visible = (p: PlanPoint) =>
            route
              ? route.has(p.issue.id)
              : wave
                ? p.column === wave.index
                : !agentId || assignee(p.issue) === agentId;
          return (
            <>
              {mode === "dependencies" &&
                cols.map((c) => (
                  <div
                    className="viz-plan-column"
                    key={c.index}
                    data-playing={wave?.index === c.index || undefined}
                    style={{ left: c.x - CARD.width / 2 - 12, width: CARD.width + 24 }}
                  >
                    <span style={{ top: 13 }}>
                      {stepTitle(c.index)} <b>{c.size}</b>
                    </span>
                  </div>
                ))}
              <svg className="viz-wires" width="1" height="1" aria-hidden="true">
                {links.map(({ a, b }, i) => {
                  const path = connector(a, b);
                  const direct = traced && (a === traced || b === traced);
                  const active = route
                    ? visible(a) && visible(b)
                    : wave
                      ? b.column === wave.index
                      : agentId
                        ? visible(a) || visible(b)
                        : false;
                  const color = direct ? (b === traced ? "var(--viz-amber)" : "var(--viz-aqua)") : b.color;
                  const fade = active
                    ? direct
                      ? 1
                      : 0.65
                    : route || wave || agentId
                      ? 0.065
                      : Math.abs(a.column - b.column) > 1
                        ? 0.16
                        : 0.48;
                  return (
                    <g
                      key={a.issue.id + "-" + b.issue.id}
                      className="viz-wire"
                      style={{ opacity: fade }}
                      data-active={active || undefined}
                    >
                      <path d={path} stroke={color} strokeWidth={direct ? 2.4 : 1.5} fill="none" />
                      <circle
                        cx={a.x + ((mode === "tree" && b.x < a.x ? -1 : 1) * a.width) / 2}
                        cy={a.y}
                        r="3"
                        fill={color}
                      />
                      <circle
                        cx={b.x + ((a.column >= b.column || b.x < a.x ? 1 : -1) * b.width) / 2}
                        cy={b.y}
                        r="3"
                        fill={color}
                      />
                      {!reduced && active && (direct || wave) && i < 90 && (
                        <circle r="2.9" fill="var(--viz-ink)">
                          <animateMotion
                            path={path}
                            begin={-i * 0.16 + "s"}
                            dur="1.65s"
                            repeatCount="indefinite"
                          />
                        </circle>
                      )}
                    </g>
                  );
                })}
              </svg>
              {nodes.map((p) => {
                const { issue } = p;
                const status = statusLabel(issue.status);
                const external = mission.nodeById.get(issue.id)?.externalBlockers.length ?? 0;
                return (
                  <button
                    type="button"
                    key={issue.id}
                    className="viz-plan-node"
                    data-tree={mode === "tree" ? (p.column === 0 ? "root" : "child") : undefined}
                    data-trace={traced === p || undefined}
                    aria-pressed={focused === p}
                    aria-label={issue.identifier + " · " + issue.title + " · " + status}
                    title={issue.identifier + " · " + issue.title + " · " + label(issue)}
                    style={{
                      left: p.x - p.width / 2,
                      top: p.y - p.height / 2,
                      width: p.width,
                      height: p.height,
                      color: p.color,
                      opacity: visible(p) ? 1 : 0.34,
                    }}
                    onPointerEnter={(e) => {
                      if (e.pointerType !== "touch" && !e.buttons) setHover(issue.id);
                    }}
                    onPointerLeave={() => setHover(null)}
                    onFocus={() => setHover(issue.id)}
                    onBlur={() => setHover(null)}
                    onClick={() => focus(p, false)}
                  >
                    <span className="viz-plan-status">
                      <span className="viz-swatch" />
                      {issue.identifier}
                      <span className="ml-auto truncate">{status}</span>
                    </span>
                    <b className="truncate">{issue.title}</b>
                    <span className="viz-row gap-1.5 viz-note">
                      <Bot />
                      <span className="truncate">{label(issue)}</span>
                      {external > 0 ? (
                        <span className="ml-auto viz-row gap-1" title={t(($) => $.blocked)}>
                          <GitBranch />
                          {external}
                        </span>
                      ) : issue.stage != null ? (
                        <span className="ml-auto shrink-0">{t(($) => $.stage, { count: issue.stage })}</span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </>
          );
        }}
      </MapViewport>
      <Playback state={play} onStart={clear} label={t(($) => $.viz_plan)} stepTitle={stepTitle} />
      <MissionInspector
        mission={mission}
        point={focused ?? undefined}
        plan={plan}
        onSelect={(p) => focus(p, true)}
      />
      {mission.hasCycles && <div className="viz-cycle">{t(($) => $.cycle_warning)}</div>}
    </>
  );
}
