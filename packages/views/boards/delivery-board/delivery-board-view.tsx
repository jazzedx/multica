"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { collaborationOptions } from "@multica/core/collaboration";
import { deliveryRowsOptions } from "@multica/core/delivery";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentMember } from "@multica/core/permissions";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows/queries";
import { Button } from "@multica/ui/components/ui/button";
import { Input } from "@multica/ui/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@multica/ui/components/ui/select";
import { Package, Search } from "@multica/ui/icons";
import type { DeliveryRow, Issue } from "@multica/core/types";
import { CollectionPageState } from "../../layout/collection-page";
import { useBoardsT } from "../i18n";
import type { BoardHeaderSyncState } from "../board-header-sync";
import { DeliveryBoardSkeleton } from "../board-skeleton";
import { buildTaskRows, indexCollaboration } from "../boards-model";
import { columnIdForStatus } from "../task-board/columns";
import { TaskDetailDrawer } from "../task-board/task-detail-drawer";
import type { TaskBoardEntry } from "../task-board/task-board-data";
import { DeliveryKpiStrip } from "./delivery-kpi-strip";
import { DeliveryTable } from "./delivery-table";
import {
  DELIVERY_CATEGORY_IDS,
  EMPTY_DELIVERY_FILTERS,
  canEditRow,
  computeKpis,
  filterRows,
  localDateOf,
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
  const rowsQuery = useQuery(deliveryRowsOptions(wsId));
  const [filters, setFilters] = useState<DeliveryFilters>(EMPTY_DELIVERY_FILTERS);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [openedIssue, setOpenedIssue] = useState<Issue | null>(null);
  const [syncing, setSyncing] = useState(false);
  const { role, userId } = useCurrentMember(wsId);

  // The snapshot is only read for the drill-down's run state, so it is asked for
  // once a row is actually open. Fetching it for the closed table would be a
  // workspace-wide query nothing on screen uses.
  const drilldownOpen = expanded.size > 0;
  const collabQuery = useQuery({
    ...collaborationOptions(wsId, 168),
    enabled: drilldownOpen,
  });
  const index = useMemo(
    () => (collabQuery.data ? indexCollaboration(collabQuery.data) : null),
    [collabQuery.data],
  );
  const workflowsQuery = useQuery(issueWorkflowListOptions(wsId));

  // Injected rather than read inside the rules, so the five KPI cells are
  // recomputable for any day. Browser-local: the workspace has no timezone of
  // its own to switch on.
  const ctx = useMemo(() => ({ today: localDateOf(new Date()) }), []);

  const rows = useMemo(() => rowsQuery.data?.items ?? [], [rowsQuery.data]);
  const visibleRows = useMemo(() => filterRows(rows, filters), [rows, filters]);
  const kpis = useMemo(() => computeKpis(visibleRows, ctx), [visibleRows, ctx]);

  const canEdit = useCallback(
    (row: DeliveryRow) => row.can_edit && canEditRow(row, { role: role ?? "", userId: userId ?? "" }),
    [role, userId],
  );

  const handleRefresh = useCallback(async () => {
    setSyncing(true);
    try {
      await rowsQuery.refetch();
      if (drilldownOpen) await collabQuery.refetch();
    } finally {
      setSyncing(false);
    }
  }, [collabQuery, drilldownOpen, rowsQuery]);

  useEffect(() => {
    if (!onHeaderSync) return;
    if (rowsQuery.isLoading || rowsQuery.isError) {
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
    rowsQuery.dataUpdatedAt,
    rowsQuery.isError,
    rowsQuery.isLoading,
    syncing,
  ]);

  useEffect(() => {
    return () => onHeaderSync?.(null);
  }, [onHeaderSync]);

  const toggleRow = useCallback((projectId: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }, []);

  const openEdit = useCallback((projectId: string) => {
    setEditingId((current) => (current === projectId ? null : projectId));
  }, []);

  // The drawer wants the task row the task board builds from the snapshot, so
  // that opening it here shows the same relay and percentages as opening it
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

  if (rowsQuery.isError) {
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
  const categoryValue = filters.category === null ? "all" : filters.category === "" ? "none" : filters.category;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          items={categoryItems}
          value={categoryValue}
          onValueChange={(next) => {
            const value = String(next ?? "all");
            setFilters((current) => ({
              ...current,
              category: value === "all" ? null : value === "none" ? "" : value,
            }));
          }}
        >
          <SelectTrigger size="sm" className="w-36" aria-label={t(($) => $.delivery.category.label)}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {categoryItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative min-w-48 flex-1 sm:max-w-72">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={filters.search}
            onChange={(event) =>
              setFilters((current) => ({ ...current, search: event.target.value }))
            }
            placeholder={t(($) => $.delivery.search_placeholder)}
            aria-label={t(($) => $.delivery.search_placeholder)}
            className="pl-7"
          />
        </div>
        <span className="text-caption text-muted-foreground">{t(($) => $.delivery.kpi.scope_hint)}</span>
      </div>

      <DeliveryKpiStrip kpis={kpis} />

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
          expandedIds={expanded}
          editingId={editingId}
          index={index}
          nowIso={new Date().toISOString()}
          onToggle={toggleRow}
          onEdit={openEdit}
          onCloseEdit={() => setEditingId(null)}
          onOpenIssue={setOpenedIssue}
        />
      )}

      <TaskDetailDrawer
        entry={detailEntry}
        index={index}
        nowIso={new Date().toISOString()}
        open={detailEntry != null}
        onOpenChange={(open) => {
          if (!open) setOpenedIssue(null);
        }}
        workflows={workflowsQuery.data}
        projects={rows.map((row) => row.project)}
        issues={undefined}
      />
    </div>
  );
}
