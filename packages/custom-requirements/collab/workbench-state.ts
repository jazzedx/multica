import { COLLAB_COPY } from "./copy";
import { stepOf, stepOrder } from "./network";
import type {
  CollabDensity,
  CollabFlowConfig,
  CollabGateDecision,
  CollabHandlerKind,
  CollabPanel,
  CollabSelection,
  CollabStartMode,
  CollabStepConfig,
  DispatchCommand,
  DispatchResult,
} from "./types";

/**
 * The workbench's whole behaviour is one pure reducer: every action returns
 * the next state and the side effects it asks for. The components only render
 * the state and run the effects, which is what lets a test state "editing a
 * configuration asks for no dispatch" without a browser.
 */
export interface HandlerDraft {
  stepId: string;
  kind: CollabHandlerKind;
  id: string;
  name: string;
  startMode: CollabStartMode;
}

export interface WorkbenchNotice {
  tone: "error" | "success" | "info";
  text: string;
}

export interface WorkbenchState {
  /** The configuration the page shows, including edits not saved yet. */
  config: CollabFlowConfig;
  /** The configuration as last saved on the root issue. */
  savedConfig: CollabFlowConfig;
  /** The root issue's UUID, as the dispatch contract's `parent_issue_id`. */
  rootIssueId: string;
  /** The root issue's identifier (e.g. `MULT-40`), as a person reads it. */
  rootIssueKey: string;
  briefTitle: string | null;
  selection: CollabSelection | null;
  density: CollabDensity;
  expandedSquads: string[];
  draft: HandlerDraft | null;
  /** The effect in flight, e.g. `dispatch:research`; one at a time. */
  busyKey: string | null;
  notice: WorkbenchNotice | null;
  /** Steps whose last dispatch came back uncertain; they are not retried blindly. */
  lockedSteps: string[];
  /** Accepted dispatches per step; part of the dispatch key. */
  attempts: Record<string, number>;
  chatText: string;
  gateNote: string;
}

export type WorkbenchEffect =
  | { type: "save_config"; config: CollabFlowConfig }
  | { type: "dispatch"; command: DispatchCommand }
  | { type: "send_chat"; text: string; context: string | null }
  | { type: "decide_gate"; stepId: string; decision: CollabGateDecision; note: string };

export type WorkbenchAction =
  | { type: "select"; selection: CollabSelection | null }
  | { type: "set_density"; density: CollabDensity }
  | { type: "toggle_squad"; squadId: string }
  | {
      type: "edit_handler";
      stepId: string;
      kind: CollabHandlerKind;
      id: string;
      name: string;
      startMode: CollabStartMode;
    }
  | { type: "cancel_draft" }
  | { type: "apply_draft" }
  | { type: "save_config" }
  | { type: "save_settled"; ok: boolean; error: string | null }
  | { type: "start_step"; stepId: string }
  | { type: "dispatch_settled"; stepId: string; result: DispatchResult }
  | { type: "set_chat_text"; text: string }
  | { type: "send_chat" }
  | { type: "chat_settled"; ok: boolean; error: string | null; text: string }
  | { type: "set_gate_note"; text: string }
  | { type: "decide_gate"; stepId: string; decision: CollabGateDecision }
  | { type: "gate_settled"; stepId: string; ok: boolean; error: string | null }
  | { type: "dismiss_notice" };

const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨"];

function chainLabel(config: CollabFlowConfig, stepId: string): string {
  const step = stepOf(config, stepId);
  if (!step) return stepId;
  const order = stepOrder(config, stepId);
  return `${CIRCLED[order - 1] ?? `${order}.`} ${step.title}`;
}

/** The line a chat message quotes so a reader knows which node it is about. */
export function chatContext(
  selection: CollabSelection | null,
  config: CollabFlowConfig,
  labels: Readonly<Record<string, string>> = {},
): string | null {
  if (!selection) return null;
  if (selection.kind === "step") {
    const step = stepOf(config, selection.id);
    // A squad owns a step through its leader; the squad's name adds nothing here.
    const named = step?.handler && step.handler.kind !== "squad" ? `${COLLAB_COPY.dot}${step.handler.name}` : "";
    return chainLabel(config, selection.id) + named;
  }
  if (selection.kind === "actor") {
    const [, kind, id] = selection.id.split(":");
    const handler = config.steps
      .map((step) => step.handler)
      .find((candidate) => candidate && candidate.id === id && (kind === "leader" ? candidate.kind === "squad" : candidate.kind === kind));
    return handler ? `${handler.name}${handler.kind === "squad" ? " Leader" : ""}` : labels[selection.id] ?? null;
  }
  return labels[selection.id] ?? null;
}

