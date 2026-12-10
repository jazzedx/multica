"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Server } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { useWorkspacePaths } from "@multica/core/paths";
import { CollectionPageState } from "../../layout/collection-page";
import { AppLink } from "../../navigation";
import { useBoardsT } from "../i18n";
import type { BoardHeaderSyncState } from "../board-header-sync";
import {
  assessOpsServer,
  buildAlertGroups,
  sortAssessedServers,
  type AssessedOpsServer,
} from "./ops-board-model";
import { OpsAlertsSection } from "./ops-alerts-section";
import { OpsFleetSummary } from "./ops-fleet-summary";
import { OpsServerCard } from "./ops-server-card";
import { OpsServerDrawer } from "./ops-server-drawer";
import { useOpsBoard } from "./use-ops-board";

export function OpsBoardView({
  onHeaderSync,
}: {
  onHeaderSync?: (state: BoardHeaderSyncState | null) => void;
}) {
  const { t } = useBoardsT();
  const paths = useWorkspacePaths();
  const board = useOpsBoard();
  const [syncing, setSyncing] = useState(false);
  const [drawerServer, setDrawerServer] = useState<AssessedOpsServer | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const staleClockMs = board.dataUpdatedAt > 0 ? board.dataUpdatedAt : 0;
  const assessed = useMemo(
    () => board.servers.map((s) => assessOpsServer(s, staleClockMs || Date.now())),
    [board.servers, staleClockMs],
  );
  const sorted = useMemo(() => sortAssessedServers(assessed), [assessed]);
  const alertGroups = useMemo(() => buildAlertGroups(assessed), [assessed]);

  const handleRefresh = useCallback(async () => {
    setSyncing(true);
    try {
      await board.refetch();
    } finally {
      setSyncing(false);
    }
  }, [board.refetch]);

  useEffect(() => {
    if (!onHeaderSync) return;
    if (board.isLoading || board.isError) {
      onHeaderSync(null);
      return;
    }
    onHeaderSync({
      updatedAt: board.dataUpdatedAt,
      syncing,
      onRefresh: handleRefresh,
    });
  }, [board.dataUpdatedAt, board.isError, board.isLoading, handleRefresh, onHeaderSync, syncing]);

  useEffect(() => {
    return () => onHeaderSync?.(null);
  }, [onHeaderSync]);

  const openServer = useCallback(
    (serverId: string) => {
      const hit = assessed.find((s) => s.id === serverId);
      if (!hit) return;
      setDrawerServer(hit);
      setDrawerOpen(true);
    },
    [assessed],
  );

  if (board.isError) {
    return (
      <CollectionPageState
        icon={Server}
        title={t(($) => $.error)}
        actions={
          <Button variant="outline" size="sm" onClick={() => void handleRefresh()}>
            {t(($) => $.retry)}
          </Button>
        }
      />
    );
  }

  if (board.isLoading) {
    return <OpsBoardSkeleton />;
  }

  if (board.servers.length === 0) {
    return (
      <CollectionPageState
        icon={Server}
        title={t(($) => $.ops.empty_title)}
        description={t(($) => $.ops.empty_description)}
        actions={
          <Button variant="outline" size="sm" render={<AppLink href={paths.servers()} />}>
            {t(($) => $.ops.empty_action)}
          </Button>
        }
      />
    );
  }

  const live = !board.isError && board.dataUpdatedAt > 0;
  const pulseKey = `${board.dataUpdatedAt}`;

  return (
    <div className="space-y-4">
      <OpsFleetSummary assessed={assessed} />

      <OpsAlertsSection groups={alertGroups} onOpenServer={openServer} />

      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-label font-semibold">{t(($) => $.ops.grid_title)}</h2>
        <p className="text-caption text-muted-foreground">{t(($) => $.ops.snapshot_hint)}</p>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {sorted.map((server) => (
          <OpsServerCard
            key={server.id}
            server={server}
            onOpen={() => openServer(server.id)}
            live={live}
            samplePulseKey={`${pulseKey}-${server.sample.sampled_at ?? server.id}`}
          />
        ))}
      </div>

      <p className="text-caption text-muted-foreground">{t(($) => $.ops.footer)}</p>

      <OpsServerDrawer server={drawerServer} open={drawerOpen} onOpenChange={setDrawerOpen} />
    </div>
  );
}

function OpsBoardSkeleton() {
  return (
    <div className="space-y-4" aria-hidden="true">
      <div className="grid gap-2 sm:grid-cols-3">
        <Skeleton className="h-16 rounded-lg" />
        <Skeleton className="h-16 rounded-lg" />
        <Skeleton className="h-16 rounded-lg" />
      </div>
      <Skeleton className="h-28 rounded-xl" />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
      </div>
    </div>
  );
}