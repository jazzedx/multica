"use client";

import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { CircleCheck, Eye, Hourglass, Lock, TriangleAlert, Zap, type IconComponent } from "@multica/ui/icons";
import { UI_EASE_OUT, UI_MOTION_DURATION } from "@multica/ui/lib/motion";
import { cn } from "@multica/ui/lib/utils";
import { useReducedMotion } from "@multica/core/appearance";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import type { SquadGraphRun } from "@multica/core/squads";
import { useWorkspaceId } from "@multica/core/hooks";
import { useActorName } from "@multica/core/workspace/hooks";
import { ActorAvatar } from "../common/actor-avatar";
import { useT } from "../i18n";
import { StatusIcon } from "../issues/components/status-icon";
import { useRunAnimationVisibility } from "../issues/components/use-run-comment-motion";
import { useSquadGraphT } from "./i18n";
import { layoutSquadGraph, type PlacedSquadEdge, type SquadGraphSize } from "./squad-graph-layout";
import {
  NO_REQUESTER,
  type SquadActorNode,
  type SquadFlowState,
  type SquadGraphModel,
  type SquadGraphNode,
  type SquadIssueNode,
  type SquadOutcomeKey,
  type SquadOutcomeNode,
  type SquadRestrictedNode,
} from "./squad-graph-model";

/** Fits the object page's reading column without scrolling sideways. */
export const SQUAD_GRAPH_INLINE_SIZE: SquadGraphSize = {
  nodeWidth: 142,
  nodeHeight: 56,
  gapX: 34,
  gapY: 12,
  marginLeft: 14,
  headerHeight: 24,
};

/** The expanded dialog has room for whole titles. */
export const SQUAD_GRAPH_EXPANDED_SIZE: SquadGraphSize = {
  nodeWidth: 196,
  nodeHeight: 56,
  gapX: 56,
  gapY: 12,
  marginLeft: 20,
  headerHeight: 24,
};

const EDGE_CLASS: Record<PlacedSquadEdge["state"], string> = {
  running: "text-brand",
  queued: "text-warning",
  failed: "text-destructive",
  done: "text-faint-foreground",
};

const EDGE_DASH: Record<PlacedSquadEdge["state"], string | undefined> = {
  running: "6 4",
  queued: "2 4",
  failed: undefined,
  done: undefined,
};

/** One dash period of a running edge, so the loop has no seam. */
const FLOW_PERIOD = 10;
const FLOW_MS = 600;

const NODE_CLASS: Record<SquadFlowState, string> = {
  running: "border-brand/50 bg-background shadow-sm",
  queued: "border-dashed bg-background",
  failed: "border-destructive/60 bg-background",
  done: "bg-muted/40",
  idle: "bg-background",
};

const ACTIVITY_CLASS: Record<SquadFlowState, string> = {
  running: "text-brand",
  queued: "text-muted-foreground",
  failed: "text-destructive",
  done: "text-muted-foreground",
  idle: "text-muted-foreground",
};

const OUTCOME_ICON: Record<SquadOutcomeKey, IconComponent> = {
  review: Eye,
  done: CircleCheck,
  attention: TriangleAlert,
};

const OUTCOME_ICON_CLASS: Record<SquadOutcomeKey, string> = {
  review: "text-warning",
  done: "text-success",
  attention: "text-destructive",
};

const PRESENCE_LABEL_KEYS = {
  idle: "status_idle",
  offline: "status_offline",
  unstable: "status_unstable",
  archived: "status_archived",
} as const;

const COLUMN_KEYS = ["issues", "leader", "members", "outcomes"] as const;

/**
 * A squad's graph on its four fixed columns. Nodes are buttons that select;
 * `lit` says which nodes and edges a selection or a requester filter keeps at
 * full strength. Positions and edge shapes tween when the data moves them.
 */
