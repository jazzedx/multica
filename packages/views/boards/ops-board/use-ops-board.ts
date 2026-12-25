"use client";

import { useCallback, useMemo } from "react";
import { useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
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
  const { role } = useCurrentMember(wsId);
  const manage = role === "owner" || role === "admin";
  const client = useQueryClient();
  const listQuery = useQuery(serverListOptions(wsId, true));
  const { data: inventory, refetch: reloadList } = listQuery;
  const { cached, pending } = useMemo(() => {
    const cached: OpsServerInput[] = [];
    const pending = [];
    for (const row of inventory ?? []) {
      if (!row.sample) {
        pending.push(row);
        continue;
      }
      cached.push({ id: row.id, name: row.name, relay: manage && row.relay_id != null, sample: row.sample });
    }
    return { cached, pending };
  }, [inventory, manage]);

  const combine = useCallback((samples: UseQueryResult<ServerSample>[]) => {
    const servers: OpsServerInput[] = [];
    const failures: SampleFailure[] = [];
    let updatedAt = 0;
    for (const [index, query] of samples.entries()) {
      const row = pending[index];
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
      servers.push({ id, name, relay: manage && row.relay_id != null, sample: query.data });
    }
    return { servers, failures, updatedAt };
  }, [pending, manage]);

  const { servers: fetched, failures, updatedAt } = useQueries({
    queries: pending.map((row) => ({
      ...sampleOptions(wsId, row.id),
      // BoardLiveSync owns the periodic refresh. The card offers a targeted retry.
      // A newly missing sample must not reuse the last board's stale result.
      refetchOnMount: "always" as const,
      refetchInterval: false as const,
      retry: false,
    })),
    combine,
  });

  const servers = useMemo(() => [...cached, ...fetched], [cached, fetched]);

  const retryServer = useCallback((id: string) =>
    client.refetchQueries({ queryKey: sampleOptions(wsId, id).queryKey, exact: true, type: "active" }),
  [client, wsId]);

  const refetch = useCallback(async () => {
    const refreshed = await reloadList();
    if (!refreshed.data || refreshed.isError) return;
    // Newly missing samples fetch on mount. Refresh only the samples which
    // stayed missing so we don't query a warm server twice.
    const mounted = new Set(pending.map((row) => row.id));
    const ids = new Set(refreshed.data.filter((row) => !row.sample && mounted.has(row.id)).map((row) => row.id));
    if (!ids.size) return;
    await client.refetchQueries({
      type: "active",
      predicate: ({ queryKey: [group, workspace, id, kind] }) =>
        group === "workspace-servers" && workspace === wsId && kind === "sample" &&
        typeof id === "string" && ids.has(id),
    }, { cancelRefetch: false });
  }, [client, pending, reloadList, wsId]);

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
