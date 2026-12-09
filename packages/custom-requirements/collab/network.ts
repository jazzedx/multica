import type {
  CollabDirectory,
  CollabEdge,
  CollabEdgeKind,
  CollabFlowConfig,
  CollabNode,
  CollabNodeKind,
  CollabSnapshot,
  CollabStatus,
  CollabStepConfig,
  CollabStepRuntime,
} from "./types";

/** How a status is drawn and named; the page has exactly these eight. */
export const STATUS_META: Record<
  CollabStatus,
  { label: string; ring: string; tint: string; text: string; animated: boolean }
> = {
  idle: { label: "未启动", ring: "stroke-border", tint: "fill-muted/40", text: "text-muted-foreground", animated: false },
  pending: {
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
  returned: {
    label: "已退回",
    ring: "stroke-rose-400 dark:stroke-rose-500",
    tint: "fill-rose-500/10",
    text: "text-rose-600 dark:text-rose-300",
    animated: false,
  },
  done: {
    label: "已完成",
    ring: "stroke-emerald-500 dark:stroke-emerald-600",
    tint: "fill-emerald-500/10",
    text: "text-emerald-700 dark:text-emerald-300",
    animated: false,
  },
};

/** Statuses that count as "moving": only these light up a path. */
const ACTIVE_STATUSES: readonly CollabStatus[] = ["running", "queued"];

// A failure is the loudest thing on a node that owns several steps, then a
// return, then live work; a finished step never outshouts one still moving.
const RANK: Record<CollabStatus, number> = {
  idle: 0,
  done: 1,
  pending: 2,
  waiting_human: 3,
  queued: 4,
  running: 5,
  returned: 6,
  failed: 7,
};

export function loudestStatus(statuses: readonly CollabStatus[]): CollabStatus {
  let loudest: CollabStatus = "idle";
  for (const status of statuses) {
    if (RANK[status] > RANK[loudest]) loudest = status;
  }
  return loudest;
}

export function stepOf(config: CollabFlowConfig, stepId: string): CollabStepConfig | undefined {
  return config.steps.find((step) => step.id === stepId);
}

/** 1-based position of a step in the chain. */
export function stepOrder(config: CollabFlowConfig, stepId: string): number {
  const index = config.steps.findIndex((step) => step.id === stepId);
  return index < 0 ? 1 : index + 1;
}

/** The gate that reviews a work step's product, if the chain has one. */
export function followingGate(config: CollabFlowConfig, workStepId: string): CollabStepConfig | undefined {
  return config.steps.find((step) => step.kind === "gate" && step.after === workStepId);
}

function runtimeOf(snapshot: CollabSnapshot, stepId: string): CollabStepRuntime {
  return snapshot.steps[stepId] ?? { stepId, status: "idle", runs: [], tasks: [], dispatched: false };
}

/**
 * Where a step stands, from facts only. A finished run is not a finished
 * step: the step waits for a person to accept its product (or for the gate
 * that follows), and a failed run stops the path.
 */
export function stepStatus(step: CollabStepConfig, config: CollabFlowConfig, snapshot: CollabSnapshot): CollabStatus {
  const decision = snapshot.gates[step.id]?.decision ?? null;
  if (step.kind === "gate") {
    if (decision === "approve") return "done";
    if (decision === "return") return "returned";
    const upstream = step.after ? stepOf(config, step.after) : undefined;
    if (!upstream) return "idle";
    const upstreamStatus = stepStatus(upstream, config, snapshot);
    return upstreamStatus === "waiting_human" || upstreamStatus === "done" ? "waiting_human" : "idle";
  }

  const runtime = runtimeOf(snapshot, step.id);
  if (runtime.runs.some((run) => run.state === "running")) return "running";
  if (runtime.runs.some((run) => run.state === "queued")) return "queued";
  const terminal = [...runtime.runs].reverse().find((run) => run.state === "completed" || run.state === "failed");
  if (terminal?.state === "failed") return "failed";

  const gate = followingGate(config, step.id);
  const approved = gate ? snapshot.gates[gate.id]?.decision === "approve" : false;
  if (snapshot.artifacts.some((artifact) => artifact.stepId === step.id)) {
    return gate && !approved ? "waiting_human" : "done";
  }
  if (terminal?.state === "completed") return "waiting_human";

  const tasks = runtime.tasks.filter((task) => task.state !== "cancelled");
  if (tasks.some((task) => task.state === "in_progress")) return "running";
  if (tasks.length > 0) {
    return tasks.every((task) => task.state === "done") ? "waiting_human" : "pending";
  }
  return runtime.dispatched ? "pending" : "idle";
}

/** The first step that is not finished, i.e. where the flow stands. */
export function currentStepId(config: CollabFlowConfig, snapshot: CollabSnapshot): string | null {
  const current = config.steps.find((step) => {
    const status = stepStatus(step, config, snapshot);
    return status !== "done";
  });
  return current?.id ?? null;
}

const ROW = 150;
const TOP = 70;
/** The columns of the network, left to right. */
const X = { person: 118, gate: 322, leader: 528, agent: 728, task: 932 };
/** At most this many sub-task chips per member; the side panel lists the rest. */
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
  node: CollabNode;
  /** The actor's platform id (agent or member), used to match runs and handoffs. */
  actorId: string;
  squadId: string | null;
  role: string | null;
}

