import { stepsInOrder } from "./config";
import { combineRunStatus } from "./projection";
import type { FlowChainItem, HandlerRef, StepRunStatus } from "./contract";
import type {
  Network,
  NetworkEdge,
  NetworkEdgeKind,
  NetworkNode,
  NetworkOptions,
  NetworkSource,
} from "./workbench-types";

/**
 * The collaboration network as the page draws it. Which nodes exist and what
 * state each one is in come from the contract's graph (`projectCollabGraph`)
 * and the adapter's run facts; this module only names the nodes from the
 * workspace directory, places them on a fixed grid and links what the page can
 * open. Nothing here derives a run state of its own.
 */

/** The statuses the page draws, in the legend's order: the contract's `StepRunStatus`. */
export const STATUS_ORDER: readonly StepRunStatus[] = [
  "not_started",
  "unscheduled",
  "queued",
  "running",
  "waiting_human",
  "failed",
  "completed",
];

/** How a status is drawn and named. */
export const STATUS_META: Record<
  StepRunStatus,
  { label: string; ring: string; tint: string; text: string; animated: boolean }
> = {
  not_started: {
    label: "未启动",
    ring: "stroke-border",
    tint: "fill-muted/40",
    text: "text-muted-foreground",
    animated: false,
  },
  unscheduled: {
    label: "待调度",
    ring: "stroke-sky-300 dark:stroke-sky-700",
    tint: "fill-sky-500/10",
    text: "text-sky-700 dark:text-sky-300",
    animated: false,
  },
  queued: {
    label: "排队中",
    ring: "stroke-sky-400 dark:stroke-sky-600",
    tint: "fill-sky-500/15",
    text: "text-sky-700 dark:text-sky-300",
    animated: false,
  },
  running: {
    label: "运行中",
    ring: "stroke-indigo-500",
    tint: "fill-indigo-500/10",
    text: "text-indigo-600 dark:text-indigo-300",
    animated: true,
  },
  waiting_human: {
    label: "等待人工",
    ring: "stroke-amber-400 dark:stroke-amber-500",
    tint: "fill-amber-500/10",
    text: "text-amber-700 dark:text-amber-300",
    animated: false,
  },
  failed: {
    label: "失败",
    ring: "stroke-red-500",
    tint: "fill-red-500/10",
    text: "text-red-600 dark:text-red-400",
    animated: false,
  },
  completed: {
    label: "已完成",
    ring: "stroke-emerald-500 dark:stroke-emerald-600",
    tint: "fill-emerald-500/10",
    text: "text-emerald-700 dark:text-emerald-300",
    animated: false,
  },
};

/** Statuses that count as "moving": only these light up a path. */
const ACTIVE_STATUSES: readonly StepRunStatus[] = ["running", "queued"];

const ROW = 150;
const TOP = 70;
/** The columns of the network, left to right. */
const X = { person: 118, gate: 322, leader: 528, agent: 728, task: 932 };
/** At most this many sub-task chips per actor; the side panel lists the rest. */
const MAX_TASK_NODES = 4;
const TASK_PITCH = 34;
const ARTIFACT_OFFSET = 150;
const MIN_VERTICAL_GAP = 58;
/**
 * The stacked layout's centre line, with room on its left for the product and
 * sub-task chips so they never sit under the line from one step to the next.
 */
const STACKED_X = 262;
const STACKED_WIDTH = 460;
const STACKED_CHIP_X = 112;
const STACKED_PITCH = 150;
/** Extra room under a gate, whose diamond and two caption lines are taller than a round node. */
const STACKED_GATE_EXTRA = 40;

interface ActorDraft {
  node: NetworkNode;
  squadId: string | null;
}

interface ChainSlot {
  item: FlowChainItem;
  /** 0-based row of the chain item. */
  row: number;
}

function sameHandler(a: HandlerRef | null | undefined, b: HandlerRef | null | undefined): boolean {
  return Boolean(a && b && a.kind === b.kind && a.id === b.id);
}

