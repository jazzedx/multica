import type { AdapterDispatchResult, MulticaCollabAdapter } from "../dispatch/adapter";
import type { AssistantReply } from "./assistant";
import { chatComment } from "./chat";
import { gateOf } from "./config";
import { COLLAB_COPY } from "./copy";
import type {
  DispatchCommand,
  DispatchRecord,
  FlowConfig,
  GateRule,
  HandlerRef,
  StepArtifact,
} from "./contract";
import { scopeApprovalProblems } from "./scope";
import type { StepMaterial } from "./workbench-types";
import { isPermissionDenied } from "./workflow";
import type { FlowPosition, GateReworkOutcome, WorkbenchAction, WorkbenchEffect } from "./workbench-state";

/** How an effect reports its outcome: the reducer's own dispatch. */
export type Send = (action: WorkbenchAction) => void;

/**
 * Runs what the reducer asks for. Every write goes through the MULT-32
 * adapter; this module holds no state and decides nothing about what a
 * dispatch means — it only sequences the calls and reports what came back.
 */

export interface WorkbenchPorts {
  adapter: Pick<
    MulticaCollabAdapter,
    "dispatch" | "reconcile" | "enterStep" | "acceptStep" | "recordReturn"
  >;
  rootIssueId: string;
  /** Posts a comment on the root issue. */
  post: (input: { content: string; attachmentIds?: string[] }) => Promise<unknown>;
  /**
   * Asks the workbench assistant one question about the root issue. The
   * endpoint fixes the prompt and the model; the caller only says which step
   * the reader has selected and what was asked.
   */
  askAssistant: (input: {
    issueId: string;
    stageId: string | null;
    message: string;
    /** The selected agent; omitted leaves the server default (Mika). */
    agentId?: string | null;
  }) => Promise<AssistantReply>;
  /** Uploads one file to the root issue and names it for the step inputs. */
  uploadMaterial: (file: File) => Promise<StepMaterial>;
  /**
   * Builds the rework dispatch a gate's return hands back: the reviewed step,
   * a new round's dispatch_key, and the return reason as a constraint. Null
   * when that step has no handler, so the return stands without a task.
   */
  rework: (gateId: string, note: string) => DispatchCommand | null;
  /**
   * Saves a step's handler on the workflow. The workflow's own instructions are
   * sent back unchanged, because the handoff write replaces the whole step.
   */
  saveHandler: (input: {
    statusKey: string;
    handler: HandlerRef | null;
    instructions: string;
  }) => Promise<void>;
  /** The workflow's raw instructions by status key, as read with the chain. */
  instructions: () => Readonly<Record<string, string>>;
  config: () => FlowConfig;
  /** Where the flow stands right now. */
  position: () => FlowPosition;
  /** The products registered on the root issue; the scope gate checks them. */
  artifacts: () => readonly StepArtifact[];
}

/**
 * Binds the current assistant selection to the chat port. The selected agent
 * is read at request time, so switching agents never rebuilds the effect
 * runner; no selection leaves `agentId` unset and the server falls back to its
 * default (Mika).
 */
export function withAssistantAgent(
  ask: WorkbenchPorts["askAssistant"],
  getAgentId: () => string | null | undefined,
): WorkbenchPorts["askAssistant"] {
  return (input) => ask({ ...input, agentId: getAgentId() ?? undefined });
}

/** The platform's own note prefix: a note is stored like any comment and never starts a run. */
const NOTE = "/note";

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The HTTP status an error carries, when it is one. */
function statusOf(error: unknown): number | null {
  const status =
    typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  return typeof status === "number" ? status : null;
}

/**
 * Whether the endpoint refused this request rather than failed to answer it:
 * a 4xx that is not a permission problem (a message it will not take, a
 * request it cannot read). The assistant itself is fine, so the page must not
 * call it unavailable.
 */
function isRequestRefused(error: unknown): boolean {
  const status = statusOf(error);
  return status !== null && status >= 400 && status < 500 && status !== 401 && status !== 403;
}

/**
 * The comment that approves a gate. It carries the same marker the MULT-28
 * pipeline reads, so both pages agree on what has been approved.
 */
