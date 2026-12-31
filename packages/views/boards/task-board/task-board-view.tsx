"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows/queries";
import { projectListOptions } from "@multica/core/projects/queries";
import type { IssueWorkflow } from "@multica/core/types";
import type { CollaborationIndex } from "../boards-model";
import { CollectionPageState } from "../../layout/collection-page";
import { TaskBoardSkeleton } from "../board-skeleton";
import { useBoardsT } from "../i18n";
import { TaskBoardToolbar } from "./task-board-toolbar";
import { TaskDeliveryGantt } from "./task-delivery-gantt";
import { buildDeliveryChart, buildStageTones } from "./task-delivery-chart-model";
import { useStatusLabel } from "../../issues/utils/status-label";
import { stageOrder } from "./task-stage-data";
import { TaskDetailDrawer } from "./task-detail-drawer";
import type { TaskBoardEntry } from "./task-board-data";
import { columnIdForStatus } from "./columns";
import { buildTaskRows } from "../boards-model";
import {
  workflowScopeFromParam,
  workflowScopeToParam,
  filterTaskRowsBySearch,
  filterWorkflowRows,
  type WorkflowScope,
} from "./task-board-scope";
import type { CollaborationWindow } from "@multica/core/collaboration";

const taskBoardRail = "@container flex min-h-0 w-full flex-1 flex-col gap-3 px-3 py-3 sm:px-5";

export function TaskBoardView({
  index,
  nowIso,
  queryError,
  onRetry,
  isPlaceholder,
  workflowScope,
  onWorkflowScopeChange,
  windowHours,
  onWindowHoursChange,
  detailEntry,
  onDetailEntry,
}: {
  index: CollaborationIndex | null;
  nowIso: string;
  queryError: boolean;
  onRetry: () => void;
  isPlaceholder: boolean;
  workflowScope: WorkflowScope;
  onWorkflowScopeChange: (scope: WorkflowScope) => void;
  windowHours: CollaborationWindow;
  onWindowHoursChange: (hours: CollaborationWindow) => void;
  detailEntry: TaskBoardEntry | null;
  onDetailEntry: (entry: TaskBoardEntry | null) => void;
}) {
  const { t } = useBoardsT();
  const [search, setSearch] = useState("");
  const wsId = useWorkspaceId() ?? "";
  const workflowsQuery = useQuery({ ...issueWorkflowListOptions(wsId), enabled: !!wsId });
  const projectsQuery = useQuery({ ...projectListOptions(wsId), enabled: !!wsId });
  const workflows = workflowsQuery.data;
  const projects = projectsQuery.data;
  const statusLabel = useStatusLabel(wsId);
  const { categoryOf } = useIssueStatuses(wsId);
  const rows = useMemo(() => (index ? buildTaskRows(index) : []), [index]);
  const scopedTasks = useMemo(
    () => filterWorkflowRows(rows, workflowScope, workflows, projects),
    [rows, workflowScope, workflows, projects],
  );
  const visibleTasks = useMemo(
    () => filterTaskRowsBySearch(scopedTasks, search),
    [scopedTasks, search],
  );
  const order = useMemo(
    () => (index ? stageOrder(workflowScope, workflows, scopedTasks, index, categoryOf) : []),
    [categoryOf, index, scopedTasks, workflowScope, workflows],
  );
  const stageLabel = useCallback((statusKey: string) => statusLabel(statusKey) || statusKey, [statusLabel]);
  const chartData = useMemo(
    () => (index ? buildDeliveryChart(visibleTasks, index, order, nowIso) : null),
    [index, nowIso, order, visibleTasks],
  );
  const stageTones = useMemo(
    () => buildStageTones(order, chartData?.summary.stages ?? []),
    [chartData, order],
  );

  const openFromIssueId = useCallback(
    (issueId: string) => {
      if (!index) return;
      const issue = index.issueById.get(issueId);
      if (!issue) return;
      const row = rows.find((r) => r.id === issueId) ?? null;
      onDetailEntry({
        issueId: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        status: issue.status,
        columnId: columnIdForStatus(issue.status),
        row,
      });
    },
    [index, onDetailEntry, rows],
  );

  if (queryError) {
    return (
      <CollectionPageState
        icon={TriangleAlert}
        title={t(($) => $.error)}
        actions={
          <Button variant="outline" size="sm" onClick={() => void onRetry()}>
            {t(($) => $.retry)}
          </Button>
        }
      />
    );
  }

  if (!index) {
    return (
      <div className={taskBoardRail}>
        <TaskBoardSkeleton />
      </div>
    );
  }

  return (
    <>
      <div
        className={cn(
          taskBoardRail,
          "transition-opacity duration-150 ease-ui-out motion-reduce:transition-none",
          isPlaceholder && "opacity-60",
        )}
      >
        {index.snapshot.truncated ? (
          <p className="flex-none text-caption text-warning" role="status">
            {t(($) => $.truncated)}
          </p>
        ) : null}
        <TaskBoardToolbar
          workflows={workflows}
          scope={workflowScope}
          onScopeChange={onWorkflowScopeChange}
          search={search}
          onSearchChange={setSearch}
          windowHours={windowHours}
          onWindowHoursChange={onWindowHoursChange}
        />
        {projectsQuery.isError || workflowsQuery.isError ? (
          <p role="alert" className="flex-none text-caption text-warning">
            {t(($) => $.workbench.workflow_error)}
          </p>
        ) : null}
        {chartData ? (
          <TaskDeliveryGantt
            data={chartData}
            nowIso={nowIso}
            order={order}
            stageTones={stageTones}
            stageLabel={stageLabel}
            onOpenIssue={openFromIssueId}
          />
        ) : null}
      </div>
      <TaskDetailDrawer
        entry={detailEntry}
        index={index}
        nowIso={nowIso}
        open={detailEntry != null}
        onOpenChange={(open) => {
          if (!open) onDetailEntry(null);
        }}
        workflows={workflows}
        projects={projects}
        issues={undefined}
        stageOrder={order}
        stageTones={stageTones}
      />
    </>
  );
}

export function useWorkflowScopeFromUrl(
  searchParams: URLSearchParams,
  replaceParams: (edit: (params: URLSearchParams) => void) => void,
  workflows: readonly IssueWorkflow[] | undefined,
): [WorkflowScope, (scope: WorkflowScope) => void] {
  const scope = useMemo(
    () => workflowScopeFromParam(searchParams.get("wf"), workflows),
    [searchParams, workflows],
  );
  const setScope = useCallback(
    (next: WorkflowScope) => {
      replaceParams((params) => {
        const wf = workflowScopeToParam(next, workflows);
        if (wf) params.set("wf", wf);
        else params.delete("wf");
      });
    },
    [replaceParams, workflows],
  );
  return [scope, setScope];
}

export function stripLegacyTaskTabs(
  searchParams: URLSearchParams,
  replaceParams: (edit: (params: URLSearchParams) => void) => void,
) {
  const tab = searchParams.get("tab");
  if (tab === "panel" || tab === "list" || tab === "stats") {
    replaceParams((params) => {
      params.delete("tab");
    });
  }
}
