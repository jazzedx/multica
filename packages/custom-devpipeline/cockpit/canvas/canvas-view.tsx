"use client";

import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Bot,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleSlash,
  Clock,
  Hourglass,
  Play,
  Undo2,
  User,
  Users,
  WifiOff,
  XCircle,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { CANVAS_COPY } from "./copy";
import type {
  CanvasAction,
  CanvasGraph,
  CanvasLiveState,
  CanvasNode,
  CanvasNodeKind,
  CanvasRunState,
} from "./model";

/** What a node is called on screen; the platform rows never carry a display name. */
export interface CanvasNodeLabel {
  name: string;
  /** The squad and role the platform records for it, when it has one. */
  role: string | null;
}

export type CanvasViewState = "loading" | "no_issue" | "ready";

export interface CanvasViewProps {
  graph: CanvasGraph;
  state: CanvasViewState;
  /** Column name from the status catalog. */
  labelOf: (statusKey: string) => string;
  resolveNode: (node: CanvasNode) => CanvasNodeLabel;
  selectedNodeId: string | null;
  onSelect: (nodeId: string) => void;
  /** The selected node's recorded action; null when it left none. */
  action: CanvasAction | null;
}

const KIND_ICON = { agent: Bot, squad: Users, member: User } satisfies Record<
  CanvasNodeKind,
  typeof Bot
>;

const STATE_ICON = {
  running: Play,
  queued: Clock,
  failed: XCircle,
  cancelled: CircleSlash,
  completed: CheckCircle2,
  waiting: Hourglass,
  idle: CircleDashed,
} satisfies Record<CanvasRunState, typeof Bot>;

const LIVE_ICON = {
  working: Bot,
  queued: Clock,
  idle: Circle,
  offline: WifiOff,
  unstable: AlertTriangle,
  archived: Archive,
} satisfies Record<CanvasLiveState, typeof Bot>;

/**
 * One participant. Every state is written out in words next to its icon, so
 * nothing here depends on colour or on motion to be read.
 */
function NodeCard({
  node,
  label,
  selected,
  onSelect,
}: {
  node: CanvasNode;
  label: CanvasNodeLabel;
  selected: boolean;
  onSelect: (nodeId: string) => void;
}) {
  const KindIcon = KIND_ICON[node.kind];
  const StateIcon = STATE_ICON[node.runState];
  const LiveIcon = node.liveState ? LIVE_ICON[node.liveState] : null;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(node.id)}
      className={cn(
        "flex w-full flex-col gap-1 rounded-md border p-2 text-left transition-colors outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring motion-reduce:transition-none",
        // The selected node keeps its own hover colour, so pointing at it never
        // makes it read like an unselected one.
        selected
          ? "border-brand bg-brand/5 hover:bg-brand/10"
          : "border-surface-border hover:bg-surface-hover",
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <KindIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate text-label font-medium">{label.name}</span>
      </span>
      {label.role && (
        <span className="truncate text-caption text-muted-foreground">{label.role}</span>
      )}
      <span className="flex min-w-0 items-center gap-1 text-caption">
        <StateIcon className="size-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{CANVAS_COPY.state[node.runState]}</span>
      </span>
      {node.liveState && LiveIcon && (
        <span className="flex min-w-0 items-center gap-1 text-caption text-muted-foreground">
          <LiveIcon className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{CANVAS_COPY.live[node.liveState]}</span>
        </span>
      )}
    </button>
  );
}

/** The main chain: a solid line from one column's participants to the next. */
function HandoffConnector({ from, to }: { from: string; to: string }) {
  return (
    <div className="flex w-10 shrink-0 flex-col items-center justify-center gap-1">
      <span
        className="w-full border-t-2 border-solid border-surface-border"
        aria-hidden="true"
      />
      <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
      <span className="sr-only">
        {CANVAS_COPY.handoff}
        {CANVAS_COPY.colon}
        {from} {CANVAS_COPY.arrow} {to}
      </span>
    </div>
  );
}

