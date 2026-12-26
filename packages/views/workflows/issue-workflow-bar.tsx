"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { planWorkflowStage, useProjectWithWorkflow } from "@multica/core/issue-workflows";
import { useUpdateIssue } from "@multica/core/issues/mutations";
import { Badge } from "@multica/ui/components/ui/badge";
import { Button } from "@multica/ui/components/ui/button";
import { Card, CardContent, CardHeader } from "@multica/ui/components/ui/card";
import type { IssueStatusCategory, IssueWorkflowStep, TimelineEntry } from "@multica/core/types";
import { StatusIcon } from "../issues/components/status-icon";
import { useStatusLabel } from "../issues/utils/status-label";
import { ISSUE_READING_GUTTER_BLEED, ISSUE_READING_GUTTER_PAD } from "../layout/reading-column";
import { useT } from "../i18n";

/**
 * The issue's stage card pinned to the top of the reading column (VTX-315,
 * VTX-407): the linear-pipeline stage bar's card look, now backed by the
 * project workflow. The header carries the current stage badge, step count,
 * a hairline progress bar and the running clock; expanding the card shows the
 * stage summary, the manual action the stage waits for, and the full workflow
 * chain with the current step highlighted.
 *
 * The card sticks to the top of the reading column so progress stays visible
 * wherever the reader is; the workflow name is kept as the card's accessible
 * name instead of a visible title.
 *
 * Side statuses (blocked / cancelled / closed) never take a slot in the
 * chain: they are not stages of the path. An issue sitting on one is not on
 * the path, so the card hides itself instead of pointing at a step it is not on.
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

/** The scroller the reading column lives in (page scroll root or the peek host's scroller). */
function scrollRootOf(el: HTMLElement): HTMLElement | null {
  const marked = el.closest<HTMLElement>("[data-tab-scroll-root]");
  if (marked) return marked;
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = window.getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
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
  // The card pins to the top of the reading column once it scrolls away; a
  // zero-height sentinel right above it reports when that happens so the bar
  // draws its hairline only while it is actually covering content (VTX-407).
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const root = scrollRootOf(sentinel);
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const rootTop = entry.rootBounds?.top ?? root.getBoundingClientRect().top;
        setStuck(!entry.isIntersecting && entry.boundingClientRect.bottom <= rootTop + 1);
      },
      { root, threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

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
    <>
      <div ref={sentinelRef} aria-hidden="true" className="h-0" />
      <div
        data-testid="issue-workflow-bar-sticky"
        data-stuck={stuck ? "true" : undefined}
        className={cn(
          // Pinned to the top of the reading column so progress stays in view
          // wherever the reader is (VTX-407). Opaque and bled across the side
          // gutters so nothing scrolls through beside the card, while the same
          // gutter as padding keeps the card the exact width of the content
          // box and following any column resize without JS.
          "sticky top-0 z-30 bg-background pb-3",
          ISSUE_READING_GUTTER_BLEED,
          ISSUE_READING_GUTTER_PAD,
          stuck && "shadow-[0_1px_0_var(--border)]",
        )}
      >
        <Card
          data-testid="issue-workflow-bar"
          aria-label={workflow.name}
          size="sm"
          className={cn(
            // The muted surface and its own elevation set the progress card
            // apart from the white content cards below it (VTX-407); the
            // expanded panel scrolls inside the card's max height.
            "gap-0 bg-muted py-0 data-[size=sm]:gap-0 data-[size=sm]:py-0",
            stuck ? "shadow-[var(--surface-shadow)]" : "shadow-none",
          )}
        >
          <CardHeader className="block p-0 px-0 group-data-[size=sm]/card:px-0">
            <button
              type="button"
              data-testid="issue-workflow-bar-toggle"
              aria-expanded={open}
              aria-controls={bodyId}
              onClick={() => setOpen(!open)}
              className="flex w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-t-lg px-3 py-3 text-left outline-none transition-colors hover:bg-surface-selected focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50"
            >
              <Badge
                variant={stagePlan?.waiting ? "default" : "outline"}
                data-testid="issue-workflow-bar-current"
                className={cn(!stagePlan?.waiting && "border-brand/30 bg-brand/10 text-brand")}
              >
                {t(($) => $.workflows.bar.current_stage, { status: statusLabel })}
              </Badge>
              <span
                data-testid="issue-workflow-bar-summary"
                className="hidden text-caption text-muted-foreground tabular-nums sm:inline"
              >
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
                className="h-0.5 min-w-10 max-w-40 flex-1 overflow-hidden rounded-full bg-border"
              >
                <i className="block h-full rounded-full bg-brand/60" style={{ width: `${model.percent}%` }} />
              </span>
              <span className="hidden text-caption tabular-nums text-muted-foreground sm:inline">
                {model.percent}%
              </span>
              {runningSince ? <RunningClock since={runningSince} /> : null}
              <span className="ml-auto flex shrink-0 items-center gap-1 text-caption text-muted-foreground">
                {open ? t(($) => $.workflows.bar.collapse) : t(($) => $.workflows.bar.expand)}
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
                    open && "rotate-180",
                  )}
                />
              </span>
            </button>
          </CardHeader>

          {open ? (
            <CardContent
              id={bodyId}
              data-testid="issue-workflow-bar-body"
              className="flex max-h-[min(60vh,24rem)] flex-col gap-3 overflow-y-auto pb-3"
            >
              {stagePlan ? (
                <p className="text-body">{stageSummary}</p>
              ) : null}
              {stagePlan ? (
                <div className="flex flex-wrap items-center gap-2">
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
                  {stagePlan.skip ? (
                    <span className="text-caption text-muted-foreground">{skipHint}</span>
                  ) : null}
                </div>
              ) : null}
              {error ? (
                <p data-testid="issue-workflow-bar-error" className="text-caption text-destructive">
                  {error}
                </p>
              ) : null}
              <div className="flex flex-col gap-1">
                <span className="text-caption text-muted-foreground">
                  {t(($) => $.workflows.bar.flow)}
                </span>
                <ol
                  ref={stripRef}
                  data-testid="issue-workflow-bar-steps"
                  aria-label={t(($) => $.workflows.bar.flow)}
                  className="relative flex items-stretch gap-1 overflow-x-auto p-1"
                >
                  {model.steps.map((step) => {
                    const current = step.isCurrent;
                    // Completed steps all read as the same check, whatever status
                    // icon they started from; the current step keeps its own icon
                    // and highlight so the stage the issue sits on stays clear.
                    const completed = step.state === "done" && !current;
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
                          data-icon={completed ? "check" : undefined}
                          className={cn(
                            "grid size-5 shrink-0 place-items-center rounded-full",
                            current && "bg-brand/10 ring-2 ring-brand/30",
                          )}
                        >
                          {completed ? (
                            <StatusIcon status="done" className="h-3.5 w-3.5" />
                          ) : (
                            <StatusIcon
                              status={step.statusKey}
                              category={catalog.categoryOf(step.statusKey)}
                              color={catalog.colorOf(step.statusKey)}
                              icon={catalog.iconOf(step.statusKey)}
                              className="h-3.5 w-3.5"
                            />
                          )}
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
              </div>
            </CardContent>
          ) : null}
        </Card>
      </div>
    </>
  );
}
