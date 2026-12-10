"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@multica/ui/components/ui/tabs";
import { cn } from "@multica/ui/lib/utils";
import {
  COLLABORATION_WINDOWS,
  collaborationOptions,
  useCollaborationLive,
  type Collaboration,
  type CollaborationWindow,
} from "@multica/core/collaboration";
import { useWorkspaceId } from "@multica/core/hooks";
import { formatMessageTime } from "../chat/lib/format";
import { SegmentedToggle } from "../common/segmented-toggle";
import { useLocale } from "../i18n";
import { CollectionPageState } from "../layout/collection-page";
import { PageHeader } from "../layout/page-header";
import { useNavigation } from "../navigation";
import { useRestoredScrollRef } from "../platform/scroll-restoration";
import { indexCollaboration, summarizeCollaboration } from "./boards-model";
import {
  BOARD_VIEW_PARAM,
  DEFAULT_TASK_FILTER,
  TASK_FILTER_PARAM,
  TASK_ISSUE_PARAM,
  TASK_LIST_ORDER_PARAM,
  TASK_LIST_SORT_PARAM,
  TASK_LIST_STAGE_PARAM,
  TASK_TAB_PARAM,
  TASK_TABS,
  boardViewFromParam,
  taskFilterFromParam,
  taskListOrderFromParam,
  taskListSortFromParam,
  taskListStagesFromParam,
  taskTabFromParam,
  type TaskBoardFilter,
  type TaskTab,
} from "./board-views";
import { useBoardsT } from "./i18n";
import { BoardViewIcon } from "./board-view-icon";
import { BoardLiveSync } from "./board-live-sync";
import type { BoardHeaderSyncState } from "./board-header-sync";
import { PipelineBoardView } from "./pipeline-board/pipeline-board-view";
import { OpsBoardView } from "./ops-board/ops-board-view";
import { TaskListPanel } from "./task-board/task-list-panel";
import { TaskMainPanel } from "./task-board/task-main-panel";
import { TaskStatsPanel } from "./task-board/task-stats-panel";
import { TaskFilterBar } from "./task-board/task-filter-bar";
import { issueListOptions } from "@multica/core/issues/queries";
import { TaskSummaryStrip } from "./task-board/task-summary-strip";
import { TaskDetailDrawer } from "./task-board/task-detail-drawer";
import type { TaskBoardEntry } from "./task-board/task-board-data";
import { buildTaskBoardEntries, computeTriageCounts, computeTriageWaitHints } from "./task-board/task-board-data";

const WINDOW_KEYS = { 1: "hour", 24: "day", 168: "week" } as const satisfies Record<CollaborationWindow, string>;

