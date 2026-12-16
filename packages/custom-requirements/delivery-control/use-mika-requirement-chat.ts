"use client";

import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "@multica/core/auth";
import { DRAFT_NEW_SESSION, useChatStore } from "@multica/core/chat";
import { useWorkspaceId } from "@multica/core/hooks";
import { isMikaAgent, useBootstrapMika } from "@multica/core/onboarding";
import { useRequiredWorkspaceSlug, useWorkspacePaths } from "@multica/core/paths";
import { canAssignAgentToIssue } from "@multica/core/permissions";
import { runtimeListOptions } from "@multica/core/runtimes/queries";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import { useOptionalNavigation } from "@multica/views/navigation";
import { DELIVERY_COPY } from "./copy";
import { pickDefaultMikaRuntime } from "./model";

export interface MikaRequirementChat {
  /** Opens a fresh Mika chat seeded with the requirement conversation draft. */
  start: () => Promise<void>;
  pending: boolean;
  error: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * "新建需求" opens Mika's chat with a draft that asks for a real requirement
 * issue. An existing Mika is reused; a workspace that has not provisioned her
 * yet bootstraps her on the default online runtime first.
 */
export function useMikaRequirementChat(): MikaRequirementChat {
  const wsId = useWorkspaceId();
  const slug = useRequiredWorkspaceSlug();
  const paths = useWorkspacePaths();
  const navigation = useOptionalNavigation();
  const userId = useAuthStore((state) => state.user?.id);
  const agentsQuery = useQuery(agentListOptions(wsId));
  const agents = agentsQuery.data ?? [];
  const membersQuery = useQuery(memberListOptions(wsId));
  const members = membersQuery.data ?? [];
  const runtimesQuery = useQuery(runtimeListOptions(wsId));
  const runtimes = runtimesQuery.data;
  const { mutateAsync: bootstrapMikaAsync, isPending: bootstrapPending } =
    useBootstrapMika(wsId);
  const [error, setError] = useState<string | null>(null);

  const agentsLoaded = agentsQuery.isSuccess;
  const membersLoaded = membersQuery.isSuccess;
  const mika = agents.find(isMikaAgent);
  const role = members.find((member) => member.user_id === userId)?.role ?? null;
  const queriesFailed =
    agentsQuery.isError || membersQuery.isError || (!mika && runtimesQuery.isError);

  const openWithAgent = useCallback(
    (agentId: string) => {
      if (!navigation) {
        setError(DELIVERY_COPY.mikaUnavailable);
        return;
      }
      const store = useChatStore.getState?.();
      if (!store) {
        setError(DELIVERY_COPY.mikaUnavailable);
        return;
      }
      // The `?agent=` deep link starts a fresh compose, which keeps the
      // new-chat draft slot, so the text lands in the composer it opens.
      store.setInputDraft(DRAFT_NEW_SESSION, DELIVERY_COPY.requirementChatDraft);
      store.setSelectedAgentId(agentId);
      store.setSelectedProjectId(null);
      store.setActiveSession(null);
      navigation.push(paths.chatWithAgent(agentId));
    },
    [navigation, paths],
  );

  const start = useCallback(async () => {
    if (bootstrapPending) return;
    setError(null);
    if (queriesFailed) {
      setError(DELIVERY_COPY.mikaLoadFailed);
      return;
    }
    if (!agentsLoaded || !membersLoaded || (!mika && !runtimesQuery.isSuccess)) return;
    if (mika) {
      if (mika.archived_at) {
        setError(DELIVERY_COPY.mikaArchived);
        return;
      }
      if (!canAssignAgentToIssue(mika, { userId: userId ?? null, role }).allowed) {
        setError(DELIVERY_COPY.mikaUnavailable);
        return;
      }
      openWithAgent(mika.id);
      return;
    }
    const runtimeId = pickDefaultMikaRuntime(runtimes ?? []);
    if (!runtimeId) {
      setError(DELIVERY_COPY.mikaNoRuntime);
      return;
    }
    try {
      const result = await bootstrapMikaAsync({
        workspaceSlug: slug,
        runtimeId,
        title: DELIVERY_COPY.requirementChatTitle,
        language: "zh",
      });
      openWithAgent(result.agent.id);
    } catch (cause) {
      setError(`${DELIVERY_COPY.mikaStartFailed}${errorMessage(cause)}`);
    }
  }, [
    agentsLoaded,
    bootstrapMikaAsync,
    bootstrapPending,
    membersLoaded,
    mika,
    openWithAgent,
    queriesFailed,
    role,
    runtimes,
    runtimesQuery.isSuccess,
    slug,
    userId,
  ]);

  return {
    start,
    pending:
      bootstrapPending ||
      agentsQuery.isLoading ||
      membersQuery.isLoading ||
      (!mika && !queriesFailed && runtimesQuery.isLoading),
    error,
  };
}
