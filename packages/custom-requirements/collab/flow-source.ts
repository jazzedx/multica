import type { IssueWorkflow, IssueWorkflowHandler, IssueWorkflowStep } from "@multica/core/types";
import type { FlowConfig, FlowStep, HandlerRef, TargetDirectory } from "./contract";
import type { WorkbenchDirectory } from "./workbench-types";

/**
 * The requirement flow as Multica actually stores it (MULT-36).
 *
 * The page used to render a front-end template. This module resolves the real
 * platform rows instead: the root issue's project, that project's effective
 * workflow, every step's handoff, and the squad a handoff names with its leader
 * and members. Nothing here invents a step, a handler or a person: a value the
 * platform does not hold comes back as an explicit `missing` issue, never as a
 * placeholder row.
 *
 * Workflows list statuses, so this module draws the pipeline as the workflow's
 * non-built-in columns in board order. Built-in columns (backlog, todo,
 * in_progress, in_review, blocked, done, cancelled) are parking and closing
 * columns, not business steps.
 */

/** Every built-in status key; none of them is a pipeline step. */
export const BUILT_IN_STATUS_KEYS = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "blocked",
  "done",
  "cancelled",
] as const;

const BUILT_IN_STATUS_SET: ReadonlySet<string> = new Set(BUILT_IN_STATUS_KEYS);

/** The kinds a workflow stores for a column's handoff that name a concrete target. */
const CONCRETE_HANDLER_TYPES: ReadonlySet<string> = new Set(["member", "agent", "squad"]);

export interface FlowSourceIssueRow {
  id: string;
  project_id: string | null;
}

export interface FlowSourceProjectRow {
  id: string;
  name: string;
  workflow_id?: string | null;
}

export interface FlowSourceStatusRow {
  key: string;
  name: string;
}

export interface FlowSourceAgentRow {
  id: string;
  name: string;
  archived_at?: string | null;
}

/** A workspace member row: `id` is the member row, `user_id` the account. */
export interface FlowSourceMemberRow {
  id: string;
  user_id: string;
  name: string;
}

export interface FlowSourceSquadRow {
  id: string;
  name: string;
  leader_id: string;
  archived_at?: string | null;
}

export interface FlowSourceSquadMemberRow {
  member_type: "member" | "agent";
  member_id: string;
  role: string;
}

export type FlowSourceSquadMembers = Readonly<Record<string, readonly FlowSourceSquadMemberRow[]>>;

/** Everything the resolution reads, once each query has settled. */
export interface SettledFlowSourceRows {
  issue: FlowSourceIssueRow | null;
  project: FlowSourceProjectRow | null;
  workflows: readonly IssueWorkflow[];
  statuses: readonly FlowSourceStatusRow[];
  agents: readonly FlowSourceAgentRow[];
  members: readonly FlowSourceMemberRow[];
  squads: readonly FlowSourceSquadRow[];
  squadMembers: FlowSourceSquadMembers;
}

export type FlowSourceIssueCode =
  | "handler_missing"
  | "handler_archived"
  | "member_not_in_workspace"
  | "squad_without_leader"
  | "step_without_handler";

/** A real gap in the platform data, named so the page can show it instead of filling it in. */
export interface FlowSourceIssue {
  code: FlowSourceIssueCode;
  /** The pipeline step it concerns, when it concerns one. */
  stepId?: string;
  message: string;
}

export interface FlowSourceSquadRole {
  /** The role label the squad itself records, e.g. `leader`, `ProductManager`. */
  role: string;
  kind: "member" | "agent";
  /** The agent id, or the member row id. */
  id: string;
  name: string;
}

/** A squad a pipeline step hands work to, with its real roster. */
export interface FlowSourceSquad {
  id: string;
  name: string;
  leaderId: string;
  /** The leader's name, or null when the workspace does not list that agent. */
  leaderName: string | null;
  /** The leader first, then the other members in the squad's own order. */
  members: FlowSourceSquadRole[];
}

