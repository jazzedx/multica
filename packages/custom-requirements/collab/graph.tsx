"use client";

import {
  Bot,
  Check,
  Crown,
  FileText,
  ListChecks,
  ShieldCheck,
  User,
  type IconComponent,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { STATUS_META } from "./network";
import { COLLAB_COPY } from "./copy";
import type { CollabGraph, StepRunStatus } from "./contract";
import type { StationCard } from "./projection";
import type { Network, NetworkNode, WorkbenchDensity, WorkbenchDirectory, WorkbenchSelection } from "./workbench-types";

const STEP_REF = "step:";
const GATE_REF = "gate:";

/** Which node a selection points at, or null when the selection is not drawn. */
export function selectionNodeId(selection: WorkbenchSelection | null, network: Network): string | null {
  if (!selection) return null;
  if (selection.kind === "step") {
    return (
      network.nodes.find((node) => node.ref === `${GATE_REF}${selection.id}`)?.id ??
      network.nodes.find((node) => node.ref === `${STEP_REF}${selection.id}`)?.id ??
      network.nodes.find((node) => node.kind === "leader" && node.stepIds.includes(selection.id))?.id ??
      null
    );
  }
  if (selection.kind === "leader") {
    return network.nodes.find((node) => node.kind === "leader" && node.actorId === selection.id)?.id ?? null;
  }
  return network.nodes.some((node) => node.ref === selection.id) ? selection.id : null;
}

/** The selection a clicked actor or chip stands for. */
export function nodeSelection(node: NetworkNode): WorkbenchSelection {
  if (node.kind === "gate") return { kind: "step", id: node.stepIds[0] ?? "" };
  if (node.kind === "artifact") return { kind: "artifact", id: node.ref };
  if (node.kind === "task") return { kind: "task", id: node.ref.slice("task:".length) };
  if (node.kind === "leader") return { kind: "leader", id: node.actorId ?? "" };
  return { kind: "step", id: node.stepIds[0] ?? "" };
}

function markerClass(status: StepRunStatus): string {
  if (status === "completed") return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  if (status === "waiting_human") return "border-amber-500 bg-amber-500 text-white";
  if (status === "running") return "border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300";
  if (status === "queued") return "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300";
  if (status === "failed") return "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400";
  return "border-dashed border-border bg-background text-muted-foreground";
}

function ChainMarker({ index, status, pulse }: { index: number; status: StepRunStatus; pulse?: boolean }) {
  return (
    <span
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full border text-caption font-semibold",
        markerClass(status),
        pulse && "animate-pulse motion-reduce:animate-none",
      )}
    >
      {status === "completed" ? <Check className="size-3.5" aria-hidden="true" /> : index}
    </span>
  );
}

function chainCardClass({
  dim,
  status,
  current,
  selected,
}: {
  dim: boolean;
  status: StepRunStatus;
  current: boolean;
  selected: boolean;
}): string {
  return cn(
    "flex w-full flex-col gap-1 rounded-xl border px-2.5 py-2 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
    "hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
    dim ? "border-border bg-muted/30" : "border-border bg-card",
    status === "waiting_human" && current && "border-amber-500/40 bg-amber-500/5",
    (status === "running" || status === "queued") && "border-sky-500/40",
    status === "failed" && "border-red-500/40",
    selected &&
      (current && status === "waiting_human"
        ? "border-amber-500 ring-2 ring-amber-500/30"
        : "border-primary ring-2 ring-primary/25"),
  );
}

interface ChainGroup {
  key: string;
  stations: StationCard[];
}

/** Adjacent analysis stations fold into one card; other stations stay one card each. */
function groupStations(stations: readonly StationCard[]): ChainGroup[] {
  const groups: ChainGroup[] = [];
  for (const station of stations) {
    const last = groups[groups.length - 1];
    if (station.analysis && last && last.stations.every((candidate) => candidate.analysis)) {
      last.stations.push(station);
    } else {
      groups.push({ key: station.stepId, stations: [station] });
    }
  }
  return groups;
}