export function gateApprovalComment(gate: Pick<GateRule, "id" | "title">, note: string): string {
  const lines = [NOTE, `<!-- pipeline:gate gate=${gate.id} -->`, "", `人工门禁「${gate.title}」已通过。`];
  if (note) lines.push("", note);
  return lines.join("\n");
}

/**
 * A dispatch that threw left no answer. Only the adapter's read-only
 * `reconcile` settles it, so the same intent is never created twice; when
 * even that read fails the outcome stays unknown and the step is locked.
 */
export async function settleThrownDispatch(
  adapter: Pick<MulticaCollabAdapter, "reconcile">,
  rootIssueId: string,
  error: unknown,
  command: Pick<DispatchRecord, "dispatch_key" | "source_step" | "target" | "stage" | "start_mode">,
): Promise<AdapterDispatchResult> {
  try {
    const settled = await adapter.reconcile(rootIssueId, command.dispatch_key);
    // A refusal means nothing holds the key, so nothing was created: the
    // error itself is the answer and no run waits to be reconciled.
    if (settled.status === "rejected") {
      return { status: "rejected", error: { code: "invalid_command", message: errorText(error) } };
    }
    return settled;
  } catch {
    return {
      status: "unknown",
      record: {
        ...command,
        dispatch_key: command.dispatch_key,
        parent_issue_id: rootIssueId,
        child_issue_id: null,
        status: "unknown",
      },
      message: errorText(error),
    };
  }
}

/** How a rework dispatch ended, in the words the page reports it with. */
function reworkOutcome(result: AdapterDispatchResult): GateReworkOutcome {
  if (result.status === "created" || result.status === "accepted") return { status: "dispatched" };
  if (result.status === "rejected") return { status: "rejected", error: result.error.message };
  return { status: "unknown", error: "message" in result && result.message ? result.message : "" };
}

