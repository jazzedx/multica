import { gateOf, gatesLocking, isStepUnlocked, setStepHandler, stepOf } from "./config";
import { foldedStepOrdinal } from "./projection";
import { dispatchKey, stepEntryCommand } from "./dispatch";
import { isPrdStep, scopeArtifactInstruction } from "./scope";
import type { AdapterDispatchResult } from "../dispatch/adapter";
import { MESSAGE_RUNE_LIMIT, messageTooLong } from "./chat";
import { COLLAB_COPY } from "./copy";
import type {
  CollabGraph,
  DispatchCommand,
  DispatchInstructions,
  FlowConfig,
  FlowStep,
  HandlerKind,
  HandlerRef,
  StartMode,
} from "./contract";
import type { StepMaterial, WorkbenchDensity, WorkbenchPanel, WorkbenchSelection } from "./workbench-types";

/**
 * The workbench's whole behaviour is one pure reducer: every action returns
 * the next state and the side effects it asks for. The components only render
 * the state and run the effects, which is what lets a test state "editing a
 * configuration asks for no dispatch" without a browser.
 *
 * The configuration is the contract's `FlowConfig` and the dispatch is the
 * contract's `DispatchCommand`; both are handed to the MULT-32 adapter and
 * nowhere else.
 */

export type GateDecision = "approve" | "return";

export interface HandlerDraft {
  stepId: string;
  kind: HandlerKind;
  id: string;
  startMode: StartMode;
}

export interface WorkbenchNotice {
  tone: "error" | "success" | "info";
  text: string;
}

/**
 * What a gate's return did with the rework. `dispatched` means a new dispatch
 * record exists; `skipped` means the reviewed step has no handler, so the
 * return stands and a person picks someone.
 */
export type GateReworkOutcome =
  | { status: "dispatched" }
  | { status: "skipped" }
  | { status: "rejected"; error: string }
  | { status: "unknown"; error: string };

/**
 * How a chat message ended. Only `replied` means the assistant answered; the
 * other outcomes leave the person's message on the issue and say in the chat
 * panel why no answer came back.
 */
export type ChatOutcome =
  | { kind: "replied" }
  | { kind: "unavailable"; reason: string }
  | { kind: "refused"; reason: string }
  | { kind: "forbidden"; reason: string }
  | { kind: "post_failed"; error: string }
  | { kind: "reply_failed"; error: string };

/** The flow position the reducer guards dispatches against; synced from the adapter's facts. */
export interface FlowPosition {
  currentStep: string | null;
  approvedGates: string[];
}

export interface WorkbenchState {
  /** The configuration the page shows, including edits not applied to a draft yet. */
  config: FlowConfig;
  /** The start mode of each step's next dispatch; the contract's command carries it, the configuration does not. */
  startModes: Record<string, StartMode>;
  /** The root issue's UUID, as the dispatch contract's `parent_issue_id`. */
  rootIssueId: string;
  /** The root issue's identifier (e.g. `MULT-40`), as a person reads it. */
  rootIssueKey: string;
  briefTitle: string | null;
  /** The brief doc's id, so dispatched instructions can link it. */
  briefDocId: string | null;
  /** Files uploaded to the root issue, as inputs for every step. */
  materials: StepMaterial[];
  position: FlowPosition;
  selection: WorkbenchSelection | null;
  density: WorkbenchDensity;
  expandedSquads: string[];
  draft: HandlerDraft | null;
  /** The effect in flight, e.g. `dispatch:research`; one at a time. */
  busyKey: string | null;
  notice: WorkbenchNotice | null;
  /** Steps whose last dispatch came back unknown; they are not retried blindly. */
  lockedSteps: string[];
  /** Accepted dispatches per step; a retry gets a new dispatch_key. */
  attempts: Record<string, number>;
  chatText: string;
  /** The message waiting for the assistant, shown while the request is in flight. */
  chatPending: { text: string; context: string | null } | null;
  /** Why the assistant did not answer the last message, shown in the chat panel. */
  chatStatus: { tone: "info" | "error"; text: string } | null;
  gateNote: string;
}