/** The main flow as compact cards: one button per station, its gate folded in. */
export function StepChain({
  stations,
  currentId,
  lockedIds,
  selectedId,
  onSelect,
}: {
  stations: readonly StationCard[];
  /** The station the page is asking about. */
  currentId: string | null;
  /** Station ids that are still locked behind an unapproved gate. */
  lockedIds?: ReadonlySet<string>;
  selectedId: string | null;
  onSelect: (stepId: string) => void;
}) {
  return (
    <ol aria-label={COLLAB_COPY.chain.title} className="flex shrink-0 items-stretch gap-2 overflow-x-auto px-0.5 pb-1">
      {groupStations(stations).map((group) => {
        if (group.stations.length > 1) {
          const members = group.stations;
          const currentStation = members.find((member) => member.stepId === currentId);
          const selectedStation = members.find((member) => member.stepId === selectedId);
          const focus =
            selectedStation ?? currentStation ?? members.find((member) => !(lockedIds?.has(member.stepId) ?? false)) ?? members[0]!;
          const status = currentStation?.status ?? focus.status;
          const meta = STATUS_META[status];
          const current = Boolean(currentStation);
          const selected = Boolean(selectedStation);
          const locked = members.every((member) => lockedIds?.has(member.stepId) ?? false);
          const dim = locked || status === "not_started" || status === "unscheduled";
          const label = locked
            ? COLLAB_COPY.chain.locked
            : status === "waiting_human"
              ? focus.gateReady
                ? COLLAB_COPY.chain.gateWaiting
                : COLLAB_COPY.chain.stepWaiting
              : meta.label;
          const first = members[0]!;
          const last = members[members.length - 1]!;
          return (
            <li key={`group:${group.key}`} className="flex min-w-[150px] flex-1 shrink-0">
              <button
                type="button"
                aria-current={current ? "step" : undefined}
                aria-pressed={selected}
                aria-label={COLLAB_COPY.chain.analysisGroupLabel(
                  first.index,
                  last.index,
                  COLLAB_COPY.chain.analysisGroupTitle,
                )}
                onClick={() => onSelect(focus.stepId)}
                className={chainCardClass({ dim, status, current, selected })}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <ChainMarker index={first.index} status={status} />
                  <span
                    className={cn(
                      "truncate text-label font-semibold",
                      dim ? "text-muted-foreground" : "text-foreground",
                    )}
                  >
                    {COLLAB_COPY.chain.analysisGroupTitle}
                  </span>
                </span>
                <span className={cn("truncate text-caption", dim ? "text-muted-foreground" : meta.text)}>
                  {label}
                  {current ? `${COLLAB_COPY.dot}${COLLAB_COPY.chain.current}` : ""}
                </span>
                <span className="flex min-w-0 flex-wrap gap-x-1 text-caption text-muted-foreground">
                  {members.map((member, index) => (
                    <span
                      key={member.stepId}
                      className={cn(
                        "min-w-0 truncate",
                        member.stepId === focus.stepId && "font-medium text-foreground",
                      )}
                    >
                      {index > 0 ? `${COLLAB_COPY.separator}` : null}
                      {member.title}
                    </span>
                  ))}
                </span>
              </button>
            </li>
          );
        }
        const station = group.stations[0]!;
        const status = station.status;
        const meta = STATUS_META[status];
        const current = station.stepId === currentId;
        const selected = station.stepId === selectedId;
        const locked = lockedIds?.has(station.stepId) ?? false;
        const dim = locked || status === "not_started" || status === "unscheduled";
        const label = locked
          ? COLLAB_COPY.chain.locked
          : status === "waiting_human"
            ? station.gateReady
              ? COLLAB_COPY.chain.gateWaiting
              : COLLAB_COPY.chain.stepWaiting
            : meta.label;
        return (
          <li key={station.stepId} className="flex min-w-[130px] flex-1 shrink-0">
            <button
              type="button"
              aria-current={current ? "step" : undefined}
              aria-pressed={selected}
              aria-label={COLLAB_COPY.chain.stepLabel(station.index, station.title)}
              onClick={() => onSelect(station.stepId)}
              className={chainCardClass({ dim, status, current, selected })}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ChainMarker index={station.index} status={status} />
                <span
                  className={cn(
                    "truncate text-label font-semibold",
                    dim ? "text-muted-foreground" : "text-foreground",
                  )}
                >
                  {station.title}
                </span>
              </span>
              <span className={cn("truncate text-caption", dim ? "text-muted-foreground" : meta.text)}>
                {label}
                {current ? `${COLLAB_COPY.dot}${COLLAB_COPY.chain.current}` : ""}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

const ACTOR_ICON: Record<"member" | "agent" | "leader", IconComponent> = {
  member: User,
  agent: Bot,
  leader: Crown,
};

function actorKindLabel(node: NetworkNode): string {
  if (node.kind === "leader") return COLLAB_COPY.network.squadLeader;
  if (node.kind === "agent") return COLLAB_COPY.network.agent;
  return COLLAB_COPY.network.member;
}

function actorRole(node: NetworkNode, density: WorkbenchDensity): string | null {
  if (density !== "detail" || node.kind !== "agent") return null;
  return node.role && node.role !== "Leader" ? node.role : null;
}

function ActorChip({
  node,
  selected,
  density,
  onSelect,
}: {
  node: NetworkNode;
  selected: boolean;
  density: WorkbenchDensity;
  onSelect: () => void;
}) {
  const Icon = node.kind === "member" || node.kind === "agent" || node.kind === "leader" ? ACTOR_ICON[node.kind] : User;
  const role = actorRole(node, density);
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-1 text-caption transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
        "hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        selected ? "border-primary bg-primary/5 ring-2 ring-primary/20" : "border-border bg-background",
      )}
    >
      <Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 truncate font-medium text-foreground">{node.label}</span>
      <span className="shrink-0 text-muted-foreground">
        {actorKindLabel(node)}
        {role ? `${COLLAB_COPY.dot}${role}` : ""}
      </span>
    </button>
  );
}

function ChipButton({
  icon: Icon,
  label,
  detail,
  selected,
  onSelect,
}: {
  icon: IconComponent;
  label: string;
  detail?: string | null;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-1 text-caption transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
        "hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        selected ? "border-primary bg-primary/5 ring-2 ring-primary/20" : "border-border bg-background",
      )}
    >
      <Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 truncate font-medium text-foreground">{label}</span>
      {detail ? <span className="shrink-0 text-muted-foreground">{detail}</span> : null}
    </button>
  );
}

function stationStatusLabel(station: StationCard, locked: boolean): string {
  if (locked) return COLLAB_COPY.chain.locked;
  if (station.status === "waiting_human") {
    return station.gateReady ? COLLAB_COPY.chain.gateWaiting : COLLAB_COPY.chain.stepWaiting;
  }
  return STATUS_META[station.status].label;
}

function gateStatusLabel(status: StepRunStatus): string {
  if (status === "completed") return COLLAB_COPY.network.gatePassed;
  if (status === "waiting_human") return COLLAB_COPY.chain.gateWaiting;
  return COLLAB_COPY.network.gatePending;
}

export interface CollabNetworkProps {
  network: Network;
  /** The one station the relation card details: the selected or current step. */
  station: StationCard | null;
  /** The contract graph, for gate statuses by chain node id. */
  graph: CollabGraph;
  directory?: WorkbenchDirectory;
  /** Station ids that are still locked behind an unapproved gate. */
  lockedIds?: ReadonlySet<string>;
  selectedId: string | null;
  density: WorkbenchDensity;
  /** False under reduced motion: running markers then stay still. */
  animate: boolean;
  onSelect: (selection: WorkbenchSelection) => void;
}

/**
 * Collaboration of the focused station: who is responsible, which gate holds
 * it and what it produced, followed by how each squad hands work from its
 * leader to its members. The chain itself stays in `StepChain`; this card only
 * details one station, so the two never list the same steps twice. Every name,
 * product and sub-task is a button that opens its panel.
 */
export function CollabNetwork({
  network,
  station,
  graph,
  directory,
  lockedIds,
  selectedId,
  density,
  animate,
  onSelect,
}: CollabNetworkProps) {
  const actors = network.nodes.filter(
    (node) => node.kind === "member" || node.kind === "agent" || node.kind === "leader",
  );
  const gateNodes = new Map(
    graph.nodes.filter((node) => node.kind === "gate").map((node) => [node.id, node] as const),
  );
  const artifacts = network.nodes.filter((node) => node.kind === "artifact");
  const tasks = network.nodes.filter((node) => node.kind === "task");
  const actorById = new Map(actors.map((node) => [node.id, node]));
  const nodeName = (id: string) => actorById.get(id)?.label ?? id;

  const ownersOf = (stepId: string): NetworkNode[] => {
    const matching = actors.filter((node) => node.stepIds.includes(stepId));
    const leaders = matching.filter((node) => node.kind === "leader");
    return leaders.length > 0 ? leaders : matching;
  };
  const artifactsOf = (stepId: string): NetworkNode[] =>
    artifacts.filter((node) => node.stepIds.includes(stepId));
  const tasksOf = (stepId: string): NetworkNode[] => tasks.filter((node) => node.stepIds.includes(stepId));

  const leaders = actors.filter((node) => node.kind === "leader");
  const relations = network.edges.filter((edge) => edge.kind === "link" || edge.kind === "handoff");
  const leaderIds = new Set(leaders.map((node) => node.id));
  const otherHandoffs = network.edges.filter(
    (edge) => edge.kind === "handoff" && !leaderIds.has(edge.from) && !leaderIds.has(edge.to),
  );
  const returns = network.edges.filter((edge) => edge.kind === "return");

  const rowTone = (status: StepRunStatus, selected: boolean) =>
    cn(
      "flex min-w-0 flex-col gap-1.5 rounded-lg border px-2.5 py-2",
      status === "waiting_human" ? "border-amber-500/40 bg-amber-500/5" : "border-border bg-card",
      selected &&
        (status === "waiting_human"
          ? "border-amber-500 ring-2 ring-amber-500/30"
          : "border-primary ring-2 ring-primary/25"),
    );

  if (!station) return null;
  const status = station.status;
  const meta = STATUS_META[status];
  const locked = lockedIds?.has(station.stepId) ?? false;
  const owners = ownersOf(station.stepId);
  const gateNode = station.gateId ? gateNodes.get(`gate:${station.gateId}`) : undefined;
  const gateNodeId = gateNode?.id ?? null;
  const gateSelected = gateNodeId !== null && gateNodeId === selectedId;
  const selected = owners.some((owner) => owner.id === selectedId) || gateSelected;
  const stepArtifacts = artifactsOf(station.stepId);
  const stepTasks = tasksOf(station.stepId);
  const pulse = animate && (status === "running" || status === "queued");

  return (
    <div role="group" aria-label={COLLAB_COPY.network.title} className="flex flex-col gap-3">
      <div className={rowTone(status, selected)}>
        <div className="flex min-w-0 items-center gap-2">
          <ChainMarker index={station.index} status={status} pulse={pulse} />
          <button
            type="button"
            aria-label={COLLAB_COPY.chain.stepLabel(station.index, station.title)}
            aria-pressed={selected}
            onClick={() => onSelect({ kind: "step", id: station.stepId })}
            className="min-w-0 flex-1 rounded-sm text-left text-label font-semibold text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {COLLAB_COPY.primary.heading(station.index, station.title)}
          </button>
          <span className={cn("shrink-0 text-caption", locked ? "text-muted-foreground" : meta.text)}>
            {stationStatusLabel(station, locked)}
          </span>
        </div>

        <dl className="flex flex-col gap-1 pl-8 text-caption">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <dt className="shrink-0 text-muted-foreground">{COLLAB_COPY.network.who}</dt>
            <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
              {owners.length > 0 ? (
                owners.map((owner) => (
                  <ActorChip
                    key={owner.id}
                    node={owner}
                    selected={owner.id === selectedId}
                    density={density}
                    onSelect={() => onSelect(nodeSelection(owner))}
                  />
                ))
              ) : (
                <span className="text-muted-foreground">{COLLAB_COPY.network.unconfigured}</span>
              )}
            </dd>
          </div>

          {station.gateId ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <dt className="shrink-0 text-muted-foreground">{COLLAB_COPY.network.gateWhoLabel}</dt>
              <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={gateSelected}
                  onClick={() => onSelect({ kind: "step", id: station.gateId as string })}
                  className={cn(
                    "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-1 text-caption transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
                    "hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    gateSelected ? "border-primary bg-primary/5 ring-2 ring-primary/20" : "border-border bg-background",
                  )}
                >
                  <ShieldCheck className="size-3 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {station.gateTitle ?? station.gateId}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {gateStatusLabel(gateNode?.status ?? "not_started")}
                  </span>
                </button>
              </dd>
            </div>
          ) : null}

          {stepArtifacts.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <dt className="shrink-0 text-muted-foreground">{COLLAB_COPY.network.artifactsLabel}</dt>
              <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
                {stepArtifacts.map((artifact) => (
                  <ChipButton
                    key={artifact.id}
                    icon={FileText}
                    label={artifact.label}
                    selected={artifact.id === selectedId}
                    onSelect={() => onSelect(nodeSelection(artifact))}
                  />
                ))}
              </dd>
            </div>
          ) : null}

          {stepTasks.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <dt className="shrink-0 text-muted-foreground">{COLLAB_COPY.network.tasksLabel}</dt>
              <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
                {stepTasks.map((task) => (
                  <ChipButton
                    key={task.id}
                    icon={ListChecks}
                    label={task.label}
                    detail={density === "detail" ? task.detail || null : null}
                    selected={task.id === selectedId}
                    onSelect={() => onSelect(nodeSelection(task))}
                  />
                ))}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>

      {leaders.map((leader) => {
        const edges = relations
          .filter((edge) => edge.from === leader.id || edge.to === leader.id)
          .map((edge) => ({
            edge,
            other: actorById.get(edge.from === leader.id ? edge.to : edge.from),
          }))
          .filter((entry): entry is { edge: (typeof relations)[number]; other: NetworkNode } => Boolean(entry.other));
        const squadName =
          leader.squadId && directory
            ? (directory.squads.find((squad) => squad.id === leader.squadId)?.name ?? null)
            : null;
        return (
          <div
            key={leader.id}
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-muted/20 px-2.5 py-2"
          >
            <p className="text-label font-semibold text-foreground">
              {COLLAB_COPY.network.squadTitle}
              {squadName ? `${COLLAB_COPY.dot}${squadName}` : ""}
            </p>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-caption">
              <span className="shrink-0 text-muted-foreground">{COLLAB_COPY.network.squadLeaderLabel}</span>
              <ActorChip
                node={leader}
                selected={leader.id === selectedId}
                density={density}
                onSelect={() => onSelect(nodeSelection(leader))}
              />
            </div>
            <ul className="flex flex-col gap-1.5">
              {edges.length === 0 ? (
                <li className="text-caption text-muted-foreground">{COLLAB_COPY.network.squadNoMembers}</li>
              ) : (
                edges.map(({ edge, other }) => (
                  <li key={edge.id} className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                    <ActorChip
                      node={other}
                      selected={other.id === selectedId}
                      density={density}
                      onSelect={() => onSelect(nodeSelection(other))}
                    />
                    <span
                      className={cn(
                        "shrink-0 rounded-md px-1.5 py-0.5 text-caption font-medium",
                        edge.kind === "handoff"
                          ? "bg-violet-500/10 text-violet-700 dark:text-violet-300"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {edge.kind === "handoff"
                        ? COLLAB_COPY.network.squadHandoff
                        : COLLAB_COPY.network.squadPending}
                    </span>
                  </li>
                ))
              )}
            </ul>
          </div>
        );
      })}

      {otherHandoffs.length > 0 ? (
        <div className="flex flex-col gap-1 rounded-lg border border-border px-2.5 py-2">
          <p className="text-label font-semibold text-foreground">{COLLAB_COPY.network.otherHandoffTitle}</p>
          <ul className="flex flex-col gap-1">
            {otherHandoffs.map((edge) => (
              <li key={edge.id} className="text-caption text-muted-foreground">
                {COLLAB_COPY.network.handoffLine(nodeName(edge.from), nodeName(edge.to))}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {returns.length > 0 ? (
        <div className="flex flex-col gap-1 rounded-lg border border-border px-2.5 py-2">
          <p className="text-label font-semibold text-foreground">{COLLAB_COPY.network.returnTitle}</p>
          <ul className="flex flex-col gap-1">
            {returns.map((edge) => (
              <li key={edge.id} className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                <span>{COLLAB_COPY.network.returnLine(nodeName(edge.from), nodeName(edge.to))}</span>
                <span className="rounded-md bg-muted px-1.5 py-0.5 text-caption">
                  {edge.open ? COLLAB_COPY.network.returnOpen : COLLAB_COPY.network.returnDone}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
