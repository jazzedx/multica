import type { Agent } from "@multica/core/types";
import type { PersonalCopyIdentity } from "@multica/core/workspace/personal-copies";
import type { definitionBindings } from "../definition-bindings";

type Workers = ReturnType<typeof definitionBindings>["workers"];

/**
 * The agent that runs when the viewer starts work on `agent` through a squad:
 * the agent itself, or for a shared agent the viewer's own copy. Null when the
 * viewer has no single usable copy; the author's computer never stands in.
 */
export function sharedRunner(agent: Agent, workers: Workers, userId: string | null | undefined): Agent | null {
  if (!agent.share_definition || agent.owner_id === userId) return agent;
  return workers.get(agent.id) ?? null;
}

/**
 * Whether `agentId` is a personal copy that somebody other than the viewer
 * owns, and so alone can run. `copies` is the display-only directory, for the
 * copies the viewer's own agent list leaves out.
 */
export function isColleaguesCopy(
  agentId: string,
  agents: Agent[],
  copies: readonly PersonalCopyIdentity[],
  userId: string | null | undefined,
): boolean {
  const known = agents.find((agent) => agent.id === agentId);
  if (!userId || known?.archived_at) return false;
  const copy = known ?? copies.find((item) => item.id === agentId);
  return !!copy?.definition_source_id && copy.owner_id !== userId;
}
