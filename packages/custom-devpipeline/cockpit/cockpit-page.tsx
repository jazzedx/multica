"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { workspaceWorkingAgentsOptions } from "@multica/core/agents/queries";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { issueWorkflowListOptions, workflowStep } from "@multica/core/issue-workflows";
import { useUpdateIssue } from "@multica/core/issues";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { projectListOptions } from "@multica/core/projects/queries";
import type { Issue } from "@multica/core/types";
import { useActorName } from "@multica/core/workspace/hooks";
import { Skeleton } from "@multica/ui/components/ui/skeleton";
import { Workflow } from "@multica/ui/icons";
import { PageHeader } from "@multica/views/layout/page-header";
import { AppLink } from "@multica/views/navigation";
import "./ui-i18n-types";
import { ApproveDialog } from "./approve-dialog";
import { ApprovalPanel } from "./approval-panel";
import { EvidenceSection } from "./evidence/evidence-section";
import { approvalTarget, approveRequest } from "./approve";
import { COCKPIT_COPY } from "./copy";
import { MetricsBar } from "./metrics-bar";
import { buildPipelineMetrics } from "./metrics-model";
import { PipelineEmptyState } from "./pipeline-empty-state";
import { QueuePanel, type QueueRow } from "./queue-panel";
import { devPipelineIssuesOptions, invalidateDevPipelineIssues } from "./queries";
import { StageBar } from "./stage-bar";
import { SquadCanvas } from "./canvas/squad-canvas";
import {
  buildStageCounts,
  findDevPipelineWorkflow,
  placeIssue,
  type IssuePlacement,
} from "./stage-model";

interface PlacedIssue {
  issue: Issue;
  placement: IssuePlacement;
}

/** The approval the dialog is confirming; kept until the popup has exited. */
interface PendingApproval {
  issueId: string;
  identifier: string;
  fromStatus: string;
  toStatus: string;
}

