import { gatesLocking, isStepUnlocked, stepOf } from "./config";
import { COLLAB_COPY } from "./copy";
import { isScopeGate, scopeApprovalProblems } from "./scope";
import { handlerName } from "./workbench-facts";
import type { CollabGraph, FlowConfig, StepRunStatus } from "./contract";
import type { Gatekeeper } from "./materials";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

/**
 * The one action the page puts in front of the reader for the current step.
 * It is a read-only derivation of the same state the panels use: the page
 * renders the buttons here and dispatches the existing workbench actions, so
 * the reducer and the dispatch adapter keep every guard and effect.
 */

export type PrimaryActionKey = "approve" | "return" | "configure" | "start" | "accept";

export interface PrimaryActionButton {
  key: PrimaryActionKey;
  label: string;
  variant: "default" | "destructive";
  disabled: boolean;
  busy: boolean;
  busyLabel: string;
}

export interface WorkbenchPrimaryAction {
  tone: "gate" | "info" | "success";
  tag: string;
  heading: string;
  detail: string;
  stepId: string;
  gateId: string | null;
  blockedHint: string | null;
  buttons: readonly PrimaryActionButton[];
}

export interface PrimaryActionInput {
  config: FlowConfig;
  graph: CollabGraph;
  snapshot: WorkbenchSnapshot;
  directory: WorkbenchDirectory;
  currentStepId: string | null;
  approvedGates: readonly string[];
  busyKey: string | null;
  lockedSteps: readonly string[];
  hasDraft: boolean;
  gatekeeper: Gatekeeper | null;
}

function statusOf(graph: CollabGraph, nodeId: string): StepRunStatus {
  return graph.nodes.find((node) => node.id === nodeId)?.status ?? "not_started";
}

export function primaryActionFor(input: PrimaryActionInput): WorkbenchPrimaryAction | null {
  const { config, graph, snapshot, directory, currentStepId, approvedGates, busyKey, lockedSteps } = input;
  if (!currentStepId) return null;
  const step = stepOf(config, currentStepId);
  if (!step) return null;

  const heading = COLLAB_COPY.primary.heading(step.order, step.title);
  const status = statusOf(graph, `step:${step.id}`);
  const gate = config.gates.find((candidate) => candidate.afterStep === step.id);
  const gateStatus = gate ? statusOf(graph, `gate:${gate.id}`) : "not_started";
  const gateCopy = COLLAB_COPY.panel.gate;
  const stepCopy = COLLAB_COPY.panel.stepConfig;
  const handlerLabel = step.handler ? handlerName(step.handler, directory) : COLLAB_COPY.inputs.unknown;

  if (gate && gateStatus === "waiting_human") {
    const deciding = busyKey === `gate:${gate.id}`;
    const busy = busyKey !== null;
    const problems = isScopeGate(config, gate.id)
      ? scopeApprovalProblems(config, gate.id, snapshot.facts.artifacts)
      : [];
    return {
      tone: "gate",
      tag: COLLAB_COPY.primary.tagGate,
      heading,
      detail: COLLAB_COPY.primary.gateDetail(input.gatekeeper?.name ?? null),
      stepId: step.id,
      gateId: gate.id,
      blockedHint: problems[0] ?? null,
      buttons: [
        {
          key: "approve",
          label: COLLAB_COPY.primary.approve,
          variant: "default",
          disabled: busy || problems.length > 0,
          busy: deciding,
          busyLabel: gateCopy.submitting,
        },
        {
          key: "return",
          label: gateCopy.return,
          variant: "destructive",
          disabled: busy,
          busy: deciding,
          busyLabel: gateCopy.submitting,
        },
      ],
    };
  }

  if (status === "completed") {
    return {
      tone: "success",
      tag: COLLAB_COPY.primary.tagCompleted,
      heading,
      detail: COLLAB_COPY.primary.completedDetail,
      stepId: step.id,
      gateId: null,
      blockedHint: null,
      buttons: [],
    };
  }

  if (status === "running" || status === "queued") {
    return {
      tone: "info",
      tag: COLLAB_COPY.primary.tagRunning,
      heading,
      detail:
        status === "running"
          ? COLLAB_COPY.primary.runningDetail(handlerLabel)
          : COLLAB_COPY.primary.queuedDetail(handlerLabel),
      stepId: step.id,
      gateId: null,
      blockedHint: null,
      buttons: [],
    };
  }

  if (!step.handler) {
    return {
      tone: "gate",
      tag: COLLAB_COPY.primary.tagStep,
      heading,
      detail: COLLAB_COPY.primary.configureDetail,
      stepId: step.id,
      gateId: null,
      blockedHint: null,
      buttons: [
        {
          key: "configure",
          label: COLLAB_COPY.primary.configure,
          variant: "default",
          disabled: false,
          busy: false,
          busyLabel: "",
        },
      ],
    };
  }

  if (status === "waiting_human") {
    const accepting = busyKey === `accept:${step.id}`;
    return {
      tone: "info",
      tag: COLLAB_COPY.primary.tagAccept,
      heading,
      detail: COLLAB_COPY.primary.waitingAcceptDetail(handlerLabel),
      stepId: step.id,
      gateId: null,
      blockedHint: null,
      buttons: [
        {
          key: "accept",
          label: COLLAB_COPY.primary.accept,
          variant: "default",
          disabled: busyKey !== null,
          busy: accepting,
          busyLabel: stepCopy.accepting,
        },
      ],
    };
  }

  const locking = gatesLocking(config, step.id);
  const unlocked = isStepUnlocked(config, step.id, approvedGates);
  const locked = lockedSteps.includes(step.id);
  const blockedHint = locked
    ? stepCopy.locked
    : input.hasDraft
      ? stepCopy.draftPending
      : !unlocked
        ? COLLAB_COPY.notice.gateLocked(locking.map((item) => item.title).join("、"))
        : null;
  const failed = status === "failed";
  const dispatching = busyKey === `dispatch:${step.id}`;
  return {
    tone: failed ? "gate" : blockedHint ? "gate" : "info",
    tag: failed ? COLLAB_COPY.primary.tagFailed : COLLAB_COPY.primary.tagStep,
    heading,
    detail: failed ? COLLAB_COPY.primary.failedDetail : COLLAB_COPY.primary.startDetail(handlerLabel),
    stepId: step.id,
    gateId: null,
    blockedHint,
    buttons: [
      {
        key: "start",
        label: failed ? COLLAB_COPY.primary.retry : COLLAB_COPY.primary.start,
        variant: "default",
        disabled: busyKey !== null || locked || input.hasDraft || !unlocked,
        busy: dispatching,
        busyLabel: stepCopy.starting,
      },
    ],
  };
}
