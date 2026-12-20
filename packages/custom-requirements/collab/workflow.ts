import { workflowMiddleKeys } from "@multica/core/issue-workflows";
import type {
  IssueWorkflow,
  IssueWorkflowHandler,
  SetWorkflowHandoffRequest,
} from "@multica/core/types";
import { UNIFIED_WORKFLOW_NAME } from "../model";
import type {
  CollabSetup,
  FlowConfig,
  FlowStep,
  GateRule,
  HandlerRef,
  SquadBinding,
} from "./contract";
import type { WorkbenchDirectory } from "./workbench-types";
import { withScopeGate } from "./scope";

/**
 * The requirement flow as Multica data.
 *
 * The flow is the full-chain workflow the server seeds
 * (`server/internal/custom/unifiedpipeline`): a persisted set of columns, each
 * with its own handler, alternating an agent station and a person gate. This
 * module only translates that workflow into the page's chain and reports what
 * the workspace is missing; it never invents a step, a handler or a leader,
 * and it never writes a workflow of its own.
 */

/** Whether this workflow is the seeded requirement pipeline, by the name a person sees. */
function isRequirementWorkflow(workflow: Pick<IssueWorkflow, "name">): boolean {
  return workflow.name.trim() === UNIFIED_WORKFLOW_NAME;
}

/**
 * Status keys of the v1.1 eight-column unified pipeline. Backlog is its fixed
 * head and never a middle row; the rest render as stage cards, and `biz_audit`
 * is the person-handled stage that also carries its own review gate.
 */
const V11_STAGE_KEYS = new Set([
  "design_spec",
  "ready",
  "in_progress",
  "code_review",
  "biz_audit",
  "ready_to_release",
  "released",
]);

/** A stage column of the unified (stage_N / v1.1) or linear (flow_*) pipelines. */
function isStageKey(key: string): boolean {
  return /^stage_\d+$/.test(key) || /^flow_[a-z]+$/.test(key) || V11_STAGE_KEYS.has(key);
}

/**
 * The workflow the issue's project actually runs: the one its project binds,
 * else the workspace's unified workflow by name, else null. A project
 * binds a workflow under any name, so the binding wins over the name. Default
 * is never used: it is the platform's parking/closing board, not this page's
 * pipeline, and an explicitly bound Default is treated as "no requirement
 * flow" so the page can say the workspace was never seeded.
 */
export function findCollabWorkflow(
  workflows: readonly IssueWorkflow[],
  projectId: string | null | undefined,
): IssueWorkflow | null {
  const own = workflows.filter((workflow) => !workflow.is_default);
  if (projectId) {
    const bound = own.filter((workflow) => workflow.project_ids.includes(projectId));
    const namedBound = bound.filter(isRequirementWorkflow);
    if (namedBound.length > 0) return namedBound[0]!;
    // One binding is the project's flow whatever it is called; several without
    // a known name is ambiguous, and the page says it has no flow to draw.
    if (bound.length === 1) return bound[0]!;
  }
  const named = own.filter(isRequirementWorkflow);
  return named.length > 0 ? named[0]! : null;
}

/** A workflow handler as the workbench's handler reference; unconfigured is null. */
export function handlerRefOf(handler: IssueWorkflowHandler | undefined): HandlerRef | null {
  if (!handler) return null;
  if (handler.type !== "agent" && handler.type !== "squad" && handler.type !== "member") return null;
  const id = handler.id?.trim();
  return id ? { kind: handler.type, id } : null;
}

/** The one line of a handoff's instructions a reader sees as its summary. */
function instructionsLine(instructions: string | undefined): string {
  return (instructions ?? "").split("\n").map((part) => part.trim()).find(Boolean) ?? "";
}

interface WorkflowRow {
  key: string;
  title: string;
  handler: HandlerRef | null;
  instructions: string;
}

function rowsOf(workflow: IssueWorkflow, statusNames: Readonly<Record<string, string>>): WorkflowRow[] {
  const byKey = new Map(workflow.steps.map((step) => [step.status_key, step]));
  return workflowMiddleKeys(workflow)
    .map((key) => {
      const step = byKey.get(key);
      if (!step) return null;
      return {
        key,
        title: statusNames[key]?.trim() || key,
        handler: handlerRefOf(step.handler),
        instructions: step.instructions ?? "",
      };
    })
    .filter((row): row is WorkflowRow => row !== null);
}

/**
 * A person-handled column that is the last human checkpoint before an agent
 * takes over is the flow's gate: in the unified workflow every `gate_n`
 * column sits between two agent stations. A person column followed by another
 * person column is a step; without a step before it or after it there is
 * nothing to gate.
 */
