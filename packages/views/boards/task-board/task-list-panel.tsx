"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { issueListOptions } from "@multica/core/issues/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { useReducedMotion } from "@multica/core/appearance";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { ArrowUpDown, ChevronDown, ChevronUp, Loader2 } from "@multica/ui/icons";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import { TablePager } from "../../common/table-pager";
import type { TaskStanding } from "../boards-model";
import type { TaskBoardFilter, TaskListSortKey, TaskListSortOrder } from "../board-views";
import { AppLink } from "../../navigation";
import { BoardStatusIcon } from "../board-issue-link";
import { useBoardsT } from "../i18n";
import { TASK_BOARD_COLUMNS } from "./columns";
import {
  buildTaskBoardEntries,
  DELIVERED_COLUMN_ID,
  type TaskBoardEntry,
} from "./task-board-data";
import { formatWaitSpan, waitMsSince } from "./task-board-format";
import { formatTaskRelay, taskStandingTone } from "./task-relay-text";
import type { CollaborationIndex } from "../boards-model";
import { TaskListStageFilter } from "./task-list-stage-filter";
import { sortEntriesInColumn } from "./task-board-data";
import { BoardTableScroll } from "../board-table-scroll";

const PAGE_SIZES = [10, 20, 50] as const;
function waitMsForEntry(entry: TaskBoardEntry, nowIso: string): number {
  const last = entry.row?.lastActivity;
  if (last == null || last === "") return -1;
  return waitMsSince(last, nowIso);
}