export function BoardsPage() {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const locale = useLocale();
  const navigation = useNavigation();
  const boardView = boardViewFromParam(navigation.searchParams.get(BOARD_VIEW_PARAM));
  const taskTab = taskTabFromParam(navigation.searchParams.get(TASK_TAB_PARAM));
  const boardFilter = taskFilterFromParam(navigation.searchParams.get(TASK_FILTER_PARAM));
  const restoreScrollRef = useRestoredScrollRef("boards");
  const [windowHours, setWindowHours] = useState<CollaborationWindow>(24);
  const [headerSync, setHeaderSync] = useState<BoardHeaderSyncState | null>(null);

  const onHeaderSync = useCallback((next: BoardHeaderSyncState | null) => {
    setHeaderSync((prev) => {
      if (prev === null && next === null) return prev;
      if (
        prev &&
        next &&
        prev.updatedAt === next.updatedAt &&
        prev.syncing === next.syncing &&
        (prev.autoRefresh ?? true) === (next.autoRefresh ?? true)
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const [taskSyncing, setTaskSyncing] = useState(false);
  const [detailEntry, setDetailEntry] = useState<TaskBoardEntry | null>(null);
  const highlightIssueId = navigation.searchParams.get(TASK_ISSUE_PARAM);

  const query = useQuery({
    ...collaborationOptions(wsId, windowHours),
    placeholderData: (previous: Collaboration | undefined) => previous,
    enabled: boardView === "task",
  });
  useCollaborationLive(wsId);

  const index = useMemo(() => (query.data ? indexCollaboration(query.data) : null), [query.data]);
  const summary = useMemo(() => (index ? summarizeCollaboration(index) : null), [index]);

  const replaceParams = useCallback(
    (edit: (params: URLSearchParams) => void) => {
      const params = new URLSearchParams(navigation.searchParams);
      edit(params);
      const search = params.toString();
      navigation.replace(search ? `${navigation.pathname}?${search}` : navigation.pathname);
    },
    [navigation],
  );

  const handleTaskTabChange = (next: TaskTab) =>
    replaceParams((params) => {
      params.delete(BOARD_VIEW_PARAM);
      if (next === "panel") params.delete(TASK_TAB_PARAM);
      else params.set(TASK_TAB_PARAM, next);
    });

  const setBoardFilter = (next: TaskBoardFilter) =>
    replaceParams((params) => {
      if (next === DEFAULT_TASK_FILTER) params.delete(TASK_FILTER_PARAM);
      else params.set(TASK_FILTER_PARAM, next);
    });

  const issuesQuery = useQuery({
    ...issueListOptions(wsId, { sort_by: "updated_at", sort_direction: "desc" }),
    enabled: boardView === "task" && (taskTab === "panel" || taskTab === "list"),
  });
  const includeDeliveredInList = taskTab === "list";
  const listStageFilter = useMemo(
    () => taskListStagesFromParam(navigation.searchParams.get(TASK_LIST_STAGE_PARAM)),
    [navigation.searchParams],
  );
  const listWaitSort = taskListSortFromParam(navigation.searchParams.get(TASK_LIST_SORT_PARAM));
  const listWaitOrder = taskListOrderFromParam(navigation.searchParams.get(TASK_LIST_ORDER_PARAM));

  const matchCount = useMemo(() => {
    if (!index) return 0;
    let rows = buildTaskBoardEntries(index, issuesQuery.data ?? [], boardFilter, {
      includeDelivered: includeDeliveredInList,
    });
    if (includeDeliveredInList && listStageFilter && listStageFilter.size > 0) {
      rows = rows.filter((entry) => listStageFilter.has(entry.columnId));
    }
    return rows.length;
  }, [boardFilter, includeDeliveredInList, index, issuesQuery.data, listStageFilter]);

  const setListStageFilter = useCallback(
    (stages: ReadonlySet<string> | null) =>
      replaceParams((params) => {
        if (!stages || stages.size === 0) params.delete(TASK_LIST_STAGE_PARAM);
        else params.set(TASK_LIST_STAGE_PARAM, [...stages].sort().join(","));
      }),
    [replaceParams],
  );

  const cycleListWaitSort = useCallback(
    () =>
      replaceParams((params) => {
        const sort = params.get(TASK_LIST_SORT_PARAM);
        const order = params.get(TASK_LIST_ORDER_PARAM);
        if (sort !== "wait") {
          params.set(TASK_LIST_SORT_PARAM, "wait");
          params.set(TASK_LIST_ORDER_PARAM, "desc");
          return;
        }
        if (order !== "asc") {
          params.set(TASK_LIST_ORDER_PARAM, "asc");
          return;
        }
        params.delete(TASK_LIST_SORT_PARAM);
        params.delete(TASK_LIST_ORDER_PARAM);
      }),
    [replaceParams],
  );
  const triageCounts = useMemo(
    () => computeTriageCounts(index, issuesQuery.data ?? []),
    [index, issuesQuery.data],
  );
  const triageWaitHints = useMemo(() => {
    if (!index || !query.data) {
      return { longestConfirmMs: null, longestQueuedMs: null, maxFailedRuns: null };
    }
    return computeTriageWaitHints(index, issuesQuery.data ?? [], query.data.generated_at);
  }, [index, issuesQuery.data, query.data]);

  const collabRefetchRef = useRef(query.refetch);
  collabRefetchRef.current = query.refetch;
  const issuesRefetchRef = useRef(issuesQuery.refetch);
  issuesRefetchRef.current = issuesQuery.refetch;

  const handleTaskRefresh = useCallback(async () => {
    setTaskSyncing(true);
    try {
      await Promise.all([collabRefetchRef.current(), issuesRefetchRef.current()]);
    } finally {
      setTaskSyncing(false);
    }
  }, []);

  useEffect(() => {
    if (boardView !== "task") return;
    if (taskTab !== "panel" && taskTab !== "list" && taskTab !== "stats") {
      onHeaderSync(null);
      return;
    }
    if (query.isError || query.isLoading || !query.data) {
      onHeaderSync(null);
      return;
    }
    onHeaderSync({
      updatedAt: query.dataUpdatedAt,
      syncing: taskSyncing,
      onRefresh: handleTaskRefresh,
      autoRefresh: true,
    });
  }, [
    boardView,
    handleTaskRefresh,
    onHeaderSync,
    query.data,
    query.dataUpdatedAt,
    query.isError,
    query.isLoading,
    taskSyncing,
    taskTab,
  ]);

  const asOf = query.data?.generated_at ? formatMessageTime(query.data.generated_at, locale) : "";

  return (
    <div className="flex h-full min-h-0 flex-col gap-0">
      <PageHeader>
        <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
          <h1 className="flex min-w-0 items-center gap-2 px-2 text-title-sm font-semibold">
            <BoardViewIcon view={boardView} className="text-muted-foreground" />
            <span className="truncate">
              {boardView === "pipeline"
                ? t(($) => $.pipeline.title)
                : boardView === "ops"
                  ? t(($) => $.ops.title)
                  : t(($) => $.task.title)}
            </span>
            {headerSync &&
            (boardView === "ops" ||
              boardView === "pipeline" ||
              (boardView === "task" &&
                (taskTab === "panel" || taskTab === "list" || taskTab === "stats"))) ? (
              <BoardLiveSync
                variant={boardView === "task" ? "task" : boardView}
                layout="title"
                updatedAt={headerSync.updatedAt}
                syncing={headerSync.syncing}
                onRefresh={headerSync.onRefresh}
                autoRefresh={headerSync.autoRefresh ?? true}
              />
            ) : null}
          </h1>
          {boardView === "task" ? (
            <Tabs value={taskTab} onValueChange={(v) => handleTaskTabChange(v as TaskTab)} className="shrink-0">
              <TabsList variant="line" className="gap-0 p-0 group-data-horizontal/tabs:h-full">
                {TASK_TABS.map((key) => (
                  <TabsTrigger key={key} value={key} className="h-full rounded-none px-2.5">
                    {t(($) => $.task.tabs[key])}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          ) : null}
        </div>
        {boardView === "task" ? (
          <div className="flex shrink-0 items-center gap-2">
            {asOf ? (
              <span className="hidden text-caption tabular-nums text-muted-foreground lg:inline">
                {t(($) => $.as_of, { time: asOf })}
              </span>
            ) : null}
            <SegmentedToggle
              size="board"
              value={String(windowHours) as `${CollaborationWindow}`}
              options={COLLABORATION_WINDOWS.map(
                (hours) => [String(hours) as `${CollaborationWindow}`, t(($) => $.window[WINDOW_KEYS[hours]])] as const,
              )}
              onChange={(value) => setWindowHours(Number(value) as CollaborationWindow)}
              aria-label={t(($) => $.window.label)}
            />
          </div>
        ) : null}
      </PageHeader>

      <div ref={restoreScrollRef} data-tab-scroll-root="boards" className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1600px] space-y-3 p-5">
          {boardView === "pipeline" ? (
            <PipelineBoardView onHeaderSync={onHeaderSync} />
          ) : boardView === "ops" ? (
            <OpsBoardView onHeaderSync={onHeaderSync} />
          ) : taskTab === "list" ? (
            !index ? (
              query.isError ? (
                <CollectionPageState
                  icon={TriangleAlert}
                  title={t(($) => $.error)}
                  actions={
                    <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
                      {t(($) => $.retry)}
                    </Button>
                  }
                />
              ) : (
                <div aria-hidden="true" className="space-y-3">
                  <Skeleton className="h-10 rounded-lg" />
                  <Skeleton className="h-80 rounded-lg" />
                </div>
              )
            ) : (
              <div
                className={cn(
                  "space-y-3 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
                  query.isPlaceholderData && "opacity-60",
                )}
              >
                <TaskFilterBar
                  filter={boardFilter}
                  matchCount={matchCount}
                  onClear={() => setBoardFilter(DEFAULT_TASK_FILTER)}
                />
                <TaskListPanel
                  index={index}
                  filter={boardFilter}
                  nowIso={query.data!.generated_at}
                  stageFilter={listStageFilter}
                  onStageFilterChange={setListStageFilter}
                  waitSort={listWaitSort}
                  waitOrder={listWaitOrder}
                  onWaitSortCycle={cycleListWaitSort}
                  onClearFilter={() => {
                    setBoardFilter(DEFAULT_TASK_FILTER);
                    setListStageFilter(null);
                  }}
                />
              </div>
            )
          ) : taskTab === "stats" ? (
            !index ? (
              query.isError ? (
                <CollectionPageState
                  icon={TriangleAlert}
                  title={t(($) => $.error)}
                  actions={
                    <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
                      {t(($) => $.retry)}
                    </Button>
                  }
                />
              ) : (
                <div aria-hidden="true" className="space-y-3">
                  <Skeleton className="h-10 rounded-lg" />
                  <Skeleton className="h-64 rounded-lg" />
                  <Skeleton className="h-80 rounded-lg" />
                </div>
              )
            ) : (
              <div
                className={cn(
                  "space-y-3 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
                  query.isPlaceholderData && "opacity-60",
                )}
              >
                <TaskStatsPanel index={index} nowIso={query.data!.generated_at} />
              </div>
            )
          ) : !summary || !index ? (
            query.isError ? (
              <CollectionPageState
                icon={TriangleAlert}
                title={t(($) => $.error)}
                actions={
                  <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
                    {t(($) => $.retry)}
                  </Button>
                }
              />
            ) : (
              <div aria-hidden="true" className="space-y-5">
                <Skeleton className="h-20 rounded-lg" />
                <Skeleton className="h-80 rounded-lg" />
              </div>
            )
          ) : (
            <div
              className={cn(
                "space-y-3 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
                query.isPlaceholderData && "opacity-60",
              )}
            >
              <TaskSummaryStrip
                summary={summary}
                counts={triageCounts}
                waitHints={triageWaitHints}
                filter={boardFilter}
                onFilter={(f) => setBoardFilter(f === boardFilter ? DEFAULT_TASK_FILTER : f)}
              />
              <TaskFilterBar
                filter={boardFilter}
                matchCount={matchCount}
                onClear={() => setBoardFilter(DEFAULT_TASK_FILTER)}
              />
              <TaskMainPanel
                index={index}
                filter={boardFilter}
                nowIso={query.data!.generated_at}
                highlightIssueId={highlightIssueId}
                onClearFilter={() => setBoardFilter(DEFAULT_TASK_FILTER)}
                onSelectEntry={setDetailEntry}
              />
            </div>
          )}
        </div>
      </div>
      {boardView === "task" ? (
        <TaskDetailDrawer
          entry={detailEntry}
          index={index}
          nowIso={query.data?.generated_at ?? new Date().toISOString()}
          open={detailEntry != null}
          onOpenChange={(open) => {
            if (!open) setDetailEntry(null);
          }}
        />
      ) : null}
    </div>
  );
}