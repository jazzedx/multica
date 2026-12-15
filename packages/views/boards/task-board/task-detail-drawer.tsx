"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { statusCategoryOfKey } from "@multica/core/issues";
import { issueDetailOptions } from "@multica/core/issues/queries";
import { useCurrentMember } from "@multica/core/permissions";
import { useWorkspaceId } from "@multica/core/hooks";
import { memberListOptions, squadListOptions } from "@multica/core/workspace/queries";
import { useActorName } from "@multica/core/workspace/hooks";
import type { Issue, IssueWorkflow, Project } from "@multica/core/types";
import { Button } from "@multica/ui/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@multica/ui/components/ui/sheet";
import { stepHandsOff, workflowNextStatus, workflowStep } from "@multica/core/issue-workflows";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { AlertTriangle, Check, CircleUser, Users } from "@multica/ui/icons";
import { useIssueActions } from "../../issues/actions/use-issue-actions";
import { WorkflowHandoffConfirmDialog } from "../../workflows/handoff-confirm-dialog";
import { cn } from "@multica/ui/lib/utils";
import { BoardStatusIcon } from "../board-issue-link";
import { useBoardsT } from "../i18n";
import { AppLink } from "../../navigation";
import { useStatusLabel } from "../../issues/utils/status-label";
import { useStepHandlerLabel } from "../../workflows/step-handler";
import { workflowForIssue } from "./task-board-scope";
import type { TaskBoardEntry } from "./task-board-data";
import { formatWaitSpan, waitMsSince } from "./task-board-format";
import { TaskDurationSplitBar, TaskDurationSplitLegend } from "./task-duration-split-bar";
import { formatTaskRelay, taskStandingTone } from "./task-relay-text";
import { segmentsForRow } from "./task-stats-data";
import {
  buildTaskTimeline,
  runFlowState,
  type CollaborationIndex,
  type TaskStanding,
} from "../boards-model";
import {
  buildRunGapNotes,
  buildWorkflowStepMarks,
  humanRunCount,
  latestFailedRun,
  stepProgressSummary,
  workPercent,
} from "./task-relay-drawer-data";
import { TaskRelayStepProgress } from "./task-relay-step-progress";
import { TaskRelayTimeline } from "./task-relay-timeline";
import { formatMessageTime } from "../../chat/lib/format";
import { useLocale } from "../../i18n/use-locale";

function DrawerSection({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h3 className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-label font-semibold text-foreground">
        {title}
        {subtitle ? <span className="text-caption font-normal text-muted-foreground">{subtitle}</span> : null}
      </h3>
      {children}
    </section>
  );
}

function standingPillClass(standing: TaskStanding): string {
  switch (standing) {
    case "attention":
      return "bg-destructive-soft text-destructive";
    case "review":
      return "bg-warning-soft text-warning-ink";
    case "running":
    case "queued":
      return "bg-brand-soft text-brand-ink";
    default:
      return "bg-surface-hover text-foreground";
  }
}

