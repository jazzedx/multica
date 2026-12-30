"use client";

import { useBoardClock } from "../use-board-clock";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Server } from "@multica/ui/icons";
import { Button, buttonVariants } from "@multica/ui/components/ui/button";
import { useWorkspacePaths } from "@multica/core/paths";
import { useCurrentMember } from "@multica/core/permissions";
import { useWorkspaceId } from "@multica/core/hooks";
import { useT } from "../../i18n";
import { TeachingEmptyState } from "../../explain";
import { CollectionPageState } from "../../layout/collection-page";
import { AppLink } from "../../navigation";
import { useBoardsT } from "../i18n";
import type { BoardHeaderSyncState } from "../board-header-sync";
import {
  assessOpsServer,
  buildAlertGroups,
  sortAssessedServers,
} from "./ops-board-model";
import { OpsAlertsSection } from "./ops-alerts-section";
import { OpsFleetSummary } from "./ops-fleet-summary";
import { OpsServerCard } from "./ops-server-card";
import { OpsServerDrawer } from "./ops-server-drawer";
import { useOpsBoard } from "./use-ops-board";
import { OpsBoardSkeleton } from "../board-skeleton";

export function OpsBoardView({
  onHeaderSync,
}: {
  onHeaderSync?: (state: BoardHeaderSyncState | null) => void;
}) {
  const { t } = useBoardsT();
  const { t: tSettings } = useT("settings");
  const paths = useWorkspacePaths();
  const wsId = useWorkspaceId() ?? "";
  const { role } = useCurrentMember(wsId);
  const manage = role === "admin" || role === "owner";
  const board = useOpsBoard();
  const { refetch } = board;
  const clock = useBoardClock();
  const [syncing, setSyncing] = useState(false);
  const [drawerId, setDrawerId] = useState<string | null>(null);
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
      await refetch();
    } finally {
      setSyncing(false);
    }
  }, [refetch]);

  useEffect(() => {
    if (!onHeaderSync) return;
    if (board.isLoading || board.isError || board.total === 0) {
      onHeaderSync(null);
      return;
    }
    onHeaderSync({
      updatedAt: board.dataUpdatedAt,
      syncing,
      onRefresh: handleRefresh,
    });
  }, [
    board.dataUpdatedAt,
    board.isError,
    board.isLoading,
    board.total,
    handleRefresh,
    onHeaderSync,
    syncing,
  ]);

  useEffect(() => {
    return () => onHeaderSync?.(null);
  }, [onHeaderSync]);

  const openServer = useCallback(
    (serverId: string) => {
      const hit = assessed.find((s) => s.id === serverId);
      if (!hit) return;
      setDrawerId(hit.id);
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

  if (board.total === 0) {
    return (
      <TeachingEmptyState
        icon={Server}
        title={t(($) => $.ops.empty_title)}
        description={t(($) => $.ops.empty_description)}
        adminAction={
          <AppLink
            className={buttonVariants({ size: "sm" })}
            href={`${paths.settings()}?tab=servers`}
          >
            {tSettings(($) => $.resources.empty_servers_action)}
          </AppLink>
        }
        memberNote={tSettings(($) => $.resources.empty_servers_member)}
      />
    );
  }

  const pending = board.total - board.failures.length - assessed.length;
  const drawerServer = assessed.find((server) => server.id === drawerId) ?? null;
  const pulseKey = `${board.dataUpdatedAt}`;

  return (
    <div className="space-y-4">
      <OpsFleetSummary assessed={assessed} total={board.total} />

      {board.failures.length > 0 || pending > 0 ? (
        <section className="rounded-xl border border-warning/40 bg-card px-4 py-3">
          <p className="text-label font-medium" role="status">
            {t(($) => $.ops.updated_summary, { updated: assessed.length, total: board.total })}
          </p>
          {board.failures.map((row) => (
            <div key={row.id} className="mt-2 flex flex-wrap items-center gap-2 text-caption">
              <span className="break-all font-medium">{row.name}</span>
              <span className="text-warning">{t(($) => $.ops.read_failed)}</span>
              {row.lastSuccess && Number.isFinite(Date.parse(row.lastSuccess)) && (
                <span className="text-muted-foreground">
                  {t(($) => $.ops.last_read, { time: clock.long(row.lastSuccess) })}
                </span>
              )}
              <Button
                variant="outline" size="sm"
                aria-label={t(($) => $.ops.retry_host, { name: row.name })}
                disabled={row.retrying}
                onClick={() => void board.retryServer(row.id)}
              >
                {row.retrying ? t(($) => $.ops.sync_refreshing) : t(($) => $.retry)}
              </Button>
            </div>
          ))}
        </section>
      ) : null}

      {alertGroups.length > 0 || assessed.length === board.total ? (
        <OpsAlertsSection groups={alertGroups} onOpenServer={openServer} />
      ) : null}

      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-3">
          <h2 className="text-label font-medium">{t(($) => $.ops.grid_title)}</h2>
          <p className="text-caption text-muted-foreground">{t(($) => $.ops.snapshot_hint)}</p>
        </div>
        {manage ? (
          <AppLink
            className={buttonVariants({ variant: "outline", size: "sm" })}
            href={`${paths.settings()}?tab=servers`}
          >
            {tSettings(($) => $.resources.manage_connections)}
          </AppLink>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-3 @xl/board:grid-cols-2 @4xl/board:grid-cols-3">
        {sorted.map((server) => (
          <OpsServerCard
            key={server.id}
            server={server}
            onOpen={() => openServer(server.id)}
            live={server.usable}
            samplePulseKey={`${pulseKey}-${server.sample.sampled_at ?? server.id}`}
          />
        ))}
      </div>

      <p className="text-caption text-muted-foreground">{t(($) => $.ops.footer)}</p>

      <OpsServerDrawer server={drawerServer} open={drawerOpen} onOpenChange={setDrawerOpen} />
    </div>
  );
}
