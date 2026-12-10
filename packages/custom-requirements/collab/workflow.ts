import { workflowMiddleKeys } from "@multica/core/issue-workflows";
import type {
  IssueWorkflow,
  IssueWorkflowHandler,
  IssueWorkflowWriteRequest,
  SetWorkflowHandoffRequest,
} from "@multica/core/types";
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
 * The requirement collaboration flow as Multica data (MULT-35).
 *
 * The page used to build its chain from a front-end template and bind it to
 * whatever agents the workspace happened to hold. That template is gone: the
 * chain is now a real `IssueWorkflow` — a persisted set of columns, each with
 * its own handler — and the Squad is a real workspace Squad named by the
 * workflow's steps. This module only translates between the two shapes and
 * reports what the workspace is missing; it never invents a step, a handler or
 * a leader.
 */

/** The workflow the requirement workbench reads and (on first use) creates. */
export const COLLAB_WORKFLOW_NAME = "需求协同流程";

export const COLLAB_WORKFLOW_DESCRIPTION =
  "客户调研 → 材料确认 → PRD 草案 → 交互草案。调研与材料确认由人员处理；PRD 与交互草案的 Handler 是方案交付 Squad，派发只启动它的 Leader。";

/** The Squad the default workflow hands its agent steps to. */
export const COLLAB_SQUAD_NAME = "产品调研与方案交付小队";

interface WorkflowStepSeed {
  name: string;
  summary: string;
  /** Who takes the step: the requester (a person) or the Squad. */
  role: "human" | "squad";
  expectedOutputs: string[];
}

/** The four columns the requirement flow persists, in board order. */
export const COLLAB_WORKFLOW_SEED: readonly WorkflowStepSeed[] = [
  {
    name: "客户调研",
    summary: "产品 / 业务人员完成客户访谈并整理纪要；智能体只做可选辅助，不替代人工访谈",
    role: "human",
    expectedOutputs: ["调研纪要", "原始材料"],
  },
  {
    name: "材料确认",
    summary: "人工确认调研材料可信后，才启动 PRD 草案与交互草案",
    role: "human",
    expectedOutputs: ["已确认的调研材料"],
  },
  {
    name: "PRD 草案",
    summary: "PRD 角色把确认过的材料写成 PRD 与 UED 草案，各一份挂在根需求项",
    role: "squad",
    expectedOutputs: ["PRD 草案 Doc", "UED 草案 Doc"],
  },
  {
    name: "交互草案",
    summary: "交互设计角色基于确认过的材料产出交互草案",
    role: "squad",
    expectedOutputs: ["交互草案 Doc"],
  },
];

const SEED_BY_NAME = new Map(COLLAB_WORKFLOW_SEED.map((seed) => [seed.name, seed]));

/** The workflow write that creates the requirement flow; nothing is started by it. */
export function collabWorkflowWrite(input: {
  squadId: string | null;
  /** The requester's user id: a workflow's member handler stores the user id. */
  memberUserId: string | null;
}): IssueWorkflowWriteRequest {
  return {
    name: COLLAB_WORKFLOW_NAME,
    description: COLLAB_WORKFLOW_DESCRIPTION,
    steps: COLLAB_WORKFLOW_SEED.map((seed) => {
      const handler: IssueWorkflowHandler =
        seed.role === "squad"
          ? input.squadId
            ? { type: "squad", id: input.squadId }
            : { type: "none" }
          : input.memberUserId
            ? { type: "member", id: input.memberUserId }
            : { type: "none" };
      return {
        new_status: { name: seed.name },
        handler,
        instructions: seed.summary,
      };
    }),
  };
}

/** Whether this workflow is the requirement flow, by the name a person sees. */
export function isCollabWorkflow(workflow: Pick<IssueWorkflow, "name">): boolean {
  return workflow.name === COLLAB_WORKFLOW_NAME;
}

/**
 * The workflow the issue's project actually runs: the one its project binds,
 * else the workspace's requirement flow by name, else null. A project binds a
 * workflow under any name — the real workspace calls it 产品调研与方案交付流程 —
 * so the binding wins over the name. Default is never used: it is the platform's
 * parking/closing board, not this page's pipeline, and an explicitly bound
 * Default is treated as "no requirement flow" so the page can offer to create one.
 */
export function findCollabWorkflow(
  workflows: readonly IssueWorkflow[],
  projectId: string | null | undefined,
): IssueWorkflow | null {
  const own = workflows.filter((workflow) => !workflow.is_default);
  if (projectId) {
    const bound = own.filter((workflow) => workflow.project_ids.includes(projectId));
    const namedBound = bound.filter(isCollabWorkflow);
    if (namedBound.length > 0) return namedBound[0]!;
    // One binding is the project's flow whatever it is called; several without
    // a known name is ambiguous, and the page asks a person to pick.
    if (bound.length === 1) return bound[0]!;
  }
  const named = own.filter(isCollabWorkflow);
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
 * takes over is the flow's gate. `客户调研` (a person step followed by another
 * person step) is a step; `材料确认` (followed by the Squad) is the gate.
 * Without a step before it or after it there is nothing to gate.
 */
function gateIndexesOf(rows: readonly WorkflowRow[]): Set<number> {
  const indexes = new Set<number>();
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index]?.handler?.kind !== "member") continue;
    const next = rows[index + 1]?.handler;
    if (!next || next.kind === "member") continue;
    if (!rows.slice(0, index).some((row) => row.handler)) continue;
    indexes.add(index);
  }
  return indexes;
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
    const seed = SEED_BY_NAME.get(row.title);
    steps.push({
      id: row.key,
      order: steps.length + 1,
      title: row.title,
      summary: instructionsLine(row.instructions) || seed?.summary || row.title,
      handler: row.handler,
      role: null,
      expectedOutputs: seed ? [...seed.expectedOutputs] : [row.title],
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
  // A workflow whose columns name no Squad has no network to draw. Say so
  // instead of rendering an empty middle column that reads as "not loaded".
  if (!squadId) add("工作流没有指向任何 Squad，协同网络没有可显示的小队");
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
 * The workspace's default requirement Squad: the named Squad, else the single
 * Squad that already holds a leader with ProductManager and Designer. Ambiguous
 * or missing is null — the page then asks a person to configure it.
 */
export function findDefaultSquad(directory: WorkbenchDirectory): { id: string; name: string } | null {
  const named = directory.squads.find((squad) => squad.name === COLLAB_SQUAD_NAME);
  if (named) return { id: named.id, name: named.name };
  const nameOf = (id: string) => directory.agents.find((agent) => agent.id === id)?.name ?? "";
  const candidates = directory.squads.filter((squad) => {
    const leader = directory.agents.find((agent) => agent.id === squad.leaderId);
    if (!leader) return false;
    const roles = squad.members.filter((row) => row.kind === "agent").map((row) => nameOf(row.id));
    return roles.includes("ProductManager") && roles.includes("Designer");
  });
  if (candidates.length !== 1) return null;
  const only = candidates[0]!;
  return { id: only.id, name: only.name };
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
