"use client";

import { Check, Lock, ShieldCheck } from "@multica/ui/icons";
import { DELIVERY_COPY, STATUS_LABELS } from "./copy";
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  DELIVERY_EDGES,
  DELIVERY_NODES,
  DELIVERY_PHASES,
  GATE_LAYOUT,
  isDirectlyConnectedEdge,
  type CandidateGate,
  type DeliveryNode,
  type NodeId,
} from "./model";
import { DELIVERY_COLORS, NODE_ICONS, STATUS_COLORS } from "./presentation";

export function DeliveryGraph({
  selected,
  onSelect,
  zoom,
  highlightPath,
  gate,
}: {
  selected: NodeId;
  onSelect: (node: NodeId) => void;
  zoom: number;
  highlightPath: boolean;
  gate: CandidateGate;
}) {
  return (
    <div
      role="region"
      aria-label={DELIVERY_COPY.graphCanvas}
      tabIndex={0}
      className="relative flex min-h-[480px] flex-1 items-center justify-start overflow-auto outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--delivery-focus)"
      style={{
        backgroundColor: DELIVERY_COLORS.canvas,
        backgroundImage: `radial-gradient(circle at 82% 45%, ${DELIVERY_COLORS.activeGlow}, transparent 27%), linear-gradient(${DELIVERY_COLORS.grid} 1px, transparent 1px), linear-gradient(90deg, ${DELIVERY_COLORS.grid} 1px, transparent 1px)`,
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
              const directlyConnected = isDirectlyConnectedEdge(edge, selected);
              const isReturn = edge.kind === "return";
              const isLockedOutput = edge.kind === "output" || edge.id === "gate-build";
              const color = isReturn
                ? DELIVERY_COLORS.return
                : active || directlyConnected
                  ? DELIVERY_COLORS.activeBright
                  : isLockedOutput
                    ? DELIVERY_COLORS.pathLocked
                    : edge.from === "reviewer"
                      ? DELIVERY_COLORS.success
                      : DELIVERY_COLORS.path;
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
                      fill={isReturn ? DELIVERY_COLORS.returnMuted : DELIVERY_COLORS.subtle}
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
              gate={gate}
              selected={node.id === selected}
              onSelect={() => onSelect(node.id)}
            />
          ))}

          <div
            className="absolute rotate-45 rounded-[12px] border border-(--delivery-gate-border) bg-(--delivery-gate) shadow-[0_0_26px_var(--delivery-gate-glow)]"
            style={{
              left: GATE_LAYOUT.box.x,
              top: GATE_LAYOUT.box.y,
              width: GATE_LAYOUT.box.width,
              height: GATE_LAYOUT.box.height,
            }}
          >
            <div className="grid size-full -rotate-45 place-items-center text-(--delivery-warning)">
              <ShieldCheck size={23} strokeWidth={1.5} />
            </div>
          </div>
          <div
            className="absolute text-center"
            style={{ left: GATE_LAYOUT.label.x, top: GATE_LAYOUT.label.y, width: GATE_LAYOUT.label.width }}
          >
            <div className="text-caption font-medium text-(--delivery-gate-text)">{DELIVERY_COPY.gate}</div>
            <div className="mt-1 font-mono text-micro text-(--delivery-gate-muted)">{`${gate.passedCount} / ${gate.totalCount}`}</div>
          </div>
          <div
            className="absolute text-micro text-(--delivery-subtle)"
            style={{ left: GATE_LAYOUT.releaseLabel.x, top: GATE_LAYOUT.releaseLabel.y }}
          >
            {DELIVERY_PHASES[2]?.title}
          </div>
        </div>
      </div>
    </div>
  );
}

function GraphNode({
  node,
  gate,
  selected,
  onSelect,
}: {
  node: DeliveryNode;
  gate: CandidateGate;
  selected: boolean;
  onSelect: () => void;
}) {
  const Icon = NODE_ICONS[node.icon];
  const color = STATUS_COLORS[node.status];
  const candidate = node.id === "build";
  const timing = candidate ? `${gate.passedCount} / ${gate.totalCount} 门禁` : node.timing;

  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={`${node.title}，${STATUS_LABELS[node.status]}`}
      onClick={onSelect}
      className="group absolute rounded-[14px] border text-left outline-none transition-[border-color,box-shadow,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-(--delivery-node-hover) focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--delivery-focus) motion-reduce:transition-none"
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
        borderColor: selected ? color : `${color}42`,
        background: candidate
          ? `radial-gradient(circle at 50% 38%, ${DELIVERY_COLORS.activeGlow}, transparent 52%), ${DELIVERY_COLORS.candidate}`
          : selected
            ? `linear-gradient(135deg, ${color}12, transparent 66%), ${DELIVERY_COLORS.selectedNode}`
            : DELIVERY_COLORS.node,
        boxShadow: selected ? `0 0 0 1px ${color}22, 0 0 28px ${color}1f` : `0 8px 24px ${DELIVERY_COLORS.shadow}`,
      }}
    >
      {candidate ? (
        <div className="flex h-full flex-col items-center justify-center px-4 text-center">
          <div
            className="relative grid size-14 place-items-center rounded-full border"
            style={{
              borderColor: `${color}55`,
              color,
              background: `conic-gradient(${color} ${node.progress}%, ${DELIVERY_COLORS.borderSoft} 0)`,
              boxShadow: `inset 0 0 0 5px ${DELIVERY_COLORS.candidate}, 0 0 24px ${color}16`,
            }}
          >
            <Icon size={25} strokeWidth={1.4} />
            <span className="absolute -bottom-1 grid size-5 place-items-center rounded-full border border-(--delivery-border-strong) bg-(--delivery-candidate) text-(--delivery-muted)">
              <Lock size={10} />
            </span>
          </div>
          <div className="mt-3 text-title-sm font-semibold text-(--delivery-text)">{node.title}</div>
          <div className="mt-1 text-micro text-(--delivery-muted)">{node.statusDetail}</div>
          <div className="mt-2 font-mono text-micro tabular-nums text-(--delivery-body)">{timing}</div>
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
              <div className="truncate text-body-lg font-semibold leading-tight text-(--delivery-text)">{node.title}</div>
              <div className="mt-1 truncate text-micro text-(--delivery-muted)">{node.role}</div>
            </div>
            {node.status === "completed" ? (
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-(--delivery-success) text-(--delivery-success-ink)">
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
            <div className="flex items-center justify-between gap-2 text-micro">
              <span className="truncate text-(--delivery-body)">{node.statusDetail}</span>
              <span className="shrink-0 font-mono tabular-nums" style={{ color }}>{timing}</span>
            </div>
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-(--delivery-track)">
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