function agentName(directory: CollabDirectory, id: string): string | null {
  return directory.agents.find((agent) => agent.id === id)?.name ?? null;
}

function edge(
  id: string,
  from: string,
  to: string,
  kind: CollabEdgeKind,
  nodes: Map<string, CollabNode>,
  label: string | null = null,
): CollabEdge | null {
  if (from === to || !nodes.has(from) || !nodes.has(to)) return null;
  const endpoints = [nodes.get(from)?.status, nodes.get(to)?.status];
  return {
    id,
    from,
    to,
    kind,
    label,
    active: endpoints.some((status) => status !== undefined && ACTIVE_STATUSES.includes(status)),
  };
}

/**
 * The node id of whoever owns a step: a person, an agent, a squad's leader,
 * or the gate itself.
 */
export function stepNodeId(step: CollabStepConfig): string | null {
  if (step.kind === "gate") return `gate:${step.id}`;
  if (!step.handler) return null;
  if (step.handler.kind === "squad") return `actor:leader:${step.handler.id}`;
  return `actor:${step.handler.kind}:${step.handler.id}`;
}

export interface NetworkOptions {
  expandedSquads: readonly string[];
  /**
   * `wide` lays the network out across columns for a desktop; `stacked` puts
   * the same nodes one under another so a phone reads it without scrolling
   * sideways.
   */
  layout?: "wide" | "stacked";
}

/**
 * Everything the network draws: one node per actor, gate, product and (when
 * expanded) sub-task, plus the lines between them, laid out on a fixed grid.
 * Lines only ever connect things the configuration or the snapshot names.
 */
