"use client";

import { useBoardClock } from "./use-board-clock";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@multica/ui/lib/utils";
import {
  collaborationOptions,
  useCollaborationLive,
  type Collaboration,
  type CollaborationWindow,
} from "@multica/core/collaboration";
import { workbenchKeys } from "@multica/core/workbench";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows/queries";
import { buildTaskRows, indexCollaboration } from "./boards-model";
import { PageHeader } from "../layout/page-header";
import { useNavigation } from "../navigation";
import { useRestoredScrollRef } from "../platform/scroll-restoration";
import {
  BOARD_VIEW_PARAM,
  TASK_ISSUE_PARAM,
  boardViewFromParam,
} from "./board-views";
import { PageIntro, boardViewFeature } from "../explain";
import { useBoardsT } from "./i18n";
import { BoardViewIcon } from "./board-view-icon";
import { BoardLiveSync } from "./board-live-sync";
import type { BoardHeaderSyncState } from "./board-header-sync";
import { PipelineBoardView } from "./pipeline-board/pipeline-board-view";
import { OpsBoardView } from "./ops-board/ops-board-view";
import { WorkbenchView } from "./workbench/workbench-view";
import { DeliveryBoardView } from "./delivery-board/delivery-board-view";
import {
  stripLegacyTaskTabs,
  TaskBoardView,
  useWorkflowScopeFromUrl,
} from "./task-board/task-board-view";
import type { TaskBoardEntry } from "./task-board/task-board-data";
import { columnIdForStatus } from "./task-board/columns";

