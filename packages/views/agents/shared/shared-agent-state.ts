import { isAgentRuntimeBound, type AgentPresenceDetail } from "@multica/core/agents";
import type { Agent } from "@multica/core/types";
import { sharedSquadRoleIds } from "../../squads/shared-roles";
import type { definitionBindings } from "../definition-bindings";

type Workers = ReturnType<typeof definitionBindings>["workers"];
type Role = string | null | undefined;

/** Shared agents the viewer may use but has no personal copy of yet. */
export function sharedAgentsToSetUp(
  agents: Agent[],
  workers: Workers,
  userId: string | null | undefined,
  role: Role,
): Set<string> {
  const ids = sharedSquadRoleIds(agents, userId, role);
  for (const id of workers.keys()) ids.delete(id);
  return ids;
}

type StatusRow = { agent: Agent; needsComputer?: boolean; presence: AgentPresenceDetail | null };

/**
 * Whether sharing, not a computer's presence, decides the row's status: the
 * author's computer says nothing about whether the viewer can run a shared
 * agent, and a copy that lost its source runs nowhere.
 */
export function isStatusFromSharing(row: Pick<StatusRow, "agent" | "needsComputer">): boolean {
  return !!row.needsComputer || !!row.agent.definition_unavailable;
}

/** The presence the agents list shows for a row, so its filter agrees with it. */
export function shownPresence(row: StatusRow): AgentPresenceDetail | null {
  return isStatusFromSharing(row) ? null : row.presence;
}

export type SharedAgentEntry =
  /** Chat with and assign to the viewer's own copy. */
  | { kind: "copy"; id: string }
  /** The viewer has a copy that is not connected to a computer. */
  | { kind: "bind" }
  /** The viewer may create a copy and has none. */
  | { kind: "create" }
  | { kind: "denied" };

/**
 * Where chat and assignment lead from a shared agent's page for someone other
 * than its author, who never runs the source itself. Null on every other agent.
 */
export function sharedAgentEntry(
  agent: Agent,
  personal: Agent | undefined,
  userId: string | null,
  role: Role,
): SharedAgentEntry | null {
  if (!userId || !agent.share_definition || agent.definition_source_id || agent.owner_id === userId) return null;
  if (!sharedSquadRoleIds([agent], userId, role).has(agent.id) || personal?.definition_unavailable) {
    return { kind: "denied" };
  }
  if (!personal) return { kind: "create" };
  return isAgentRuntimeBound(personal) ? { kind: "copy", id: personal.id } : { kind: "bind" };
}
