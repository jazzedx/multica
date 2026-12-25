"use client";

import { useQuery } from "@tanstack/react-query";
import type { Agent, MemberWithUser } from "@multica/core/types";
import { useWorkspaceId } from "@multica/core/hooks";
import {
  agentAccessDecision,
  agentHasComposioOverlay,
  canManageAgentAccess,
  type AgentAccessDecision,
} from "@multica/core/runtimes/management";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import type { AgentListRow } from "./agents-page";

/**
 * Whether the viewer may change who can invoke the agent: its owner, or a
 * workspace owner/admin when the agent runs on a self-hosted machine and
 * does not mount its owner's Composio apps ("composio_owner_only" when that
 * overlay is the one thing in the admin's way, so the UI can say so). The
 * runtime list is only read when the viewer is an admin who does not own
 * the agent.
 */
export function useAgentAccessDecision(
  agent: Agent,
  members: MemberWithUser[],
  currentUserId: string | null,
): AgentAccessDecision {
  const wsId = useWorkspaceId();
  const isOwner = currentUserId !== null && agent.owner_id === currentUserId;
  const isAdmin = members.some(
    (m) =>
      m.user_id === currentUserId && (m.role === "owner" || m.role === "admin"),
  );
  const { data: runtimes } = useQuery({
    ...runtimeListOptions(wsId),
    enabled: !isOwner && isAdmin && !!agent.runtime_id,
  });
  const runtime = runtimes?.find((r) => r.id === agent.runtime_id);
  return agentAccessDecision({
    agentOwnerId: agent.owner_id,
    hasComposioOverlay: agentHasComposioOverlay(agent),
    runtime,
    userId: currentUserId,
    isAdmin,
  });
}

/**
 * The same rule for a row of the agents list, which already carries the
 * agent's runtime. canManage is "owner or workspace owner/admin", so for an
 * agent the viewer does not own it says whether the viewer is an admin.
 */
export function canEditAgentAccessForRow(
  row: Pick<AgentListRow, "agent" | "runtime" | "canManage">,
  currentUserId: string | null,
): boolean {
  return canManageAgentAccess({
    agentOwnerId: row.agent.owner_id,
    hasComposioOverlay: agentHasComposioOverlay(row.agent),
    runtime: row.runtime,
    userId: currentUserId,
    isAdmin: row.canManage,
  });
}
