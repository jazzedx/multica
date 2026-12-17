"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { collaborationOptions } from "@multica/core/collaboration";
import { deliveryKeys, deliveryRowsOptions } from "@multica/core/delivery";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentWorkspace } from "@multica/core/paths";
import { issueDetailOptions } from "@multica/core/issues/queries";
import { useCurrentMember } from "@multica/core/permissions";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import { BoardSelect } from "../board-select";
import { Package, Search } from "@multica/ui/icons";
import type { DeliveryRow } from "@multica/core/types";
import { CollectionPageState } from "../../layout/collection-page";
import { useBoardDay } from "../use-board-day";
import { useBoardsT } from "../i18n";
import type { BoardHeaderSyncState } from "../board-header-sync";
import { DeliveryBoardSkeleton } from "../board-skeleton";
import { buildTaskRows, indexCollaboration } from "../boards-model";
import { columnIdForStatus } from "../task-board/columns";
import { TaskDetailDrawer } from "../task-board/task-detail-drawer";
import type { TaskBoardEntry } from "../task-board/task-board-data";
import { DeliveryKpiStrip } from "./delivery-kpi-strip";
import { DeliveryTable } from "./delivery-table";
import { DeliveryRiskSection } from "./delivery-risk-section";
import { WorkloadBoard } from "./workload/workload-board";
import {
  DELIVERY_CATEGORY_IDS,
  EMPTY_DELIVERY_FILTERS,
  canEditRow,
  computeKpis,
  filterRows,
  focusRows,
  type DeliveryFocus,
  type DeliveryFilters,
} from "./delivery-model";

/**
 * The project delivery board: every project the caller can see, one row each,
 * with the three fields this board owns (group, artifact, target) editable in
 * place and the project's tasks one click away.
 *
 * Everything else on a row — title, owner, plan dates, progress — is read from
 * the project, so this view has no second copy of it to keep in step.
 */
