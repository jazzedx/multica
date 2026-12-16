"use client";

import { useId, type KeyboardEvent } from "react";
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
import type { FlowChainItem, StepRunStatus } from "./contract";
import type {
  Network,
  NetworkEdge,
  NetworkEdgeKind,
  NetworkNode,
  NetworkNodeKind,
  WorkbenchDensity,
  WorkbenchSelection,
} from "./workbench-types";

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

/** The selection a clicked node stands for. */
export function nodeSelection(node: NetworkNode): WorkbenchSelection {
  if (node.kind === "gate") return { kind: "step", id: node.stepIds[0] ?? "" };
  if (node.kind === "artifact") return { kind: "artifact", id: node.ref };
  if (node.kind === "task") return { kind: "task", id: node.ref.slice("task:".length) };
  if (node.kind === "leader") return { kind: "leader", id: node.actorId ?? "" };
  return { kind: "step", id: node.stepIds[0] ?? "" };
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function onActivate(event: KeyboardEvent<SVGGElement>, activate: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    activate();
  }
}

/** The main flow as compact cards: one button per chain item, gates included. */
export function StepChain({
  chain,
  statuses,
  currentId,
  lockedKeys,
  selectedId,
  onSelect,
}: {
  chain: readonly FlowChainItem[];
  /** The status of each chain node, keyed by the network node id. */
  statuses: Readonly<Record<string, StepRunStatus>>;
  /** The chain item the page is asking about (step or gate id). */
  currentId: string | null;
  /** Chain items (`kind:id`) that are still locked behind an unapproved gate. */
  lockedKeys?: ReadonlySet<string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <ol aria-label={COLLAB_COPY.chain.title} className="flex items-stretch gap-2 overflow-x-auto px-0.5 pb-2">
      {chain.map((item) => {
        const status = statuses[`${item.kind}:${item.id}`] ?? "not_started";
        const meta = STATUS_META[status];
        const current = item.id === currentId;
        const selected = item.id === selectedId;
        const locked = lockedKeys?.has(`${item.kind}:${item.id}`) ?? false;
        const dim = locked || status === "not_started" || status === "unscheduled";
        const label = locked
          ? COLLAB_COPY.chain.locked
          : status === "waiting_human"
            ? item.kind === "gate"
              ? COLLAB_COPY.chain.gateWaiting
              : COLLAB_COPY.chain.stepWaiting
            : meta.label;
        return (
          <li key={item.id} className="flex min-w-[148px] flex-1 shrink-0">
            <button
              type="button"
              aria-current={current ? "step" : undefined}
              aria-pressed={selected}
              aria-label={COLLAB_COPY.chain.stepLabel(item.index, item.title)}
              onClick={() => onSelect(item.id)}
              className={cn(
                "flex w-full flex-col gap-1.5 rounded-xl border px-2.5 py-2.5 text-left transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                "hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                dim ? "border-border bg-muted/30" : "border-border bg-card",
                status === "waiting_human" && "border-amber-500/40 bg-amber-500/5",
                (status === "running" || status === "queued") && "border-sky-500/40",
                status === "failed" && "border-red-500/40",
                selected &&
                  (status === "waiting_human"
                    ? "border-amber-500 ring-2 ring-amber-500/30"
                    : "border-primary ring-2 ring-primary/25"),
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full border text-caption font-semibold",
                    status === "completed"
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : status === "waiting_human"
                        ? "border-amber-500 bg-amber-500 text-white"
                        : status === "running"
                          ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"
                          : status === "queued"
                            ? "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                            : status === "failed"
                              ? "border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400"
                              : "border-dashed border-border bg-background text-muted-foreground",
                  )}
                >
                  {status === "completed" ? <Check className="size-3.5" /> : item.index}
                </span>
                <span
                  className={cn(
                    "truncate text-label font-semibold",
                    dim ? "text-muted-foreground" : "text-foreground",
                  )}
                >
                  {item.title}
                </span>
              </span>
              <span className={cn("whitespace-nowrap pl-8 text-caption", dim ? "text-muted-foreground" : meta.text)}>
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

const KIND_ICON: Record<NetworkNodeKind, IconComponent> = {
  member: User,
  agent: Bot,
  leader: Crown,
  gate: ShieldCheck,
  artifact: FileText,
  task: ListChecks,
};

const EDGE_CLASS: Record<NetworkEdgeKind, string> = {
  flow: "stroke-border",
  link: "stroke-border",
  handoff: "stroke-violet-400 dark:stroke-violet-500",
  return: "stroke-rose-400 dark:stroke-rose-500",
  produce: "stroke-border",
  task: "stroke-border",
};

interface Anchors {
  path: string;
  label: { x: number; y: number; anchor: "start" | "middle" };
}

/**
 * How far from a node's centre its border is, so a line starts and ends on the
 * border rather than inside the shape.
 */
function reach(node: NetworkNode, sideways: boolean): number {
  if (node.kind === "task") return sideways ? 100 : 20;
  if (node.kind === "artifact") return sideways ? 76 : 20;
  return node.kind === "gate" ? 44 : 42;
}

/** Where the captions under a node end: a line leaves below them rather than through them. */
function underside(node: NetworkNode): number {
  if (node.kind === "gate") return 82;
  if (node.kind === "artifact" || node.kind === "task") return 20;
  return 78;
}

/** The curve between two nodes, leaving and entering on the sides that face each other. */
function anchors(from: NetworkNode, to: NetworkNode, kind: NetworkEdgeKind): Anchors {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (kind === "return") {
    // A return swings out to the right of the nodes and comes back in, so it
    // never covers the forward path it undoes.
    const sx = from.x + 30;
    const sy = from.y - 10;
    const ex = to.x + 30;
    const ey = to.y - 6;
    const bow = Math.abs(dx) > 100 ? Math.min(150, 60 + Math.abs(dx) * 0.3) : 92;
    return {
      path: `M ${sx} ${sy} C ${sx + bow} ${sy + 20}, ${ex + bow} ${ey - 20}, ${ex} ${ey}`,
      label: { x: Math.max(sx, ex) + bow - 4, y: (sy + ey) / 2, anchor: "middle" },
    };
  }
  // Nodes that sit mainly beside each other meet side to side; nodes that
  // sit mainly above one another meet top to bottom.
  if (Math.abs(dx) > 100 && Math.abs(dx) >= Math.abs(dy) * 0.8) {
    const forward = dx >= 0;
    const sx = from.x + (forward ? reach(from, true) : -reach(from, true));
    const ex = to.x + (forward ? -reach(to, true) : reach(to, true));
    const bend = (ex - sx) / 2;
    return {
      path: `M ${sx} ${from.y} C ${sx + bend} ${from.y}, ${ex - bend} ${to.y}, ${ex} ${to.y}`,
      label: { x: (sx + ex) / 2, y: (from.y + to.y) / 2 - 6, anchor: "middle" },
    };
  }
  const down = dy >= 0;
  const sx = from.x;
  const sy = from.y + (down ? underside(from) : -reach(from, false));
  const ex = to.x;
  const ey = to.y + (down ? -reach(to, false) : underside(to));
  const bend = (ey - sy) / 2;
  // A line that passes over other nodes bows out to the right instead of
  // running through them.
  const bow = Math.abs(dy) > 230 ? 96 : 0;
  return {
    path: `M ${sx} ${sy} C ${sx + bow} ${sy + bend}, ${ex + bow} ${ey - bend}, ${ex} ${ey}`,
    // The label sits beside the line, nearer the node it leaves: the midpoint
    // of a short rung is where that node's captions are.
    label: { x: Math.max(sx, ex) + bow + 10, y: sy + (ey - sy) * 0.3, anchor: "start" },
  };
}

function EdgeView({
  edge,
  from,
  to,
  density,
  animate,
  dimmed,
  markerId,
}: {
  edge: NetworkEdge;
  from: NetworkNode;
  to: NetworkNode;
  density: WorkbenchDensity;
  animate: boolean;
  dimmed: boolean;
  markerId: string;
}) {
  const { path, label } = anchors(from, to, edge.kind);
  const settled = from.status === "completed" && to.status === "completed";
  const labelled =
    edge.kind === "handoff" || edge.kind === "return" || (edge.kind === "link" && density === "detail");
  return (
    <g
      className={cn("transition-opacity duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]", dimmed && "opacity-30")}
      data-edge={edge.kind}
    >
      <path
        d={path}
        fill="none"
        strokeLinecap="round"
        markerEnd={`url(#${markerId})`}
        className={cn(
          "transition-colors duration-200",
          EDGE_CLASS[edge.kind],
          edge.active && "stroke-indigo-400 dark:stroke-indigo-500",
          settled && edge.kind === "flow" && "stroke-emerald-500/60",
          edge.active || edge.kind === "handoff" || edge.kind === "return" ? "stroke-2" : "stroke-[1.5]",
          (edge.kind === "link" || edge.kind === "task" || edge.kind === "return") && "stroke-dasharray-4 5",
        )}
      />
      {edge.active && animate ? (
        <path
          d={path}
          fill="none"
          strokeLinecap="round"
          className="stroke-indigo-500 stroke-[1.5] stroke-dasharray-2 10 dark:stroke-indigo-300"
        >
          <animate attributeName="stroke-dashoffset" from="0" to="-24" dur="1.1s" repeatCount="indefinite" />
        </path>
      ) : null}
      {labelled ? (
        <text
          x={label.x}
          y={label.y}
          textAnchor={label.anchor}
          className={cn(
            "fill-muted-foreground text-caption",
            edge.kind === "return" && "fill-rose-600 dark:fill-rose-300",
            edge.kind === "handoff" && "fill-violet-600 dark:fill-violet-300",
          )}
        >
          {edge.kind === "link"
            ? COLLAB_COPY.network.notHandedOff
            : edge.kind === "return"
              ? COLLAB_COPY.network.returnPath
              : COLLAB_COPY.network.handoff}
        </text>
      ) : null}
    </g>
  );
}

const STATUS_DOT: Record<StepRunStatus, string> = {
  not_started: "fill-muted-foreground/40",
  unscheduled: "fill-sky-300",
  queued: "fill-sky-500",
  running: "fill-indigo-500",
  waiting_human: "fill-amber-400",
  failed: "fill-red-500",
  completed: "fill-emerald-500",
};

function StatusDot({ x, y, status }: { x: number; y: number; status: StepRunStatus }) {
  return <circle cx={x} cy={y} r={4} className={STATUS_DOT[status]} />;
}

function ActorNode({
  node,
  selected,
  density,
  animate,
  onSelect,
}: {
  node: NetworkNode;
  selected: boolean;
  density: WorkbenchDensity;
  animate: boolean;
  onSelect: () => void;
}) {
  const meta = STATUS_META[node.status];
  const Icon = KIND_ICON[node.kind];
  // People and agents are 48px wide; a leader is larger and double-ringed.
  const leader = node.kind === "leader";
  const half = leader ? 30 : 24;
  const ring = half + 7;
  const showDetail = density === "detail";
  const activate = () => onSelect();
  return (
    <g
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={COLLAB_COPY.network.nodeLabel(
        COLLAB_COPY.network[node.kind],
        node.label,
        meta.label,
      )}
      onClick={activate}
      onKeyDown={(event) => onActivate(event, activate)}
      className="group cursor-pointer outline-none"
    >
      {selected ? <circle r={ring + 8} className="fill-primary/10" /> : null}
      <circle r={ring + 8} className="fill-none stroke-primary stroke-2 opacity-0 group-focus-visible:opacity-100" />
      <circle
        r={ring}
        className={cn("fill-background stroke-[3px] transition-colors duration-200", meta.ring)}
        strokeDasharray={node.status === "not_started" ? "3 6" : undefined}
      />
      {animate && meta.animated ? (
        <circle r={ring} fill="none" className="stroke-indigo-300 dark:stroke-indigo-400" strokeDasharray="5 11" strokeWidth={3}>
          <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="1.6s" repeatCount="indefinite" />
        </circle>
      ) : null}
      {node.kind === "agent" ? (
        <rect
          x={-half}
          y={-half}
          width={half * 2}
          height={half * 2}
          rx={14}
          className={cn("stroke-border/60", meta.tint)}
        />
      ) : (
        <circle r={half} className={cn("stroke-border/60", meta.tint)} />
      )}
      {leader ? <circle r={half - 6} fill="none" className="stroke-border/70" /> : null}
      <g transform={`translate(${-10}, ${-10})`}>
        <Icon size={20} className={leader ? "text-amber-500 dark:text-amber-400" : "text-foreground"} />
      </g>
      <text y={ring + 22} textAnchor="middle" className="fill-foreground text-label font-medium">
        {clip(node.label, 12)}
      </text>
      {showDetail ? (
        <text y={ring + 40} textAnchor="middle" className="fill-muted-foreground text-caption">
          {clip(node.detail, 18)}
        </text>
      ) : null}
      <text
        y={ring + (showDetail ? 58 : 40)}
        textAnchor="middle"
        className={cn("text-caption", meta.text)}
      >
        {meta.label}
      </text>
    </g>
  );
}

function GateNode({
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
  const meta = STATUS_META[node.status];
  const half = 21;
  const activate = () => onSelect();
  const detail = COLLAB_COPY.network.humanGate;
  return (
    <g
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={COLLAB_COPY.network.nodeLabel(COLLAB_COPY.network.gate, node.label, meta.label)}
      onClick={activate}
      onKeyDown={(event) => onActivate(event, activate)}
      className="group cursor-pointer outline-none"
    >
      {selected ? <circle r={half + 22} className="fill-primary/10" /> : null}
      <circle r={half + 22} fill="none" className="stroke-primary stroke-2 opacity-0 group-focus-visible:opacity-100" />
      <rect
        x={-(half + 5)}
        y={-(half + 5)}
        width={(half + 5) * 2}
        height={(half + 5) * 2}
        rx={8}
        transform="rotate(45)"
        className={cn("fill-background stroke-[3px] transition-colors duration-200", meta.ring)}
        strokeDasharray={node.status === "not_started" ? "3 6" : undefined}
      />
      <rect
        x={-half}
        y={-half}
        width={half * 2}
        height={half * 2}
        rx={6}
        transform="rotate(45)"
        className={cn("stroke-border/60", meta.tint)}
      />
      <g transform="translate(-10, -10)">
        <ShieldCheck size={20} className="text-foreground" />
      </g>
      <text y={half + 36} textAnchor="middle" className="fill-foreground text-label font-medium">
        {node.label}
      </text>
      <text y={half + 54} textAnchor="middle" className="fill-muted-foreground text-caption">
        {clip(detail, 20)}
      </text>
      {density === "detail" ? (
        <text y={half + 72} textAnchor="middle" className={cn("text-caption", meta.text)}>
          {meta.label}
        </text>
      ) : null}
    </g>
  );
}

function ChipNode({
  node,
  selected,
  onSelect,
}: {
  node: NetworkNode;
  selected: boolean;
  onSelect: () => void;
}) {
  const meta = STATUS_META[node.status];
  const task = node.kind === "task";
  const width = task ? 184 : 136;
  const height = 28;
  const activate = () => onSelect();
  const text = task ? `${node.detail} ${node.label}` : node.label;
  return (
    <g
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={COLLAB_COPY.network.nodeLabel(
        COLLAB_COPY.network[node.kind],
        node.label,
        meta.label,
      )}
      onClick={activate}
      onKeyDown={(event) => onActivate(event, activate)}
      className="group cursor-pointer outline-none"
    >
      {selected ? (
        <rect x={-width / 2 - 5} y={-height / 2 - 5} width={width + 10} height={height + 10} rx={11} className="fill-primary/10" />
      ) : null}
      <rect
        x={-width / 2 - 5}
        y={-height / 2 - 5}
        width={width + 10}
        height={height + 10}
        rx={11}
        fill="none"
        className="stroke-primary stroke-2 opacity-0 group-focus-visible:opacity-100"
      />
      <rect
        x={-width / 2}
        y={-height / 2}
        width={width}
        height={height}
        rx={8}
        strokeDasharray={node.status === "not_started" ? "3 5" : undefined}
        className={cn(
          "fill-background stroke transition-colors duration-200",
          node.status === "not_started" ? "stroke-border" : meta.ring,
        )}
      />
      <g transform={`translate(${-width / 2 + 8}, -8)`}>
        {task ? (
          <ListChecks size={16} className="text-muted-foreground" />
        ) : (
          <FileText size={16} className="text-muted-foreground" />
        )}
      </g>
      <text
        x={-width / 2 + 30}
        y={4.5}
        className={cn("fill-foreground text-caption", task && "fill-muted-foreground")}
      >
        {clip(text, task ? 15 : 9)}
      </text>
      <StatusDot x={width / 2 - 12} y={0} status={node.status} />
    </g>
  );
}

export interface CollabNetworkProps {
  network: Network;
  /** True on a phone-sized screen: the graph then keeps its natural width. */
  stacked?: boolean;
  selectedId: string | null;
  density: WorkbenchDensity;
  /** False under reduced motion: nothing on the graph then moves. */
  animate: boolean;
  onSelect: (selection: WorkbenchSelection) => void;
}

/**
 * The squad network: people on the left, the gate between them and the squad,
 * the leader at the hub with the members it hands work to. It is drawn in SVG
 * and every node is a keyboard-reachable button.
 */
export function CollabNetwork({
  network,
  selectedId,
  density,
  animate,
  onSelect,
  stacked = false,
}: CollabNetworkProps) {
  const patternId = useId();
  const markerId = `${patternId}-arrow`;
  const byId = new Map(network.nodes.map((node) => [node.id, node]));

  return (
    <svg
      viewBox={`0 0 ${network.width} ${network.height}`}
      role="group"
      aria-label={COLLAB_COPY.network.title}
      className={cn("block w-full", !stacked && "min-w-[760px]")}
    >
      <defs>
        <pattern id={patternId} width={22} height={22} patternUnits="userSpaceOnUse">
          <circle cx={1.5} cy={1.5} r={1.2} className="fill-border" />
        </pattern>
        <marker id={markerId} viewBox="0 0 10 10" refX={8} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
          <path d="M 0 1 L 9 5 L 0 9 z" fill="context-stroke" />
        </marker>
      </defs>
      <rect width={network.width} height={network.height} rx={16} fill={`url(#${patternId})`} />

      {network.edges.map((edge) => {
        const from = byId.get(edge.from);
        const to = byId.get(edge.to);
        if (!from || !to) return null;
        const touching = edge.from === selectedId || edge.to === selectedId;
        return (
          <EdgeView
            key={edge.id}
            edge={edge}
            from={from}
            to={to}
            density={density}
            animate={animate}
            dimmed={Boolean(selectedId) && !touching}
            markerId={markerId}
          />
        );
      })}

      {network.nodes.map((node) => {
        const transform = `translate(${node.x}, ${node.y})`;
        const selected = node.id === selectedId;
        const open = () => onSelect(nodeSelection(node));
        if (node.kind === "gate") {
          return (
            <g key={node.id} transform={transform}>
              <GateNode node={node} selected={selected} density={density} onSelect={open} />
            </g>
          );
        }
        if (node.kind === "artifact" || node.kind === "task") {
          return (
            <g key={node.id} transform={transform}>
              <ChipNode node={node} selected={selected} onSelect={open} />
            </g>
          );
        }
        return (
          <g key={node.id} transform={transform}>
            <ActorNode node={node} selected={selected} density={density} animate={animate} onSelect={open} />
          </g>
        );
      })}

    </svg>
  );
}
