import type { HandlerRef } from "./contract";
import { COLLAB_COPY } from "./copy";
import type { WorkbenchDirectory } from "./workbench-types";

/**
 * A read-only label for one workflow stage handler, shared by the stage
 * strip, the handoff and the read-only graph so all three name the same
 * fixed handler.
 */
export function handlerLabelOf(handler: HandlerRef | null | undefined, directory: WorkbenchDirectory): string {
  if (!handler) return COLLAB_COPY.stage.noHandler;
  if (handler.kind === "agent") {
    const agent = directory.agents.find((candidate) => candidate.id === handler.id);
    return `${agent?.name ?? handler.id}（${COLLAB_COPY.network.agent}）`;
  }
  if (handler.kind === "member") {
    const member = directory.members.find(
      (candidate) => candidate.id === handler.id || candidate.userId === handler.id,
    );
    return `${member?.name ?? handler.id}（${COLLAB_COPY.network.member}）`;
  }
  const squad = directory.squads.find((candidate) => candidate.id === handler.id);
  const leader = squad ? directory.agents.find((candidate) => candidate.id === squad.leaderId) : undefined;
  const name = squad?.name ?? handler.id;
  return leader
    ? `${name}（${COLLAB_COPY.network.squad} · ${COLLAB_COPY.network.leader}${COLLAB_COPY.separator}${leader.name}）`
    : `${name}（${COLLAB_COPY.network.squad}）`;
}