export function DevPipelineCockpitPage() {
  const wsId = useWorkspaceId();
  const userId = useAuthStore((state) => state.user?.id);
  const paths = useWorkspacePaths();
  const qc = useQueryClient();
  const catalog = useIssueStatuses(wsId);
  const { getActorName } = useActorName();
  const updateIssue = useUpdateIssue();

  const workflowsQuery = useQuery({
    ...issueWorkflowListOptions(wsId),
    enabled: !!wsId,
  });
  const projectsQuery = useQuery({
    ...projectListOptions(wsId),
    enabled: !!wsId,
  });
  const workflow = findDevPipelineWorkflow(workflowsQuery.data);
  const projectIds = useMemo(
    () =>
      (projectsQuery.data ?? [])
        .filter((project) => project.workflow_id === workflow?.id)
        .map((project) => project.id),
    [projectsQuery.data, workflow],
  );
  const issuesQuery = useQuery(devPipelineIssuesOptions(wsId, projectIds));
  const workingQuery = useQuery({
    ...workspaceWorkingAgentsOptions(wsId, "issue"),
    enabled: !!wsId,
  });

  const placed = useMemo<PlacedIssue[]>(() => {
    if (!workflow) return [];
    return (issuesQuery.data?.issues ?? []).flatMap((issue) => {
      const placement = placeIssue(workflow, issue.status, catalog.categoryOf);
      return placement ? [{ issue, placement }] : [];
    });
  }, [workflow, issuesQuery.data, catalog]);

  const runningIssueIds = useMemo(
    () => new Set((workingQuery.data ?? []).flatMap((agent) => agent.issue_ids)),
    [workingQuery.data],
  );

  // "Today" is the viewer's calendar day, so it is read at render time rather
  // than pinned to when the data landed: the numbers stay right across midnight.
  const metrics = buildPipelineMetrics(
    placed.map(({ issue, placement }) => ({
      id: issue.id,
      state: placement.state,
      createdAt: issue.created_at,
      updatedAt: issue.updated_at,
    })),
    runningIssueIds,
    new Date(),
  );
  const counts = buildStageCounts(placed.map(({ placement }) => placement));

  /** Gate tasks whose column hands the work to the signed-in member. */
  const mineIds = useMemo(() => {
    const ids = new Set<string>();
    if (!workflow || !userId) return ids;
    for (const { issue, placement } of placed) {
      if (placement.state !== "waiting") continue;
      const step = workflowStep(workflow, issue.status);
      if (step?.handler.type === "member" && step.handler.id === userId) ids.add(issue.id);
    }
    return ids;
  }, [placed, workflow, userId]);

  const [onlyMine, setOnlyMine] = useState(false);
  const [selectedState, setSelectedState] = useState<string | null>(null);

  const rows = useMemo<QueueRow[]>(
    () =>
      placed
        .filter(({ issue }) => !onlyMine || mineIds.has(issue.id))
        .map(({ issue, placement }) => ({
          id: issue.id,
          identifier: issue.identifier,
          title: issue.title,
          status: {
            key: issue.status,
            label: catalog.labelOf(issue.status),
            category: catalog.categoryOf(issue.status),
            color: catalog.colorOf(issue.status),
            icon: catalog.iconOf(issue.status),
          },
          stageKey: placement.stageKey,
          state: placement.state,
          aiRunning: runningIssueIds.has(issue.id),
        })),
    [placed, onlyMine, mineIds, catalog, runningIssueIds],
  );

  // A selection that left the visible list falls back to its first task, so
  // the stage bar and the approval panel always follow something on screen.
  const selectedId = rows.some((row) => row.id === selectedState)
    ? selectedState
    : (rows[0]?.id ?? null);
  const selectedRow = rows.find((row) => row.id === selectedId) ?? null;
  const selected = placed.find(({ issue }) => issue.id === selectedId) ?? null;

  const target =
    workflow && selected
      ? approvalTarget(workflow, selected.issue, selected.placement, catalog.categoryOf)
      : null;
  const blockedReason = !selected
    ? null
    : target
      ? null
      : selected.placement.state === "waiting"
        ? "no_next"
        : "not_gate";
  const nextStep = workflow && target ? workflowStep(workflow, target.toStatus) : undefined;
  const nextHandlerLabel = nextStep?.handler.id
    ? getActorName(nextStep.handler.type, nextStep.handler.id)
    : COCKPIT_COPY.approve.unassigned;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);

  function openApproval() {
    if (!target || !selected) return;
    setPendingApproval({
      issueId: target.issueId,
      identifier: selected.issue.identifier,
      fromStatus: target.fromStatus,
      toStatus: target.toStatus,
    });
    setWriteError(null);
    setDialogOpen(true);
  }

  async function confirmApproval({ stopPreviousRuns }: { stopPreviousRuns: boolean }) {
    if (!pendingApproval) return;
    setWriteError(null);
    try {
      await updateIssue.mutateAsync(
        approveRequest(pendingApproval.issueId, pendingApproval.toStatus, stopPreviousRuns),
      );
      // The mutation patches the upstream issue caches; this page's own list is
      // not one of them, so its refresh is explicit.
      void invalidateDevPipelineIssues(qc, wsId, projectIds);
      setDialogOpen(false);
    } catch {
      setWriteError(COCKPIT_COPY.approve.writeError);
    }
  }

  const loading = workflowsQuery.isPending || projectsQuery.isPending;
  const failed = workflowsQuery.isError || projectsQuery.isError || issuesQuery.isError;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader>
        <div className="flex min-w-0 flex-1 items-center gap-2 px-2">
          <Workflow className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <h1 className="truncate text-body font-medium">{COCKPIT_COPY.title}</h1>
        </div>
      </PageHeader>

      <div className="flex-1 overflow-y-auto bg-page-canvas">
        <div className="mx-auto w-full max-w-[1440px] space-y-4 p-4 md:p-6">
          {loading ? (
            <div className="space-y-4" aria-label={COCKPIT_COPY.loading}>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                {[0, 1, 2, 3, 4].map((item) => (
                  <Skeleton key={item} className="h-24 rounded-lg" />
                ))}
              </div>
              <Skeleton className="h-28 rounded-lg" />
              <Skeleton className="h-80 rounded-lg" />
            </div>
          ) : failed ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 p-5 text-body"
            >
              <p>{COCKPIT_COPY.loadError}</p>
              <button
                type="button"
                className="mt-3 rounded-md border border-surface-border bg-surface px-3 py-1.5 text-label hover:bg-surface-hover"
                onClick={() => {
                  void workflowsQuery.refetch();
                  void projectsQuery.refetch();
                  void issuesQuery.refetch();
                }}
              >
                {COCKPIT_COPY.retry}
              </button>
            </div>
          ) : !workflow ? (
            <PipelineEmptyState />
          ) : (
            <>
              <MetricsBar metrics={metrics} />
              <StageBar counts={counts} selectedStageKey={selectedRow?.stageKey ?? null} />
              <SquadCanvas
                wsId={wsId}
                issueId={selected?.issue.id ?? null}
                statusKey={selected?.issue.status ?? null}
                workflow={workflow}
                labelOf={catalog.labelOf}
              />
              <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
                <QueuePanel
                  rows={rows}
                  loaded={placed.length}
                  total={issuesQuery.data?.total ?? placed.length}
                  selectedId={selectedId}
                  onSelect={setSelectedState}
                  onlyMine={onlyMine}
                  mineCount={mineIds.size}
                  onOnlyMineChange={setOnlyMine}
                />
                <div className="flex min-w-0 flex-col gap-3">
                  <ApprovalPanel
                    issue={
                      selected
                        ? { identifier: selected.issue.identifier, title: selected.issue.title }
                        : null
                    }
                    approval={
                      target
                        ? {
                            fromLabel: catalog.labelOf(target.fromStatus),
                            toLabel: catalog.labelOf(target.toStatus),
                            handlerLabel: nextHandlerLabel,
                          }
                        : null
                    }
                    blockedReason={blockedReason}
                    pending={updateIssue.isPending}
                    onApprove={openApproval}
                  />
                  <EvidenceSection wsId={wsId} issue={selected?.issue ?? null} />
                  {selected && (
                    <AppLink
                      href={paths.issueDetail(issueRouteRef(selected.issue))}
                      className="text-label text-brand hover:underline"
                    >
                      {COCKPIT_COPY.queue.openIssue}
                    </AppLink>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <ApproveDialog
        open={dialogOpen}
        issue={
          pendingApproval
            ? { id: pendingApproval.issueId, identifier: pendingApproval.identifier }
            : null
        }
        toStatus={pendingApproval?.toStatus ?? ""}
        fromLabel={pendingApproval ? catalog.labelOf(pendingApproval.fromStatus) : ""}
        toLabel={pendingApproval ? catalog.labelOf(pendingApproval.toStatus) : ""}
        pending={updateIssue.isPending}
        error={writeError}
        onCancel={() => setDialogOpen(false)}
        onConfirm={(options) => void confirmApproval(options)}
        onOpenChangeComplete={(open) => {
          if (open) return;
          setPendingApproval(null);
          setWriteError(null);
        }}
      />
    </div>
  );
}
