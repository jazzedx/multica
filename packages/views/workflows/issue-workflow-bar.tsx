"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, Workflow } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { planWorkflowStage, useProjectWithWorkflow } from "@multica/core/issue-workflows";
import { useUpdateIssue } from "@multica/core/issues/mutations";
import { Button } from "@multica/ui/components/ui/button";
import type { IssueStatusCategory, IssueWorkflowStep, TimelineEntry } from "@multica/core/types";
import { StatusIcon } from "../issues/components/status-icon";
import { useStatusLabel } from "../issues/utils/status-label";
import { useT } from "../i18n";

/**
 * The issue's place in its project workflow, as one quiet line at the top of
 * the reading column (VTX-315). Collapsed by default: workflow name, step
 * count, current status, a hairline progress bar and a percentage. Opening it
 * shows the steps and the time each one has taken.
 *
 * Side statuses (blocked / cancelled / closed) never take a slot in the strip:
 * they are not stages of the path. An issue sitting on one is not on the path,
 * so the bar hides itself instead of pointing at a step it is not on.
 */
export interface WorkflowBarStepInfo {
  statusKey: string;
  state: "done" | "current" | "pending";
  /** True for the step the issue is sitting on, including a finished one. */
  isCurrent: boolean;
  /** Time the issue spent in this status, when the timeline records it. */
  durationMs: number | null;
}

export interface WorkflowBarModel {
  steps: WorkflowBarStepInfo[];
  /** Steps completed before the current one (the current one counts once done). */
  done: number;
  total: number;
  percent: number;
}

function isOffPathStep(step: IssueWorkflowStep, categoryOf: (key: string) => IssueStatusCategory): boolean {
  const key = step.status_key;
  return key === "blocked" || key === "cancelled" || categoryOf(key) === "closed";
}

/** Sums the time each status lasted, from the issue's status-change history. */
export function statusDurations(
  timeline: readonly TimelineEntry[],
  currentStatus: string,
  nowMs: number,
): Map<string, number> {
  const changes = timeline
    .filter((entry) => entry.type === "activity" && entry.action === "status_changed")
    .map((entry) => {
      const to = (entry.details as { to?: unknown } | undefined)?.to;
      return typeof to === "string" ? { to, at: Date.parse(entry.created_at) } : null;
    })
    .filter((change): change is { to: string; at: number } => change !== null && Number.isFinite(change.at))
    .sort((a, b) => a.at - b.at);

  const durations = new Map<string, number>();
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i]!;
    const next = changes[i + 1];
    if (!next && change.to !== currentStatus) continue;
    const end = next ? next.at : nowMs;
    const spent = Math.max(0, end - change.at);
    durations.set(change.to, (durations.get(change.to) ?? 0) + spent);
  }
  return durations;
}

export function buildWorkflowBarModel(
  steps: readonly IssueWorkflowStep[],
  currentStatus: string,
  timeline: readonly TimelineEntry[],
  categoryOf: (key: string) => IssueStatusCategory,
  nowMs: number,
): WorkflowBarModel | null {
  const visible = steps.filter((step) => !isOffPathStep(step, categoryOf));
  const currentIndex = visible.findIndex((step) => step.status_key === currentStatus);
  if (currentIndex < 0) return null;

  const currentDone = categoryOf(currentStatus) === "done";
  const durations = statusDurations(timeline, currentStatus, nowMs);
  const infos: WorkflowBarStepInfo[] = visible.map((step, index) => ({
    statusKey: step.status_key,
    state: index < currentIndex ? "done" : index === currentIndex ? (currentDone ? "done" : "current") : "pending",
    isCurrent: index === currentIndex,
    durationMs: durations.get(step.status_key) ?? null,
  }));
  const done = currentIndex + (currentDone ? 1 : 0);
  const total = visible.length;
  return {
    steps: infos,
    done,
    total,
    percent: total > 0 ? Math.round((done / total) * 100) : 0,
  };
}

function formatClock(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

function RunningClock({ since }: { since: string }) {
  const { t } = useT("issues");
  const start = Date.parse(since);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(start)) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [start]);
  if (!Number.isFinite(start)) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-caption tabular-nums text-muted-foreground">
      <span className="size-1.5 shrink-0 rounded-full bg-brand" aria-hidden="true" />
      {t(($) => $.workflows.bar.running, { time: formatClock(now - start) })}
    </span>
  );
}

