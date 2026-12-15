"use client";

import { useCallback } from "react";
import { useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { sampleOptions, serverListOptions, type ServerSample } from "@multica/core/resources";
import type { OpsServerInput } from "./ops-board-model";

type SampleFailure = {
  id: string;
  name: string;
  lastSuccess?: string | null;
  retrying: boolean;
};

export function useOpsBoard() {
  const wsId = useWorkspaceId() ?? "";
  const client = useQueryClient();
  const listQuery = useQuery(serverListOptions(wsId));
  const { data: inventory, refetch: reloadList } = listQuery;
  const combine = useCallback((samples: UseQueryResult<ServerSample>[]) => {
    const servers: OpsServerInput[] = [];
    const failures: SampleFailure[] = [];
    let updatedAt = 0;
    for (const [index, query] of samples.entries()) {
      const row = inventory?.[index];
      if (!row || query.isPending) continue;
      const { id, name } = row;
      // A failed request may still carry a cached result. Do not report it as live.
      if (query.isError || query.data.status === "unknown") {
        const sample = query.data;
        failures.push({
          id, name,
          lastSuccess: sample?.last_success_at ||
            (sample?.status === "available" || sample?.status === "partial" ? sample.sampled_at : null),
          retrying: query.isFetching,
        });
        continue;
      }
      updatedAt = Math.max(updatedAt, query.dataUpdatedAt);
      servers.push({ id, name, relay: row.relay_id != null, sample: query.data });
    }
    return { servers, failures, updatedAt };
  }, [inventory]);

  const { servers, failures, updatedAt } = useQueries({
    queries: (inventory ?? []).map((row) => ({
      ...sampleOptions(wsId, row.id),
      // BoardLiveSync owns the periodic refresh. The card offers a targeted retry.
      refetchInterval: false as const,
      retry: false,
    })),
    combine,
  });

  const retryServer = useCallback((id: string) =>
    client.refetchQueries({ queryKey: sampleOptions(wsId, id).queryKey, exact: true, type: "active" }),
  [client, wsId]);

  const refetch = useCallback(async () => {
    const refreshed = await reloadList();
    if (!refreshed.data || refreshed.isError) return;
    const ids = new Set(refreshed.data.map((row) => row.id));
    // Match this workspace's mounted samples with one cache scan.
    await client.refetchQueries({
      type: "active",
      predicate: ({ queryKey: [group, workspace, id, kind] }) =>
        group === "workspace-servers" && workspace === wsId && kind === "sample" &&
        typeof id === "string" && ids.has(id),
    }, { cancelRefetch: false });
  }, [client, reloadList, wsId]);

  return {
    servers,
    failures,
    total: inventory?.length ?? 0,
    isLoading: listQuery.isPending,
    isError: listQuery.isError,
    dataUpdatedAt: Math.max(listQuery.dataUpdatedAt, updatedAt),
    refetch,
    retryServer,
  };
}
