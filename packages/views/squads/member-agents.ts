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
