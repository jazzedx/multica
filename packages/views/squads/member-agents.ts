import { useQuery } from "@tanstack/react-query";
import { runtimeListOptions } from "@multica/core/runtimes";
import { definitionBindings } from "../agents/definition-bindings";
import { useBindingLabel } from "../agents/use-binding-label";
import { canAssignAgentToIssue } from "@multica/core/permissions/rules";
import type { Agent, MemberRole } from "@multica/core/types";

// A definition is one roster entry. Its personal copies are resolved by the
// server at execution time and must not become duplicate roster choices.
export function squadMemberAgents(agents: Agent[], userId: string | null, role: MemberRole | null) {
  if (!role || !userId) return [];
  return agents.filter((agent) => {
    if (agent.archived_at || agent.definition_source_id) return false;
    if (agent.share_definition) {
      return agent.permission_mode === "public_to" &&
        canAssignAgentToIssue({ ...agent, share_definition: false }, { userId, role }).allowed;
    }
    return canAssignAgentToIssue(agent, { userId, role }).allowed;
  });
}

export type SquadMemberAgent = Agent & { bindingLabel?: string; personalName?: string };

export function useSquadMemberAgents(
  agents: Agent[], wsId: string, userId: string | null, role: MemberRole | null, open: boolean,
): SquadMemberAgent[] {
  const available = squadMemberAgents(agents, userId, role);
  const { data: runtimes, isSuccess } = useQuery({
    ...runtimeListOptions(wsId),
    enabled: open && available.some((agent) => agent.share_definition),
  });
  const bindingLabel = useBindingLabel();
  if (!open) return available;
  const { workers } = definitionBindings(agents, wsId, userId);
  const byId = new Map(runtimes?.map((runtime) => [runtime.id, runtime]));
  return available.map((agent) => {
    if (!agent.share_definition) return agent;
    const worker = workers.get(agent.id);
    return {
      ...agent,
      personalName: worker?.name,
      bindingLabel: bindingLabel(worker, worker ? byId.get(worker.runtime_id) : undefined, isSuccess).label,
    };
  });
}