/** Which side panel a selection opens. */
export function panelFor(selection: CollabSelection | null, config: CollabFlowConfig): CollabPanel {
  if (!selection) return "overview";
  if (selection.kind === "step") return stepOf(config, selection.id)?.kind === "gate" ? "gate_form" : "step_config";
  if (selection.kind === "artifact") return "artifact";
  if (selection.kind === "task") return "task";
  return "actor";
}

/** The command the page hands to the dispatch adapter for one step. */
export function buildDispatchCommand(input: {
  rootIssueId: string;
  rootIssueKey: string;
  step: CollabStepConfig;
  order: number;
  attempt: number;
  briefTitle: string | null;
}): DispatchCommand {
  const { step } = input;
  if (!step.handler) throw new Error(`步骤 ${step.id} 没有执行者，不能派发`);
  const lines = [`${step.title}：${step.summary}`];
  if (step.artifactLabel) lines.push(`预期产物：${step.artifactLabel}`);
  if (input.briefTitle) lines.push(`输入材料：${input.briefTitle}`);
  return {
    parent_issue_id: input.rootIssueId,
    source_step: step.id,
    title: `${step.title} · ${input.rootIssueKey}`,
    instructions: lines.join("\n"),
    target: { kind: step.handler.kind, id: step.handler.id },
    stage: input.order,
    start_mode: step.startMode,
    expected_outputs: step.artifactLabel ? [step.artifactLabel] : [],
    dispatch_key: `${input.rootIssueKey}:${step.id}:${input.attempt}`,
  };
}

export function initialWorkbenchState(input: {
  config: CollabFlowConfig;
  savedConfig?: CollabFlowConfig;
  currentStepId: string | null;
  rootIssueId: string;
  rootIssueKey?: string;
  briefTitle?: string | null;
}): WorkbenchState {
  return {
    config: input.config,
    savedConfig: input.savedConfig ?? input.config,
    rootIssueId: input.rootIssueId,
    rootIssueKey: input.rootIssueKey ?? input.rootIssueId,
    briefTitle: input.briefTitle ?? null,
    selection: input.currentStepId ? { kind: "step", id: input.currentStepId } : null,
    density: "overview",
    expandedSquads: [],
    draft: null,
    busyKey: null,
    notice: null,
    lockedSteps: [],
    attempts: {},
    chatText: "",
    gateNote: "",
  };
}

function sameConfig(a: CollabFlowConfig, b: CollabFlowConfig): boolean {
  return JSON.stringify(a.steps) === JSON.stringify(b.steps);
}

