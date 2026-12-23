import { flowChain, stepOf, stepsInOrder } from "./config";
import { isAnalysisStep } from "./analysis-brief";
import type {
  CollabEdge,
  CollabGraph,
  CollabNode,
  CollabSnapshot,
  FlowConfig,
  HandlerRef,
  RunStatus,
  RunTaskFact,
  StepRunStatus,
} from "./contract";

/**
 * The collaboration graph as plain data. `RunFacts` come from the platform
 * (collected by the adapter); this module only lays them over the flow
 * configuration, so the page never derives run state of its own.
 *
 * Two rules hold throughout. A finished run is not a finished step: a task
 * whose run ended waits for a person until its issue is done or closed, and a
 * step is complete only through its gate or an explicit acceptance. A failed
 * run never looks like progress.
 */

const QUEUED_RUN_STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "dispatched",
  "deferred",
  "waiting_local_directory",
]);

// The state that matters most when several tasks share a step.
const RUN_PRECEDENCE: readonly RunStatus[] = [
  "failed",
  "running",
  "queued",
  "unscheduled",
  "waiting_human",
  "completed",
];

/** The graph status of one dispatched sub-task. */
export function runStatusFromTask(task: RunTaskFact): RunStatus {
  if (task.issueCategory === "done" || task.issueCategory === "closed") return "completed";
  const run = task.run?.status;
  if (run === "failed") return "failed";
  if (run === "running") return "running";
  if (run && QUEUED_RUN_STATUSES.has(run)) return "queued";
  // A completed or cancelled run leaves the result for a person to accept.
  if (run) return "waiting_human";
  if (task.record.target.kind === "member") return "waiting_human";
  return task.issueStatus === "backlog" ? "unscheduled" : "queued";
}

/** One status for a group of tasks: the most urgent state wins. */
export function combineRunStatus(statuses: readonly StepRunStatus[]): StepRunStatus {
  if (statuses.length === 0) return "not_started";
  return RUN_PRECEDENCE.find((status) => statuses.includes(status)) ?? "not_started";
}

function isStepAccepted(snapshot: CollabSnapshot, stepId: string): boolean {
  const { config, facts } = snapshot;
  return (
    facts.acceptedSteps.includes(stepId) ||
    config.gates.some((gate) => gate.afterStep === stepId && facts.approvedGates.includes(gate.id))
  );
}

/**
 * Where a step stands. A step before the current one that nobody accepted
 * still waits for a person; it is never assumed done.
 */
export function stepRunStatus(snapshot: CollabSnapshot, stepId: string): StepRunStatus | null {
  const { config, facts } = snapshot;
  const step = stepOf(config, stepId);
  if (!step) return null;
  if (isStepAccepted(snapshot, step.id)) return "completed";

  const current = facts.currentStep ? stepOf(config, facts.currentStep) : undefined;
  if (!current || step.order > current.order) return "not_started";

  const statuses = facts.tasks
    .filter((task) => task.record.source_step === step.id)
    .map((task) => {
      const status = runStatusFromTask(task);
      // A finished task waits for the gate or the acceptance, like the step does.
      return status === "completed" ? "waiting_human" : status;
    });
  if (statuses.length === 0) return step.handler?.kind === "member" ? "waiting_human" : "unscheduled";
  return combineRunStatus(statuses);
}

function gateStatus(snapshot: CollabSnapshot, gateId: string, afterStep: string): StepRunStatus {
  const { config, facts } = snapshot;
  if (facts.approvedGates.includes(gateId)) return "completed";
  const step = stepOf(config, afterStep);
  const current = facts.currentStep ? stepOf(config, facts.currentStep) : undefined;
  if (!step || !current || step.order > current.order) return "not_started";
  // A gate waits for a person only once its step has handed over the work:
  // the flow reaching the step is not enough while the task is still pending.
  return stepRunStatus(snapshot, afterStep) === "waiting_human" ? "waiting_human" : "not_started";
}

function sameHandler(a: HandlerRef | null | undefined, b: HandlerRef | null | undefined): boolean {
  return Boolean(a && b && a.kind === b.kind && a.id === b.id);
}

/**
 * One station card of the main chain: the step and the gate behind it,
 * folded into a single item. The gate keeps its own node and marker; the card
 * only shows when human confirmation is the station's current state.
 */
export interface StationCard {
  /** 1-based place among stations. */
  index: number;
  stepId: string;
  title: string;
  gateId: string | null;
  gateTitle: string | null;
  /** True when the station's gate is the waiting-for-human state. */
  gateReady: boolean;
  /** The station's folded status: gate approval completes the station. */
  status: StepRunStatus;
  /** True when the station is analysis, and thus folds into the shared analysis card. */
  analysis: boolean;
}

/**
 * The ordinal each step is shown under in the folded chain: adjacent analysis
 * stations fold into one card and share its ordinal, so the visible cards run
 * 1..N without gaps while the workflow's own `order` stays untouched for guards.
 */
export function foldedStepOrdinals(config: FlowConfig): Map<string, number> {
  const ordinals = new Map<string, number>();
  let ordinal = 0;
  let previousAnalysis = false;
  for (const step of stepsInOrder(config)) {
    const analysis = isAnalysisStep(step);
    if (!analysis || !previousAnalysis) ordinal += 1;
    ordinals.set(step.id, ordinal);
    previousAnalysis = analysis;
  }
  return ordinals;
}

export function foldedStepOrdinal(config: FlowConfig, stepId: string): number | null {
  return foldedStepOrdinals(config).get(stepId) ?? null;
}

