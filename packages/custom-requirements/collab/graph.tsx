"use client";

import { useId, type KeyboardEvent } from "react";
import {
  Bot,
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
import type {
  CollabDensity,
  CollabEdge,
  CollabEdgeKind,
  CollabFlowConfig,
  CollabNode,
  CollabNodeKind,
  CollabSelection,
  CollabSnapshot,
  CollabStatus,
} from "./types";

/** Which node a selection points at, or null when the selection is not a node. */
export function selectionNodeId(selection: CollabSelection | null, config: CollabFlowConfig): string | null {
  if (!selection) return null;
  if (selection.kind === "step") {
    const step = config.steps.find((candidate) => candidate.id === selection.id);
    return step?.kind === "gate" ? `gate:${step.id}` : null;
  }
  if (selection.kind === "artifact") return `artifact:${selection.id}`;
  if (selection.kind === "task") return `task:${selection.id}`;
  return selection.id;
}

/** The selection a clicked node stands for. */
export function nodeSelection(node: CollabNode, config: CollabFlowConfig): CollabSelection {
  if (node.kind === "gate") return { kind: "step", id: node.stepIds[0] ?? "" };
  if (node.kind === "artifact") return { kind: "artifact", id: node.id.slice("artifact:".length) };
  if (node.kind === "task") return { kind: "task", id: node.id.slice("task:".length) };
  void config;
  return { kind: "actor", id: node.id };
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

/** The numbered chain along the top: one button per step, gates included. */
export function StepChain({
  config,
  snapshot,
  currentStepId,
  selectedStepId,
  onSelect,
}: {
  config: CollabFlowConfig;
  snapshot: CollabSnapshot;
  currentStepId: string | null;
  selectedStepId: string | null;
  onSelect: (stepId: string) => void;
}) {
  return (
    <ol aria-label={COLLAB_COPY.chain.title} className="flex items-stretch overflow-x-auto">
      {config.steps.map((step, index) => {
        const status = snapshot.steps[step.id]?.status ?? "idle";
        const meta = STATUS_META[status];
        const current = step.id === currentStepId;
        const selected = step.id === selectedStepId;
        return (
          <li key={step.id} className="flex items-center">
            {index > 0 ? (
              <span
                aria-hidden="true"
                className={cn(
                  "h-px w-6 shrink-0 bg-border sm:w-10",
                  status !== "idle" && "bg-emerald-500/60",
                )}
              />
            ) : null}
            <button
              type="button"
              aria-current={current ? "step" : undefined}
              aria-pressed={selected}
              aria-label={COLLAB_COPY.chain.stepLabel(index + 1, step.title)}
              onClick={() => onSelect(step.id)}
              className={cn(
                "flex shrink-0 flex-col items-center gap-1.5 rounded-xl px-3 py-2 transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                "hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                selected && "bg-muted",
              )}
            >
              <span
                className={cn(
                  "flex size-10 items-center justify-center rounded-full border-2 bg-background",
                  meta.ring,
                  meta.text,
                  status === "idle" && "border-dashed",
                  status === "returned" && "border-dashed",
                  current && "ring-4 ring-primary/15",
                )}
              >
                {step.kind === "gate" ? (
                  <ShieldCheck className="size-5" />
                ) : (
                  <span className="text-label font-semibold">{index + 1}</span>
                )}
              </span>
              <span className="text-label font-medium text-foreground">{step.title}</span>
              <span className={cn("text-caption", meta.text)}>{meta.label}</span>
              {current ? (
                <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-caption text-primary">
                  {COLLAB_COPY.chain.current}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

const KIND_ICON: Record<CollabNodeKind, IconComponent> = {
  member: User,
  agent: Bot,
  leader: Crown,
  gate: ShieldCheck,
  artifact: FileText,
  task: ListChecks,
};

const EDGE_CLASS: Record<CollabEdgeKind, string> = {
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
function reach(node: CollabNode, sideways: boolean): number {
  if (node.kind === "task") return sideways ? 100 : 20;
  if (node.kind === "artifact") return sideways ? 76 : 20;
  return node.kind === "gate" ? 44 : 42;
}

/** Where the captions under a node end: a line leaves below them rather than through them. */
function underside(node: CollabNode): number {
  if (node.kind === "gate") return 82;
  if (node.kind === "artifact" || node.kind === "task") return 20;
  return 78;
}

/** The curve between two nodes, leaving and entering on the sides that face each other. */
function anchors(from: CollabNode, to: CollabNode, kind: CollabEdgeKind): Anchors {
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
  edge: CollabEdge;
  from: CollabNode;
  to: CollabNode;
  density: CollabDensity;
  animate: boolean;
  dimmed: boolean;
  markerId: string;
}) {
  const { path, label } = anchors(from, to, edge.kind);
  const settled = from.status === "done" && to.status === "done";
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
              : edge.label}
        </text>
      ) : null}
    </g>
  );
}

const STATUS_DOT: Record<CollabStatus, string> = {
  idle: "fill-muted-foreground/40",
  pending: "fill-sky-400",
  queued: "fill-sky-500",
  running: "fill-indigo-500",
  waiting_human: "fill-amber-400",
  failed: "fill-red-500",
  returned: "fill-rose-400",
  done: "fill-emerald-500",
};

function StatusDot({ x, y, status }: { x: number; y: number; status: CollabStatus }) {
  return <circle cx={x} cy={y} r={4} className={STATUS_DOT[status]} />;
}

function ActorNode({
  node,
  selected,
  density,
  animate,
  onSelect,
}: {
  node: CollabNode;
  selected: boolean;
  density: CollabDensity;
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
        strokeDasharray={node.status === "idle" || node.status === "returned" ? "3 6" : undefined}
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
  node: CollabNode;
  selected: boolean;
  density: CollabDensity;
  onSelect: () => void;
}) {
  const meta = STATUS_META[node.status];
  const half = 21;
  const activate = () => onSelect();
  const detail = node.detail
    ? `${COLLAB_COPY.network.confirmBy}${COLLAB_COPY.separator}${node.detail}`
    : COLLAB_COPY.network.noConfirmBy;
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
        strokeDasharray={node.status === "idle" ? "3 6" : undefined}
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
  node: CollabNode;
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
        strokeDasharray={node.status === "idle" ? "3 5" : undefined}
        className={cn(
          "fill-background stroke transition-colors duration-200",
          node.status === "idle" ? "stroke-border" : meta.ring,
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
  network: { nodes: CollabNode[]; edges: CollabEdge[]; width: number; height: number };
  /** True on a phone-sized screen: the graph then keeps its natural width. */
  stacked?: boolean;
  selectedId: string | null;
  density: CollabDensity;
  /** False under reduced motion: nothing on the graph then moves. */
  animate: boolean;
  onSelect: (selection: CollabSelection) => void;
  config?: CollabFlowConfig;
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
  config,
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
        const open = () => onSelect(nodeSelection(node, config ?? ({ steps: [] } as CollabFlowConfig)));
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