export function TaskDetailDrawer({
  entry,
  index,
  nowIso,
  open,
  onOpenChange,
  workflows,
  projects,
  issues,
}: {
  entry: TaskBoardEntry | null;
  index: CollaborationIndex | null;
  nowIso: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflows: readonly IssueWorkflow[] | undefined;
  projects: readonly Project[] | undefined;
  issues: readonly Issue[] | undefined;
}) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const paths = useWorkspacePaths();
  const wsId = useWorkspaceId() ?? "";
  const { userId, role } = useCurrentMember(wsId);
  const statusLabel = useStatusLabel(wsId);
  const { getActorName } = useActorName();

  const issueId = entry?.issueId ?? "";
  const { data: issueDetail, isError: issueUnavailable } = useQuery({
    ...issueDetailOptions(wsId, issueId),
    enabled: open && !!wsId && !!issueId,
  });
  const { data: members = [] } = useQuery({ ...memberListOptions(wsId), enabled: open && !!wsId });
  const { data: squads = [] } = useQuery({ ...squadListOptions(wsId), enabled: open && !!wsId });

  const enrichedIssue = issueDetail ?? issues?.find((i) => i.id === issueId);

  const project = useMemo(() => {
    const pid = enrichedIssue?.project_id;
    if (!pid || !projects) return null;
    return projects.find((p) => p.id === pid) ?? null;
  }, [enrichedIssue?.project_id, projects]);

  const stepHandlerLabel = useStepHandlerLabel(project);

  const workflow = useMemo(() => {
    if (!enrichedIssue) return null;
    return workflowForIssue(workflows, projects, enrichedIssue);
  }, [enrichedIssue, projects, workflows]);

  const row = entry?.row ?? null;
  const standing = row?.standing ?? "backlog";
  const relay = formatTaskRelay(t, row, standing, nowIso);
  const segments = row && index ? segmentsForRow(row, nowIso, index) : null;
  const elapsedMs = segments
    ? segments.agentMs + segments.humanMs + segments.runtimeMs + segments.queueMs
    : row?.lastActivity
      ? waitMsSince(row.lastActivity, nowIso)
      : 0;
  const workPct = segments ? workPercent(segments) : 0;

  const marks = useMemo(() => {
    if (!workflow || !entry) return [];
    const cat = row?.issue.status_category ?? statusCategoryOfKey(entry.status);
    return buildWorkflowStepMarks(workflow, entry.status, cat, standing);
  }, [entry, row?.issue.status_category, standing, workflow]);

  const failedRun = row ? latestFailedRun(row.runs) : null;
  const failureDetail = failedRun?.failure_reason?.trim() ?? null;
  const summary = stepProgressSummary(marks, standing === "attention");
  const timeline = row ? buildTaskTimeline(row, nowIso) : null;
  const gapNotes = row ? buildRunGapNotes(row, standing, nowIso) : [];

  const { updateField } = useIssueActions(enrichedIssue ?? null);
  const { entryOf } = useIssueStatuses(wsId);
  const statusKey = enrichedIssue?.status ?? entry?.status;
  const statusCategory =
    enrichedIssue?.status_category ??
    row?.issue.status_category ??
    (statusKey ? statusCategoryOfKey(statusKey) : undefined);
  const awaitingReview =
    statusKey === "in_review" ||
    statusCategory === "in_review";
  const workflowStepForIssue = useMemo(() => {
    if (!workflow || !statusKey) return undefined;
    return workflowStep(workflow, statusKey);
  }, [statusKey, workflow]);
  const approveStatusKey = useMemo(() => {
    if (!workflow || !statusKey) return "";
    const categoryOf = (key: string) => entryOf(key)?.category ?? statusCategoryOfKey(key);
    return workflowNextStatus(workflow, statusKey, categoryOf);
  }, [entryOf, statusKey, workflow]);
  const returnStatusKey = workflowStepForIssue?.back_status_key ?? "";
  const canEdit = !issueUnavailable && role != null && role !== "guest" && !!userId && !!issueDetail?.revision;
  const claimable =
    canEdit && !issueDetail?.assignee_id && !awaitingReview &&
    statusCategory !== "closed" && statusCategory !== "done" && statusKey !== "cancelled";
  const showApprove = canEdit && awaitingReview && !!approveStatusKey;
  const showReturn = canEdit && awaitingReview && !!returnStatusKey;
  const [handoffStatusKey, setHandoffStatusKey] = useState<string | null>(null);
  const [simpleConfirm, setSimpleConfirm] = useState<{
    statusKey: string;
    intent: "approve" | "return";
  } | null>(null);

  useEffect(() => {
    if (!open) {
      setHandoffStatusKey(null);
      setSimpleConfirm(null);
    }
  }, [open]);

  const beginStatusChange = useCallback(
    (statusKey: string, intent: "approve" | "return") => {
      if (!enrichedIssue) return;
      const targetStep = workflow ? workflowStep(workflow, statusKey) : undefined;
      if (workflow && stepHandsOff(targetStep)) {
        setHandoffStatusKey(statusKey);
        return;
      }
      setSimpleConfirm({ statusKey, intent });
    },
    [enrichedIssue, workflow],
  );

  const applyStatusChange = useCallback(
    (statusKey: string, stopPreviousRuns?: boolean) => {
      updateField({
        status: statusKey,
        expected_revision: issueDetail?.revision,
        ...(stopPreviousRuns ? { stop_previous_assignee_runs: true } : {}),
      });
    },
    [updateField, issueDetail?.revision],
  );

  const requesterId = row?.issue.requester_id ?? enrichedIssue?.requester_id ??
    (enrichedIssue?.creator_type === "member" ? enrichedIssue.creator_id : null);
  const requesterName = useMemo(() => {
    if (!requesterId) return null;
    const member = members.find((m) => m.user_id === requesterId);
    if (member?.name?.trim()) return member.name.trim();
    if (member?.email?.trim()) return member.email.split("@")[0] ?? member.email;
    return null;
  }, [members, requesterId]);

  const squadId = useMemo(() => {
    if (!row) return null;
    for (let i = row.runs.length - 1; i >= 0; i -= 1) {
      const id = row.runs[i]?.squad_id;
      if (id) return id;
    }
    return null;
  }, [row]);

  const squadName = squadId ? squads.find((s) => s.id === squadId)?.name?.trim() : null;

  const issueHref = entry
    ? paths.issueDetail(issueRouteRef({ id: entry.issueId, identifier: entry.identifier }))
    : "#";

  if (!entry) return null;

  const currentStepLabel = statusLabel(statusKey ?? entry.status);

  const workflowTag =
    workflow && currentStepLabel ? `${workflow.name} · ${currentStepLabel}` : workflow?.name;

  const labelTags = (enrichedIssue?.labels ?? []).slice(0, 3).map((l) => l.name);

  const simpleConfirmStatusLabel = simpleConfirm ? statusLabel(simpleConfirm.statusKey) : "";

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className={cn(
          "flex flex-col gap-0 bg-background p-0",
          // Match ops-server-drawer: Sheet defaults sm:max-w-sm (~384px) must be overridden.
          "sm:!max-w-none",
          "max-sm:data-[side=right]:!w-full max-sm:data-[side=right]:!max-w-full",
          "sm:data-[side=right]:!w-[45%] sm:data-[side=right]:!max-w-[45%]",
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-4 pt-3.5">
          <SheetHeader className="space-y-3 p-0 text-left">
            <div className="flex flex-wrap items-center gap-2 pr-8 text-caption">
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold",
                  standingPillClass(standing),
                )}
              >
                {standing === "attention" ? (
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                ) : standing === "review" ? (
                  <CircleUser className="size-3.5 shrink-0" aria-hidden />
                ) : null}
                <span className={taskStandingTone(standing)}>{row ? relay.split(" · ")[0] : currentStepLabel}</span>
              </span>
              <span className="font-mono text-caption font-semibold tabular-nums text-foreground">
                {entry.identifier}
              </span>
              <span className="flex flex-wrap gap-1">
                {workflowTag ? (
                  <span className="rounded-md bg-surface-hover px-1.5 py-0.5 text-caption text-muted-foreground">
                    {workflowTag}
                  </span>
                ) : null}
                {labelTags.map((name) => (
                  <span
                    key={name}
                    className="rounded-md bg-surface-hover px-1.5 py-0.5 text-caption text-muted-foreground"
                  >
                    {name}
                  </span>
                ))}
              </span>
            </div>
            <SheetTitle className="text-title-sm font-semibold leading-[26px] [overflow-wrap:anywhere]">
              {enrichedIssue?.title ?? entry.title}
            </SheetTitle>
            <p className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
              {issueDetail?.assignee_type && issueDetail.assignee_id ? (
                <span>{t(($) => $.workbench.assignee, { name: getActorName(issueDetail.assignee_type, issueDetail.assignee_id) })}</span>
              ) : null}
              {requesterName ? (
                <span className="inline-flex items-center gap-1">
                  <CircleUser className="size-3.5 shrink-0" aria-hidden />
                  {t(($) => $.task.drawer.meta_requester, { name: requesterName })}
                </span>
              ) : null}
              {squadName ? (
                <span className="inline-flex items-center gap-1">
                  <Users className="size-3.5 shrink-0" aria-hidden />
                  {squadName}
                </span>
              ) : null}
              {enrichedIssue?.creator_type === "member" ? (
                <span>{t(($) => $.task.drawer.meta_manual)}</span>
              ) : null}
              <span className="inline-flex items-center gap-1">
                <BoardStatusIcon status={statusKey ?? entry.status} className="text-faint-foreground" />
                {currentStepLabel}
              </span>
            </p>
          </SheetHeader>

          <div className="mt-3.5 space-y-3.5">
            {issueUnavailable ? <p role="alert" className="text-caption text-warning">{t(($) => $.workbench.unavailable)}</p>:null}
            {workflow && marks.length > 0 ? (
              <DrawerSection
                title={t(($) => $.task.drawer.relay_title)}
                subtitle={
                  summary.failedIndex != null
                    ? t(($) => $.task.drawer.steps_summary_failed, {
                        total: summary.total,
                        done: summary.done,
                        at: summary.failedIndex,
                      })
                    : t(($) => $.task.drawer.steps_summary, {
                        total: summary.total,
                        done: summary.done,
                      })
                }
              >
                <TaskRelayStepProgress
                  workflow={workflow}
                  marks={marks}
                  stepLabel={(step) => statusLabel(step.status_key)}
                  handlerLabel={stepHandlerLabel}
                  failureDetail={failureDetail}
                />
              </DrawerSection>
            ) : null}

            <DrawerSection
              title={t(($) => $.task.drawer.duration_title)}
              subtitle={
                segments && elapsedMs > 0
                  ? t(($) => $.task.drawer.duration_summary, {
                      elapsed: formatWaitSpan(elapsedMs),
                      pct: workPct,
                    })
                  : undefined
              }
            >
              {segments ? (
                <div className="space-y-2">
                  <TaskDurationSplitBar segments={segments} className="h-3 w-full max-w-none rounded-[4px]" />
                  <TaskDurationSplitLegend className="text-caption" />
                </div>
              ) : (
                <p className="text-caption text-muted-foreground">{t(($) => $.task.drawer.no_runs)}</p>
              )}
            </DrawerSection>

            {timeline ? (
              <DrawerSection
                title={t(($) => $.task.drawer.timeline_title)}
                subtitle={t(($) => $.task.drawer.timeline_span, {
                  from: formatMessageTime(timeline.from, locale),
                  to: formatMessageTime(timeline.to, locale),
                })}
              >
                <TaskRelayTimeline timeline={timeline} />
                {gapNotes.length > 0 ? (
                  <ol className="mt-3 list-none space-y-1 p-0 text-caption text-muted-foreground">
                    {gapNotes.map((gap) => (
                      <li key={gap.index}>
                        <em className="mr-1.5 font-semibold not-italic text-foreground">{gap.index}</em>
                        {t(($) => $.task.drawer.gap[gap.labelKey])}{" "}
                        <span className="font-mono tabular-nums">{formatWaitSpan(gap.ms)}</span>
                      </li>
                    ))}
                  </ol>
                ) : null}
              </DrawerSection>
            ) : null}

            {row && row.runs.length > 0 ? (
              <DrawerSection
                title={t(($) => $.task.drawer.runs_title)}
                subtitle={t(($) => $.task.drawer.runs_summary, {
                  total: row.runs.length,
                  human: humanRunCount(row.runs),
                })}
              >
                <div className="overflow-x-auto">
                  <table className="w-full table-fixed border-collapse text-caption">
                    <colgroup>
                      <col />
                      <col className="w-[5.75rem]" />
                      <col className="w-[5.75rem]" />
                      <col className="min-w-0" />
                    </colgroup>
                    <thead>
                      <tr className="text-muted-foreground">
                        <th className="px-2 pb-1.5 text-left font-medium">
                          {t(($) => $.task.drawer.col_executor)}
                        </th>
                        <th className="px-2 pb-1.5 text-right font-medium">
                          {t(($) => $.task.drawer.col_start)}
                        </th>
                        <th className="px-2 pb-1.5 text-right font-medium">
                          {t(($) => $.task.drawer.col_duration)}
                        </th>
                        <th className="px-2 pb-1.5 text-left font-medium">
                          {t(($) => $.task.drawer.col_result)}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...row.runs].reverse().map((run) => {
                        const state = runFlowState(run.status);
                        const who =
                          run.trigger_author_type === "user" && run.trigger_author_id
                            ? members.find((m) => m.user_id === run.trigger_author_id)?.name ??
                              getActorName("agent", run.agent_id)
                            : getActorName("agent", run.agent_id);
                        const durationMs = run.started_at
                          ? waitMsSince(
                              run.started_at,
                              run.completed_at ?? (state === "running" || state === "queued" ? nowIso : run.started_at),
                            )
                          : 0;
                        const result =
                          state === "failed"
                            ? (run.failure_reason?.trim() ?? t(($) => $.task.drawer.run_failed))
                            : state === "running"
                              ? t(($) => $.task.drawer.run_running)
                              : state === "queued"
                                ? t(($) => $.task.drawer.run_queued)
                                : t(($) => $.task.drawer.run_done);
                        return (
                          <tr key={run.id} className="border-t border-border">
                            <td className="px-2 py-1.5 align-top">
                              <span className="line-clamp-2 font-medium text-foreground">{who}</span>
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono tabular-nums text-muted-foreground">
                              {formatMessageTime(run.started_at ?? run.created_at, locale)}
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono tabular-nums text-muted-foreground">
                              {durationMs > 0 ? formatWaitSpan(durationMs) : "—"}
                            </td>
                            <td className="px-2 py-1.5 align-top">
                              <span
                                className={cn(
                                  "inline-flex items-start gap-1",
                                  state === "failed" && "text-destructive",
                                )}
                              >
                                {state === "failed" ? (
                                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                                ) : state === "done" ? (
                                  <Check className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                                ) : null}
                                <span className="line-clamp-3 [overflow-wrap:anywhere]">{result}</span>
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </DrawerSection>
            ) : null}
          </div>
        </div>

        <SheetFooter className="mt-auto flex flex-row flex-wrap items-center justify-start gap-2 border-t border-border bg-surface p-4 px-5 py-4 sm:flex-row sm:justify-start">
          {claimable && userId && issueDetail?.revision ? (
            <Button
              type="button"
              onClick={() => updateField(
                { assignee_type: "member", assignee_id: userId, expected_revision: issueDetail.revision },
                { onSuccess: () => onOpenChange(false) },
              )}
            >
              {t(($) => $.workbench.claim)}
            </Button>
          ) : null}
          {showApprove ? (
            <Button type="button" onClick={() => beginStatusChange(approveStatusKey, "approve")}>
              {t(($) => $.task.drawer.action_confirm)}
            </Button>
          ) : null}
          {showReturn ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => beginStatusChange(returnStatusKey, "return")}
            >
              {t(($) => $.task.drawer.action_return)}
            </Button>
          ) : null}
          <Button
            type="button"
            variant={claimable || showApprove || showReturn ? "outline" : "secondary"}
            render={<AppLink href={issueHref} />}
          >
            {t(($) => $.task.drawer.open_issue)}
          </Button>
        </SheetFooter>
      </SheetContent>

      <WorkflowHandoffConfirmDialog
        issue={
          handoffStatusKey && enrichedIssue
            ? { id: enrichedIssue.id, identifier: enrichedIssue.identifier }
            : null
        }
        toStatus={handoffStatusKey ?? ""}
        onCancel={() => setHandoffStatusKey(null)}
        onConfirm={({ stopPreviousRuns }) => {
          const next = handoffStatusKey;
          setHandoffStatusKey(null);
          if (next) applyStatusChange(next, stopPreviousRuns);
        }}
      />

      <AlertDialog
        open={simpleConfirm !== null}
        onOpenChange={(next) => {
          if (!next) setSimpleConfirm(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {simpleConfirm?.intent === "return"
                ? t(($) => $.task.drawer.confirm_return_title)
                : t(($) => $.task.drawer.confirm_approve_title)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {simpleConfirm?.intent === "return"
                ? t(($) => $.task.drawer.confirm_return_body, { status: simpleConfirmStatusLabel })
                : t(($) => $.task.drawer.confirm_approve_body, { status: simpleConfirmStatusLabel })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.task.drawer.confirm_cancel)}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const next = simpleConfirm?.statusKey;
                setSimpleConfirm(null);
                if (next) applyStatusChange(next);
              }}
            >
              {t(($) => $.task.drawer.confirm_ok)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Sheet>
  );
}