function gateIndexesOf(rows: readonly WorkflowRow[]): Set<number> {
  const indexes = new Set<number>();
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index]?.handler?.kind !== "member") continue;
    // A pipeline stage handled by a person (人工审核 / 审核) is its own stage
    // card and carries its own review gate, not a folded legacy gate column.
    if (isStageKey(rows[index]!.key)) continue;
    const next = rows[index + 1]?.handler;
    if (!next || next.kind === "member") continue;
    if (!rows.slice(0, index).some((row) => row.handler)) continue;
    indexes.add(index);
  }
  return indexes;
}

/**
 * The gate columns of a workflow, by status key, under the same rule as
 * `gateIndexesOf`. A stage grouping that folds the same columns must read
 * gates the same way the workbench draws the chain.
 */
export function gateKeysOf(
  workflow: IssueWorkflow,
  statusNames: Readonly<Record<string, string>>,
): Set<string> {
  const rows = rowsOf(workflow, statusNames);
  return new Set([...gateIndexesOf(rows)].map((index) => rows[index]!.key));
}

export interface WorkflowFlow {
  config: FlowConfig;
  /** The raw handoff instructions by status key, sent back unchanged on a handler edit. */
  instructions: Record<string, string>;
  /** Steps whose handler the workflow does not configure. */
  unconfigured: string[];
}

/** The main chain and its gate, read from the workflow's columns. */
export function flowFromWorkflow(
  workflow: IssueWorkflow,
  statusNames: Readonly<Record<string, string>>,
): WorkflowFlow {
  const rows = rowsOf(workflow, statusNames);
  const gateIndexes = gateIndexesOf(rows);
  const steps: FlowStep[] = [];
  const gates: GateRule[] = [];
  const instructions: Record<string, string> = {};
  const unconfigured: string[] = [];
  const stepIdByRow = new Map<number, string>();

  // Steps get their place and id first, so a gate can name the steps it
  // unlocks even though they sit further down the workflow.
  rows.forEach((row, index) => {
    instructions[row.key] = row.instructions;
    if (!row.handler) unconfigured.push(row.key);
    if (gateIndexes.has(index)) return;
    stepIdByRow.set(index, row.key);
    steps.push({
      id: row.key,
      order: steps.length + 1,
      title: row.title,
      summary: instructionsLine(row.instructions) || row.title,
      handler: row.handler,
      role: null,
      expectedOutputs: [row.title],
      assistants: [],
    });
  });

  rows.forEach((row, index) => {
    if (!gateIndexes.has(index)) return;
    const after = rows
      .slice(0, index)
      .map((_, before) => stepIdByRow.get(before))
      .filter((id): id is string => Boolean(id))
      .at(-1);
    const unlocks = rows
      .slice(index + 1)
      .map((_, after) => stepIdByRow.get(index + 1 + after))
      .filter((id): id is string => Boolean(id));
    if (!after || unlocks.length === 0) return;
    gates.push({
      id: row.key,
      title: row.title,
      summary: instructionsLine(row.instructions) || "人工确认后进入后续步骤",
      afterStep: after,
      unlocks,
    });
  });

  // Each pipeline person stage (人工审核 / 审核) is also its own approval
  // gate: approving it completes that stage and unlocks every later stage.
  rows.forEach((row, index) => {
    if (!isStageKey(row.key) || row.handler?.kind !== "member") return;
    const unlocks = rows
      .slice(index + 1)
      .map((_, after) => stepIdByRow.get(index + 1 + after))
      .filter((id): id is string => Boolean(id));
    if (unlocks.length === 0) return;
    gates.push({
      id: `${row.key}_review`,
      title: row.title,
      summary: instructionsLine(row.instructions) || "人工审核通过后进入后续步骤",
      afterStep: row.key,
      unlocks,
    });
  });

  return { config: { steps, gates }, instructions, unconfigured };
}

export interface WorkflowSetup extends CollabSetup {
  workflowId: string;
  /** The raw handoff instructions by status key. */
  instructions: Record<string, string>;
}

function squadProblem(
  directory: WorkbenchDirectory,
  squadId: string,
  stepTitle: string,
): string | null {
  const squad = directory.squads.find((candidate) => candidate.id === squadId);
  if (!squad) return `工作流步骤「${stepTitle}」指向的 Squad 不存在或已归档`;
  if (!directory.agents.some((agent) => agent.id === squad.leaderId)) {
    return `Squad「${squad.name}」没有可用的 Leader`;
  }
  return null;
}

/** The Squad the chain hands work to, when the workflow names one. */
function squadHandlerOf(flow: WorkflowFlow, workflow: IssueWorkflow): HandlerRef | null {
  const stepSquad = flow.config.steps.find((step) => step.handler?.kind === "squad");
  if (stepSquad?.handler) return stepSquad.handler;
  for (const gate of flow.config.gates) {
    const row = workflow.steps.find((step) => step.status_key === gate.id);
    const handler = handlerRefOf(row?.handler);
    if (handler?.kind === "squad") return handler;
  }
  return null;
}

