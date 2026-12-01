"use client";

import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { CircleCheck, Crown, Eye, Hourglass, Lock, TriangleAlert, Users, type IconComponent } from "@multica/ui/icons";
import { UI_EASE_OUT, UI_MOTION_DURATION } from "@multica/ui/lib/motion";
import { cn } from "@multica/ui/lib/utils";
import { useReducedMotion } from "@multica/core/appearance";
import { useActorName } from "@multica/core/workspace/hooks";
import { ActorAvatar } from "../common/actor-avatar";
import { useT } from "../i18n";
import { useRunAnimationVisibility } from "../issues/components/use-run-comment-motion";
import {
  NO_REQUESTER,
  NO_SQUAD,
  type CollaborationIndex,
  type FlowAgentNode,
  type FlowColumnKey,
  type FlowIssueNode,
  type FlowMemberNode,
  type FlowModel,
  type FlowNode,
  type FlowOutcomeNode,
  type FlowRequesterNode,
  type FlowRestrictedNode,
  type FlowSquadNode,
  type FlowState,
  type OutcomeKey,
} from "./boards-model";
import { BoardStatusIcon } from "./flow-detail";
import { layoutFlow, type FlowSize, type PlacedFlowEdge } from "./flow-layout";
import { useBoardsT } from "./i18n";
import { RequesterMark } from "./requester-mark";

/** The workspace boards have the page's whole width. */
export const FLOW_SIZE: FlowSize = {
  nodeWidth: 172,
  nodeHeight: 56,
  gapX: 76,
  gapY: 10,
  marginLeft: 0,
  headerHeight: 24,
  groupLabelHeight: 22,
  groupGap: 22,
};

/** One squad's run graph: four columns with room for whole titles, narrowed to fit where there is less. */
export const SQUAD_FLOW_SIZE: FlowSize = {
  nodeWidth: 196,
  nodeHeight: 56,
  gapX: 56,
  gapY: 12,
  marginLeft: 20,
  headerHeight: 24,
  groupLabelHeight: 0,
  groupGap: 0,
};

const EDGE_CLASS: Record<PlacedFlowEdge["state"], string> = {
  running: "text-brand",
  queued: "text-warning",
  failed: "text-destructive",
  done: "text-faint-foreground",
};

const EDGE_DASH: Record<PlacedFlowEdge["state"], string | undefined> = {
  running: "6 4",
  queued: "2 4",
  failed: undefined,
  done: undefined,
};

/** One dash period of a running edge, so the loop has no seam. */
const FLOW_PERIOD = 10;
const FLOW_MS = 600;

const NODE_CLASS: Record<FlowState, string> = {
  running: "border-brand/50 bg-background shadow-sm",
  queued: "border-dashed bg-background",
  failed: "border-destructive/60 bg-background",
  done: "bg-muted/40",
  idle: "bg-background",
};

const ACTIVITY_CLASS: Record<FlowState, string> = {
  running: "text-brand",
  queued: "text-muted-foreground",
  failed: "text-destructive",
  done: "text-muted-foreground",
  idle: "text-muted-foreground",
};

const OUTCOME_ICON: Record<OutcomeKey, IconComponent> = {
  review: Eye,
  done: CircleCheck,
  attention: TriangleAlert,
};

const OUTCOME_ICON_CLASS: Record<OutcomeKey, string> = {
  review: "text-warning",
  done: "text-success",
  attention: "text-destructive",
};

const LEGEND = [
  ["running", "border-brand border-dashed"],
  ["queued", "border-warning border-dotted"],
  ["done", "border-faint-foreground"],
  ["failed", "border-destructive"],
] as const;

const PRESENCE_LABEL_KEYS = {
  idle: "status_idle",
  offline: "status_offline",
  unstable: "status_unstable",
  archived: "status_archived",
} as const;

const noSquadName = () => null;

/**
 * A flow model on its fixed columns. Nodes are buttons that select; `lit`
 * says which nodes and edges a selection or a filter keeps at full strength.
 * Positions and edge shapes tween when the data moves them.
 */