function errorState(state: WorkbenchState, text: string): WorkbenchState {
  return { ...state, notice: { tone: "error", text } };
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
    case "edit_handler": {
      const step = stepOf(state.config, action.stepId);
      // A gate is decided by a person; it has nothing to dispatch to.
      if (!step || step.kind === "gate") return { state, effects: [] };
      return {
        state: {
          ...state,
          draft: {
            stepId: action.stepId,
            kind: action.kind,
            id: action.id,
            name: action.name,
            startMode: action.startMode,
          },
          notice: null,
        },
        effects: [],
      };
    }
    case "cancel_draft":
      return { state: { ...state, draft: null }, effects: [] };
    case "apply_draft": {
      if (!state.draft) return { state, effects: [] };
      const { draft } = state;
      return {
        state: {
          ...state,
          draft: null,
          config: {
            steps: state.config.steps.map((step) =>
              step.id === draft.stepId
                ? { ...step, handler: { kind: draft.kind, id: draft.id, name: draft.name }, startMode: draft.startMode }
                : step,
            ),
          },
        },
        effects: [],
      };
    }
    case "save_config": {
      if (sameConfig(state.config, state.savedConfig)) return { state, effects: [] };
      return {
        state: { ...state, busyKey: "save", notice: null },
        effects: [{ type: "save_config", config: state.config }],
      };
    }
    case "save_settled": {
      if (state.busyKey !== "save") return { state, effects: [] };
      if (!action.ok) {
        return {
          state: {
            ...errorState(state, COLLAB_COPY.notice.saveFailed + COLLAB_COPY.separator + (action.error ?? "")),
            busyKey: null,
          },
          effects: [],
        };
      }
      return {
        state: {
          ...state,
          savedConfig: state.config,
          busyKey: null,
          notice: { tone: "info", text: COLLAB_COPY.notice.saved },
        },
        effects: [],
      };
    }
    case "start_step": {
      const step = stepOf(state.config, action.stepId);
      if (!step || step.kind === "gate") return { state: errorState(state, COLLAB_COPY.notice.gateNotStartable), effects: [] };
      if (state.lockedSteps.includes(action.stepId)) return { state, effects: [] };
      if (state.busyKey) return { state, effects: [] };
      if (state.draft) return { state: errorState(state, COLLAB_COPY.panel.stepConfig.draftPending), effects: [] };
      if (!step.handler) return { state: errorState(state, COLLAB_COPY.notice.noHandler), effects: [] };
      const attempt = state.attempts[action.stepId] ?? 0;
      return {
        state: { ...state, busyKey: `dispatch:${action.stepId}`, notice: null },
        effects: [
          {
            type: "dispatch",
            command: buildDispatchCommand({
              rootIssueId: state.rootIssueId,
              rootIssueKey: state.rootIssueKey,
              step,
              order: stepOrder(state.config, action.stepId),
              attempt,
              briefTitle: state.briefTitle,
            }),
          },
        ],
      };
    }
    case "dispatch_settled": {
      if (state.busyKey !== `dispatch:${action.stepId}`) return { state, effects: [] };
      if (action.result.accepted) {
        return {
          state: {
            ...state,
            busyKey: null,
            attempts: { ...state.attempts, [action.stepId]: (state.attempts[action.stepId] ?? 0) + 1 },
            notice: { tone: "success", text: COLLAB_COPY.notice.accepted },
          },
          effects: [],
        };
      }
      const uncertain = action.result.code === "uncertain";
      return {
        state: {
          ...errorState(
            state,
            uncertain
              ? COLLAB_COPY.notice.dispatchUncertain
              : COLLAB_COPY.notice.dispatchRejected + COLLAB_COPY.separator + action.result.message,
          ),
          busyKey: null,
          lockedSteps: uncertain ? [...state.lockedSteps, action.stepId] : state.lockedSteps,
        },
        effects: [],
      };
    }
    case "set_chat_text":
      return { state: { ...state, chatText: action.text }, effects: [] };
    case "send_chat": {
      const text = state.chatText.trim();
      if (!text || state.busyKey) return { state, effects: [] };
      return {
        state: { ...state, busyKey: "chat", chatText: "", notice: null },
        effects: [{ type: "send_chat", text, context: chatContext(state.selection, state.config) }],
      };
    }
    case "chat_settled":
      if (!action.ok) {
        return {
          state: {
            ...errorState(state, COLLAB_COPY.notice.chatFailed + COLLAB_COPY.separator + (action.error ?? "")),
            busyKey: null,
            chatText: action.text,
          },
          effects: [],
        };
      }
      return { state: { ...state, busyKey: null }, effects: [] };
    case "set_gate_note":
      return { state: { ...state, gateNote: action.text }, effects: [] };
    case "decide_gate": {
      const step = stepOf(state.config, action.stepId);
      if (!step || step.kind !== "gate" || state.busyKey) return { state, effects: [] };
      const note = state.gateNote.trim();
      if (action.decision === "return" && !note) {
        return { state: errorState(state, COLLAB_COPY.notice.returnNeedsNote), effects: [] };
      }
      return {
        state: { ...state, busyKey: `gate:${action.stepId}`, notice: null },
        effects: [{ type: "decide_gate", stepId: action.stepId, decision: action.decision, note }],
      };
    }
    case "gate_settled": {
      if (state.busyKey !== `gate:${action.stepId}`) return { state, effects: [] };
      if (!action.ok) {
        return {
          state: {
            ...errorState(state, COLLAB_COPY.notice.gateFailed + COLLAB_COPY.separator + (action.error ?? "")),
            busyKey: null,
          },
          effects: [],
        };
      }
      return { state: { ...state, busyKey: null, gateNote: "" }, effects: [] };
    }
    case "dismiss_notice":
      return { state: { ...state, notice: null }, effects: [] };
    default:
      return { state, effects: [] };
  }
}