export type WorkbenchEffect =
  | { type: "dispatch"; command: DispatchCommand; stepId: string }
  | { type: "send_chat"; text: string; context: string | null; stageId: string | null }
  | { type: "decide_gate"; gateId: string; decision: GateDecision; note: string }
  | { type: "accept_step"; stepId: string }
  /** Writes a handler change back to the workflow; it never starts a run. */
  | { type: "save_handler"; stepId: string; handler: HandlerRef; previous: HandlerRef | null }
  /** Uploads files to the root issue and records them as step inputs. */
  | { type: "upload_materials"; files: File[] };

export type WorkbenchAction =
  | { type: "select"; selection: WorkbenchSelection | null }
  | { type: "set_density"; density: WorkbenchDensity }
  | { type: "toggle_squad"; squadId: string }
  | { type: "sync_position"; position: FlowPosition }
  /** Replaces the configuration with the workflow's, after a save or a reload. */
  | { type: "sync_config"; config: FlowConfig }
  | { type: "edit_handler"; stepId: string; kind: HandlerKind; id: string; startMode: StartMode }
  | { type: "set_start_mode"; stepId: string; startMode: StartMode }
  | { type: "cancel_draft" }
  | { type: "apply_draft" }
  | { type: "handler_settled"; stepId: string; ok: boolean; error: string | null; previous: HandlerRef | null }
  | { type: "start_step"; stepId: string }
  | { type: "dispatch_settled"; stepId: string; result: AdapterDispatchResult }
  | { type: "set_chat_text"; text: string }
  | { type: "send_chat" }
  | { type: "chat_settled"; text: string; outcome: ChatOutcome }
  | { type: "set_gate_note"; text: string }
  | { type: "decide_gate"; gateId: string; decision: GateDecision }
  | { type: "gate_settled"; gateId: string; ok: boolean; error: string | null; rework?: GateReworkOutcome }
  | { type: "accept_step"; stepId: string }
  | { type: "accept_settled"; stepId: string; ok: boolean; error: string | null }
  | { type: "sync_materials"; materials: StepMaterial[] }
  | { type: "upload_materials"; files: File[] }
  | { type: "materials_settled"; ok: boolean; uploaded: number; error: string | null }
  | { type: "dismiss_notice" };

const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨"];

/** The station label of a step (or of the gate folded into a step), e.g. `① 客户调研`. */
export function chainLabel(config: FlowConfig, id: string): string {
  const gate = gateOf(config, id);
  const step = stepOf(config, id) ?? (gate ? stepOf(config, gate.afterStep) : undefined);
  if (!step) return id;
  const order = foldedStepOrdinal(config, step.id) ?? step.order;
  const station = `${CIRCLED[order - 1] ?? `${order}.`} ${step.title}`;
  return gate ? `${station}${COLLAB_COPY.dot}${gate.title}` : station;
}

/** The line a chat message quotes so a reader knows which node it is about. */
export function chatContext(selection: WorkbenchSelection | null, config: FlowConfig): string | null {
  if (!selection) return null;
  if (selection.kind === "step") return chainLabel(config, selection.id);
  if (selection.kind === "leader") return COLLAB_COPY.network.leader;
  return COLLAB_COPY.network[selection.kind];
}

/** Which side panel a selection opens. A station whose gate waits for a person opens the gate form. */
export function panelFor(
  selection: WorkbenchSelection | null,
  config: FlowConfig,
  graph?: CollabGraph,
): WorkbenchPanel {
  if (!selection) return "overview";
  if (selection.kind === "step") {
    const step = stepOf(config, selection.id);
    if (!step) return "gate_form";
    if (graph) {
      const gate = config.gates.find((candidate) => candidate.afterStep === step.id);
      const status = gate
        ? graph.nodes.find((node) => node.id === `gate:${gate.id}`)?.status
        : undefined;
      if (gate && status === "waiting_human") return "gate_form";
    }
    return "step_config";
  }
  if (selection.kind === "artifact") return "artifact";
  if (selection.kind === "task") return "task";
  return "actor";
}

