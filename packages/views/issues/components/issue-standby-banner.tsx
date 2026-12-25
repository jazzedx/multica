"use client";

import { memo, useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CirclePause } from "@multica/ui/icons";
import { toast } from "sonner";
import type { Issue } from "@multica/core/types";
import { isIssueWaiting } from "../utils/waiting";
import { useAuthStore } from "@multica/core/auth";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { useProjectWorkflow, stepHandsOff, workflowStep } from "@multica/core/issue-workflows";
import { useUpdateIssue } from "@multica/core/issues/mutations";
import { agentTaskSnapshotOptions } from "@multica/core/agents";
import { agentListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { useActorName } from "@multica/core/workspace/hooks";
import { personalCopyListOptions } from "@multica/core/workspace/personal-copies";
import { errorCode } from "@multica/core/api";
import { Button } from "@multica/ui/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { definitionBindings } from "../../agents/definition-bindings";
import { useSharedAgentsT } from "../../agents/shared/i18n";
import { isColleaguesCopy, sharedRunner } from "../../agents/shared/shared-runner";
import { useSquadSetup } from "../../squads/use-squad-setup";
import { useT } from "../../i18n";
import { useStatusLabel } from "../utils/status-label";
import { selectIssueTasks, type IssueTaskGroups } from "../surface/activity";
import { WorkflowHandoffConfirmDialog } from "../../workflows/handoff-confirm-dialog";

const EMPTY_GROUPS: IssueTaskGroups = { running: [], queued: [] };

/**
 * Standby banner shown above an issue's title when an agent or squad is
 * assigned while the issue sits in a parked status with no active run.
 *
 * Gives the user an immediate, honest explanation and a one-click path to move
 * the issue to Todo (directly bypassing the redundant run-confirm modal, while
 * still honoring any project workflow handoff confirmation on `todo`).
 */
export function IssueStandbyBanner({
  issue,
  guest = false,
}: {
  issue: Issue;
  guest?: boolean;
}) {
  const wsId = useWorkspaceId();
  const { isParked } = useIssueStatuses(wsId);
  const isAgentLike =
    (issue.assignee_type === "agent" || issue.assignee_type === "squad") &&
    !!issue.assignee_id;
  if (guest || !isAgentLike || !isParked(issue.status)) return null;
  return <IssueStandbyBannerContent issue={issue} wsId={wsId} />;
}

function IssueStandbyBannerContent({
  issue,
  wsId,
}: {
  issue: Issue;
  wsId: string;
}) {
  const { t } = useT("issues");
  const { t: tShared } = useSharedAgentsT();
  const labelOf = useStatusLabel(wsId);
  const { getActorName } = useActorName();
  const updateIssue = useUpdateIssue();
  const [handoffConfirmOpen, setHandoffConfirmOpen] = useState(false);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const squadSetup = useSquadSetup(wsId);
  const [preparing, setPreparing] = useState(false);

  const selectTasks = useCallback(
    (snapshot: Parameters<typeof selectIssueTasks>[0]) => selectIssueTasks(snapshot, issue.id),
    [issue.id],
  );
  const { data: taskGroups = EMPTY_GROUPS } = useQuery({
    ...agentTaskSnapshotOptions(wsId),
    select: selectTasks,
  });

  const { data: agents } = useQuery(agentListOptions(wsId));
  const { data: squads } = useQuery({
    ...squadListOptions(wsId),
    enabled: issue.assignee_type === "squad",
  });
  // The name above already reads this directory, so it costs no request.
  const { data: copies = [], isPending: copiesPending } = useQuery(personalCopyListOptions(wsId));
  const workflow = useProjectWorkflow(wsId, issue.project_id ?? undefined);

  if (taskGroups.running.length > 0 || taskGroups.queued.length > 0) return null;

  const assigneeName = getActorName(issue.assignee_type!, issue.assignee_id!);
  const statusName = labelOf(issue.status);
  const waiting = isIssueWaiting(issue);

  const runnerId =
    issue.assignee_type === "squad"
      ? squads
        ? squads.find((s) => s.id === issue.assignee_id)?.leader_id ?? null
        : undefined
      : issue.assignee_id;
  const assigned =
    runnerId === undefined || !agents
      ? undefined
      : agents.find((a) => a.id === runnerId) ?? null;
  // A squad led by a shared agent runs on the viewer's copy, not the author's.
  const runner =
    assigned && agents && issue.assignee_type === "squad"
      ? sharedRunner(assigned, definitionBindings(agents, wsId, userId).workers, userId)
      : assigned;
  const direct = issue.assignee_type === "agent";
  const colleaguesCopy =
    direct && !!agents && isColleaguesCopy(issue.assignee_id!, agents, copies, userId);
  // An agent missing from the list may still turn out to be a colleague's copy.
  const unknown = direct && runner === null && copiesPending;
  const unavailable =
    !unknown && runner !== undefined && (!runner || !runner.runtime_id || !!runner.archived_at);

  const message = waiting
    ? t(($) => $.parked_status.banner_blocked, { name: assigneeName, status: statusName })
    : colleaguesCopy
      ? tShared(($) => $.standby.colleagues_copy, { name: assigneeName, status: statusName })
      : unavailable
        ? t(($) => $.parked_status.banner_unavailable, { name: assigneeName, status: statusName })
        : t(($) => $.parked_status.banner_agent, { name: assigneeName, status: statusName });

  const actionLabel =
    waiting || unavailable || colleaguesCopy
      ? t(($) => $.parked_status.banner_move_to_todo)
      : t(($) => $.parked_status.banner_move_and_start);

  const todoMayHandOff =
    (!!issue.project_id && !workflow) ||
    (!!workflow && stepHandsOff(workflowStep(workflow, "todo")));

  const reportFailure = (err: unknown) => {
    toast.error(
      errorCode(err) === "revision_conflict"
        ? t(($) => $.revision.conflict)
        : err instanceof Error && err.message
          ? err.message
          : t(($) => $.detail.update_failed),
    );
  };

  const moveToTodo = (stopPreviousRuns = false) => {
    updateIssue.mutate(
      {
        id: issue.id,
        status: "todo",
        ...(stopPreviousRuns ? { stop_previous_assignee_runs: true } : {}),
      },
      { onError: reportFailure },
    );
  };

  // The squad's shared roles need the viewer's copies before a run can start. A
  // waiting issue starts nothing yet, so moving it asks for nothing.
  const prepareAndMove = async () => {
    if (waiting || issue.assignee_type !== "squad" || !issue.assignee_id) {
      moveToTodo();
      return;
    }
    setPreparing(true);
    try {
      if (await squadSetup.prepare(issue.assignee_id, { allowRefused: true })) moveToTodo();
    } catch (err) {
      reportFailure(err);
    } finally {
      setPreparing(false);
    }
  };

  return (
    <>
      <div
        role="status"
        data-testid="issue-standby-banner"
        className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/25 bg-warning/5 py-1.5 pl-3 pr-2 text-caption"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <CirclePause className="size-4 shrink-0 text-warning" aria-hidden="true" />
          <span className="min-w-0 text-foreground">{message}</span>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="shrink-0"
          disabled={updateIssue.isPending || preparing}
          onClick={() => {
            if (todoMayHandOff) {
              setHandoffConfirmOpen(true);
              return;
            }
            void prepareAndMove();
          }}
        >
          {actionLabel}
        </Button>
      </div>
      {squadSetup.dialog}
      {todoMayHandOff && (
        <WorkflowHandoffConfirmDialog
          issue={handoffConfirmOpen ? issue : null}
          toStatus="todo"
          onCancel={() => setHandoffConfirmOpen(false)}
          onConfirm={({ stopPreviousRuns, handoff }) => {
            setHandoffConfirmOpen(false);
            // Without a handoff the issue keeps its assignee, as outside a workflow.
            if (handoff) moveToTodo(stopPreviousRuns);
            else void prepareAndMove();
          }}
        />
      )}
    </>
  );
}

/**
 * Quiet paused marker for list rows and board cards when an agent/squad is
 * assigned on a parked status with no active run. Keeps the board scannable so
 * paused agent assignments are never mistaken for running or stuck work.
 */
export const IssueParkedMarker = memo(function IssueParkedMarker({
  issue,
  className,
}: {
  issue: Issue;
  className?: string;
}) {
  const wsId = useWorkspaceId();
  const { isParked } = useIssueStatuses(wsId);

  const isAgentLike =
    (issue.assignee_type === "agent" || issue.assignee_type === "squad") &&
    !!issue.assignee_id;
  if (!isAgentLike || !isParked(issue.status)) return null;

  return <IssueParkedMarkerContent issue={issue} wsId={wsId} className={className} />;
});

function IssueParkedMarkerContent({
  issue,
  wsId,
  className,
}: {
  issue: Issue;
  wsId: string;
  className?: string;
}) {
  const { t } = useT("issues");
  const labelOf = useStatusLabel(wsId);
  const { getActorName } = useActorName();

  const selectTasks = useCallback(
    (snapshot: Parameters<typeof selectIssueTasks>[0]) => selectIssueTasks(snapshot, issue.id),
    [issue.id],
  );
  const { data: taskGroups = EMPTY_GROUPS } = useQuery({
    ...agentTaskSnapshotOptions(wsId),
    select: selectTasks,
  });

  if (taskGroups.running.length > 0 || taskGroups.queued.length > 0) {
    return null;
  }

  const tooltip = t(($) => $.parked_status.paused_tooltip, {
    name: getActorName(issue.assignee_type!, issue.assignee_id!),
    status: labelOf(issue.status),
  });

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-testid="issue-parked-marker"
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 text-micro text-muted-foreground",
              className,
            )}
          >
            <CirclePause className="size-3 shrink-0" aria-hidden="true" />
            <span>{t(($) => $.parked_status.paused_badge)}</span>
          </span>
        }
      />
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