export function DeliveryBoardView({
  onHeaderSync,
}: {
  onHeaderSync?: (state: BoardHeaderSyncState | null) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const client = useQueryClient();
  const rowsQuery = useQuery(deliveryRowsOptions(wsId));
  const workspace = useCurrentWorkspace();
  const workspaceName = workspace?.name ?? "";
  const { calendar, today, refresh: refreshDay } = useBoardDay();
  const [focus, setFocus] = useState<DeliveryFocus>("rows");
  const [filters, setFilters] = useState<DeliveryFilters>(EMPTY_DELIVERY_FILTERS);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [issueId, setIssueId] = useState<string | null>(null);
  const detail = useQuery({
    ...issueDetailOptions(wsId, issueId ?? ""),
    enabled: !!issueId,
  });
  const openedIssue = detail.data;
  const [syncing, setSyncing] = useState(false);
  const { role, userId } = useCurrentMember(wsId);

  const ctx = useMemo(() => ({ today }), [today]);
  const rows = useMemo(() => rowsQuery.data?.items ?? [], [rowsQuery.data]);
  const filtered = useMemo(() => filterRows(rows, filters), [rows, filters]);
  const kpis = useMemo(() => computeKpis(filtered, ctx), [filtered, ctx]);
  const visibleRows = useMemo(() => focusRows(filtered, ctx, focus), [filtered, ctx, focus]);
  const drilldownOpen =
    !!issueId || (expanded != null && visibleRows.some((row) => row.project.id === expanded));
  const collabQuery = useQuery({
    ...collaborationOptions(wsId, 168),
    enabled: drilldownOpen,
  });
  const index = useMemo(
    () => (collabQuery.data ? indexCollaboration(collabQuery.data) : null),
    [collabQuery.data],
  );
  const workflowsQuery = useQuery({ ...issueWorkflowListOptions(wsId), enabled: !!issueId });

  const canEdit = useCallback(
    (row: DeliveryRow) => row.can_edit && canEditRow(row, { role: role ?? "", userId: userId ?? "" }),
    [role, userId],
  );

  const handleRefresh = useCallback(async () => {
    setSyncing(true);
    refreshDay();
    try {
      await Promise.all([
        client.refetchQueries({ queryKey: deliveryKeys.all(wsId), type: "active" }),
        client.refetchQueries({ queryKey: collaborationOptions(wsId, 168).queryKey, type: "active" }),
      ]);
    } finally {
      setSyncing(false);
    }
  }, [client, refreshDay, wsId]);

  useEffect(() => {
    if (!onHeaderSync) return;
    if (rowsQuery.isLoading || (rowsQuery.isError && !rowsQuery.data)) {
      onHeaderSync(null);
      return;
    }
    onHeaderSync({
      updatedAt: rowsQuery.dataUpdatedAt,
      syncing,
      onRefresh: handleRefresh,
    });
  }, [
    handleRefresh,
    onHeaderSync,
    rowsQuery.data,
    rowsQuery.dataUpdatedAt,
    rowsQuery.isError,
    rowsQuery.isLoading,
    syncing,
  ]);

  useEffect(() => {
    return () => onHeaderSync?.(null);
  }, [onHeaderSync]);

  const toggleRow = useCallback((projectId: string) => {
    setEditingId(null);
    setExpanded((previous) => (previous === projectId ? null : projectId));
  }, []);

  const openEdit = useCallback((projectId: string) => {
    setEditingId((current) => (current === projectId ? null : projectId));
  }, []);

  // The drawer wants the task row the task board builds from the snapshot, so
  // that opening it here shows the same relay and issue state as opening it
  // there. A task outside the snapshot's window falls back to its own row.
  const detailEntry = useMemo<TaskBoardEntry | null>(() => {
    if (!openedIssue) return null;
    const row = index ? (buildTaskRows(index).find((r) => r.id === openedIssue.id) ?? null) : null;
    return {
      issueId: openedIssue.id,
      identifier: openedIssue.identifier,
      title: openedIssue.title,
      status: openedIssue.status,
      columnId: columnIdForStatus(openedIssue.status),
      row,
    };
  }, [index, openedIssue]);

  if (rowsQuery.isLoading) return <DeliveryBoardSkeleton />;

  if (rowsQuery.isError && !rowsQuery.data) {
    return (
      <CollectionPageState
        icon={Package}
        title={t(($) => $.delivery.error)}
        actions={
          <Button variant="outline" size="sm" onClick={() => void handleRefresh()}>
            {t(($) => $.delivery.retry)}
          </Button>
        }
      />
    );
  }

  const categoryItems = [
    { value: "all", label: t(($) => $.delivery.category.all) },
    ...DELIVERY_CATEGORY_IDS.map((id) => ({
      value: id === "" ? "none" : id,
      label:
        id === ""
          ? t(($) => $.delivery.category.none)
          : t(($) => $.delivery.category[id as "pipeline" | "product" | "delivery" | "toolkit"]),
    })),
  ];
  const categoryValue =
    filters.category === null ? "all" : filters.category === "" ? "none" : filters.category;

  return (
    <div className="@container space-y-3">
      <DeliveryRiskSection
        wsId={wsId}
        today={today}
        timeZone={calendar.timeZone}
        onOpenIssue={setIssueId}
      />
      <DeliveryKpiStrip kpis={kpis} focus={focus} onSelect={setFocus} />
      {rowsQuery.isError ? (
        <p role="alert" className="flex items-center gap-2 text-caption text-destructive">
          {t(($) => $.delivery.stale)}
          <Button variant="outline" size="sm" disabled={syncing} onClick={() => void handleRefresh()}>
            {t(($) => $.delivery.retry)}
          </Button>
        </p>
      ) : null}
      {kpis.incomplete ? (
        <p role="status" className="text-caption text-warning">
          {t(($) => $.delivery.partial)}
        </p>
      ) : null}
      {detail.isError && issueId ? (
        <p role="alert" className="flex items-center gap-2 text-caption text-destructive">
          {t(($) => $.delivery.detail_error)}
          <Button size="sm" variant="outline" onClick={() => void detail.refetch()}>
            {t(($) => $.delivery.retry)}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setIssueId(null)}>
            {t(($) => $.delivery.edit.cancel)}
          </Button>
        </p>
      ) : null}
      {issueId && detail.isLoading ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t(($) => $.delivery.drill.loading)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <BoardSelect
          value={categoryValue}
          options={categoryItems}
          onChange={(next) => {
            setFilters((current) => ({
              ...current,
              category: next === "all" ? null : next === "none" ? "" : next,
            }));
          }}
          label={t(($) => $.delivery.category.short)}
          ariaLabel={t(($) => $.delivery.category.label)}
          className="w-44"
        />
        <div className="relative min-w-48 flex-1 sm:max-w-72">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={filters.search}
            onChange={(event) => setFilters((current) => ({ ...current, search: event.target.value }))}
            placeholder={t(($) => $.delivery.search_placeholder)}
            aria-label={t(($) => $.delivery.search_placeholder)}
            className="pl-7"
          />
        </div>
        <span className="ml-auto text-caption text-muted-foreground" role="status">
          {t(($) => $.delivery.kpi.scope_hint, { total: visibleRows.length })}
        </span>
      </div>

      {rows.length === 0 ? (
        <CollectionPageState
          icon={Package}
          title={t(($) => $.delivery.empty)}
          description={t(($) => $.delivery.empty_hint)}
        />
      ) : visibleRows.length === 0 ? (
        <p className="rounded-xl border bg-card px-4 py-10 text-center text-caption text-muted-foreground">
          {t(($) => $.delivery.empty_filtered)}
        </p>
      ) : (
        <DeliveryTable
          rows={visibleRows}
          ctx={ctx}
          canEdit={canEdit}
          expandedId={expanded}
          editingId={editingId}
          index={index}
          onToggle={toggleRow}
          onEdit={openEdit}
          onCloseEdit={() => setEditingId(null)}
          onOpenIssue={setIssueId}
        />
      )}

      <TaskDetailDrawer
        entry={detailEntry}
        index={index}
        nowIso={new Date().toISOString()}
        open={detailEntry != null}
        onOpenChange={(open) => {
          if (!open) setIssueId(null);
        }}
        workflows={workflowsQuery.data}
        projects={rows.map((row) => row.project)}
        issues={undefined}
      />

      <section aria-label={t(($) => $.delivery.workload_title)} className="border-t border-border pt-4">
        <WorkloadBoard key={wsId} wsId={wsId} workspaceName={workspaceName} />
      </section>
    </div>
  );
}