export function FlowCanvas({
  model,
  index,
  size = FLOW_SIZE,
  lit,
  focused,
  selected,
  onSelect,
  onHover,
  onShowAll,
  squadName = noSquadName,
}: {
  model: FlowModel;
  index: CollaborationIndex;
  size?: FlowSize;
  lit: { nodes: Set<string>; edges: Set<string> };
  /** A node is picked or pointed at, or a filter is on, so `lit` is a part of the picture. */
  focused: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
  /** Pointing at a node previews what picking it would light. */
  onHover: (id: string | null) => void;
  /** Makes the "more" node a button that shows the issues folded into it. */
  onShowAll?: () => void;
  /** A squad's name, or null when the squad list does not know it. */
  squadName?: (squadId: string) => string | null;
}) {
  const { t } = useBoardsT();
  const reduced = useReducedMotion();
  const { ref, visible } = useRunAnimationVisibility<HTMLDivElement>();
  const layout = useMemo(() => layoutFlow(model, size), [model, size]);
  const nodes = useMemo(() => new Map(model.nodes.map((node) => [node.id, node])), [model]);
  const nameOfSquad = (squadId: string) =>
    squadId === NO_SQUAD ? t(($) => $.no_squad) : (squadName(squadId) ?? t(($) => $.unknown_squad));

  const move = { duration: reduced ? 0 : UI_MOTION_DURATION.standard, ease: UI_EASE_OUT };
  const fade = { duration: reduced ? 0 : UI_MOTION_DURATION.fast, ease: UI_EASE_OUT };
  const flowing = visible && !reduced;
  const columnTitle = (key: FlowColumnKey) =>
    key === "issues" ? t(($) => $.detail.issues) : key === "leader" ? t(($) => $.leader) : t(($) => $.columns[key]);

  return (
    // The height follows the nodes on their curve, so what is under the canvas
    // moves with a column that grows or folds instead of jumping. The width
    // does not: it is fitted to a measured room, and would chase it.
    <div
      ref={ref}
      className="relative transition-[height] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
      style={{ width: layout.width, height: layout.height }}
    >
      {model.columns.map((key, column) => (
        <div
          key={key}
          className="absolute top-0 truncate text-caption font-medium text-muted-foreground"
          style={{ left: layout.columns[column], width: size.nodeWidth }}
        >
          {columnTitle(key)}
        </div>
      ))}
      {layout.groups.map((group) => (
        <motion.div
          key={group.key}
          data-group={group.key}
          className="absolute top-0 left-0 flex items-end gap-1.5 truncate pb-1.5 text-caption text-muted-foreground"
          style={{ width: size.nodeWidth, height: size.groupLabelHeight }}
          initial={false}
          animate={{ x: group.x, y: group.y }}
          transition={move}
        >
          <Users aria-hidden="true" className="size-3 shrink-0" />
          <span className="min-w-0 truncate">{nameOfSquad(group.key)}</span>
        </motion.div>
      ))}
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        width={layout.width}
        height={layout.height}
      >
        <AnimatePresence initial={false}>
          {layout.edges.map((edge) => {
            // A hand-off edge counts hand-offs and the others their issues;
            // a blocker edge is always between exactly two.
            const count = edge.kind === "handoff" ? edge.handoffs : edge.kind === "blocker" ? 0 : edge.issues.length;
            // Where work ended up is the quietest fact on the picture: at
            // rest its lines stand back, so who handed to whom reads first.
            const strength = !lit.edges.has(edge.id) ? 0.15 : focused || edge.kind !== "outcome" ? 1 : 0.4;
            return (
              <motion.g
                key={edge.id}
                data-edge={edge.kind}
                data-state={edge.state}
                data-lit={lit.edges.has(edge.id)}
                className={EDGE_CLASS[edge.state]}
                initial={{ opacity: 0 }}
                animate={{ opacity: strength }}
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
                {count > 1 ? (
                  <motion.g initial={false} animate={{ x: edge.mid.x, y: edge.mid.y }} transition={move}>
                    <circle r={8} className="fill-card" stroke="currentColor" strokeWidth={1} />
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      className="fill-foreground text-micro font-medium tabular-nums"
                    >
                      {count}
                    </text>
                  </motion.g>
                ) : null}
              </motion.g>
            );
          })}
        </AnimatePresence>
      </svg>
      <ul className="absolute inset-0 m-0 list-none p-0">
        <AnimatePresence initial={false}>
          {layout.nodes.map((placed) => {
            const node = nodes.get(placed.id)!;
            return (
              <NodeShell
                key={node.id}
                node={node}
                lit={lit.nodes.has(node.id)}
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
                    onPointerEnter={() => onHover(node.id)}
                    onPointerLeave={() => onHover(null)}
                    className={cn(
                      "flex h-full w-full flex-col justify-center gap-0.5 rounded-md border px-2.5 text-left text-caption outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring",
                      NODE_CLASS[node.state],
                      node.kind === "restricted" && "bg-muted/40",
                      selected === node.id && "border-solid border-foreground ring-1 ring-foreground",
                    )}
                  >
                    {node.kind === "requester" ? <RequesterNode node={node} /> : null}
                    {node.kind === "issue" ? <IssueNode node={node} /> : null}
                    {node.kind === "restricted" ? <RestrictedNode node={node} /> : null}
                    {node.kind === "agent" ? <AgentNode node={node} index={index} /> : null}
                    {node.kind === "member" ? <MemberNode node={node} /> : null}
                    {node.kind === "squad" ? <SquadNode node={node} name={nameOfSquad(node.squadId)} /> : null}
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

/** What an edge's line says about the work on it, and anything else the row under a canvas holds. */
export function FlowLegend({ children }: { children?: ReactNode }) {
  const { t } = useBoardsT();
  return (
    <div data-legend className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-muted-foreground">
      {LEGEND.map(([state, line]) => (
        <span key={state} className="flex items-center gap-1.5">
          <span aria-hidden="true" className={cn("w-5 border-t-2", line)} />
          {t(($) => $.state[state])}
        </span>
      ))}
      {children}
    </div>
  );
}

type Tween = { duration: number; ease: typeof UI_EASE_OUT };

/**
 * The line of an edge. Its shape tweens; a running edge's dashes also drift
 * toward the target for as long as the canvas is on screen.
 */
function EdgePath({ edge, flowing, transition }: { edge: PlacedFlowEdge; flowing: boolean; transition: Tween }) {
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
  node: FlowNode;
  lit: boolean;
  x: number;
  y: number;
  size: FlowSize;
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

function RequesterNode({ node }: { node: FlowRequesterNode }) {
  const { t } = useBoardsT();
  const { getActorName } = useActorName();
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <RequesterMark requester={node.requester} />
        <span className="min-w-0 truncate font-medium text-foreground">
          {node.requester === NO_REQUESTER ? t(($) => $.automation) : getActorName("member", node.requester)}
        </span>
      </span>
      <span className="truncate tabular-nums text-muted-foreground">
        {t(($) => $.counts.issues, { count: node.issues.length })}
      </span>
    </>
  );
}

function IssueNode({ node }: { node: FlowIssueNode }) {
  const { t } = useBoardsT();
  const { issue } = node;
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <BoardStatusIcon status={issue.status} />
        <span className="min-w-0 truncate tabular-nums text-muted-foreground">{issue.identifier}</span>
        {node.waiting ? (
          <Hourglass aria-label={t(($) => $.state.waiting)} className="size-3 shrink-0 text-muted-foreground" />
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
function RestrictedNode({ node }: { node: FlowRestrictedNode }) {
  const { t } = useBoardsT();
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <Lock aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{t(($) => $.restricted_issues.title)}</span>
      </span>
      <span className="truncate tabular-nums text-muted-foreground">
        {t(($) => $.counts.runs, { count: node.runs.length })}
      </span>
    </>
  );
}

function OverflowNode({ hidden, onShowAll }: { hidden: number; onShowAll?: () => void }) {
  const { t } = useBoardsT();
  const label = t(($) => $.counts.more, { count: hidden });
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

function MemberNode({ node }: { node: FlowMemberNode }) {
  const { t } = useT("squads");
  const { getActorName } = useActorName();
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <ActorAvatar actorType="member" actorId={node.memberId} size="xs" showStatusDot profileLink={false} />
        <span className="min-w-0 truncate font-medium text-foreground">{getActorName("member", node.memberId)}</span>
      </span>
      <span className="truncate text-muted-foreground">{t(($) => $.member_type.member)}</span>
    </>
  );
}

function AgentNode({ node, index }: { node: FlowAgentNode; index: CollaborationIndex }) {
  const { t } = useBoardsT();
  const { t: tSquads } = useT("squads");
  const { getActorName } = useActorName();
  const { current } = node;
  /** What a run is on: the issue's identifier, or that it may not be named. */
  const identifierOf = (run: FlowAgentNode["current"]) =>
    run?.restricted ? t(($) => $.restricted) : ((run && index.issueById.get(run.issue_id)?.identifier) ?? "");
  const inFlight = node.running + node.queued;

  let activity: string;
  if (current) {
    const identifier = identifierOf(current);
    activity =
      node.state === "running"
        ? [identifier, current.last_tool].filter(Boolean).join(" · ")
        : [t(($) => $.state.queued), identifier].filter(Boolean).join(" · ");
  } else if (node.state === "failed") {
    activity = [t(($) => $.state.failed), identifierOf(node.runs[0] ?? null)].filter(Boolean).join(" · ");
  } else if (node.roster) {
    // On its squad's graph an agent at rest says whether it could take work.
    const presence = node.roster.presence;
    const known = presence !== null && presence in PRESENCE_LABEL_KEYS ? (presence as keyof typeof PRESENCE_LABEL_KEYS) : "idle";
    activity = tSquads(($) => $.members_tab[PRESENCE_LABEL_KEYS[known]]);
  } else {
    activity = t(($) => $.counts.runs, { count: node.runs.length });
  }

  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <ActorAvatar actorType="agent" actorId={node.agentId} size="xs" showStatusDot profileLink={false} />
        <span className="min-w-0 truncate font-medium text-foreground">{getActorName("agent", node.agentId)}</span>
        {node.leader ? (
          <Crown aria-label={t(($) => $.leader)} className="size-3 shrink-0 text-muted-foreground" />
        ) : null}
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn("min-w-0 truncate", ACTIVITY_CLASS[node.state])}>{activity}</span>
        {inFlight > 1 ? (
          <span
            title={t(($) => $.counts.more, { count: inFlight - 1 })}
            className="ml-auto shrink-0 tabular-nums text-muted-foreground"
          >
            +{inFlight - 1}
          </span>
        ) : null}
      </span>
    </>
  );
}

function SquadNode({ node, name }: { node: FlowSquadNode; name: string }) {
  const { t } = useBoardsT();
  const activity =
    node.running > 0
      ? t(($) => $.counts.running, { count: node.running })
      : node.queued > 0
        ? t(($) => $.counts.queued, { count: node.queued })
        : t(($) => $.counts.runs, { count: node.runs.length });
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <Users aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium text-foreground">{name}</span>
        <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
          {t(($) => $.counts.agents, { count: node.agents.length })}
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn("min-w-0 truncate", ACTIVITY_CLASS[node.running > 0 ? "running" : "idle"])}>{activity}</span>
        {node.attention > 0 ? (
          <span className="ml-auto shrink-0 tabular-nums text-destructive">
            {t(($) => $.counts.attention, { count: node.attention })}
          </span>
        ) : null}
      </span>
    </>
  );
}

function OutcomeNode({ node }: { node: FlowOutcomeNode }) {
  const { t } = useBoardsT();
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
