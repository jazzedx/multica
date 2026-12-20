import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { agentListOptions, memberListOptions, squadListOptions } from "@multica/core/workspace/queries";
import type { Issue } from "@multica/core/types";

export interface OwnerNames {
  agents: ReadonlyMap<string, string>;
  squads: ReadonlyMap<string, string>;
  /** Keyed by user id, which is what a member assignee_id holds. */
  members: ReadonlyMap<string, string>;
}

export interface OwnerLabels {
  unassigned: string;
  /** A member assignee whose name is not known (left the workspace). */
  member: string;
  /** An agent the viewer cannot list. */
  agent: string;
  /** A squad the viewer cannot list. */
  squad: string;
}

export interface Owner {
  /** Stable grouping id; owners without a name share one bucket per kind. */
  id: string;
  label: string;
}

/**
 * Who holds an issue, read from both assignee_id and assignee_type. People
 * are named individually; an agent or squad that cannot be resolved gets the
 * caller's fallback label rather than being mistaken for a person.
 */
export function issueOwner(
  issue: Pick<Issue, "assignee_id" | "assignee_type">,
  names: OwnerNames,
  labels: OwnerLabels,
): Owner {
  const id = issue.assignee_id;
  if (!id) return { id: "unassigned", label: labels.unassigned };
  if (issue.assignee_type === "member") {
    const name = names.members.get(id);
    return name ? { id: "member/" + id, label: name } : { id: "member", label: labels.member };
  }
  if (issue.assignee_type === "squad") {
    const name = names.squads.get(id);
    return name ? { id: "squad/" + id, label: name } : { id: "unresolved", label: labels.squad };
  }
  const name = names.agents.get(id);
  return name ? { id: "agent/" + id, label: name } : { id: "unresolved", label: labels.agent };
}

/**
 * Names of every agent (archived included), squad and member of the
 * workspace. These lists are cached app-wide, so each caller shares them.
 */
export function useOwnerNames(wsId: string): OwnerNames {
  const agents = useQuery(agentListOptions(wsId)).data;
  const squads = useQuery(squadListOptions(wsId)).data;
  const members = useQuery({ ...memberListOptions(wsId), enabled: !!wsId }).data;
  return useMemo(() => ({
    agents: new Map((agents ?? []).map((agent) => [agent.id, agent.name])),
    squads: new Map((squads ?? []).map((squad) => [squad.id, squad.name])),
    members: new Map((members ?? []).map((member) => [member.user_id, member.name])),
  }), [agents, squads, members]);
}
