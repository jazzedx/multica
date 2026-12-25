import { isAgentRuntimeBound } from "@multica/core/agents";
import type { Agent, AgentRuntime } from "@multica/core/types";

// Only pair the viewer's private agent with its live source. Keep both
// records accessible for recovery when the link is unavailable or ambiguous.
export function definitionBindings(agents: Agent[], wsId: string, userId: string | null) {
  const sources = new Map<string, Agent>();
  const workers = new Map<string, Agent | null>();
  const sourceByWorker = new Map<string, Agent>();
  if (userId) {
    for (const agent of agents) {
      if (agent.workspace_id !== wsId || agent.archived_at) continue;
      if (agent.share_definition && !agent.definition_source_id && !agent.definition_unavailable &&
          agent.permission_mode === "public_to" && agent.owner_id) {
        sources.set(agent.id, agent);
      }
      if (agent.owner_id === userId && agent.definition_source_id) {
        const id = agent.definition_source_id;
        workers.set(id, workers.has(id) || agent.permission_mode !== "private" ||
          agent.definition_unavailable ? null : agent);
      }
    }
    for (const source of sources.values()) {
      if (source.owner_id === userId) {
        workers.set(source.id, source);
      } else {
        const worker = workers.get(source.id);
        if (worker) sourceByWorker.set(worker.id, source);
      }
    }
  }
  const rows = agents.filter((agent) => {
    const worker = workers.get(agent.id);
    return !worker || !sourceByWorker.has(worker.id);
  });
  return { rows, sourceByWorker, workers };
}

export function personalComputer(worker: Agent | null | undefined, runtime?: AgentRuntime) {
  if (worker === null) return "conflict";
  if (!worker || !isAgentRuntimeBound(worker)) return "unbound";
  if (!runtime || runtime.workspace_id !== worker.workspace_id || runtime.id !== worker.runtime_id ||
      !runtime.owner_id || runtime.owner_id !== worker.owner_id) return "unbound";
  return runtime.status === "offline" ? "offline" : "bound";
}