export function leaderNodeId(agentId: string): string {
  return `actor:leader:${agentId}`;
}

/** The node id of whoever takes a step: a person, an agent, or a squad's leader. */
export function actorNodeId(handler: HandlerRef | null, leaderId: string | null): string | null {
  if (!handler) return null;
  if (handler.kind === "squad") return leaderId ? leaderNodeId(leaderId) : null;
  return `actor:${handler.kind}:${handler.id}`;
}

function edge(
  id: string,
  from: string,
  to: string,
  kind: NetworkEdgeKind,
  nodes: Map<string, NetworkNode>,
  open?: boolean,
): NetworkEdge | null {
  if (from === to || !nodes.has(from) || !nodes.has(to)) return null;
  const statuses = [nodes.get(from)?.status, nodes.get(to)?.status];
  return {
    id,
    from,
    to,
    kind,
    ...(open === undefined ? {} : { open }),
    active: statuses.some((status) => status !== undefined && ACTIVE_STATUSES.includes(status)),
  };
}

/**
 * Everything the network draws: one node per actor, gate, product and (when a
 * squad is expanded) sub-task, plus the lines between them, laid out on a
 * fixed grid. Lines only ever connect things the configuration or the run
 * facts name.
 */
export function buildNetwork(source: NetworkSource, options: NetworkOptions): Network {
  const { config, graph, snapshot, directory } = source;
  const contractNode = new Map(graph.nodes.map((node) => [node.id, node]));
  const edgeInto = new Map<string, string>();
  for (const item of graph.edges) {
    if (!edgeInto.has(item.to)) edgeInto.set(item.to, item.from);
  }
  const steps = stepsInOrder(config);
  const stepOfId = (stepId: string) => steps.find((step) => step.id === stepId);
  const leaderOfSquad = (squadId: string): string | null =>
    snapshot.squadLeaders?.[squadId] ?? directory.squads.find((squad) => squad.id === squadId)?.leaderId ?? null;
  const nameOf = (handler: HandlerRef): string =>
    handler.kind === "agent"
      ? (directory.agents.find((agent) => agent.id === handler.id)?.name ?? handler.id)
      : handler.kind === "member"
        ? (directory.members.find((member) => member.id === handler.id)?.name ?? handler.id)
        : (directory.squads.find((squad) => squad.id === handler.id)?.name ?? handler.id);
  const ownerOf = (stepId: string): string | null => {
    const handler = stepOfId(stepId)?.handler;
    return actorNodeId(handler ?? null, handler?.kind === "squad" ? leaderOfSquad(handler.id) : null);
  };

  const actors = new Map<string, ActorDraft>();
  const addActor = (
    key: string,
    kind: "member" | "agent" | "leader",
    handler: HandlerRef,
    stepId: string | null,
    squadId: string | null,
    role: string | null,
  ): NetworkNode => {
    const existing = actors.get(key);
    if (existing) {
      if (stepId && !existing.node.stepIds.includes(stepId)) existing.node.stepIds.push(stepId);
      existing.squadId = existing.squadId ?? squadId;
      existing.node.role = existing.node.role ?? role;
      return existing.node;
    }
    const node: NetworkNode = {
      id: key,
      kind,
      label: nameOf(handler),
      detail: "",
      status: "not_started",
      stepIds: stepId ? [stepId] : [],
      x: 0,
      y: 0,
      ref: "",
      handler: handler,
      actorId: handler.id,
      squadId,
      role,
    };
    actors.set(key, { node, squadId });
    return node;
  };

  const squadIds: string[] = [];
  /** The steps each squad takes, so its agents can stand for them. */
  const squadSteps = new Map<string, string[]>();
  for (const step of steps) {
    if (!step.handler) continue;
    if (step.handler.kind === "squad") {
      const leaderId = leaderOfSquad(step.handler.id);
      if (leaderId) addActor(leaderNodeId(leaderId), "leader", { kind: "agent", id: leaderId }, step.id, step.handler.id, "Leader");
      squadSteps.set(step.handler.id, [...(squadSteps.get(step.handler.id) ?? []), step.id]);
      if (!squadIds.includes(step.handler.id)) squadIds.push(step.handler.id);
      continue;
    }
    addActor(`actor:${step.handler.kind}:${step.handler.id}`, step.handler.kind, step.handler, step.id, null, null);
  }
  // The template's leader is always shown, with or without a squad to route to.
  const templateLeader = snapshot.squad?.roles.leader;
  const templateSquadId = snapshot.squad?.squad?.id ?? null;
  if (templateLeader) {
    addActor(leaderNodeId(templateLeader.id), "leader", templateLeader, null, templateSquadId, "Leader");
    if (templateSquadId && !squadIds.includes(templateSquadId)) squadIds.push(templateSquadId);
  }

  // A squad's agents stand beside their leader. People in the squad are not
  // repeated here: they already have a node when a step names them, and the
  // squad's side panel lists every member.
  for (const squadId of squadIds) {
    const squad = directory.squads.find((candidate) => candidate.id === squadId);
    const leaderId = leaderOfSquad(squadId);
    if (leaderId) addActor(leaderNodeId(leaderId), "leader", { kind: "agent", id: leaderId }, null, squadId, "Leader");
    for (const member of squad?.members ?? []) {
      if (member.kind !== "agent") continue;
      const stepIds = squadSteps.get(squadId) ?? [];
      addActor(`actor:agent:${member.id}`, "agent", { kind: "agent", id: member.id }, stepIds[0] ?? null, squadId, member.role);
    }
  }

  const chain: ChainSlot[] = graph.chain.map((item, row) => ({ item, row }));
  const rowOf = (stepId: string) => chain.find((slot) => slot.item.id === stepId)?.row ?? 0;
  const nodes = new Map<string, NetworkNode>();
  for (const actor of actors.values()) {
    const { node } = actor;
    // An actor is as busy as the steps it takes and the sub-tasks sent to it.
    node.status = combineRunStatus(
      graph.nodes.filter((item) => sameHandler(item.handler, node.handler)).map((item) => item.status),
    );
    node.ref = node.kind === "leader" ? `leader:${node.actorId}` : `step:${node.stepIds[0] ?? ""}`;
    if (node.kind === "leader") node.detail = "Leader";
    else if (node.kind === "agent") node.detail = node.role ?? "智能体";
    else node.detail = node.stepIds.map((stepId) => stepOfId(stepId)?.title ?? stepId).join("、");
    const rows = node.stepIds.map(rowOf);
    const firstRow = rows[0] ?? 0;
    if (node.kind === "member") {
      node.x = X.person;
      node.y = TOP + ROW * firstRow;
    } else if (node.kind === "leader") {
      node.x = X.leader;
      node.y = TOP + ROW * (rows.length > 0 ? rows.reduce((sum, value) => sum + value, 0) / rows.length : 0);
    } else {
      node.x = X.agent;
      node.y = actor.squadId ? 0 : TOP + ROW * firstRow;
    }
    nodes.set(node.id, node);
  }

  // Squad members fan out around their leader.
  for (const squadId of squadIds) {
    const leaderId = leaderOfSquad(squadId);
    const leader = leaderId ? nodes.get(leaderNodeId(leaderId)) : undefined;
    const members = [...actors.values()].filter((actor) => actor.squadId === squadId && actor.node.kind === "agent");
    members.forEach((member, index) => {
      member.node.y = (leader?.y ?? TOP) + (index - (members.length - 1) / 2) * ROW;
    });
  }

  for (const { item, row } of chain) {
    if (item.kind !== "gate") continue;
    nodes.set(`gate:${item.id}`, {
      id: `gate:${item.id}`,
      kind: "gate",
      label: item.title,
      detail: "",
      status: contractNode.get(`gate:${item.id}`)?.status ?? "not_started",
      stepIds: [item.id],
      x: X.gate,
      y: TOP + ROW * row,
      ref: `gate:${item.id}`,
    });
  }

  // A product hangs under whoever owns the step that produced it.
  const productsPerActor = new Map<string, number>();
  for (const artifact of graph.nodes) {
    if (artifact.kind !== "artifact" || !artifact.step) continue;
    const ownerId = ownerOf(artifact.step);
    const owner = ownerId ? nodes.get(ownerId) : undefined;
    const index = productsPerActor.get(ownerId ?? "orphan") ?? 0;
    productsPerActor.set(ownerId ?? "orphan", index + 1);
    nodes.set(artifact.id, {
      id: artifact.id,
      kind: "artifact",
      label: artifact.label,
      detail: stepOfId(artifact.step)?.title ?? artifact.step,
      status: artifact.status,
      stepIds: [artifact.step],
      x: owner?.x ?? X.gate,
      y: (owner?.y ?? TOP) + ARTIFACT_OFFSET + index * TASK_PITCH,
      ref: artifact.id,
      href: snapshot.docHref(artifact.docId),
    });
  }

  // Sub-task chips sit beside the squad member they are assigned to, or
  // beside the leader when the task names nobody in the squad.
  const tasksPerActor = new Map<string, NetworkNode[]>();
  for (const task of graph.nodes) {
    if (task.kind !== "task") continue;
    const from = edgeInto.get(task.id) ?? "";
    const owner =
      from.startsWith("leader:")
        ? nodes.get(leaderNodeId(from.slice("leader:".length)))
        : from.startsWith("step:")
          ? nodes.get(ownerOf(from.slice("step:".length)) ?? "")
          : undefined;
    if (!owner) continue;
    // The leader's sub-tasks are what "展开子任务" unfolds; a step's own show.
    if (from.startsWith("leader:") && owner.squadId && !options.expandedSquads.includes(owner.squadId)) continue;
    const link = snapshot.taskLinks[task.id.slice("task:".length)];
    tasksPerActor.set(owner.id, [...(tasksPerActor.get(owner.id) ?? []), {
      id: task.id,
      kind: "task",
      label: task.label,
      detail: link?.identifier ?? "",
      status: task.status,
      stepIds: task.step ? [task.step] : [],
      x: X.task,
      y: owner.y,
      ref: task.id,
      href: link?.href ?? null,
      actorId: owner.actorId,
    }]);
  }

  const edges: NetworkEdge[] = [];
  const push = (candidate: NetworkEdge | null) => {
    if (candidate) edges.push(candidate);
  };
  const chainOwner = (slot: ChainSlot): string | null =>
    slot.item.kind === "gate" ? `gate:${slot.item.id}` : ownerOf(slot.item.id);

  // The chain itself: each step hands over to the next one.
  for (let index = 1; index < chain.length; index += 1) {
    const from = chainOwner(chain[index - 1]!);
    const to = chainOwner(chain[index]!);
    if (from && to) push(edge(`flow:${index}`, from, to, "flow", nodes));
  }

  // The leader hands work to the squad's agents. A line is a handoff only
  // when a run of the squad says so; otherwise it is a membership link.
  for (const squadId of squadIds) {
    const leaderId = leaderOfSquad(squadId);
    if (!leaderId) continue;
    for (const member of actors.values()) {
      if (member.squadId !== squadId || member.node.kind !== "agent") continue;
      const real = snapshot.handoffs.some(
        (fact) =>
          fact.squad_id === squadId &&
          fact.from_agent_id === leaderId &&
          fact.to_agent_id === member.node.actorId,
      );
      push(edge(`squad:${squadId}:${member.node.id}`, leaderNodeId(leaderId), member.node.id, real ? "handoff" : "link", nodes));
    }
  }
  // Handoffs that do not start at the leader (agent to agent).
  const actorByAgent = (agentId: string) =>
    [...actors.values()].find((actor) => actor.node.actorId === agentId)?.node;
  for (const fact of snapshot.handoffs) {
    if (fact.from_agent_id === leaderOfSquad(fact.squad_id)) continue;
    const from = actorByAgent(fact.from_agent_id);
    const to = actorByAgent(fact.to_agent_id);
    if (!from || !to) continue;
    const id = `handoff:${fact.task_id}`;
    if (edges.some((item) => item.id === id)) continue;
    push(edge(id, from.id, to.id, "handoff", nodes));
  }

  // A return sends the work back to whoever owns the earlier step.
  for (const item of graph.edges) {
    if (item.kind !== "return") continue;
    const from = item.from.startsWith("step:") ? ownerOf(item.from.slice("step:".length)) : null;
    const to = item.to.startsWith("step:") ? ownerOf(item.to.slice("step:".length)) : null;
    if (from && to) push(edge(`return:${item.from}>${item.to}`, from, to, "return", nodes, item.open));
  }

  for (const node of nodes.values()) {
    if (node.kind === "artifact") {
      const owner = ownerOf(node.stepIds[0] ?? "");
      if (owner) push(edge(`produce:${node.id}`, owner, node.id, "produce", nodes));
    }
  }
  for (const [ownerId, tasks] of tasksPerActor) {
    const shown = tasks.slice(0, MAX_TASK_NODES);
    const owner = nodes.get(ownerId);
    // The squad's chips sit in the task column beside their owner. A person's
    // own chips hang under the person, so their line never crosses the squad.
    const beside = (owner?.x ?? 0) >= X.leader;
    shown.forEach((task, index) => {
      if (beside) task.y = (owner?.y ?? TOP) + (index - (shown.length - 1) / 2) * TASK_PITCH;
      else {
        task.x = owner?.x ?? X.gate;
        task.y =
          (owner?.y ?? TOP) +
          ARTIFACT_OFFSET +
          (productsPerActor.get(ownerId) ?? 0) * TASK_PITCH +
          index * TASK_PITCH +
          TASK_PITCH;
      }
      nodes.set(task.id, task);
    });
    for (const task of shown) push(edge(`task:${task.id.slice("task:".length)}`, ownerId, task.id, "task", nodes));
  }

  // Within a column, anything too close to the node above it moves down, so
  // two things never share a spot.
  const byColumn = new Map<number, NetworkNode[]>();
  for (const node of nodes.values()) {
    if (node.kind === "task") continue;
    byColumn.set(node.x, [...(byColumn.get(node.x) ?? []), node]);
  }
  for (const column of byColumn.values()) {
    column.sort((a, b) => a.y - b.y);
    for (let index = 1; index < column.length; index += 1) {
      const above = column[index - 1]!;
      const node = column[index]!;
      if (node.y - above.y < MIN_VERTICAL_GAP) node.y = above.y + MIN_VERTICAL_GAP;
    }
  }

  const expanded = options.expandedSquads.length > 0;
  let width = expanded ? X.task + 208 : X.agent + 176;
  let lowest = Math.max(...[...nodes.values()].map((node) => node.y), TOP);
  // Reading order: top to bottom, then left to right, so the list a screen
  // reader walks matches the drawing.
  const drawn = [...nodes.values()].sort((a, b) => a.y - b.y || a.x - b.x);
  if (options.layout === "stacked") {
    // The same nodes dropped onto one centre line.
    let y = TOP;
    drawn.forEach((node) => {
      const chip = node.kind === "artifact" || node.kind === "task";
      node.x = chip ? STACKED_CHIP_X : STACKED_X;
      node.y = y;
      y += STACKED_PITCH + (node.kind === "gate" ? STACKED_GATE_EXTRA : 0);
    });
    width = STACKED_WIDTH;
    lowest = drawn.length > 0 ? drawn[drawn.length - 1]!.y : TOP;
  }
  return { nodes: drawn, edges, width, height: lowest + 112 };
}