/**
 * A workflow's member handler stores the user id; the page's directory names a
 * person by the member row. Resolve to the row so every node, link and dispatch
 * agrees on one id.
 */
function canonicalHandler(handler: HandlerRef | null, directory: WorkbenchDirectory): HandlerRef | null {
  if (handler?.kind !== "member") return handler;
  const member = directory.members.find(
    (candidate) => candidate.id === handler.id || candidate.userId === handler.id,
  );
  return member ? { kind: "member", id: member.id } : handler;
}

/**
 * The page's configuration: the workflow's chain, the Squad binding the chain
 * actually names, and every gap in plain words. Nothing is filled in when the
 * workspace lacks a step handler, a Squad or its leader.
 */
export function collabSetupFromWorkflow(input: {
  workflow: IssueWorkflow;
  statusNames: Readonly<Record<string, string>>;
  directory: WorkbenchDirectory;
  requesterUserId: string | null;
}): WorkflowSetup {
  const { workflow, statusNames, directory, requesterUserId } = input;
  const flow = flowFromWorkflow(workflow, statusNames);
  const config: FlowConfig = withScopeGate({
    steps: flow.config.steps.map((step) => ({
      ...step,
      handler: canonicalHandler(step.handler, directory),
    })),
    gates: flow.config.gates,
  });
  const issues = flow.unconfigured.map(
    (key) => `工作流步骤「${statusNames[key] ?? key}」尚未配置 Handler`,
  );
  const add = (problem: string | null) => {
    if (problem && !issues.includes(problem)) issues.push(problem);
  };

  for (const step of config.steps) {
    if (step.handler?.kind === "squad") add(squadProblem(directory, step.handler.id, step.title));
  }
  for (const gate of config.gates) {
    const handler = handlerRefOf(workflow.steps.find((step) => step.status_key === gate.id)?.handler);
    if (handler?.kind === "squad") add(squadProblem(directory, handler.id, gate.title));
  }

  const squadId = squadHandlerOf(flow, workflow)?.id ?? null;
  const squad = squadId ? directory.squads.find((candidate) => candidate.id === squadId) : undefined;
  const leader = squad ? directory.agents.find((agent) => agent.id === squad.leaderId) : undefined;
  const humanInSquad = Boolean(
    requesterUserId &&
      squad?.members.some((row) => row.kind === "member" && row.id === requesterUserId),
  );
  const binding: SquadBinding = {
    roles: leader ? { leader: { kind: "agent", id: leader.id } } : {},
    squad: squad && leader ? { kind: "squad", id: squad.id } : null,
    humanInSquad,
    unbound: [],
  };

  return {
    workflowId: workflow.id,
    config,
    squad: binding,
    issues,
    instructions: flow.instructions,
  };
}

/**
 * The role a Squad itself records for one actor (`leader`, `ProductManager`,
 * `Designer`, `产品业务负责人`), in the Squad's own words. Null when no Squad
 * lists the actor, so the panel says "智能体" rather than inventing a role.
 */
export function squadRoleOf(directory: WorkbenchDirectory, actorId: string): string | null {
  for (const squad of directory.squads) {
    const row = squad.members.find((member) => member.id === actorId);
    if (row) return row.role.trim() || null;
  }
  return null;
}

/**
 * Whether a read was refused for lack of permission. The API client rejects
 * with an `ApiError` carrying the HTTP status; the page shows a permission
 * message for 403 instead of the generic load failure.
 */
export function isPermissionDenied(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { status?: unknown }).status === 403;
}

/** The handoff write that saves a step's handler back to the workflow. */
export function workflowHandlerPatch(
  handler: HandlerRef | null,
  instructions: string,
): SetWorkflowHandoffRequest {
  if (!handler) return { handler: { type: "none" }, instructions: "" };
  return { handler: { type: handler.kind, id: handler.id }, instructions };
}

export interface WorkflowPosition {
  currentStep: string | null;
  approvedGates: string[];
}

/**
 * Where the root issue stands, read from its status. Null when the status is
 * outside the flow (backlog, done, …): the caller then keeps the markers a
 * person wrote instead of inventing a position.
 */
export function workflowPosition(
  config: FlowConfig,
  statusKey: string | null | undefined,
): WorkflowPosition | null {
  if (!statusKey) return null;
  const orderOf = (stepId: string) => config.steps.find((step) => step.id === stepId)?.order;
  const approvedBefore = (order: number) =>
    config.gates
      .filter((candidate) => (orderOf(candidate.afterStep) ?? 0) < order)
      .map((candidate) => candidate.id);

  const gate = config.gates.find((candidate) => candidate.id === statusKey);
  if (gate) {
    const order = orderOf(gate.afterStep);
    if (order === undefined) return null;
    return { currentStep: gate.afterStep, approvedGates: approvedBefore(order) };
  }

  const order = orderOf(statusKey);
  if (order === undefined) return null;
  return { currentStep: statusKey, approvedGates: approvedBefore(order) };
}
