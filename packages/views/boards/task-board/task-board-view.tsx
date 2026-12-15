"use client";

import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows/queries";
import { projectListOptions } from "@multica/core/projects/queries";
import { useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "../../navigation";
import { deliveryBoardSearch } from "../board-views";
import type { IssueWorkflow } from "@multica/core/types";
import type { CollaborationIndex } from "../boards-model";
import { CollectionPageState } from "../../layout/collection-page";
import { useBoardsT } from "../i18n";
import { TaskBoardToolbar } from "./task-board-toolbar";
import { TaskMineSection } from "./task-mine-section";
import { TaskKpiStrip } from "./task-kpi-strip";
import { TaskStatsPanel } from "./task-stats-panel";
import { TaskDetailDrawer } from "./task-detail-drawer";
import type { TaskBoardEntry } from "./task-board-data";
import { columnIdForStatus } from "./columns";
import { buildTaskRows } from "../boards-model";
import {
  workflowScopeFromParam,
  workflowScopeToParam,
  filterWorkflowRows,
  type WorkflowScope,
} from "./task-board-scope";
import type { CollaborationWindow } from "@multica/core/collaboration";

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
  const wsId = useWorkspaceId() ?? "";
  const workflowsQuery = useQuery({ ...issueWorkflowListOptions(wsId), enabled: !!wsId });
  const projectsQuery = useQuery({ ...projectListOptions(wsId), enabled: !!wsId });
  const workflows = workflowsQuery.data;
  const projects = projectsQuery.data;
  const paths = useWorkspacePaths();
  const rows = useMemo(() => (index ? buildTaskRows(index) : []), [index]);
  const scopedTasks = useMemo(
    () => filterWorkflowRows(rows, workflowScope, workflows, projects),
    [rows, workflowScope, workflows, projects],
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
      <div aria-hidden="true" className="mx-auto max-w-[1600px] space-y-3 px-5 py-4">
        <Skeleton className="h-12 rounded-lg" />
        <Skeleton className="h-16 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-80 rounded-xl" />
      </div>
    );
  }

  const taskBoardRail = "@container mx-auto w-full max-w-[1600px] px-3 sm:px-5";

  return (
    <>
      <div
        className={cn(
          taskBoardRail,
          "space-y-3 pb-5 pt-5 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
          isPlaceholder && "opacity-60",
        )}
      >
        <TaskMineSection rows={rows} projects={projects} onOpenEntry={onDetailEntry} />
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-2">
          <h2 className="text-title-sm font-semibold">{t(($) => $.workbench.collaboration)}</h2>
          <AppLink
            href={paths.issues()}
            className="ml-auto text-caption font-medium text-brand hover:underline"
          >
            {t(($) => $.workbench.all_issues)}
          </AppLink>
          <AppLink
            href={paths.boards() + deliveryBoardSearch()}
            className="text-caption font-medium text-brand hover:underline"
          >
            {t(($) => $.delivery.title)}
          </AppLink>
        </div>
        {index.snapshot.truncated ? (
          <p className="text-caption text-warning" role="status">
            {t(($) => $.truncated)}
          </p>
        ) : null}
        <div className="overflow-hidden rounded-xl border bg-card px-3 py-2.5">
          <TaskBoardToolbar
            workflows={workflows}
            scope={workflowScope}
            onScopeChange={onWorkflowScopeChange}
            windowHours={windowHours}
            onWindowHoursChange={onWindowHoursChange}
          />
        </div>
        {projectsQuery.isError || workflowsQuery.isError ? (
          <p role="alert" className="text-caption text-warning">
            {t(($) => $.workbench.workflow_error)}
          </p>
        ) : null}
        <TaskKpiStrip index={index} rows={scopedTasks} nowIso={nowIso} />
        <TaskStatsPanel
          index={index}
          nowIso={nowIso}
          scope={workflowScope}
          workflows={workflows}
          scopedTasks={scopedTasks}
          onOpenIssue={openFromIssueId}
        />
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