export function SquadGraphCanvas({
  model,
  size,
  lit,
  selected,
  onSelect,
  onShowAll,
}: {
  model: SquadGraphModel;
  size: SquadGraphSize;
  lit: { nodes: Set<string>; edges: Set<string> };
  selected: string | null;
  onSelect: (id: string) => void;
  /** Makes the "more" node a way to the surface that shows the rest. */
  onShowAll?: () => void;
}) {
  const { t } = useSquadGraphT();
  const reduced = useReducedMotion();
  const { ref, visible } = useRunAnimationVisibility<HTMLDivElement>();
  const layout = useMemo(() => layoutSquadGraph(model, size), [model, size]);
  const nodes = useMemo(() => new Map(model.nodes.map((node) => [node.id, node])), [model]);

  const move = { duration: reduced ? 0 : UI_MOTION_DURATION.standard, ease: UI_EASE_OUT };
  const fade = { duration: reduced ? 0 : UI_MOTION_DURATION.fast, ease: UI_EASE_OUT };
  const flowing = visible && !reduced;

  return (
    <div ref={ref} className="relative" style={{ width: layout.width, height: layout.height }}>
      {layout.columns.map((x, column) => (
        <div
          key={COLUMN_KEYS[column]}
          className="absolute top-0 truncate text-caption font-medium text-muted-foreground"
          style={{ left: x, width: size.nodeWidth }}
        >
          {t(($) => $.columns[COLUMN_KEYS[column]!])}
        </div>
      ))}
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        width={layout.width}
        height={layout.height}
      >
        <AnimatePresence initial={false}>
          {layout.edges.map((edge) => (
            <motion.g
              key={edge.id}
              data-edge={edge.kind}
              data-state={edge.state}
              data-lit={lit.edges.has(edge.id)}
              className={EDGE_CLASS[edge.state]}
              initial={{ opacity: 0 }}
              animate={{ opacity: lit.edges.has(edge.id) ? 1 : 0.25 }}
              exit={{ opacity: 0 }}
              transition={fade}
            >
              <EdgePath edge={edge} flowing={flowing && edge.state === "running"} transition={move} />
              <motion.circle
                r={2.5}
                fill="currentColor"
                initial={false}
                animate={{ cx: edge.end.x, cy: edge.end.y }}
                transition={move}
              />
              {edge.kind !== "blocker" && edge.issues.length > 1 ? (
                <motion.g initial={false} animate={{ x: edge.mid.x, y: edge.mid.y }} transition={move}>
                  <circle r={8} className="fill-card" stroke="currentColor" strokeWidth={1} />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    className="fill-foreground text-micro font-medium tabular-nums"
                  >
                    {edge.issues.length}
                  </text>
                </motion.g>
              ) : null}
            </motion.g>
          ))}
        </AnimatePresence>
      </svg>
      <ul className="absolute inset-0 m-0 list-none p-0">
        <AnimatePresence initial={false}>
          {layout.nodes.map((placed) => {
            const node = nodes.get(placed.id)!;
            const isLit = lit.nodes.has(node.id);
            return (
              <NodeShell
                key={node.id}
                node={node}
                lit={isLit}
                x={placed.x}
                y={placed.y}
                size={size}
                transition={move}
              >
                {node.kind === "overflow" ? (
                  <OverflowNode hidden={node.hidden} onShowAll={onShowAll} />
                ) : (
                  <button
                    type="button"
                    aria-pressed={selected === node.id}
                    onClick={() => onSelect(node.id)}
                    className={cn(
                      "flex h-full w-full flex-col justify-center gap-0.5 rounded-md border px-2.5 text-left text-caption outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                      NODE_CLASS[node.state],
                      node.kind === "restricted" && "bg-muted/40",
                      selected === node.id && "border-solid border-foreground ring-1 ring-foreground",
                    )}
                  >
                    {node.kind === "issue" ? <IssueNode node={node} /> : null}
                    {node.kind === "restricted" ? <RestrictedNode node={node} /> : null}
                    {node.kind === "actor" ? <ActorNode node={node} model={model} /> : null}
                    {node.kind === "outcome" ? <OutcomeNode node={node} /> : null}
                  </button>
                )}
              </NodeShell>
            );
          })}
        </AnimatePresence>
      </ul>
    </div>
  );
}

type Tween = { duration: number; ease: typeof UI_EASE_OUT };

/**
 * The line of an edge. Its shape tweens; a running edge's dashes also drift
 * toward the target for as long as the canvas is on screen.
 */
function EdgePath({ edge, flowing, transition }: { edge: PlacedSquadEdge; flowing: boolean; transition: Tween }) {
  const ref = useRef<SVGPathElement>(null);
  useEffect(() => {
    const path = ref.current;
    if (!flowing || !path?.animate) return;
    const drift = path.animate([{ strokeDashoffset: 0 }, { strokeDashoffset: -FLOW_PERIOD }], {
      duration: FLOW_MS,
      iterations: Number.POSITIVE_INFINITY,
    });
    return () => drift.cancel();
  }, [flowing]);

  return (
    <motion.path
      ref={ref}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeDasharray={EDGE_DASH[edge.state]}
      initial={false}
      animate={{ d: edge.path }}
      transition={transition}
    />
  );
}

function NodeShell({
  node,
  lit,
  x,
  y,
  size,
  transition,
  children,
}: {
  node: SquadGraphNode;
  lit: boolean;
  x: number;
  y: number;
  size: SquadGraphSize;
  transition: Tween;
  children: ReactNode;
}) {
  const present = useIsPresent();
  return (
    <motion.li
      data-node={node.id}
      data-kind={node.kind}
      data-state={node.state}
      data-lit={lit}
      inert={!present}
      className="absolute top-0 left-0"
      style={{ width: size.nodeWidth, height: size.nodeHeight }}
      initial={{ opacity: 0, x, y }}
      animate={{ opacity: lit ? 1 : 0.4, x, y }}
      exit={{ opacity: 0 }}
      transition={transition}
    >
      {children}
    </motion.li>
  );
}

