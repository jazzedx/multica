import { canAssignAgentToIssue } from "@multica/core/permissions/rules";
import type { Agent } from "@multica/core/types";

// A squad can ask for setup before the member has a personal copy. This
// decision must never be used to offer the source as a direct assignee.
export function sharedSquadRoleIds(
  agents: Agent[],
  userId: string | null | undefined,
  role: string | null | undefined,
) {
  const ids = new Set<string>();
  if (!userId || (role !== "member" && role !== "admin" && role !== "owner")) return ids;
  for (const agent of agents) {
    if (agent.archived_at || !agent.share_definition || agent.definition_source_id || agent.permission_mode !== "public_to") continue;
    if (canAssignAgentToIssue({ ...agent, share_definition: false }, { userId, role }).allowed) ids.add(agent.id);
  }
  return ids;
}
