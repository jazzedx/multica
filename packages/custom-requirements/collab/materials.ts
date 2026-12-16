import type { Project } from "@multica/core/types";
import { gateOf, stepOf } from "./config";
import { dispatchKey, stepEntryCommand } from "./dispatch";
import type { DispatchCommand, FlowConfig, HandlerRef } from "./contract";
import type { StepMaterial } from "./workbench-types";
import { stepInstructions } from "./workbench-state";

/**
 * The materials gate (MULT-42): who reviews it, and what a return hands back.
 *
 * Two things the gate owes the page are pure data and live here, away from the
 * components: the gatekeeper is derived from the project the root issue
 * belongs to, and a return re-dispatches the reviewed step under a new
 * `dispatch_key`, so the rework is a new round rather than a duplicate of the
 * dispatch that produced the rejected product.
 */

/** The order the project names a gatekeeper: its lead, then its creator, then its members. */
export type GatekeeperOrigin = "lead" | "creator" | "member";

export const GATEKEEPER_ORIGINS: readonly GatekeeperOrigin[] = ["lead", "creator", "member"];

/** The person the gate waits for, named by the workspace member row it resolves to. */
export interface Gatekeeper {
  /** The workspace member row id, which is what a mention and an assignee take. */
  memberId: string;
  name: string;
  /** Where the project named this person. */
  origin: GatekeeperOrigin;
}

/** A workspace member row, as the directory already holds it for the workbench. */
export interface GatekeeperMember {
  id: string;
  name: string;
  userId?: string;
}

export interface GatekeeperInput {
  /** The root issue's project; null when the issue belongs to none. */
  project: Pick<Project, "lead_type" | "lead_id" | "creator_type" | "creator_id"> | null;
  /** The project's members, in the order the project lists them, as user ids. */
  projectMemberUserIds: readonly string[];
  /** The workspace member rows; a person the workspace cannot name is skipped. */
  members: readonly GatekeeperMember[];
}

/**
 * The gatekeeper of a gate: a person the project names, in fallback order —
 * lead, then creator, then its first member. A lead or creator who is an agent
 * (or who has left the workspace) does not gate anything, so the next person
 * in line takes it. Null when the project names nobody the workspace can
 * assign.
 */
export function resolveGatekeeper(input: GatekeeperInput): Gatekeeper | null {
  const { project, members } = input;
  if (!project) return null;
  const rowOf = (userId: string | null | undefined) =>
    userId ? members.find((member) => member.userId === userId) : undefined;

  if (project.lead_type === "member") {
    const lead = rowOf(project.lead_id);
    if (lead) return { memberId: lead.id, name: lead.name, origin: "lead" };
  }
  if (project.creator_type === "member") {
    const creator = rowOf(project.creator_id);
    if (creator) return { memberId: creator.id, name: creator.name, origin: "creator" };
  }
  for (const userId of input.projectMemberUserIds) {
    const member = rowOf(userId);
    if (member) return { memberId: member.id, name: member.name, origin: "member" };
  }
  return null;
}

export interface GateReturnInput {
  config: FlowConfig;
  gateId: string;
  /** The root issue, as the dispatch contract's `parent_issue_id`. */
  parentIssueId: string;
  briefTitle: string | null;
  briefDocId?: string | null;
  materials?: readonly StepMaterial[];
  /** Why the gate sent the work back; the rework task carries it as a constraint. */
  note: string;
  /** 1-based round of this gate's returns; each round must get its own key. */
  round: number;
}

/**
 * The dispatch a gate's return hands back to the step it reviews. It reuses the
 * step's own entry command — same target, same expected outputs — and only
 * replaces the key with `…rework<N>`, so a second return is a new round while
 * a double click on one return is still the same intent. Null when the
 * reviewed step has no configured handler: the page then records the return
 * and asks a person to pick someone.
 */
export function gateReturnCommand(input: GateReturnInput): DispatchCommand | null {
  const gate = gateOf(input.config, input.gateId);
  if (!gate) return null;
  const step = stepOf(input.config, gate.afterStep);
  const handler: HandlerRef | null = step?.handler ?? null;
  if (!step || !handler) return null;

  const instructions = stepInstructions(
    step,
    input.briefTitle ? { id: input.briefDocId ?? null, title: input.briefTitle } : null,
    input.materials ?? [],
  );
  const entry = stepEntryCommand(input.config, step.id, {
    parentIssueId: input.parentIssueId,
    instructions: {
      ...instructions,
      constraints: [instructions.constraints, `退回原因：${input.note}`].filter(Boolean).join("\n"),
    },
  });
  if (!entry) return null;
  return {
    ...entry,
    dispatch_key: dispatchKey({ sourceStep: step.id, target: handler, purpose: `rework${input.round}` }),
  };
}

/** How many times the gate has already sent work back, from the run facts the page collected. */
export function returnRounds(facts: {
  returns: readonly { fromStep: string; toStep: string }[];
}, gateId: string, config: FlowConfig): number {
  const gate = gateOf(config, gateId);
  if (!gate) return 0;
  return facts.returns.filter(
    (fact) => fact.toStep === gate.afterStep && gate.unlocks.includes(fact.fromStep),
  ).length;
}