function formatDuration(
  ms: number,
  t: ReturnType<typeof useT<"issues">>["t"],
): string {
  if (ms < 60_000) return t(($) => $.delivery_overview.under_minute);
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return t(($) => $.delivery_overview.minutes, { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t(($) => $.delivery_overview.hours, { hours, minutes: minutes % 60 });
  return t(($) => $.delivery_overview.days, { days: Math.floor(hours / 24), hours: hours % 24 });
}

export function IssueWorkflowBar({
  issueId,
  projectId,
  currentStatus,
  timeline,
  runningSince,
}: {
  issueId: string;
  projectId: string | null;
  currentStatus: string;
  timeline: readonly TimelineEntry[];
  runningSince?: string | null;
}) {
  const { t } = useT("issues");
  const wsId = useWorkspaceId();
  const catalog = useIssueStatuses(wsId);
  const labelOf = useStatusLabel(wsId);
  const { project, workflow } = useProjectWithWorkflow(wsId, projectId);
  const updateIssue = useUpdateIssue();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bodyId = useId();
  const stripRef = useRef<HTMLOListElement>(null);

  // When the strip opens (or the issue moves on while it is open), keep the
  // current step in view: a long workflow scrolls horizontally, and the step
  // the issue is on must be visible without hunting for it.
  useEffect(() => {
    if (!open) return;
    const strip = stripRef.current;
    const active = strip?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!strip || !active) return;
    const stripRect = strip.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const centered = strip.scrollLeft + (activeRect.left - stripRect.left) - (stripRect.width - activeRect.width) / 2;
    strip.scrollLeft = Math.max(0, centered);
  }, [open, currentStatus]);

  const model = useMemo(() => {
    if (!workflow) return null;
    return buildWorkflowBarModel(workflow.steps, currentStatus, timeline, catalog.categoryOf, Date.now());
  }, [workflow, currentStatus, timeline, catalog]);

  // The manual move this step waits for (confirm / approve / start, plus a
  // skippable next stage). Only a named workflow asks for one; Default
  // advances on its own. This is what the old standalone stage bar offered.
  const stagePlan = useMemo(() => {
    if (!workflow || workflow.is_default) return null;
    return planWorkflowStage(workflow, currentStatus, catalog.categoryOf);
  }, [workflow, currentStatus, catalog]);

  if (!workflow || !project || !model) return null;

  const statusLabel = labelOf(currentStatus);
  const disabled = busy !== null || updateIssue.isPending;
  const move = (to: string) => {
    setBusy(to);
    setError(null);
    updateIssue.mutateAsync({ id: issueId, status: to }).then(
      () => setBusy(null),
      (err: unknown) => {
        setBusy(null);
        setError(err instanceof Error ? err.message : String(err));
      },
    );
  };
  const actionLabel = stagePlan
    ? stagePlan.advance.kind === "start"
      ? t(($) => $.workflows.bar.action.start, { next: labelOf(stagePlan.nextKey) })
      : stagePlan.advance.kind === "approve"
        ? t(($) => $.workflows.bar.action.approve, { next: labelOf(stagePlan.nextKey) })
        : t(($) => $.workflows.bar.action.confirm, { next: labelOf(stagePlan.nextKey) })
    : "";
  const stageSummary = stagePlan
    ? stagePlan.advance.kind === "start"
      ? t(($) => $.workflows.bar.action.summary_start, {
          current: labelOf(stagePlan.currentKey),
          next: labelOf(stagePlan.nextKey),
        })
      : stagePlan.advance.kind === "approve"
        ? t(($) => $.workflows.bar.action.summary_approve, {
            current: labelOf(stagePlan.currentKey),
            next: labelOf(stagePlan.nextKey),
          })
        : t(($) => $.workflows.bar.action.summary_confirm, {
            current: labelOf(stagePlan.currentKey),
            next: labelOf(stagePlan.nextKey),
          })
    : "";
  const skipLabel = stagePlan?.skip
    ? t(($) => $.workflows.bar.action.skip, {
        next: labelOf(stagePlan.skip!.skippedKey),
        after: labelOf(stagePlan.skip!.to),
      })
    : "";
  const skipHint = stagePlan?.skip
    ? t(($) => $.workflows.bar.action.skip_hint, { stage: labelOf(stagePlan.skip.skippedKey) })
    : "";

  return (
    <div data-testid="issue-workflow-bar" className="border-b border-border/70">
      <div className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1">
        <button
          type="button"
          data-testid="issue-workflow-bar-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
          className="group flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 text-left text-caption text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
          <Workflow aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="shrink-0">{t(($) => $.workflows.bar.label)}</span>
          <b data-testid="issue-workflow-bar-summary" className="min-w-0 truncate font-medium text-foreground tabular-nums">
            {t(($) => $.workflows.bar.summary, {
              done: model.done,
              total: model.total,
              status: statusLabel,
            })}
          </b>
          <span
            aria-hidden="true"
            className="h-0.5 min-w-10 max-w-56 flex-1 overflow-hidden rounded-full bg-muted"
          >
            <i
              className="block h-full rounded-full bg-brand/60"
              style={{ width: `${model.percent}%` }}
            />
          </span>
          <span className="shrink-0 tabular-nums">{model.percent}%</span>
          <span className="shrink-0">{open ? t(($) => $.workflows.bar.collapse) : t(($) => $.workflows.bar.expand)}</span>
        </button>
        {stagePlan ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="sm"
              data-testid="issue-workflow-bar-action"
              disabled={disabled}
              onClick={() => move(stagePlan.advance.to)}
            >
              {busy === stagePlan.advance.to ? t(($) => $.workflows.bar.action.working) : actionLabel}
            </Button>
            {stagePlan.skip ? (
              <Button
                size="sm"
                variant="outline"
                data-testid="issue-workflow-bar-skip"
                disabled={disabled}
                onClick={() => move(stagePlan.skip!.to)}
              >
                {busy === stagePlan.skip.to ? t(($) => $.workflows.bar.action.working) : skipLabel}
              </Button>
            ) : null}
          </div>
        ) : null}
        {runningSince ? <RunningClock since={runningSince} /> : null}
      </div>
      {error ? (
        <p data-testid="issue-workflow-bar-error" className="pb-1 text-caption text-destructive">
          {error}
        </p>
      ) : null}

      {open && (
        <div id={bodyId} className="pb-2">
          <ol
            ref={stripRef}
            data-testid="issue-workflow-bar-steps"
            aria-label={t(($) => $.workflows.bar.label)}
            className="relative flex items-stretch gap-1 overflow-x-auto pb-1"
          >
            {model.steps.map((step) => {
              const current = step.isCurrent;
              return (
                <li
                  key={step.statusKey}
                  data-state={step.state}
                  aria-current={current ? "step" : undefined}
                  className={cn(
                    "flex min-w-24 flex-none items-center gap-2 rounded-md px-2 py-1.5",
                    current && "bg-brand/7 ring-1 ring-brand/30 dark:bg-brand/12",
                  )}
                >
                  <span
                    className={cn(
                      "grid size-5 shrink-0 place-items-center rounded-full",
                      current && "bg-brand/10 ring-2 ring-brand/30",
                    )}
                  >
                    <StatusIcon
                      status={step.statusKey}
                      category={catalog.categoryOf(step.statusKey)}
                      color={catalog.colorOf(step.statusKey)}
                      icon={catalog.iconOf(step.statusKey)}
                      className="h-3.5 w-3.5"
                    />
                  </span>
                  <span className="flex min-w-0 flex-col leading-tight">
                    <b
                      className={cn(
                        "truncate text-caption",
                        current ? "font-semibold text-foreground" : "font-medium",
                        step.state === "pending" ? "text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {labelOf(step.statusKey)}
                    </b>
                    <small
                      className={cn(
                        "whitespace-nowrap text-caption",
                        current ? "font-medium text-brand" : "text-muted-foreground",
                      )}
                    >
                      {t(($) => $.workflows.bar[step.state])}
                      {step.durationMs !== null ? ` · ${formatDuration(step.durationMs, t)}` : ""}
                    </small>
                  </span>
                </li>
              );
            })}
          </ol>
          <div className="flex items-center gap-2 pt-1 text-caption text-muted-foreground">
            <span className="shrink-0">{t(($) => $.workflows.bar.progress)}</span>
            <span className="min-w-0 truncate font-medium text-foreground tabular-nums">
              {t(($) => $.workflows.bar.summary, {
                done: model.done,
                total: model.total,
                status: statusLabel,
              })}
            </span>
            <span
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={model.total}
              aria-valuenow={model.done}
              aria-label={t(($) => $.workflows.bar.progress)}
              className="h-0.5 min-w-10 flex-1 overflow-hidden rounded-full bg-muted"
            >
              <i className="block h-full rounded-full bg-brand/60" style={{ width: `${model.percent}%` }} />
            </span>
            <span className="shrink-0 tabular-nums">{model.percent}%</span>
          </div>
          {stagePlan ? (
            <p data-testid="issue-workflow-bar-stage-hint" className="pt-1 text-caption text-muted-foreground">
              {stageSummary}
              {stagePlan.skip ? ` ${skipHint}` : ""}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