export function stationCards(config: FlowConfig, graph: CollabGraph): StationCard[] {
  const ordinals = foldedStepOrdinals(config);
  return stepsInOrder(config).map((step, position) => {
    const stepStatus = graph.nodes.find((node) => node.id === `step:${step.id}`)?.status ?? "not_started";
    const gate = config.gates.find((candidate) => candidate.afterStep === step.id) ?? null;
    const gateStatus = gate
      ? (graph.nodes.find((node) => node.id === `gate:${gate.id}`)?.status ?? "not_started")
      : "not_started";
    const gateReady = Boolean(gate) && gateStatus === "waiting_human";
    let status = stepStatus;
    if (gate) {
      if (gateStatus === "completed") status = "completed";
      else if (gateReady && stepStatus === "waiting_human") status = "waiting_human";
    }
    return {
      index: ordinals.get(step.id) ?? position + 1,
      stepId: step.id,
      title: step.title,
      gateId: gate?.id ?? null,
      gateTitle: gate?.title ?? null,
      gateReady,
      status,
      analysis: isAnalysisStep(step),
    };
  });
}

/** Lays the run facts over the flow: the numbered chain, every node and every edge. */
export function projectCollabGraph(snapshot: CollabSnapshot): CollabGraph {
  const { config, facts, squad } = snapshot;
  const nodes: CollabNode[] = [];
  const edges: CollabEdge[] = [];
  const byId = new Map<string, CollabNode>();
  const addNode = (node: CollabNode) => {
    nodes.push(node);
    byId.set(node.id, node);
  };
  const addEdge = (kind: CollabEdge["kind"], from: string, to: string, open?: boolean) => {
    edges.push({ id: `${kind}:${from}>${to}`, kind, from, to, ...(open === undefined ? {} : { open }) });
  };
  const stepNode = (stepId: string) => `step:${stepId}`;

  // The numbered main chain: each step node, then the gate behind it.
  const chain = flowChain(config);
  for (const item of chain) {
    if (item.kind === "step") {
      const step = stepOf(config, item.id);
      addNode({
        id: stepNode(item.id),
        kind: step?.handler?.kind ?? "unassigned",
        label: item.title,
        status: stepRunStatus(snapshot, item.id) ?? "not_started",
        step: item.id,
        handler: step?.handler ?? null,
        tasks: [],
      });
    } else {
      const gate = config.gates.find((candidate) => candidate.id === item.id);
      addNode({
        id: `gate:${item.id}`,
        kind: "gate",
        label: item.title,
        status: gate ? gateStatus(snapshot, gate.id, gate.afterStep) : "not_started",
        step: gate?.afterStep,
      });
    }
    if (nodes.length > 1) {
      addEdge("flow", nodes[nodes.length - 2]!.id, nodes[nodes.length - 1]!.id);
    }
  }

  // The Squad leader sits at the centre: a squad step is routed through the
  // leader of its squad, and the template's leader is always shown.
  const leaders = new Map<string, HandlerRef>();
  if (squad?.roles.leader) leaders.set(squad.roles.leader.id, squad.roles.leader);
  for (const step of stepsInOrder(config)) {
    const leaderId = step.handler?.kind === "squad" ? snapshot.squadLeaders?.[step.handler.id] : undefined;
    if (leaderId) leaders.set(leaderId, { kind: "agent", id: leaderId });
  }
  const leaderNode = (leader: HandlerRef) => `leader:${leader.id}`;
  const leaderOf = (handler: HandlerRef | null) =>
    handler ? [...leaders.values()].find((leader) => sameHandler(leader, handler)) : undefined;
  for (const leader of leaders.values()) {
    const statuses = facts.tasks
      .filter((task) => sameHandler(task.dispatchedBy, leader))
      .map((task) => runStatusFromTask(task));
    addNode({
      id: leaderNode(leader),
      kind: "leader",
      label: "Leader",
      status: combineRunStatus(statuses),
      handler: leader,
      tasks: [],
    });
  }
  for (const step of stepsInOrder(config)) {
    const leader = step.handler?.kind === "squad" ? snapshot.squadLeaders?.[step.handler.id] : undefined;
    if (leader) addEdge("handoff", stepNode(step.id), `leader:${leader}`);
  }

  // Sub-tasks hang under the step that raised them, or under the leader when
  // the leader handed them to a member. Nothing fans out on its own.
  for (const task of facts.tasks) {
    const step = stepOf(config, task.record.source_step);
    if (!step) continue;
    const leader = task.record.target.kind === "squad" ? undefined : leaderOf(task.dispatchedBy);
    const from = leader ? leaderNode(leader) : stepNode(step.id);
    const id = `task:${task.record.dispatch_key}`;
    addNode({
      id,
      kind: "task",
      label: task.title,
      status: runStatusFromTask(task),
      step: step.id,
      handler: task.record.target,
    });
    byId.get(from)?.tasks?.push(id);
    addEdge("handoff", from, id);
  }

  for (const artifact of facts.artifacts) {
    const step = stepOf(config, artifact.step);
    if (!step) continue;
    const index = facts.artifacts.filter((candidate) => candidate.step === artifact.step).indexOf(artifact);
    const id = `artifact:${artifact.step}:${artifact.docId ?? index}`;
    addNode({ id, kind: "artifact", label: artifact.title, status: "completed", step: step.id, docId: artifact.docId });
    addEdge("flow", stepNode(step.id), id);
  }

  // Rework: a later step sent back to an earlier one.
  for (const rework of facts.returns) {
    if (!stepOf(config, rework.fromStep) || !stepOf(config, rework.toStep)) continue;
    addEdge("return", stepNode(rework.fromStep), stepNode(rework.toStep), rework.open);
  }

  return {
    chain,
    nodes,
    edges,
    current: facts.currentStep && stepOf(config, facts.currentStep) ? stepNode(facts.currentStep) : null,
  };
}