export function buildNetwork(
  config: CollabFlowConfig,
  snapshot: CollabSnapshot,
  directory: CollabDirectory,
  options: NetworkOptions,
): { nodes: CollabNode[]; edges: CollabEdge[]; width: number; height: number } {
  const statusOf = (stepId: string): CollabStatus =>
    stepStatus(stepOf(config, stepId)!, config, snapshot);

  const actors = new Map<string, ActorDraft>();
  const addActor = (
    key: string,
    kind: CollabNodeKind,
    actorId: string,
    name: string,
    stepId: string,
    squadId: string | null,
    role: string | null,
  ) => {
    const existing = actors.get(key);
    if (existing) {
      if (!existing.node.stepIds.includes(stepId)) existing.node.stepIds.push(stepId);
      return;
    }
    actors.set(key, {
      node: { id: key, kind, label: name, detail: "", status: "idle", stepIds: [stepId], x: 0, y: 0, actorId, squadId, role },
      actorId,
      squadId,
      role,
    });
  };

  const squadIds: string[] = [];
  for (const step of config.steps) {
    if (step.kind === "gate" || !step.handler) continue;
    if (step.handler.kind === "squad") {
      const squad = directory.squads.find((candidate) => candidate.id === step.handler?.id);
      const leaderName = squad ? agentName(directory, squad.leaderId) : null;
      addActor(
        `actor:leader:${step.handler.id}`,
        "leader",
        squad?.leaderId ?? step.handler.id,
        leaderName ?? step.handler.name,
        step.id,
        step.handler.id,
        "Leader",
      );
      if (!squadIds.includes(step.handler.id)) squadIds.push(step.handler.id);
      continue;
    }
    addActor(`actor:${step.handler.kind}:${step.handler.id}`, step.handler.kind, step.handler.id, step.handler.name, step.id, null, null);
  }

  // A squad's agents stand beside their leader. People in the squad are not
  // repeated here: they already have a node when a step names them, and the
  // squad's side panel lists every member.
  for (const squadId of squadIds) {
    const squad = directory.squads.find((candidate) => candidate.id === squadId);
    for (const member of squad?.members ?? []) {
      if (member.kind !== "agent") continue;
      const key = `actor:agent:${member.id}`;
      const name = agentName(directory, member.id) ?? member.id;
      const squadSteps = config.steps
        .filter((step) => step.handler?.kind === "squad" && step.handler.id === squadId)
        .map((step) => step.id);
      const existing = actors.get(key);
      if (existing) {
        existing.squadId = squadId;
        existing.role = existing.role ?? member.role;
        for (const stepId of squadSteps) {
          if (!existing.node.stepIds.includes(stepId)) existing.node.stepIds.push(stepId);
        }
      } else {
        const first = squadSteps[0] ?? "";
        actors.set(key, {
          node: {
            id: key,
            kind: "agent",
            label: name,
            detail: "",
            status: "idle",
            stepIds: first ? [first] : [],
            x: 0,
            y: 0,
            actorId: member.id,
            squadId,
            role: member.role,
          },
          actorId: member.id,
          squadId,
          role: member.role,
        });
        for (const stepId of squadSteps.slice(1)) actors.get(key)!.node.stepIds.push(stepId);
      }
    }
  }

  const nodes = new Map<string, CollabNode>();
  const orderedSteps = config.steps.map((step) => step.id);

  for (const actor of actors.values()) {
    const { node } = actor;
    node.status = loudestStatus(node.stepIds.map(statusOf));
    // A squad member lights up for its own runs only: while one agent runs,
    // the others wait their turn instead of borrowing its activity.
    if (node.kind === "agent" && actor.squadId) {
      const own = node.stepIds
        .flatMap((stepId) => runtimeOf(snapshot, stepId).runs)
        .filter((run) => run.actorId === node.actorId);
      const latest = [...own].reverse().find((run) => run.state === "completed" || run.state === "failed");
      node.status = own.some((run) => run.state === "running")
        ? "running"
        : own.some((run) => run.state === "queued")
          ? "queued"
          : latest?.state === "failed"
            ? "failed"
            : own.length > 0
              ? "waiting_human"
              : node.status === "idle"
                ? "idle"
                : "pending";
    }
    if (node.kind === "leader") node.detail = "Leader";
    else if (node.kind === "agent") node.detail = actor.role ?? "智能体";
    else node.detail = node.stepIds.map((stepId) => stepOf(config, stepId)?.title).join("、");
    const rows = node.stepIds.map((stepId) => orderedSteps.indexOf(stepId)).filter((row) => row >= 0);
    const firstRow = rows[0] ?? 0;
    if (node.kind === "member") {
      node.x = X.person;
      node.y = TOP + ROW * firstRow;
    } else if (node.kind === "leader") {
      node.x = X.leader;
      const row = rows.length > 0 ? rows.reduce((sum, value) => sum + value, 0) / rows.length : 0;
      node.y = TOP + ROW * row;
    } else {
      node.x = X.agent;
      node.y = actor.squadId ? 0 : TOP + ROW * firstRow;
    }
    nodes.set(node.id, node);
  }

  // Squad members fan out around their leader.
  for (const squadId of squadIds) {
    const leader = nodes.get(`actor:leader:${squadId}`);
    const members = [...actors.values()].filter((actor) => actor.squadId === squadId && actor.node.kind === "agent");
    members.forEach((member, index) => {
      member.node.y = (leader?.y ?? TOP) + (index - (members.length - 1) / 2) * ROW;
    });
  }

  for (const step of config.steps) {
    if (step.kind !== "gate") continue;
    const row = orderedSteps.indexOf(step.id);
    nodes.set(`gate:${step.id}`, {
      id: `gate:${step.id}`,
      kind: "gate",
      label: step.title,
      detail: step.handler ? step.handler.name : "",
      status: statusOf(step.id),
      stepIds: [step.id],
      x: X.gate,
      y: TOP + ROW * Math.max(row, 0),
    });
  }

  // A product hangs under whoever owns the step that produced it.
  const perActor = new Map<string, number>();
  for (const artifact of snapshot.artifacts) {
    const step = stepOf(config, artifact.stepId);
    const ownerId = step ? stepNodeId(step) : null;
    const owner = ownerId ? nodes.get(ownerId) : undefined;
    const key = ownerId ?? "orphan";
    const index = perActor.get(key) ?? 0;
    perActor.set(key, index + 1);
    nodes.set(`artifact:${artifact.id}`, {
      id: `artifact:${artifact.id}`,
      kind: "artifact",
      label: artifact.title,
      detail: step?.title ?? "",
      status: step ? statusOf(step.id) : "idle",
      stepIds: step ? [step.id] : [],
      x: owner?.x ?? X.gate,
      y: (owner?.y ?? TOP) + ARTIFACT_OFFSET + index * TASK_PITCH,
      href: artifact.href,
    });
  }

  if (options.expandedSquads.length > 0) {
    // Sub-task chips sit beside the squad member they are assigned to, or
    // beside the leader when the task names nobody in the squad.
    const groups = new Map<string, { ownerY: number; tasks: CollabNode[] }>();
    for (const squadId of options.expandedSquads) {
      const leader = nodes.get(`actor:leader:${squadId}`);
      for (const step of config.steps) {
        if (step.handler?.kind !== "squad" || step.handler.id !== squadId) continue;
        for (const task of runtimeOf(snapshot, step.id).tasks) {
          const owner =
            [...actors.values()].find(
              (actor) => actor.squadId === squadId && actor.actorId === task.assigneeId,
            )?.node ?? leader;
          if (!owner) continue;
          const group = groups.get(owner.id) ?? { ownerY: owner.y, tasks: [] };
          group.tasks.push({
            id: `task:${task.id}`,
            kind: "task",
            label: task.title,
            detail: task.identifier,
            status: TASK_STATE_STATUS[task.state] ?? "idle",
            stepIds: [step.id],
            x: X.task,
            y: 0,
            href: task.href,
            actorId: owner.actorId,
          });
          groups.set(owner.id, group);
        }
      }
    }
    for (const group of groups.values()) {
      const shown = group.tasks.slice(0, MAX_TASK_NODES);
      shown.forEach((task, index) => {
        task.y = group.ownerY + (index - (shown.length - 1) / 2) * TASK_PITCH;
        nodes.set(task.id, task);
      });
    }
  }

  // Two things never share a spot: within a column, anything too close to the
  // node above it moves down.
  const byColumn = new Map<number, CollabNode[]>();
  for (const node of nodes.values()) {
    if (node.kind === "task") continue;
    const column = byColumn.get(node.x) ?? [];
    column.push(node);
    byColumn.set(node.x, column);
  }
  for (const column of byColumn.values()) {
    column.sort((a, b) => a.y - b.y);
    for (let index = 1; index < column.length; index += 1) {
      const above = column[index - 1]!;
      const node = column[index]!;
      if (node.y - above.y < MIN_VERTICAL_GAP) node.y = above.y + MIN_VERTICAL_GAP;
    }
  }

  const edges: CollabEdge[] = [];
  const push = (candidate: CollabEdge | null) => {
    if (candidate) edges.push(candidate);
  };

  // The chain itself: each step hands over to the next one.
  for (let index = 1; index < config.steps.length; index += 1) {
    const from = stepNodeId(config.steps[index - 1]!);
    const to = stepNodeId(config.steps[index]!);
    if (from && to) push(edge(`flow:${index}`, from, to, "flow", nodes));
  }

  for (const squadId of squadIds) {
    const leader = nodes.get(`actor:leader:${squadId}`);
    const leaderActor = leader?.actorId;
    for (const member of actors.values()) {
      if (member.squadId !== squadId || member.node.kind !== "agent") continue;
      const fact = [...snapshot.handoffs]
        .reverse()
        .find((item) => item.fromId === leaderActor && item.toId === member.actorId);
      push(
        edge(
          `squad:${squadId}:${member.node.id}`,
          leader?.id ?? "",
          member.node.id,
          fact ? "handoff" : "link",
          nodes,
          fact?.label ?? null,
        ),
      );
    }
  }
  // Handoffs that do not start at the leader (member to member).
  for (const fact of snapshot.handoffs) {
    const from = [...actors.values()].find((actor) => actor.actorId === fact.fromId && actor.node.kind === "agent");
    const to = [...actors.values()].find((actor) => actor.actorId === fact.toId && actor.node.kind === "agent");
    if (!from || !to || from.node.id === to.node.id) continue;
    const id = `handoff:${fact.id}`;
    if (edges.some((item) => item.id === id)) continue;
    push(edge(id, from.node.id, to.node.id, "handoff", nodes, fact.label));
  }

  // A returned gate sends the work back to whoever owns the step it reviews.
  for (const step of config.steps) {
    if (step.kind !== "gate" || snapshot.gates[step.id]?.decision !== "return" || !step.after) continue;
    const upstream = stepOf(config, step.after);
    const to = upstream ? stepNodeId(upstream) : null;
    if (to) push(edge(`return:${step.id}`, `gate:${step.id}`, to, "return", nodes));
  }

  for (const artifact of snapshot.artifacts) {
    const step = stepOf(config, artifact.stepId);
    const from = step ? stepNodeId(step) : null;
    if (from) push(edge(`produce:${artifact.id}`, from, `artifact:${artifact.id}`, "produce", nodes));
  }
  for (const node of nodes.values()) {
    if (node.kind !== "task") continue;
    const owner = [...actors.values()].find((actor) => actor.node.id !== node.id && actor.actorId === node.actorId);
    if (owner) push(edge(`task:${node.id.slice(5)}`, owner.node.id, node.id, "task", nodes));
  }

  const expanded = options.expandedSquads.length > 0;
  let width = expanded ? X.task + 208 : X.agent + 176;
  let lowest = Math.max(...[...nodes.values()].map((node) => node.y), TOP);
  if (options.layout === "stacked") {
    // Keep the reading order of the wide layout (top to bottom, then left to
    // right) and drop every node onto one centre line.
    const column = [...nodes.values()].sort((a, b) => a.y - b.y || a.x - b.x);
    let y = TOP;
    column.forEach((node) => {
      const chip = node.kind === "artifact" || node.kind === "task";
      node.x = chip ? STACKED_CHIP_X : STACKED_X;
      node.y = y;
      y += STACKED_PITCH + (node.kind === "gate" ? STACKED_GATE_EXTRA : 0);
    });
    width = STACKED_WIDTH;
    lowest = column.length > 0 ? column[column.length - 1]!.y : TOP;
  }
  return { nodes: [...nodes.values()], edges, width, height: lowest + 112 };
}

const TASK_STATE_STATUS: Record<string, CollabStatus> = {
  backlog: "pending",
  todo: "pending",
  in_progress: "running",
  blocked: "waiting_human",
  done: "done",
  cancelled: "idle",
};