export function CanvasView({
  graph,
  state,
  labelOf,
  resolveNode,
  selectedNodeId,
  onSelect,
  action,
}: CanvasViewProps) {
  const selected =
    graph.lanes.flatMap((lane) => lane.nodes).find((node) => node.id === selectedNodeId) ?? null;
  const returns = graph.edges.filter((edge) => edge.kind === "rework");
  const ready = state === "ready";

  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-surface-border bg-surface p-3">
      <header className="min-w-0">
        <h2 className="text-label font-medium">{CANVAS_COPY.title}</h2>
        <p className="text-caption text-muted-foreground">{CANVAS_COPY.subtitle}</p>
      </header>

      {state === "loading" ? (
        <p className="text-caption text-muted-foreground">{CANVAS_COPY.loading}</p>
      ) : state === "no_issue" ? (
        <p className="text-caption text-muted-foreground">{CANVAS_COPY.noIssue}</p>
      ) : graph.lanes.length === 0 ? (
        <p className="text-caption text-muted-foreground">{CANVAS_COPY.empty}</p>
      ) : (
        // The chain is wider than a phone: it scrolls sideways inside its own
        // box rather than stretching the page.
        <div className="overflow-x-auto">
          <ol className="flex min-w-max items-stretch">
            {graph.lanes.map((lane, index) => {
              const next = graph.lanes[index + 1];
              return (
                <li key={lane.statusKey} className="flex items-stretch">
                  <div className="flex w-56 flex-col gap-2 rounded-lg border border-surface-border p-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-caption text-muted-foreground">
                        {labelOf(lane.statusKey)}
                      </span>
                      {lane.nodes.some((node) => node.current) && (
                        <span className="shrink-0 text-caption text-brand">
                          {CANVAS_COPY.lane.current}
                        </span>
                      )}
                    </div>
                    <ul className="flex flex-col gap-2">
                      {lane.nodes.map((node) => (
                        <li key={node.id}>
                          <NodeCard
                            node={node}
                            label={resolveNode(node)}
                            selected={node.id === selectedNodeId}
                            onSelect={onSelect}
                          />
                        </li>
                      ))}
                    </ul>
                  </div>
                  {next && (
                    <HandoffConnector
                      from={labelOf(lane.statusKey)}
                      to={labelOf(next.statusKey)}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {ready && returns.length > 0 && (
        <ul className="flex flex-col gap-2">
          {returns.map((edge) => (
            <li key={edge.id} className="flex flex-col gap-1">
              <span
                className="w-full border-t-2 border-dashed border-surface-border"
                aria-hidden="true"
              />
              <span className="flex flex-wrap items-center gap-2 text-caption">
                <Undo2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>
                  {CANVAS_COPY.rework}
                  {CANVAS_COPY.colon}
                  {labelOf(edge.fromStatusKey)} {CANVAS_COPY.arrow}{" "}
                  {labelOf(edge.toStatusKey)}
                </span>
                <span className="text-muted-foreground">
                  {CANVAS_COPY.reworkCount.replace("{count}", String(edge.count))}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}

      {ready && selected && (
        <div className="flex min-w-0 flex-col gap-1 rounded-md border border-surface-border p-2">
          <div className="flex min-w-0 items-baseline gap-2">
            <h3 className="shrink-0 text-label font-medium">{CANVAS_COPY.action.title}</h3>
            <span className="truncate text-caption text-muted-foreground">
              {resolveNode(selected).name}
            </span>
          </div>
          {action ? (
            <>
              <p className="line-clamp-3 text-body">{action.text}</p>
              <span className="text-caption text-muted-foreground">
                {action.source === "run"
                  ? CANVAS_COPY.action.fromRun
                  : CANVAS_COPY.action.fromComment}
              </span>
            </>
          ) : (
            <p className="text-caption text-muted-foreground">{CANVAS_COPY.action.none}</p>
          )}
        </div>
      )}

      {ready && !selected && graph.lanes.length > 0 && (
        <p className="text-caption text-muted-foreground">{CANVAS_COPY.action.hint}</p>
      )}
    </section>
  );
}
