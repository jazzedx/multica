import { gatesLocking, isStepUnlocked, stepOf, stepsInOrder } from "./config";
import { COLLAB_COPY } from "./copy";
import { isScopeGate, scopeApprovalProblems } from "./scope";
import { handlerName } from "./workbench-facts";
import type { CollabGraph, FlowConfig, FlowStep, StepRunStatus } from "./contract";
import type { Gatekeeper } from "./materials";
import type { WorkbenchDirectory, WorkbenchSnapshot } from "./workbench-types";

/**
 * The one action the page puts in front of the reader for the current step.
 * It is a read-only derivation of the same state the panels use: the page
 * renders the buttons here and dispatches the existing workbench actions, so
 * the reducer and the dispatch adapter keep every guard and effect.
 *
 * When the current step is already complete, the action points at the next
 * unlocked step instead of leaving the reader waiting on an unnamed handoff.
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
  /** Who owns the work or the decision, in plain words. */
  who: string;
  /** What has to happen now, in plain words. */
  what: string;
  stepId: string;
  gateId: string | null;
  /** The main-flow item the reader should focus: a step id, or a gate id. */
  focusId: string | null;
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
  /** False when the root issue is closed: never offer to start its flow. */
  canStart?: boolean;
}

function statusOf(graph: CollabGraph, nodeId: string): StepRunStatus {
  return graph.nodes.find((node) => node.id === nodeId)?.status ?? "not_started";
}

type StepMode = "current" | "next" | "fresh";

export function primaryActionFor(input: PrimaryActionInput): WorkbenchPrimaryAction | null {
  const { config, graph, snapshot, directory, currentStepId, approvedGates, busyKey, lockedSteps } = input;
  const steps = stepsInOrder(config);
  if (steps.length === 0) return null;
  const current = currentStepId ? stepOf(config, currentStepId) : undefined;

  const handlerLabel = (step: FlowStep): string | null => {
    if (!step.handler) return null;
    return COLLAB_COPY.primary.whoHandler(
      handlerName(step.handler, directory),
      COLLAB_COPY.network[step.handler.kind],
    );
  };
  const stepHeading = (step: FlowStep): string => {
    const item = graph.chain.find((candidate) => candidate.kind === "step" && candidate.id === step.id);
    return COLLAB_COPY.primary.heading(item?.index ?? step.order, step.title);
  };

  const stepAction = (step: FlowStep, mode: StepMode): WorkbenchPrimaryAction => {
    const heading = stepHeading(step);
    const status = statusOf(graph, `step:${step.id}`);
    const who = handlerLabel(step);
    const hasTask = snapshot.facts.tasks.some((task) => task.record.source_step === step.id);
    const stepCopy = COLLAB_COPY.panel.stepConfig;

    if (status === "running" || status === "queued") {
      return {
        tone: "info",
        tag: COLLAB_COPY.primary.tagRunning,
        heading,
        who: who ?? COLLAB_COPY.primary.whoUnassigned,
        what: status === "running" ? COLLAB_COPY.primary.whatRunning : COLLAB_COPY.primary.whatQueued,
        stepId: step.id,
        gateId: null,
        focusId: step.id,
        blockedHint: null,
        buttons: [],
      };
    }

    if (!step.handler) {
      return {
        tone: "gate",
        tag:
          mode === "next"
            ? COLLAB_COPY.primary.tagNextConfigure
            : mode === "fresh"
              ? COLLAB_COPY.primary.tagFlowConfigure
              : COLLAB_COPY.primary.tagStep,
        heading,
        who: COLLAB_COPY.primary.whoUnassigned,
        what: COLLAB_COPY.primary.whatConfigure,
        stepId: step.id,
        gateId: null,
        focusId: step.id,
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

    if (status === "waiting_human" && hasTask) {
      const accepting = busyKey === `accept:${step.id}`;
      return {
        tone: "info",
        tag: COLLAB_COPY.primary.tagAccept,
        heading,
        who: who ?? COLLAB_COPY.primary.whoUnassigned,
        what: COLLAB_COPY.primary.whatAccept,
        stepId: step.id,
        gateId: null,
        focusId: step.id,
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

    const failed = status === "failed";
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
    const dispatching = busyKey === `dispatch:${step.id}`;
    return {
      tone: failed || blockedHint ? "gate" : "info",
      tag: failed
        ? COLLAB_COPY.primary.tagFailed
        : mode === "next"
          ? COLLAB_COPY.primary.tagNext
          : mode === "fresh"
            ? COLLAB_COPY.primary.tagFlowStart
            : COLLAB_COPY.primary.tagStep,
      heading,
      who: who ?? COLLAB_COPY.primary.whoUnassigned,
      what: failed
        ? COLLAB_COPY.primary.whatRetry
        : mode === "next"
          ? COLLAB_COPY.primary.whatNextStart
          : mode === "fresh"
            ? COLLAB_COPY.primary.whatFlowStart
            : COLLAB_COPY.primary.whatStart,
      stepId: step.id,
      gateId: null,
      focusId: step.id,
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
  };

  if (!current) {
    // A marker that names a step this workflow does not have, or no marker at
    // all: the flow starts from its first unfinished step.
    if (input.canStart === false) return null;
    const first = steps.find((step) => statusOf(graph, `step:${step.id}`) !== "completed");
    return first ? stepAction(first, "fresh") : null;
  }

  const status = statusOf(graph, `step:${current.id}`);
  const gate = config.gates.find((candidate) => candidate.afterStep === current.id);
  const gateStatus = gate ? statusOf(graph, `gate:${gate.id}`) : "not_started";

  if (gate && gateStatus === "waiting_human") {
    const gateItem = graph.chain.find((item) => item.kind === "gate" && item.id === gate.id);
    const deciding = busyKey === `gate:${gate.id}`;
    const busy = busyKey !== null;
    const problems = isScopeGate(config, gate.id)
      ? scopeApprovalProblems(config, gate.id, snapshot.facts.artifacts)
      : [];
    return {
      tone: "gate",
      tag: COLLAB_COPY.primary.tagGate,
      heading: COLLAB_COPY.primary.heading(
        gateItem?.index ?? current.order,
        gateItem?.title ?? gate.title,
      ),
      who: COLLAB_COPY.primary.whoGatekeeper(input.gatekeeper?.name ?? null),
      what: COLLAB_COPY.primary.whatGate,
      stepId: current.id,
      gateId: gate.id,
      focusId: gate.id,
      blockedHint: problems[0] ?? null,
      buttons: [
        {
          key: "approve",
          label: COLLAB_COPY.primary.approve,
          variant: "default",
          disabled: busy || problems.length > 0,
          busy: deciding,
          busyLabel: COLLAB_COPY.panel.gate.submitting,
        },
        {
          key: "return",
          label: COLLAB_COPY.panel.gate.return,
          variant: "destructive",
          disabled: busy,
          busy: deciding,
          busyLabel: COLLAB_COPY.panel.gate.submitting,
        },
      ],
    };
  }

  if (status === "completed") {
    const next = steps.find(
      (step) => step.order > current.order && statusOf(graph, `step:${step.id}`) !== "completed",
    );
    if (!next) {
      return {
        tone: "success",
        tag: COLLAB_COPY.primary.tagAllDone,
        heading: COLLAB_COPY.primary.allDoneHeading,
        who: COLLAB_COPY.primary.whoNobody,
        what: COLLAB_COPY.primary.whatAllDone,
        stepId: current.id,
        gateId: null,
        focusId: null,
        blockedHint: null,
        buttons: [],
      };
    }
    return stepAction(next, "next");
  }

  return stepAction(current, "current");
}