export function BoardsPage({ platformView, aiDeliveryView, siliconView }: { platformView?: ReactNode; aiDeliveryView?: ReactNode; siliconView?: ReactNode } = {}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const clock = useBoardClock();
  const client = useQueryClient();
  const navigation = useNavigation();
  const boardView = boardViewFromParam(navigation.searchParams.get(BOARD_VIEW_PARAM));
  const restoreScrollRef = useRestoredScrollRef("boards");
  const [windowHours, setWindowHours] = useState<CollaborationWindow>(168);
  const [headerSync, setHeaderSync] = useState<BoardHeaderSyncState | null>(null);

  const onHeaderSync = useCallback((next: BoardHeaderSyncState | null) => {
    setHeaderSync((prev) => {
      if (prev === null && next === null) return prev;
      if (
        prev &&
        next &&
        prev.updatedAt === next.updatedAt &&
        prev.syncing === next.syncing &&
        prev.onRefresh === next.onRefresh &&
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

  const workflowsQuery = useQuery({
    ...issueWorkflowListOptions(wsId),
    enabled: boardView === "task",
  });
  const workflows = workflowsQuery.data;

  const query = useQuery({
    ...collaborationOptions(wsId, windowHours),
    placeholderData: (previous: Collaboration | undefined, query) =>
      query?.queryKey[1] === wsId ? previous : undefined,
    enabled: boardView === "task",
  });
  useCollaborationLive(wsId);

  const index = useMemo(() => (query.data ? indexCollaboration(query.data) : null), [query.data]);

  const replaceParams = useCallback(
    (edit: (params: URLSearchParams) => void) => {
      const params = new URLSearchParams(navigation.searchParams);
      edit(params);
      const search = params.toString();
      navigation.replace(search ? `${navigation.pathname}?${search}` : navigation.pathname);
    },
    [navigation],
  );

  const [workflowScope, setWorkflowScope] = useWorkflowScopeFromUrl(
    navigation.searchParams,
    replaceParams,
    workflows,
  );

  useEffect(() => {
    if (boardView === "task") stripLegacyTaskTabs(navigation.searchParams, replaceParams);
  }, [boardView, navigation.searchParams, replaceParams]);

  const collabRefetchRef = useRef(query.refetch);
  collabRefetchRef.current = query.refetch;

  const handleTaskRefresh = useCallback(async () => {
    setTaskSyncing(true);
    try {
      await Promise.all([
        collabRefetchRef.current(),
        client.refetchQueries({ queryKey: workbenchKeys.all(wsId), type: "active" }),
      ]);
    } finally {
      setTaskSyncing(false);
    }
  }, [client, wsId]);

  useEffect(() => {
    if (boardView !== "task") return;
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
  ]);

  useEffect(() => {
    if (boardView !== "task" || !highlightIssueId || !index) return;
    const issue = index.issueById.get(highlightIssueId);
    if (!issue) return;
    const row = buildTaskRows(index).find((r) => r.id === highlightIssueId) ?? null;
    setDetailEntry({
      issueId: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      status: issue.status,
      columnId: columnIdForStatus(issue.status),
      row,
    });
  }, [boardView, highlightIssueId, index]);

  const boardAsOfLabel = useMemo(() => {
    if (boardView === "task" && query.data?.generated_at) {
      return t(($) => $.as_of, {
        time: clock.format(query.data.generated_at),
      });
    }
    if (headerSync && headerSync.updatedAt > 0 && boardView !== "task") {
      return t(($) => $.as_of, {
        time: clock.format(new Date(headerSync.updatedAt).toISOString()),
      });
    }
    return undefined;
  }, [boardView, headerSync, clock, query.data?.generated_at, t]);

  if (boardView === "platform") {
    return <>{platformView ?? null}</>;
  }
  if (boardView === "ai-delivery") {
    return <>{aiDeliveryView ?? null}</>;
  }
  if (boardView === "silicon") {
    return <>{siliconView ?? null}</>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-0">
      <PageHeader>
        <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
          <h1 className="flex min-w-0 items-center gap-2 text-body font-medium">
            <BoardViewIcon view={boardView} className="text-muted-foreground" />
            <span className="truncate">
              {t(($) => $[boardView].title)}
            </span>
          </h1>
          {headerSync ? (
            <BoardLiveSync
              variant={boardView}
              layout="title"
              updatedAt={headerSync.updatedAt}
              syncing={headerSync.syncing}
              onRefresh={headerSync.onRefresh}
              autoRefresh={headerSync.autoRefresh ?? true}
            />
          ) : null}
          {/* Live sync already shows when the data was refreshed. */}
          {boardAsOfLabel && !headerSync ? (
            <span className="hidden shrink-0 text-caption tabular-nums text-muted-foreground lg:inline">
              {boardAsOfLabel}
            </span>
          ) : null}
        </div>
      </PageHeader>
      <PageIntro feature={boardViewFeature(boardView)} />

      <div
        ref={restoreScrollRef}
        data-tab-scroll-root="boards"
        className={cn(
          "flex-1 [scrollbar-gutter:stable]",
          boardView === "task" ? "flex min-h-0 flex-col overflow-hidden" : "overflow-y-auto",
        )}
      >
        {boardView === "pipeline" ? (
          <div className="@container/board mx-auto max-w-400 p-5">
            <PipelineBoardView onHeaderSync={onHeaderSync} />
          </div>
        ) : boardView === "ops" ? (
          <div className="@container/board mx-auto max-w-400 p-5">
            <OpsBoardView onHeaderSync={onHeaderSync} />
          </div>
        ) : boardView === "workbench" ? (
          <div className="mx-auto max-w-400 p-3 sm:p-5">
            <WorkbenchView key={wsId} onHeaderSync={onHeaderSync} />
          </div>
        ) : boardView === "delivery" ? (
          <div className="mx-auto max-w-400 p-5">
            <DeliveryBoardView key={wsId} onHeaderSync={onHeaderSync} />
          </div>
        ) : (
          <TaskBoardView
            index={index}
            nowIso={query.data?.generated_at ?? new Date().toISOString()}
            queryError={query.isError}
            onRetry={() => void query.refetch()}
            isPlaceholder={query.isPlaceholderData}
            workflowScope={workflowScope}
            onWorkflowScopeChange={setWorkflowScope}
            windowHours={windowHours}
            onWindowHoursChange={setWindowHours}
            detailEntry={detailEntry}
            onDetailEntry={setDetailEntry}
          />
        )}
      </div>
    </div>
  );
}
