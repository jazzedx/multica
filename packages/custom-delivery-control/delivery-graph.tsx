"use client";

import {
  Brain,
  Check,
  Code2,
  ListChecks,
  Lock,
  Package,
  ShieldCheck,
  Users,
  type IconComponent,
} from "@multica/ui/icons";
import { DELIVERY_COPY, STATUS_LABELS } from "./copy";
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  DELIVERY_EDGES,
  DELIVERY_NODES,
  DELIVERY_PHASES,
  getCandidateGate,
  getConnectedNodeIds,
  type DeliveryNode,
  type NodeIcon,
  type NodeId,
  type NodeStatus,
} from "./model";

export const NODE_ICONS: Record<NodeIcon, IconComponent> = {
  leader: Users,
  architect: Brain,
  developer: Code2,
  reviewer: ShieldCheck,
  qa: ListChecks,
  build: Package,
};

export const STATUS_COLORS: Record<NodeStatus, string> = {
  completed: "#52e0ad",
  running: "#47d7ff",
  waiting: "#f7bf65",
  locked: "#718399",
};

export function DeliveryGraph({
  selected,
  onSelect,
  zoom,
  highlightPath,
}: {
  selected: NodeId;
  onSelect: (node: NodeId) => void;
  zoom: number;
  highlightPath: boolean;
}) {
  const gate = getCandidateGate(DELIVERY_NODES);
  const connected = getConnectedNodeIds(selected);

  return (
    <div
      className="relative flex min-h-[480px] flex-1 items-center justify-center overflow-auto"
      style={{
        backgroundColor: "#070c13",
        backgroundImage:
          "radial-gradient(circle at 82% 45%, rgba(71,215,255,.07), transparent 27%), linear-gradient(rgba(74,101,128,.08) 1px, transparent 1px), linear-gradient(90deg, rgba(74,101,128,.08) 1px, transparent 1px)",
        backgroundSize: "auto, 24px 24px, 24px 24px",
      }}
    >
      <div
        className="relative mx-auto shrink-0"
        style={{ width: CANVAS_WIDTH * zoom, height: CANVAS_HEIGHT * zoom }}
      >
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{ width: CANVAS_WIDTH, height: CANVAS_HEIGHT, transform: `scale(${zoom})` }}
        >
          <svg
            className="absolute inset-0 overflow-visible"
            width={CANVAS_WIDTH}
            height={CANVAS_HEIGHT}
            viewBox={`0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`}
            aria-hidden="true"
          >
            <defs>
              <marker id="delivery-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="strokeWidth">
                <path d="M 0 0 L 8 4 L 0 8 z" fill="context-stroke" />
              </marker>
              <filter id="delivery-glow" x="-40%" y="-40%" width="180%" height="180%">
                <feGaussianBlur stdDeviation="3" result="blur" />
                <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
              </filter>
            </defs>
            {DELIVERY_EDGES.map((edge) => {
              const active = edge.from === selected || edge.to === selected;
              const directlyConnected =
                (edge.from === selected && edge.to !== "gate" && edge.to !== "release" && connected.has(edge.to)) ||
                (edge.to === selected && edge.from !== "gate" && connected.has(edge.from));
              const isReturn = edge.kind === "return";
              const isLockedOutput = edge.kind === "output" || edge.id === "gate-build";
              const color = isReturn
                ? "#d99a58"
                : active || directlyConnected
                  ? "#70dcf7"
                  : isLockedOutput
                    ? "#3b5064"
                    : edge.from === "reviewer"
                      ? "#52b996"
                      : "#3c7f96";
              return (
                <g key={edge.id} opacity={highlightPath && isReturn ? 0.28 : isLockedOutput ? 0.65 : 0.92}>
                  <path
                    d={edge.path}
                    fill="none"
                    stroke={color}
                    strokeWidth={active ? 2.4 : 1.55}
                    strokeDasharray={isReturn ? "6 7" : edge.kind === "output" ? "3 5" : undefined}
                    strokeLinecap="round"
                    markerEnd="url(#delivery-arrow)"
                    filter={active ? "url(#delivery-glow)" : undefined}
                    vectorEffect="non-scaling-stroke"
                  />
                  {edge.label ? (
                    <text
                      x={edge.labelX}
                      y={edge.labelY}
                      fill={isReturn ? "#ad8154" : "#607a90"}
                      fontSize="11"
                      letterSpacing=".2"
                    >
                      {edge.label}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>

          {DELIVERY_NODES.map((node) => (
            <GraphNode
              key={node.id}
              node={node}
              selected={node.id === selected}
              onSelect={() => onSelect(node.id)}
            />
          ))}

          <div className="absolute left-[690px] top-[216px] size-14 rotate-45 rounded-[12px] border border-[#b88a48] bg-[#17150f] shadow-[0_0_26px_rgba(247,191,101,.12)]">
            <div className="grid size-full -rotate-45 place-items-center text-[#f7bf65]">
              <ShieldCheck size={23} strokeWidth={1.5} />
            </div>
          </div>
          <div className="absolute left-[650px] top-[282px] w-36 text-center">
            <div className="text-[12px] font-medium text-[#d8b67d]">{DELIVERY_COPY.gate}</div>
            <div className="mt-1 font-mono text-[11px] text-[#7b6b50]">{`${gate.passedCount} / 2`}</div>
          </div>
          <div className="absolute left-[943px] top-[218px] text-[11px] text-[#526b7f]">
            {DELIVERY_PHASES[2]?.title}
          </div>
        </div>
      </div>
    </div>
  );
}

function GraphNode({ node, selected, onSelect }: { node: DeliveryNode; selected: boolean; onSelect: () => void }) {
  const Icon = NODE_ICONS[node.icon];
  const color = STATUS_COLORS[node.status];
  const candidate = node.id === "build";

  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`${node.title}，${STATUS_LABELS[node.status]}`}
      onClick={onSelect}
      className="group absolute rounded-[14px] border text-left outline-none transition-[border-color,box-shadow,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-[#111e2a] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#8be7ff] motion-reduce:transition-none"
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
        borderColor: selected ? color : `${color}42`,
        background: candidate
          ? "radial-gradient(circle at 50% 38%, rgba(71,215,255,.08), transparent 52%), #0b121b"
          : selected
            ? `linear-gradient(135deg, ${color}12, transparent 66%), #0d1620`
            : "#0c141e",
        boxShadow: selected ? `0 0 0 1px ${color}22, 0 0 28px ${color}1f` : "0 8px 24px rgba(0,0,0,.2)",
      }}
    >
      {candidate ? (
        <div className="flex h-full flex-col items-center justify-center px-4 text-center">
          <div
            className="relative grid size-14 place-items-center rounded-full border"
            style={{
              borderColor: `${color}55`,
              color,
              background: `conic-gradient(${color} ${node.progress}%, #1b2a38 0)`,
              boxShadow: `inset 0 0 0 5px #0b121b, 0 0 24px ${color}16`,
            }}
          >
            <Icon size={25} strokeWidth={1.4} />
            <span className="absolute -bottom-1 grid size-5 place-items-center rounded-full border border-[#314454] bg-[#0b121b] text-[#8a9bad]">
              <Lock size={10} />
            </span>
          </div>
          <div className="mt-3 text-[16px] font-semibold text-[#e8f0f8]">{node.title}</div>
          <div className="mt-1 text-[11px] text-[#718399]">{node.statusDetail}</div>
          <div className="mt-2 font-mono text-[11px] tabular-nums text-[#91a4b6]">{node.timing}</div>
        </div>
      ) : (
        <div className="flex h-full flex-col px-3 py-3">
          <div className="flex items-center gap-2.5">
            <span
              className="grid size-8 shrink-0 place-items-center rounded-[9px] border"
              style={{ color, borderColor: `${color}38`, background: `${color}0d` }}
            >
              <Icon size={17} strokeWidth={1.65} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-semibold leading-tight text-[#e8f0f8]">{node.title}</div>
              <div className="mt-1 truncate text-[11px] text-[#718399]">{node.role}</div>
            </div>
            {node.status === "completed" ? (
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[#52e0ad] text-[#07120e]">
                <Check size={12} strokeWidth={2.8} />
              </span>
            ) : (
              <span
                className={`size-2.5 shrink-0 rounded-full ${node.status === "running" ? "motion-safe:animate-pulse motion-reduce:animate-none" : ""}`}
                style={{ background: color, boxShadow: `0 0 10px ${color}` }}
              />
            )}
          </div>
          <div className="mt-auto pt-2">
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="truncate text-[#8b9daf]">{node.statusDetail}</span>
              <span className="shrink-0 font-mono tabular-nums" style={{ color }}>{node.timing}</span>
            </div>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-[#1c2a37]">
              <div
                className="h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none"
                style={{ width: `${node.progress}%`, background: color, boxShadow: `0 0 8px ${color}66` }}
              />
            </div>
          </div>
        </div>
      )}
    </button>
  );
}