/** Runs one effect and reports how it ended. Resolves even when the platform refuses. */
export async function runWorkbenchEffect(
  effect: WorkbenchEffect,
  ports: WorkbenchPorts,
  send: Send,
): Promise<void> {
  switch (effect.type) {
    case "dispatch": {
      const stepId = effect.command.source_step;
      let result: AdapterDispatchResult;
      try {
        // Entering the step is what makes its dispatches current; one raised
        // for a step the root issue has left is refused as stale.
        if (ports.position().currentStep !== stepId) await ports.adapter.enterStep(ports.rootIssueId, stepId);
        result = await ports.adapter.dispatch(effect.command);
      } catch (error) {
        result = await settleThrownDispatch(ports.adapter, ports.rootIssueId, error, effect.command);
      }
      send({ type: "dispatch_settled", stepId, result });
      return;
    }
    case "send_chat": {
      // The person's own message is written first: whatever the assistant does
      // next, the question is already in the issue's comment thread. Both
      // messages carry the platform's note prefix so chatting never starts an
      // agent run.
      const quote = effect.context ? `${COLLAB_COPY.chat.quotePrefix}${effect.context}\n\n` : "";
      try {
        await ports.post({ content: chatComment("user", `${quote}${effect.text}`) });
      } catch (error) {
        send({ type: "chat_settled", text: effect.text, outcome: { kind: "post_failed", error: errorText(error) } });
        return;
      }
      let answer: AssistantReply;
      try {
        answer = await ports.askAssistant({
          issueId: ports.rootIssueId,
          stageId: effect.stageId,
          message: effect.text,
        });
      } catch (error) {
        // Never retried on its own: a second question would be a second
        // message, and the first one is already on the issue.
        send({
          type: "chat_settled",
          text: effect.text,
          outcome: isPermissionDenied(error)
            ? { kind: "forbidden", reason: errorText(error) }
            : isRequestRefused(error)
              ? { kind: "refused", reason: errorText(error) }
              : { kind: "unavailable", reason: errorText(error) },
        });
        return;
      }
      if (!answer.available) {
        send({ type: "chat_settled", text: effect.text, outcome: { kind: "unavailable", reason: answer.reason } });
        return;
      }
      try {
        await ports.post({ content: chatComment("assistant", answer.reply) });
      } catch (error) {
        send({ type: "chat_settled", text: effect.text, outcome: { kind: "reply_failed", error: errorText(error) } });
        return;
      }
      send({ type: "chat_settled", text: effect.text, outcome: { kind: "replied" } });
      return;
    }
    case "upload_materials": {
      try {
        const uploaded: StepMaterial[] = [];
        for (const file of effect.files) {
          const material = await ports.uploadMaterial(file);
          if (!material.id) throw new Error(COLLAB_COPY.inputs.uploadNoId);
          uploaded.push(material);
        }
        if (uploaded.length > 0) {
          // A /note binds the files to a human-only comment on the root issue:
          // they show up on its timeline without starting or steering an agent.
          await ports.post({
            content: [
              NOTE,
              "",
              COLLAB_COPY.panel.stepConfig.uploadComment(uploaded.map((material) => material.title).join("、")),
            ].join("\n"),
            attachmentIds: uploaded.map((material) => material.id),
          });
        }
        send({ type: "materials_settled", ok: true, uploaded: uploaded.length, error: null });
      } catch (error) {
        send({ type: "materials_settled", ok: false, uploaded: 0, error: errorText(error) });
      }
      return;
    }
    case "decide_gate": {
      try {
        const gate = gateOf(ports.config(), effect.gateId);
        if (!gate) throw new Error(`未知门禁：${effect.gateId}`);
        if (effect.decision === "approve") {
          // The scope gate confirms the product step's own output: a current
          // PRD and a current UED on the root issue. Approving without them
          // would finalize a PRD nobody can read, so the approval is refused
          // and nothing is recorded.
          const problems = scopeApprovalProblems(ports.config(), gate.id, ports.artifacts());
          if (problems.length > 0) throw new Error(problems.join("；"));
          await ports.post({ content: gateApprovalComment(gate, effect.note) });
          send({ type: "gate_settled", gateId: effect.gateId, ok: true, error: null });
          return;
        }
        // The gate sends the work it unlocked back to the step it reviews,
        // and the root issue goes back to that step to take the rework.
        const to = gate.afterStep;
        const from = gate.unlocks[0];
        if (!from || from === to) throw new Error("这道门禁没有可退回的后续步骤");
        await ports.adapter.recordReturn(ports.rootIssueId, from, to);
        await ports.adapter.enterStep(ports.rootIssueId, to);
        // A return is a new round of work: the reviewed step is dispatched
        // again under its own new key, so the rework is a real task instead of
        // a duplicate of the dispatch the gate rejected.
        const command = ports.rework(effect.gateId, effect.note);
        let rework: GateReworkOutcome = { status: "skipped" };
        if (command) {
          try {
            rework = reworkOutcome(await ports.adapter.dispatch(command));
          } catch (error) {
            rework = reworkOutcome(
              await settleThrownDispatch(ports.adapter, ports.rootIssueId, error, command),
            );
          }
        }
        send({ type: "gate_settled", gateId: effect.gateId, ok: true, error: null, rework });
      } catch (error) {
        send({ type: "gate_settled", gateId: effect.gateId, ok: false, error: errorText(error) });
      }
      return;
    }
    case "accept_step": {
      try {
        await ports.adapter.acceptStep(ports.rootIssueId, effect.stepId);
        send({ type: "accept_settled", stepId: effect.stepId, ok: true, error: null });
      } catch (error) {
        send({ type: "accept_settled", stepId: effect.stepId, ok: false, error: errorText(error) });
      }
      return;
    }
    case "save_handler": {
      try {
        await ports.saveHandler({
          statusKey: effect.stepId,
          handler: effect.handler,
          instructions: ports.instructions()[effect.stepId] ?? "",
        });
        send({ type: "handler_settled", stepId: effect.stepId, ok: true, error: null, previous: effect.previous });
      } catch (error) {
        send({
          type: "handler_settled",
          stepId: effect.stepId,
          ok: false,
          error: errorText(error),
          previous: effect.previous,
        });
      }
      return;
    }
  }
}
