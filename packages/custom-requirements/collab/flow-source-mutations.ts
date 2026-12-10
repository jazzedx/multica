import type { IssueWorkflow, IssueWorkflowStep, IssueWorkflowWriteRequest } from "@multica/core/types";
import type { HandlerRef } from "./contract";
import type { FlowSourceMemberRow } from "./flow-source";

/**
 * Writing flow configuration back to Multica (MULT-36).
 *
 * A handler or a step's instructions/next/back can be edited on the page, but
 * the durable copy is the workflow row: the platform stores each column's
 * handoff and appends it to the handler's brief. These builders therefore
 * rewrite the whole ordered step list from the workflow read a moment ago —
 * the API replaces steps, so a partial write would drop the others — and never
 * touch issues or runs. Saving a configuration starts nothing; only a dispatch
 * does.
 */

export interface WorkflowHandoffUpdate {
  /** The workflow column being edited. */
  statusKey: string;
  /** New handler; undefined keeps the current one, null clears it. */
  handler?: HandlerRef | null;
  /** New instructions; undefined keeps them. */
  instructions?: string;
  /** New next status; undefined keeps it, "" clears it. */
  nextStatusKey?: string;
  /** New back status; undefined keeps it, "" clears it. */
  backStatusKey?: string;
}

/**
 * The platform's handler shape. A `member` handoff stores the account's user
 * id, not the member row id the page uses, so the row is resolved back here.
 */
export function workflowHandlerFromRef(
  handler: HandlerRef | null,
  members: readonly FlowSourceMemberRow[],
): IssueWorkflowStep["handler"] {
  if (!handler) return { type: "none" };
  if (handler.kind === "member") {
    const member = members.find((item) => item.id === handler.id || item.user_id === handler.id);
    return { type: "member", id: member?.user_id ?? handler.id };
  }
  return { type: handler.kind, id: handler.id };
}

/** Every step as the write API takes it, in board order. */
export function workflowWriteRequest(steps: readonly IssueWorkflowStep[]): IssueWorkflowWriteRequest {
  return {
    steps: steps.map((step) => ({
      status_key: step.status_key,
      handler: step.handler,
      instructions: step.instructions,
      next_status_key: step.next_status_key ?? "",
      back_status_key: step.back_status_key ?? "",
    })),
  };
}

/**
 * The workflow's steps with one column's handoff replaced. Every other step —
 * including built-in parking and closing columns — keeps its handler,
 * instructions and next/back, and the order stays as the platform had it.
 */
export function workflowStepsAfterHandoff(
  steps: readonly IssueWorkflowStep[],
  update: WorkflowHandoffUpdate,
  members: readonly FlowSourceMemberRow[],
): IssueWorkflowStep[] {
  const index = steps.findIndex((step) => step.status_key === update.statusKey);
  if (index < 0) {
    throw new Error(`工作流不包含步骤「${update.statusKey}」，配置未保存`);
  }
  return steps.map((step, position) => {
    if (position !== index) return step;
    return {
      ...step,
      handler: update.handler === undefined ? step.handler : workflowHandlerFromRef(update.handler, members),
      instructions: update.instructions === undefined ? step.instructions : update.instructions,
      next_status_key: update.nextStatusKey === undefined ? step.next_status_key : update.nextStatusKey,
      back_status_key: update.backStatusKey === undefined ? step.back_status_key : update.backStatusKey,
    };
  });
}

/** The one platform write the save needs; a port so tests never reach the network. */
export interface WorkflowWritePort {
  updateIssueWorkflow(id: string, data: IssueWorkflowWriteRequest): Promise<IssueWorkflow>;
}

/**
 * Saves one column's handoff and returns the workflow the server stored. The
 * returned row, not the request, is the proof that the edit persists across a
 * refresh.
 */
export async function saveWorkflowHandoff(
  port: WorkflowWritePort,
  input: {
    workflow: IssueWorkflow;
    members: readonly FlowSourceMemberRow[];
    update: WorkflowHandoffUpdate;
  },
): Promise<IssueWorkflow> {
  const steps = workflowStepsAfterHandoff(input.workflow.steps, input.update, input.members);
  return port.updateIssueWorkflow(input.workflow.id, workflowWriteRequest(steps));
}

/** Saves only who takes a step. */
export function saveStepHandler(
  port: WorkflowWritePort,
  input: {
    workflow: IssueWorkflow;
    members: readonly FlowSourceMemberRow[];
    statusKey: string;
    handler: HandlerRef | null;
  },
): Promise<IssueWorkflow> {
  return saveWorkflowHandoff(port, {
    workflow: input.workflow,
    members: input.members,
    update: { statusKey: input.statusKey, handler: input.handler },
  });
}