export function TaskListPanel({
  index,
  filter,
  nowIso,
  stageFilter,
  onStageFilterChange,
  waitSort,
  waitOrder,
  onWaitSortCycle,
  onClearFilter,
}: {
  index: CollaborationIndex | null;
  filter: TaskBoardFilter;
  nowIso: string;
  stageFilter: ReadonlySet<string> | null;
  onStageFilterChange: (next: ReadonlySet<string> | null) => void;
  waitSort: TaskListSortKey | null;
  waitOrder: TaskListSortOrder;
  onWaitSortCycle: () => void;
  onClearFilter?: () => void;
}) {
  const wsId = useWorkspaceId();
  const { t } = useBoardsT();
  const paths = useWorkspacePaths();
  const reduceMotion = useReducedMotion();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const [perPage, setPerPage] = useState<(typeof PAGE_SIZES)[number]>(20);
  const { data: issues = [], isLoading } = useQuery({
    ...issueListOptions(wsId, { sort_by: "updated_at", sort_direction: "desc" }),
  });

  const stageName = useMemo(() => {
    const map = new Map<string, string>();
    for (const col of TASK_BOARD_COLUMNS) {
      map.set(
        col.id,
        t(($) => $.task.columns[col.labelKey as keyof typeof $.task.columns]),
      );
    }
    map.set(DELIVERED_COLUMN_ID, t(($) => $.task.list.col_delivered));
    return (columnId: string) => map.get(columnId) ?? columnId;
  }, [t]);

  const entries = useMemo(() => {
    let list = buildTaskBoardEntries(index, issues, filter, { includeDelivered: true });
    if (stageFilter && stageFilter.size > 0) {
      list = list.filter((entry) => stageFilter.has(entry.columnId));
    }
    if (waitSort === "wait") {
      list = [...list].sort((a, b) => {
        const wa = waitMsForEntry(a, nowIso);
        const wb = waitMsForEntry(b, nowIso);
        if (wa !== wb) {
          const cmp = wa - wb;
          return waitOrder === "asc" ? cmp : -cmp;
        }
        return a.identifier.localeCompare(b.identifier);
      });
    } else {
      list = [...list].sort(sortEntriesInColumn);
    }
    return list;
  }, [filter, index, issues, nowIso, stageFilter, waitOrder, waitSort]);

  const pageCount = Math.max(1, Math.ceil(entries.length / perPage));
  const safePage = Math.min(page, pageCount - 1);
  const slice = entries.slice(safePage * perPage, safePage * perPage + perPage);

  useEffect(() => {
    setPage(0);
  }, [filter, perPage, stageFilter, waitOrder, waitSort]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [safePage]);

  if (isLoading) {
    return <div className="h-40 animate-pulse motion-reduce:animate-none rounded-lg border bg-muted/30" aria-busy="true" />;
  }

  const listColGroup = (
    <colgroup>
      <col className="w-[36%]" />
      <col className="w-[14%]" />
      <col className="w-[26%]" />
      <col className="w-[14%]" />
      <col className="w-[10%]" />
    </colgroup>
  );

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <BoardTableScroll
        bodyRef={bodyRef}
        tableClassName="min-w-[56rem]"
        colGroup={listColGroup}
        headerRow={
          <>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.list.col_task)}</th>
            <th className="px-3 py-2.5 text-left font-medium">
              <TaskListStageFilter
                stageFilter={stageFilter}
                stageName={stageName}
                onChange={onStageFilterChange}
              />
            </th>
            <th className="px-3 py-2.5 text-left font-medium">{t(($) => $.task.list.col_relay)}</th>
            <th className="px-3 py-2.5 text-left font-medium">
              <button
                type="button"
                className={cn(
                  "inline-flex min-h-7 items-center gap-1 rounded-sm font-medium text-muted-foreground outline-none",
                  "hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                  waitSort === "wait" && "text-foreground",
                )}
                onClick={onWaitSortCycle}
                aria-label={
                  waitSort !== "wait"
                    ? t(($) => $.task.list.sort_wait)
                    : waitOrder === "asc"
                      ? t(($) => $.task.list.sort_wait_asc)
                      : t(($) => $.task.list.sort_wait_desc)
                }
                title={
                  waitSort !== "wait"
                    ? t(($) => $.task.list.sort_wait)
                    : waitOrder === "asc"
                      ? t(($) => $.task.list.sort_wait_asc)
                      : t(($) => $.task.list.sort_wait_desc)
                }
              >
                {t(($) => $.task.list.col_wait)}
                {waitSort !== "wait" ? (
                  <ArrowUpDown className="size-3.5 shrink-0 opacity-70" aria-hidden />
                ) : waitOrder === "asc" ? (
                  <ChevronUp className="size-3.5 shrink-0" aria-hidden />
                ) : (
                  <ChevronDown className="size-3.5 shrink-0" aria-hidden />
                )}
              </button>
            </th>
            <th className="px-3 py-2.5 text-right font-medium">
              <span className="inline-flex items-baseline justify-end gap-1">
                <span>{t(($) => $.task.list.col_runs)}</span>
                <span className="font-normal text-faint-foreground">
                  ({t(($) => $.task.list.col_runs_unit)})
                </span>
              </span>
            </th>
          </>
        }
        footer={
          entries.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10">
              <p className="text-center text-caption text-muted-foreground">
                {filter === "all" ? t(($) => $.task.empty) : t(($) => $.task.empty_filtered)}
              </p>
              {filter !== "all" && onClearFilter ? (
                <Button type="button" variant="outline" size="sm" onClick={onClearFilter}>
                  {t(($) => $.task.empty_clear)}
                </Button>
              ) : null}
            </div>
          ) : null
        }
      >
            {slice.map((entry) => {
              const row = entry.row;
              const standing: TaskStanding = row?.standing ?? "backlog";
              const relay = formatTaskRelay(t, row, standing, nowIso);
              const wait =
                row?.lastActivity != null && row.lastActivity !== ""
                  ? formatWaitSpan(waitMsSince(row.lastActivity, nowIso))
                  : "—";
              return (
                <tr key={entry.issueId} className="border-b last:border-b-0 hover:bg-surface-hover">
                  <td className="px-3 py-2.5 align-top">
                    <AppLink
                      href={paths.issueDetail(
                        issueRouteRef({ id: entry.issueId, identifier: entry.identifier }),
                      )}
                      className="flex flex-col gap-1 text-foreground no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                    >
                      <span className="flex items-center gap-1.5 text-caption text-muted-foreground">
                        <BoardStatusIcon status={entry.status} className="text-faint-foreground" />
                        <span className="font-mono font-semibold tabular-nums text-foreground">
                          {entry.identifier}
                        </span>
                      </span>
                      <span className="text-body font-medium leading-5 [overflow-wrap:anywhere]">
                        {entry.title}
                      </span>
                    </AppLink>
                  </td>
                  <td className="px-3 py-2.5 align-top text-label text-muted-foreground">
                    {stageName(entry.columnId)}
                  </td>
                  <td className="px-3 py-2.5 align-top">
                    <span
                      className={cn(
                        "inline-flex max-w-[14rem] items-start gap-1.5 text-body font-medium leading-5",
                        taskStandingTone(standing),
                      )}
                    >
                      {standing === "running" ? (
                        <Loader2
                          className={cn("mt-0.5 size-3.5 shrink-0", !reduceMotion && "animate-spin motion-reduce:animate-none")}
                          aria-hidden
                        />
                      ) : null}
                      <TruncatedTooltip content={relay}>
                        <span className="min-w-0 truncate">{relay}</span>
                      </TruncatedTooltip>
                    </span>
                  </td>
                  <td className="px-3 py-2.5 align-top tabular-nums text-muted-foreground">{wait}</td>
                  <td className="px-3 py-2.5 align-top text-right font-mono tabular-nums text-muted-foreground">
                    {row ? row.runs.length : "—"}
                  </td>
                </tr>
              );
            })}
      </BoardTableScroll>
      {entries.length > 0 ? (
        <TablePager
          page={safePage + 1}
          pageSize={perPage}
          total={entries.length}
          pageSizeOptions={PAGE_SIZES}
          onPageChange={(next) => setPage(next - 1)}
          onPageSizeChange={(size) => setPerPage(size as (typeof PAGE_SIZES)[number])}
        />
      ) : null}
    </div>
  );
}