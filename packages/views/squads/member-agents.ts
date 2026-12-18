import { useQuery } from "@tanstack/react-query";
import { runtimeListOptions } from "@multica/core/runtimes";
import { definitionBindings } from "../agents/definition-bindings";
import { useBindingLabel } from "../agents/use-binding-label";
import { useT } from "../i18n";
import { matchesPinyin } from "../editor/extensions/pinyin-match";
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

export type SquadMemberAgent = Agent & {
  bindingLabel?: string;
  personalCopy?: Pick<Agent, "id" | "name">;
};

export function matchesSquadAgent(agent: SquadMemberAgent, query: string) {
  return [agent.name, agent.personalCopy?.name].some(
    (name) => name && (name.toLowerCase().includes(query) || matchesPinyin(name, query)),
  );
}

export function representsSquadAgent(agent: SquadMemberAgent, id: string) {
  return agent.id === id || agent.personalCopy?.id === id;
}

export function useSquadMemberAgents(
  agents: Agent[], wsId: string, userId: string | null, role: MemberRole | null, open: boolean,
): SquadMemberAgent[] {
  const available = squadMemberAgents(agents, userId, role);
  const { data: runtimes, isSuccess } = useQuery({
    ...runtimeListOptions(wsId),
    enabled: open && available.some((agent) => agent.share_definition),
  });
  const bindingLabel = useBindingLabel();
  const { t } = useT("squads");
  if (!open) return available;
  const { workers } = definitionBindings(agents, wsId, userId);
  const byId = new Map(runtimes?.map((runtime) => [runtime.id, runtime]));
  return available.map((agent) => {
    if (!agent.share_definition) return agent;
    const worker = workers.get(agent.id);
    const personalCopy = worker?.definition_source_id === agent.id
      ? { id: worker.id, name: worker.name }
      : undefined;
    const prefix = [
      t(($) => $.personal_runtime),
      personalCopy && t(($) => $.binding.my_copy, { name: personalCopy.name }),
    ].filter(Boolean).join(" · ");
    return {
      ...agent,
      personalCopy,
      bindingLabel: bindingLabel(worker, worker ? byId.get(worker.runtime_id) : undefined, isSuccess, prefix).label,
    };
  });
}
