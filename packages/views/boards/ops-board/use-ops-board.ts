"use client";

import { useCallback, useMemo } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { sampleOptions, serverListOptions } from "@multica/core/resources";
import type { OpsServerInput } from "./ops-board-model";

const emptySample: OpsServerInput["sample"] = {
  status: "unknown",
  sampled_at: "",
  last_success_at: "",
  cpu_percent: null,
  load_average: null,
  memory: null,
  storage: [],
  containers: [],
  services: [],
  ports: [],
};

export function useOpsBoard() {
  const wsId = useWorkspaceId() ?? "";
  const client = useQueryClient();
  const listQuery = useQuery({
    ...serverListOptions(wsId),
    enabled: !!wsId,
  });

  const serverRows = listQuery.data;
  const serverIdsKey = useMemo(() => serverRows?.map((s) => s.id).join("\0") ?? "", [serverRows]);
  const sampleQueries = useQueries({
    queries: (serverRows ?? []).map((row) => ({
      ...sampleOptions(wsId, row.id),
      enabled: !!wsId,
    })),
  });

  const sampleRevision = sampleQueries.map((q) => `${q.dataUpdatedAt}:${q.status}`).join("|");
  const servers = useMemo((): OpsServerInput[] => {
    if (!serverRows) return [];
    return serverRows.map((row, index) => ({
      id: row.id,
      name: row.name,
      relay: row.relay_id != null,
      sample: sampleQueries[index]?.data ?? emptySample,
    }));
    // sampleQueries identity changes every render; sampleRevision tracks payload updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- serverRows + sampleRevision
  }, [serverRows, serverIdsKey, sampleRevision]);

  const samplesLoading = sampleQueries.some((q) => q.isLoading);
  const sampleUpdated = sampleQueries.map((q) => q.dataUpdatedAt);
  const dataUpdatedAt = Math.max(listQuery.dataUpdatedAt, 0, ...sampleUpdated);

  const refetch = useCallback(async () => {
    const refreshed = await listQuery.refetch();
    const rows = refreshed.data ?? serverRows;
    if (!rows) return;
    await Promise.all(
      rows.map((row) => client.invalidateQueries({ queryKey: [...sampleOptions(wsId, row.id).queryKey] })),
    );
  }, [client, listQuery.refetch, serverRows, wsId]);

  return {
    servers,
    isLoading: listQuery.isLoading || samplesLoading,
    isError: listQuery.isError || sampleQueries.some((q) => q.isError),
    dataUpdatedAt,
    refetch,
  };
}