export type RequirementFlowSource =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "no_issue" }
  | { status: "no_project"; issueId: string }
  | { status: "no_workflow"; projectId: string }
  | { status: "no_pipeline"; workflow: IssueWorkflow; projectId: string }
  | {
      status: "ready";
      workflow: IssueWorkflow;
      project: FlowSourceProjectRow;
      config: FlowConfig;
      directory: WorkbenchDirectory;
      /** The same roster in the dispatch planner's vocabulary (`leader_id`, not `leaderId`). */
      targets: TargetDirectory;
      /** Member rows with their account ids, for saving a handler the page names by row. */
      memberRows: readonly FlowSourceMemberRow[];
      squads: FlowSourceSquad[];
      issues: FlowSourceIssue[];
    };

/** The workflow's business steps: its columns that are not built-in statuses, in board order. */
export function pipelineWorkflowSteps(workflow: IssueWorkflow): IssueWorkflowStep[] {
  return workflow.steps.filter((step) => !BUILT_IN_STATUS_SET.has(step.status_key));
}

/**
 * The workflow a project runs on: the one it names, else the workspace Default.
 * Null when the workspace has neither — the page then says so instead of
 * drawing a template.
 */
export function effectiveWorkflow(
  workflows: readonly IssueWorkflow[],
  project: FlowSourceProjectRow,
): IssueWorkflow | null {
  const named = project.workflow_id
    ? workflows.find((workflow) => workflow.id === project.workflow_id)
    : undefined;
  if (named) return named;
  return workflows.find((workflow) => workflow.is_default) ?? null;
}

/**
 * What a step must deliver before anyone accepts it. The workflow has no field
 * for it, so it comes from the instructions' own `产出：` line — real text the
 * step's author wrote — and falls back to the step title otherwise.
 */
export function expectedOutputsFromInstructions(instructions: string, title: string): string[] {
  const line = instructions
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find((candidate) => /^(产出|交付物|期望产出)\s*[:：]/.test(candidate));
  if (!line) return [`${title}产物`];
  const outputs = line
    .replace(/^(产出|交付物|期望产出)\s*[:：]/, "")
    .split(/[、,，;；]/)
    .map((output) => output.trim())
    .filter((output) => output !== "");
  return outputs.length > 0 ? outputs : [`${title}产物`];
}

/** The first line of instructions, as the step's one-line summary. */
export function stepSummary(instructions: string): string {
  const first = instructions
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  return first ?? "";
}

interface HandlerResolution {
  handler: HandlerRef | null;
  issues: FlowSourceIssue[];
}

function handlerIdOf(step: IssueWorkflowStep): string {
  return step.handler.id ?? "";
}

/**
 * Maps a stored handoff to the contract's `HandlerRef`.
 *
 * A `member` handoff stores the account's user id, while the page names people
 * by their member row id, so the row is looked up here. An account the
 * workspace no longer lists keeps its real id and is reported, not replaced.
 */