function IssueNode({ node }: { node: SquadIssueNode }) {
  const { t } = useSquadGraphT();
  const wsId = useWorkspaceId();
  const { colorOf, iconOf, categoryOf } = useIssueStatuses(wsId);
  const { issue } = node;
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <StatusIcon
          status={issue.status}
          color={colorOf(issue.status)}
          icon={iconOf(issue.status)}
          category={categoryOf(issue.status)}
          className="h-3.5 w-3.5 shrink-0"
        />
        <span className="min-w-0 truncate tabular-nums text-muted-foreground">{issue.identifier}</span>
        {node.waiting ? (
          <Hourglass
            aria-label={t(($) => $.state.waiting)}
            className="size-3 shrink-0 text-muted-foreground"
          />
        ) : null}
        <span className="ml-auto flex shrink-0 items-center">
          <RequesterMark requester={node.requester} />
        </span>
      </span>
      <span className="truncate text-foreground">{issue.title}</span>
    </>
  );
}

/** The issues the viewer may not see: no title, no identifier, no requester. */
function RestrictedNode({ node }: { node: SquadRestrictedNode }) {
  const { t } = useSquadGraphT();
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <Lock aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{t(($) => $.restricted.title)}</span>
      </span>
      <span className="truncate tabular-nums text-muted-foreground">
        {t(($) => $.restricted.runs, { count: node.runs.length })}
      </span>
    </>
  );
}

/** Who asked: a member's avatar, or the automation mark when nobody did. */
export function RequesterMark({ requester }: { requester: string }) {
  const { t } = useSquadGraphT();
  const { getActorName } = useActorName();
  if (requester === NO_REQUESTER) {
    return (
      <span title={t(($) => $.requester.automation)} className="flex size-4 items-center justify-center text-muted-foreground">
        <Zap aria-label={t(($) => $.requester.automation)} className="size-3" />
      </span>
    );
  }
  return (
    <span title={getActorName("member", requester)} className="flex">
      <ActorAvatar actorType="member" actorId={requester} size="xs" profileLink={false} />
    </span>
  );
}

function ActorNode({ node, model }: { node: SquadActorNode; model: SquadGraphModel }) {
  const { t } = useSquadGraphT();
  const { t: tSquads } = useT("squads");
  const { actor, current } = node;
  /** What a run is on: the issue's identifier, or that it may not be named. */
  const identifierOf = (run: SquadGraphRun | undefined) =>
    run?.restricted ? t(($) => $.restricted.title) : ((run && model.issueById.get(run.issue_id)?.identifier) ?? "");
  const inFlight = node.running + node.queued;

  let activity: string;
  if (current) {
    const identifier = identifierOf(current);
    activity =
      node.state === "running"
        ? [identifier, current.last_tool].filter(Boolean).join(" · ")
        : [t(($) => $.state.queued), identifier].filter(Boolean).join(" · ");
  } else if (node.state === "failed") {
    activity = [t(($) => $.state.failed), identifierOf(node.runs[0])].filter(Boolean).join(" · ");
  } else if (actor.type === "member") {
    activity = tSquads(($) => $.member_type.member);
  } else {
    const presence = actor.presence as keyof typeof PRESENCE_LABEL_KEYS | null;
    activity =
      presence && presence in PRESENCE_LABEL_KEYS
        ? tSquads(($) => $.members_tab[PRESENCE_LABEL_KEYS[presence]])
        : t(($) => $.state.idle);
  }

  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <ActorAvatar actorType={actor.type} actorId={actor.id} size="xs" showStatusDot profileLink={false} />
        <span className="min-w-0 truncate font-medium text-foreground">{actor.name}</span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn("min-w-0 truncate", ACTIVITY_CLASS[node.state])}>{activity}</span>
        {inFlight > 1 ? (
          <span
            title={t(($) => $.more, { count: inFlight - 1 })}
            className="ml-auto shrink-0 tabular-nums text-muted-foreground"
          >
            +{inFlight - 1}
          </span>
        ) : null}
      </span>
    </>
  );
}

function OutcomeNode({ node }: { node: SquadOutcomeNode }) {
  const { t } = useSquadGraphT();
  const Icon = OUTCOME_ICON[node.outcome];
  const empty = node.issues.length === 0;
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <Icon
          aria-hidden="true"
          className={cn("size-3.5 shrink-0", empty ? "text-faint-foreground" : OUTCOME_ICON_CLASS[node.outcome])}
        />
        <span className={cn("min-w-0 truncate font-medium", empty ? "text-muted-foreground" : "text-foreground")}>
          {t(($) => $.outcome[node.outcome])}
        </span>
        <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{node.issues.length}</span>
      </span>
      <span className="min-h-4 truncate tabular-nums text-muted-foreground">
        {node.issues.map((issue) => issue.identifier).join(", ")}
      </span>
    </>
  );
}

function OverflowNode({ hidden, onShowAll }: { hidden: number; onShowAll?: () => void }) {
  const { t } = useSquadGraphT();
  const label = t(($) => $.more, { count: hidden });
  const className =
    "flex h-full w-full items-center justify-center rounded-md border border-dashed text-caption text-muted-foreground";
  if (!onShowAll) return <div className={className}>{label}</div>;
  return (
    <button
      type="button"
      onClick={onShowAll}
      className={cn(className, "outline-none transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring")}
    >
      {label}
    </button>
  );
}