export interface StepBrief {
  id?: string | null;
  title: string;
}

/** What a step's handler is told when the step is dispatched. */
export function stepInstructions(
  step: FlowStep,
  brief: StepBrief | null,
  materials: readonly StepMaterial[] = [],
): DispatchInstructions {
  const briefLine = brief
    ? `${COLLAB_COPY.panel.stepConfig.briefInput}${
        brief.id ? `[${brief.title}](mention://doc/${brief.id})` : brief.title
      }`
    : COLLAB_COPY.panel.stepConfig.noBriefInput;
  const materialLine = materials.length
    ? `${COLLAB_COPY.panel.stepConfig.materialsInput}${materials
        .map((material) => `[${material.title}](${material.href})`)
        .join("、")}`
    : "";
  return {
    inputs: [briefLine, materialLine].filter(Boolean).join("\n"),
    scope: step.summary,
    // The product step owes two documents on the root issue; its agent gets
    // the registration contract, so the scope gate can check them.
    constraints: isPrdStep(step) ? scopeArtifactInstruction(step.id) : "",
    acceptance: step.expectedOutputs.map((output) => `${COLLAB_COPY.panel.stepConfig.expected}${output}`).join("\n"),
  };
}

/**
 * The command the page hands to the dispatch adapter for one step. The first
 * attempt is the contract's own step-entry command; a later attempt is the
 * same intent under a new key, so a retry is never mistaken for a duplicate.
 */
export function stepDispatchCommand(input: {
  config: FlowConfig;
  stepId: string;
  startMode: StartMode;
  rootIssueId: string;
  briefTitle: string | null;
  briefDocId?: string | null;
  materials?: readonly StepMaterial[];
  attempt: number;
}): DispatchCommand | null {
  const { config, stepId } = input;
  const step = stepOf(config, stepId);
  const handler = step?.handler;
  if (!step || !handler) return null;
  const entry = stepEntryCommand(config, stepId, {
    parentIssueId: input.rootIssueId,
    instructions: stepInstructions(
      step,
      input.briefTitle ? { id: input.briefDocId ?? null, title: input.briefTitle } : null,
      input.materials ?? [],
    ),
  });
  if (!entry) return null;
  return {
    ...entry,
    start_mode: input.startMode,
    dispatch_key:
      input.attempt === 0
        ? entry.dispatch_key
        : dispatchKey({ sourceStep: stepId, target: handler, purpose: `retry${input.attempt}` }),
  };
}

export function initialWorkbenchState(input: {
  config: FlowConfig;
  position?: FlowPosition;
  rootIssueId: string;
  rootIssueKey?: string;
  briefTitle?: string | null;
  briefDocId?: string | null;
  materials?: StepMaterial[];
}): WorkbenchState {
  return {
    config: input.config,
    startModes: {},
    rootIssueId: input.rootIssueId,
    rootIssueKey: input.rootIssueKey ?? input.rootIssueId,
    briefTitle: input.briefTitle ?? null,
    briefDocId: input.briefDocId ?? null,
    materials: input.materials ?? [],
    position: input.position ?? { currentStep: null, approvedGates: [] },
    selection: input.position?.currentStep ? { kind: "step", id: input.position.currentStep } : null,
    density: "overview",
    expandedSquads: [],
    draft: null,
    busyKey: null,
    notice: null,
    lockedSteps: [],
    attempts: {},
    chatText: "",
    chatPending: null,
    chatStatus: null,
    gateNote: "",
  };
}

function errorState(state: WorkbenchState, text: string): WorkbenchState {
  return { ...state, notice: { tone: "error", text } };
}

/** What the chat panel says about a message the assistant did not answer in it. */
function chatStatusOf(outcome: ChatOutcome): WorkbenchState["chatStatus"] {
  switch (outcome.kind) {
    case "replied":
    case "post_failed":
      return null;
    case "unavailable":
      return { tone: "info", text: COLLAB_COPY.chat.unavailable(outcome.reason) };
    case "refused":
      return { tone: "error", text: COLLAB_COPY.chat.refused(outcome.reason) };
    case "forbidden":
      return { tone: "error", text: COLLAB_COPY.chat.forbidden(outcome.reason) };
    case "reply_failed":
      return { tone: "error", text: COLLAB_COPY.chat.replyFailed + COLLAB_COPY.separator + outcome.error };
  }
}

/** What a reader is told after a gate's return, including how its rework went. */
function reworkNotice(rework: GateReworkOutcome): WorkbenchNotice {
  switch (rework.status) {
    case "dispatched":
      return { tone: "success", text: COLLAB_COPY.notice.returnedDispatched };
    case "skipped":
      return { tone: "info", text: COLLAB_COPY.notice.returnedOnly };
    default:
      return {
        tone: "error",
        text: COLLAB_COPY.notice.returnDispatchFailed + COLLAB_COPY.separator + rework.error,
      };
  }
}

export function workbenchReducer(
  state: WorkbenchState,
  action: WorkbenchAction,
): { state: WorkbenchState; effects: WorkbenchEffect[] } {
  switch (action.type) {
    case "select":
      return { state: { ...state, selection: action.selection, notice: null }, effects: [] };
    case "set_density":
      return { state: { ...state, density: action.density }, effects: [] };
    case "toggle_squad":
      return {
        state: {
          ...state,
          expandedSquads: state.expandedSquads.includes(action.squadId)
            ? state.expandedSquads.filter((id) => id !== action.squadId)
            : [...state.expandedSquads, action.squadId],
        },
        effects: [],
      };
    case "sync_position":
      return { state: { ...state, position: action.position }, effects: [] };
    case "sync_materials": {
      const same =
        action.materials.length === state.materials.length &&
        action.materials.every(
          (material, index) =>
            material.id === state.materials[index]?.id &&
            material.title === state.materials[index]?.title &&
            material.href === state.materials[index]?.href,
        );
      return same ? { state, effects: [] } : { state: { ...state, materials: action.materials }, effects: [] };
    }
    case "sync_config": {
      if (JSON.stringify(action.config) === JSON.stringify(state.config)) return { state, effects: [] };
      const selection =
        state.selection?.kind === "step" && stepOf(action.config, state.selection.id)
          ? state.selection
          : state.selection?.kind === "step"
            ? null
            : state.selection;
      return {
        state: {
          ...state,
          config: action.config,
          selection,
          draft: state.draft && stepOf(action.config, state.draft.stepId) ? state.draft : null,
        },
        effects: [],
      };
    }
    case "edit_handler": {
      const step = stepOf(state.config, action.stepId);
      if (!step) return { state, effects: [] };
      return {
        state: {
          ...state,
          draft: { stepId: action.stepId, kind: action.kind, id: action.id, startMode: action.startMode },
          notice: null,
        },
        effects: [],
      };
    }
    case "set_start_mode":
      return { state: { ...state, startModes: { ...state.startModes, [action.stepId]: action.startMode } }, effects: [] };
    case "cancel_draft":
      return { state: { ...state, draft: null }, effects: [] };
    case "apply_draft": {
      if (!state.draft) return { state, effects: [] };
      const draft = state.draft;
      if (!draft.id.trim()) {
        return { state: errorState(state, COLLAB_COPY.panel.stepConfig.none), effects: [] };
      }
      const step = stepOf(state.config, draft.stepId);
      if (!step) return { state: { ...state, draft: null }, effects: [] };
      const previous = step.handler;
      // A configuration edit and nothing more: it is saved to the workflow,
      // and the next dispatch reads the new handler. No run starts here.
      return {
        state: {
          ...state,
          draft: null,
          config: setStepHandler(state.config, draft.stepId, { kind: draft.kind, id: draft.id }),
          startModes: { ...state.startModes, [draft.stepId]: draft.startMode },
          busyKey: `handler:${draft.stepId}`,
        },
        effects:
          previous?.kind === draft.kind && previous?.id === draft.id
            ? []
            : [
                {
                  type: "save_handler",
                  stepId: draft.stepId,
                  handler: { kind: draft.kind, id: draft.id },
                  previous,
                },
              ],
      };
    }
    case "handler_settled": {
      if (state.busyKey !== `handler:${action.stepId}`) return { state, effects: [] };
      if (!action.ok) {
        return {
          state: {
            ...errorState(
              state,
              COLLAB_COPY.notice.handlerFailed + COLLAB_COPY.separator + (action.error ?? ""),
            ),
            busyKey: null,
            config: setStepHandler(state.config, action.stepId, action.previous),
          },
          effects: [],
        };
      }
      return {
        state: {
          ...state,
          busyKey: null,
          notice: { tone: "success", text: COLLAB_COPY.notice.handlerSaved },
        },
        effects: [],
      };
    }
    case "start_step": {
      const step = stepOf(state.config, action.stepId);
      if (!step) return { state, effects: [] };
      if (state.lockedSteps.includes(action.stepId)) return { state, effects: [] };
      if (state.busyKey) return { state, effects: [] };
      if (state.draft) return { state: errorState(state, COLLAB_COPY.panel.stepConfig.draftPending), effects: [] };
      if (!step.handler) return { state: errorState(state, COLLAB_COPY.notice.noHandler), effects: [] };
      const current = state.position.currentStep ? stepOf(state.config, state.position.currentStep) : undefined;
      if (current && step.order < current.order) {
        return { state: errorState(state, COLLAB_COPY.notice.stepPassed(current.title)), effects: [] };
      }
      if (!isStepUnlocked(state.config, step.id, state.position.approvedGates)) {
        const gates = gatesLocking(state.config, step.id).map((gate) => gate.title).join("、");
        return { state: errorState(state, COLLAB_COPY.notice.gateLocked(gates)), effects: [] };
      }
      const command = stepDispatchCommand({
        config: state.config,
        stepId: action.stepId,
        startMode: state.startModes[action.stepId] ?? "now",
        rootIssueId: state.rootIssueId,
        briefTitle: state.briefTitle,
        briefDocId: state.briefDocId,
        materials: state.materials,
        attempt: state.attempts[action.stepId] ?? 0,
      });
      if (!command) return { state: errorState(state, COLLAB_COPY.notice.noHandler), effects: [] };
      return {
        state: { ...state, busyKey: `dispatch:${action.stepId}`, notice: null },
        effects: [{ type: "dispatch", command, stepId: action.stepId }],
      };
    }
    case "dispatch_settled": {
      if (state.busyKey !== `dispatch:${action.stepId}`) return { state, effects: [] };
      const { result } = action;
      if (result.status === "created" || result.status === "accepted") {
        return {
          state: {
            ...state,
            busyKey: null,
            attempts: { ...state.attempts, [action.stepId]: (state.attempts[action.stepId] ?? 0) + 1 },
            notice: { tone: "success", text: COLLAB_COPY.notice.dispatched(result.status) },
          },
          effects: [],
        };
      }
      const unknown = result.status === "unknown" || result.error.code === "outcome_unknown";
      const message =
        result.status === "unknown"
          ? COLLAB_COPY.notice.dispatchUncertain +
            ("message" in result && result.message ? COLLAB_COPY.separator + result.message : "")
          : COLLAB_COPY.notice.dispatchRejected + COLLAB_COPY.separator + result.error.message;
      return {
        state: {
          ...errorState(state, message),
          busyKey: null,
          lockedSteps: unknown ? [...new Set([...state.lockedSteps, action.stepId])] : state.lockedSteps,
        },
        effects: [],
      };
    }
    case "set_chat_text":
      return { state: { ...state, chatText: action.text }, effects: [] };
    case "send_chat": {
      const text = state.chatText.trim();
      if (!text || state.busyKey) return { state, effects: [] };
      if (messageTooLong(text)) {
        return { state: errorState(state, COLLAB_COPY.chat.tooLong(MESSAGE_RUNE_LIMIT)), effects: [] };
      }
      const context = chatContext(state.selection, state.config);
      const stageId = state.selection?.kind === "step" ? state.selection.id : null;
      return {
        state: {
          ...state,
          busyKey: "chat",
          chatText: "",
          notice: null,
          chatPending: { text, context },
          chatStatus: null,
        },
        effects: [{ type: "send_chat", text, context, stageId }],
      };
    }
    case "chat_settled": {
      if (state.busyKey !== "chat") return { state, effects: [] };
      if (action.outcome.kind === "post_failed") {
        return {
          state: {
            ...errorState(state, COLLAB_COPY.notice.chatFailed + COLLAB_COPY.separator + action.outcome.error),
            busyKey: null,
            chatText: action.text,
            chatPending: null,
            chatStatus: null,
          },
          effects: [],
        };
      }
      return {
        state: {
          ...state,
          busyKey: null,
          chatPending: null,
          chatStatus: chatStatusOf(action.outcome),
        },
        effects: [],
      };
    }
    case "set_gate_note":
      return { state: { ...state, gateNote: action.text }, effects: [] };
    case "upload_materials": {
      if (action.files.length === 0 || state.busyKey) return { state, effects: [] };
      return {
        state: { ...state, busyKey: "materials", notice: null },
        effects: [{ type: "upload_materials", files: action.files }],
      };
    }
    case "materials_settled": {
      if (state.busyKey !== "materials") return { state, effects: [] };
      if (!action.ok) {
        return {
          state: {
            ...errorState(
              state,
              COLLAB_COPY.notice.materialsFailed + COLLAB_COPY.separator + (action.error ?? ""),
            ),
            busyKey: null,
          },
          effects: [],
        };
      }
      return {
        state: {
          ...state,
          busyKey: null,
          notice: {
            tone: "success",
            text: COLLAB_COPY.notice.materialsUploaded(action.uploaded),
          },
        },
        effects: [],
      };
    }
    case "decide_gate": {
      if (state.busyKey) return { state, effects: [] };
      const note = state.gateNote.trim();
      if (action.decision === "return" && !note) {
        return { state: errorState(state, COLLAB_COPY.notice.returnNeedsNote), effects: [] };
      }
      return {
        state: { ...state, busyKey: `gate:${action.gateId}`, notice: null },
        effects: [{ type: "decide_gate", gateId: action.gateId, decision: action.decision, note }],
      };
    }
    case "gate_settled": {
      if (state.busyKey !== `gate:${action.gateId}`) return { state, effects: [] };
      if (!action.ok) {
        return {
          state: {
            ...errorState(state, COLLAB_COPY.notice.gateFailed + COLLAB_COPY.separator + (action.error ?? "")),
            busyKey: null,
          },
          effects: [],
        };
      }
      // A return also re-dispatches the reviewed step; its outcome is reported
      // rather than swallowed, because a return without a rework task leaves
      // the step waiting for a person to start it.
      return {
        state: {
          ...state,
          busyKey: null,
          gateNote: "",
          notice: action.rework ? reworkNotice(action.rework) : state.notice,
        },
        effects: [],
      };
    }
    case "accept_step": {
      if (state.busyKey || !stepOf(state.config, action.stepId)) return { state, effects: [] };
      return {
        state: { ...state, busyKey: `accept:${action.stepId}`, notice: null },
        effects: [{ type: "accept_step", stepId: action.stepId }],
      };
    }
    case "accept_settled": {
      if (state.busyKey !== `accept:${action.stepId}`) return { state, effects: [] };
      if (!action.ok) {
        return {
          state: { ...errorState(state, COLLAB_COPY.notice.acceptFailed + COLLAB_COPY.separator + (action.error ?? "")), busyKey: null },
          effects: [],
        };
      }
      return {
        state: { ...state, busyKey: null, notice: { tone: "success", text: COLLAB_COPY.notice.accepted } },
        effects: [],
      };
    }
    case "dismiss_notice":
      return { state: { ...state, notice: null }, effects: [] };
    default:
      return { state, effects: [] };
  }
}