export function resolveWorkflowHandler(
  step: IssueWorkflowStep,
  rows: Pick<SettledFlowSourceRows, "agents" | "members" | "squads">,
): HandlerResolution {
  const handler: IssueWorkflowHandler = step.handler;
  const issues: FlowSourceIssue[] = [];
  const stepId = step.status_key;
  if (!CONCRETE_HANDLER_TYPES.has(handler.type)) {
    // none, project_lead and creator are platform-dynamic: the page cannot name
    // them as a roster entry, and it does not pretend to.
    if (handler.type === "project_lead" || handler.type === "creator") {
      issues.push({
        code: "step_without_handler",
        stepId,
        message: "该步骤使用平台动态处理者，页面需要先确认具体人员",
      });
    }
    return { handler: null, issues };
  }
  const id = handlerIdOf(step);
  if (id === "") {
    issues.push({ code: "handler_missing", stepId, message: "该步骤的处理者缺少 id" });
    return { handler: null, issues };
  }

  if (handler.type === "member") {
    const member = rows.members.find((item) => item.user_id === id || item.id === id);
    if (!member) {
      issues.push({
        code: "member_not_in_workspace",
        stepId,
        message: `处理者 ${id} 不在当前工作区成员名册中`,
      });
      return { handler: { kind: "member", id }, issues };
    }
    return { handler: { kind: "member", id: member.id }, issues };
  }

  if (handler.type === "agent") {
    const agent = rows.agents.find((item) => item.id === id);
    if (!agent) {
      issues.push({ code: "handler_missing", stepId, message: `处理者智能体 ${id} 不存在` });
      return { handler: { kind: "agent", id }, issues };
    }
    if (agent.archived_at) {
      issues.push({ code: "handler_archived", stepId, message: `处理者智能体「${agent.name}」已归档` });
    }
    return { handler: { kind: "agent", id }, issues };
  }

  const squad = rows.squads.find((item) => item.id === id);
  if (!squad) {
    issues.push({ code: "handler_missing", stepId, message: `处理者 Squad ${id} 不存在` });
    return { handler: { kind: "squad", id }, issues };
  }
  if (squad.archived_at) {
    issues.push({ code: "handler_archived", stepId, message: `处理者 Squad「${squad.name}」已归档` });
  }
  if (!rows.agents.some((agent) => agent.id === squad.leader_id && !agent.archived_at)) {
    issues.push({
      code: "squad_without_leader",
      stepId,
      message: `Squad「${squad.name}」没有可用的 Leader`,
    });
  }
  return { handler: { kind: "squad", id }, issues };
}

/**
 * A squad stores a person by account id, while the page's directory names
 * people by member row id. Both are accepted, so a roster survives either
 * shape the workspace reports.
 */
function memberRowId(id: string, members: readonly FlowSourceMemberRow[]): string {
  const member = members.find((item) => item.id === id || item.user_id === id);
  return member?.id ?? id;
}

function squadRoleName(
  member: FlowSourceSquadMemberRow,
  rows: Pick<SettledFlowSourceRows, "agents" | "members">,
): string | null {
  if (member.member_type === "agent") {
    return rows.agents.find((agent) => agent.id === member.member_id)?.name ?? null;
  }
  return rows.members.find((item) => item.id === member.member_id || item.user_id === member.member_id)?.name ?? null;
}

/**
 * The real roster of one squad: its leader and every member row it stores.
 * A member the workspace cannot name keeps its id, so the page can still show
 * that the roster is incomplete instead of dropping the person silently.
 */
export function resolveSquad(
  squad: FlowSourceSquadRow,
  rows: Pick<SettledFlowSourceRows, "agents" | "members" | "squadMembers">,
): FlowSourceSquad {
  const stored = rows.squadMembers[squad.id] ?? [];
  const leaderName = rows.agents.find((agent) => agent.id === squad.leader_id)?.name ?? null;
  const members: FlowSourceSquadRole[] = [];
  if (leaderName !== null) {
    members.push({ role: "leader", kind: "agent", id: squad.leader_id, name: leaderName });
  }
  for (const member of stored) {
    if (member.member_type === "agent" && member.member_id === squad.leader_id) continue;
    const name = squadRoleName(member, rows);
    members.push({
      role: member.role,
      kind: member.member_type,
      id: member.member_type === "member" ? memberRowId(member.member_id, rows.members) : member.member_id,
      name: name ?? member.member_id,
    });
  }
  return {
    id: squad.id,
    name: squad.name,
    leaderId: squad.leader_id,
    leaderName,
    members,
  };
}

