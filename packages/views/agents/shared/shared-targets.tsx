"use client";

import { useAuthStore } from "@multica/core/auth";
import type { Agent, Squad } from "@multica/core/types";
import { ActorAvatar } from "../../common/actor-avatar";
import { PickerItem } from "../../issues/components/pickers/property-picker";
import { useSharedAgentsT } from "./i18n";

export type SharedTargetUse = "automation" | "quick_action";

type BlockedTarget = { type: "agent" | "squad"; id: string; name: string; reason: string };

/**
 * Splits off the targets an autopilot or quick action cannot be saved on
 * because of sharing. Both can store the viewer's own copy. An autopilot
 * refuses a shared agent, and a squad it leads, for everyone; a quick action
 * runs a shared agent for its author and such a squad for anyone with a copy. Copies owned by other people are dropped: only their owner runs them.
 */
export function useSharedTargets(use: SharedTargetUse, agents: Agent[], squads: Squad[]) {
  const { t } = useSharedAgentsT();
  const userId = useAuthStore((s) => s.user?.id);

  const agentReason = (agent: Agent) => {
    if (!agent.share_definition) return null;
    // The author has no copy to choose instead.
    if (agent.owner_id === userId) return use === "automation" ? t(($) => $.target.automation_author) : null;
    return use === "automation" ? t(($) => $.target.automation) : t(($) => $.target.quick_action);
  };
  const sharedIds = new Set(agents.filter((a) => a.share_definition).map((a) => a.id));

  const blocked: BlockedTarget[] = [];
  const openAgents = agents.filter((agent) => {
    if (agent.definition_source_id && agent.owner_id !== userId) return false;
    const reason = agentReason(agent);
    if (reason) blocked.push({ type: "agent", id: agent.id, name: agent.name, reason });
    return !reason;
  });
  const openSquads = squads.filter((squad) => {
    // A quick action's squad is led by the copy of whoever runs it.
    if (use === "quick_action" || !sharedIds.has(squad.leader_id)) return true;
    blocked.push({ type: "squad", id: squad.id, name: squad.name, reason: t(($) => $.target.squad) });
    return false;
  });
  return { openAgents, openSquads, blocked };
}

/** The targets sharing rules out, listed under the reason they cannot be chosen. */
export function BlockedSharedTargets({ targets, isSelected }: {
  targets: BlockedTarget[];
  isSelected: (type: BlockedTarget["type"], id: string) => boolean;
}) {
  const reasons = [...new Set(targets.map((target) => target.reason))];
  return reasons.map((reason) => (
    <div key={reason} role="group" aria-label={reason}>
      <p className="px-2 pt-2 pb-1 text-caption text-muted-foreground">{reason}</p>
      {targets.filter((target) => target.reason === reason).map(({ type, id, name }) => (
        <PickerItem key={id} disabled selected={isSelected(type, id)} onClick={() => {}}>
          <ActorAvatar actorType={type} actorId={id} size="sm" />
          <span className="truncate">{name}</span>
        </PickerItem>
      ))}
    </div>
  ));
}