/** The workspace directory the page names handlers by; archived agents are left out. */
export function flowSourceDirectory(rows: SettledFlowSourceRows): WorkbenchDirectory {
  return {
    agents: rows.agents
      .filter((agent) => !agent.archived_at)
      .map((agent) => ({ id: agent.id, name: agent.name })),
    members: rows.members.map((member) => ({ id: member.id, name: member.name })),
    squads: rows.squads
      .filter((squad) => !squad.archived_at)
      .map((squad) => ({
        id: squad.id,
        name: squad.name,
        leaderId: squad.leader_id,
        members: (rows.squadMembers[squad.id] ?? []).map((member) => ({
          kind: member.member_type,
          id: member.member_type === "member" ? memberRowId(member.member_id, rows.members) : member.member_id,
          role: member.role,
        })),
      })),
  };
}

/**
 * The same roster as the dispatch planner reads it. The page uses `leaderId`,
 * the planner `leader_id`; one object cannot be both, and a silent mismatch
 * would reject every squad dispatch as leaderless.
 */
export function flowSourceTargets(directory: WorkbenchDirectory): TargetDirectory {
  return {
    members: directory.members.map((member) => ({ id: member.id })),
    agents: directory.agents.map((agent) => ({ id: agent.id, name: agent.name })),
    squads: directory.squads.map((squad) => ({
      id: squad.id,
      leader_id: squad.leaderId,
      members: squad.members.map((member) => ({ member_type: member.kind, member_id: member.id })),
    })),
  };
}

/** Squad ids a workflow's pipeline steps hand work to, in step order, without repeats. */
export function pipelineSquadIds(workflow: IssueWorkflow): string[] {
  const ids: string[] = [];
  for (const step of pipelineWorkflowSteps(workflow)) {
    if (step.handler.type !== "squad" || !step.handler.id) continue;
    if (!ids.includes(step.handler.id)) ids.push(step.handler.id);
  }
  return ids;
}

/**
 * Resolves the real flow for a root issue. Every branch is a state the page
 * can render: no issue, no project, no workflow, a workflow with no business
 * steps, or the steps themselves with any gaps named in `issues`.
 */
export function resolveRequirementFlowSource(rows: SettledFlowSourceRows): RequirementFlowSource {
  const { issue } = rows;
  if (!issue) return { status: "no_issue" };
  if (!issue.project_id) return { status: "no_project", issueId: issue.id };
  const project = rows.project;
  if (!project || project.id !== issue.project_id) {
    return { status: "no_project", issueId: issue.id };
  }
  const workflow = effectiveWorkflow(rows.workflows, project);
  if (!workflow) return { status: "no_workflow", projectId: project.id };

  const steps = pipelineWorkflowSteps(workflow);
  if (steps.length === 0) return { status: "no_pipeline", workflow, projectId: project.id };

  const issues: FlowSourceIssue[] = [];
  const flowSteps: FlowStep[] = steps.map((step, index) => {
    const title = rows.statuses.find((status) => status.key === step.status_key)?.name ?? step.status_key;
    const resolved = resolveWorkflowHandler(step, rows);
    issues.push(...resolved.issues);
    if (resolved.handler === null && !resolved.issues.some((item) => item.stepId === step.status_key)) {
      issues.push({
        code: "step_without_handler",
        stepId: step.status_key,
        message: `步骤「${title}」还没有处理者`,
      });
    }
    return {
      id: step.status_key,
      order: index + 1,
      title,
      summary: stepSummary(step.instructions),
      handler: resolved.handler,
      // The workflow has no role vocabulary; the squad's own member roles carry it.
      role: null,
      expectedOutputs: expectedOutputsFromInstructions(step.instructions, title),
      assistants: [],
    };
  });

  const squadIds = pipelineSquadIds(workflow);
  const squads = squadIds
    .map((id) => rows.squads.find((squad) => squad.id === id))
    .filter((squad): squad is FlowSourceSquadRow => squad !== undefined)
    .map((squad) => resolveSquad(squad, rows));

  const directory = flowSourceDirectory(rows);
  return {
    status: "ready",
    workflow,
    project,
    config: { steps: flowSteps, gates: [] },
    directory,
    targets: flowSourceTargets(directory),
    memberRows: rows.members,
    squads,
    issues,
  };
}
