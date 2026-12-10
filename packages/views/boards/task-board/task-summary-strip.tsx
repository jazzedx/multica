"use client";

import type { ReactNode } from "react";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import {
  AlertCircle,
  Ban,
  Clock,
  GitBranch,
  GitMerge,
  Loader2,
  CircleUser,
} from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import type { BoardSummary } from "../boards-model";
import type { TaskBoardFilter } from "../board-views";
import type { TaskTriageCounts, TaskTriageWaitHints } from "./task-board-data";
import { formatWaitSpan } from "./task-board-format";
import { useBoardsT } from "../i18n";

function TriageDivider() {
  return (
    <div className="hidden w-px shrink-0 self-stretch bg-border lg:mx-1 lg:my-3.5 lg:block" role="separator" />
  );
}

function StatButton({
  filterKey,
  active,
  onFilter,
  icon,
  label,
  value,
  hint,
  tone,
  disabled,
  statKey,
}: {
  filterKey: TaskBoardFilter | null;
  active: boolean;
  onFilter: (key: TaskBoardFilter) => void;
  icon: ReactNode;
  label: string;
  value: ReactNode;
  hint?: string | null;
  tone?: "warning" | "destructive" | "brand" | "muted" | "faint";
  disabled?: boolean;
  /** Stable id for hints when `filterKey` is null. */
  statKey?: string;
}) {
  const toneClass =
    tone === "warning"
      ? "text-warning"
      : tone === "destructive"
        ? "text-destructive"
        : tone === "brand"
          ? "text-brand"
          : tone === "faint"
            ? "text-faint-foreground"
            : "text-foreground";
  const hintId = hint ? `task-summary-hint-${statKey ?? filterKey ?? "stat"}` : undefined;

  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      aria-describedby={hintId}
      onClick={() => filterKey && onFilter(filterKey)}
      className={cn(
        "relative inline-flex w-full min-w-0 flex-col px-3.5 py-3 text-left transition-colors",
        disabled ? "cursor-default" : "hover:bg-surface-hover",
        active && !disabled && "bg-accent/50 hover:bg-accent/50",
      )}
    >
      <span className="flex min-h-6 min-w-0 items-center gap-2">
        <span className={cn("shrink-0 text-muted-foreground", tone && toneClass)}>{icon}</span>
        <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{label}</span>
        <span
          className={cn(
            "shrink-0 font-mono text-title-sm font-semibold tabular-nums",
            disabled ? "text-faint-foreground" : toneClass,
          )}
        >
          {value}
        </span>
      </span>
      {hint ? (
        <span
          id={hintId}
          className="mt-1 min-w-0 truncate pl-[1.375rem] text-caption leading-4 text-muted-foreground"
        >
          {hint}
        </span>
      ) : null}
    </button>
  );
}

export function TaskSummaryStrip({
  summary,
  counts,
  waitHints,
  filter,
  onFilter,
}: {
  summary: BoardSummary;
  counts: TaskTriageCounts;
  waitHints: TaskTriageWaitHints;
  filter: TaskBoardFilter;
  onFilter: (next: TaskBoardFilter) => void;
}) {
  const { t } = useBoardsT();
  const iconClass = "size-3.5 shrink-0";
  const confirmHint =
    waitHints.longestConfirmMs != null && waitHints.longestConfirmMs > 0
      ? t(($) => $.task.summary.longest_wait, {
          time: formatWaitSpan(waitHints.longestConfirmMs),
        })
      : null;
  const queuedHint =
    waitHints.longestQueuedMs != null && waitHints.longestQueuedMs > 0
      ? t(($) => $.task.summary.longest_wait, {
          time: formatWaitSpan(waitHints.longestQueuedMs),
        })
      : null;
  const failedHint =
    waitHints.maxFailedRuns != null && waitHints.maxFailedRuns > 1
      ? t(($) => $.task.summary.failed_runs_peak, { count: waitHints.maxFailedRuns })
      : null;

  return (
    <section
      className="mt-3 flex flex-col overflow-hidden rounded-xl border bg-card lg:flex-row lg:items-stretch"
      aria-label={t(($) => $.task.summary.group_human)}
    >
      <div
        className="grid min-w-0 flex-[11] grid-cols-1 divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0"
        role="group"
        aria-label={t(($) => $.task.summary.group_human)}
      >
        <StatButton
          filterKey="confirm"
          active={filter === "confirm"}
          onFilter={onFilter}
          icon={<CircleUser className={iconClass} aria-hidden />}
          label={t(($) => $.task.summary.confirm)}
          value={<NumberFlow value={counts.confirm} />}
          tone={counts.confirm > 0 ? "warning" : undefined}
          hint={confirmHint}
        />
        <StatButton
          filterKey="failed"
          active={filter === "failed"}
          onFilter={onFilter}
          icon={<AlertCircle className={iconClass} aria-hidden />}
          label={t(($) => $.task.summary.failed)}
          value={<NumberFlow value={counts.failed} />}
          tone={counts.failed > 0 ? "destructive" : undefined}
          hint={failedHint}
        />
        <StatButton
          filterKey="blocked"
          active={filter === "blocked"}
          onFilter={onFilter}
          icon={<Ban className={iconClass} aria-hidden />}
          label={t(($) => $.task.summary.blocked)}
          value={<NumberFlow value={counts.blocked} />}
        />
      </div>
      <TriageDivider />
      <div
        className="grid min-w-0 flex-[6.5] grid-cols-1 divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0"
        role="group"
        aria-label={t(($) => $.task.summary.group_machine)}
      >
        <StatButton
          filterKey="running"
          active={filter === "running"}
          onFilter={onFilter}
          icon={<Loader2 className={iconClass} aria-hidden />}
          label={t(($) => $.summary.running)}
          value={<NumberFlow value={counts.running} />}
          tone={counts.running > 0 ? "brand" : undefined}
        />
        <StatButton
          filterKey="queued"
          active={filter === "queued"}
          onFilter={onFilter}
          icon={<Clock className={iconClass} aria-hidden />}
          label={t(($) => $.summary.queued)}
          value={<NumberFlow value={counts.queued} />}
          hint={queuedHint}
        />
        <StatButton
          filterKey={null}
          active={false}
          onFilter={onFilter}
          icon={<GitBranch className={iconClass} aria-hidden />}
          label={t(($) => $.summary.unattached)}
          value={<NumberFlow value={summary.unattached} />}
          tone="muted"
          disabled
          statKey="unattached"
        />
      </div>
      <TriageDivider />
      <div
        className="grid min-w-0 flex-[3.4] grid-cols-1"
        role="group"
        aria-label={t(($) => $.task.summary.group_code)}
      >
        <StatButton
          filterKey={null}
          active={false}
          onFilter={onFilter}
          icon={<GitMerge className={iconClass} aria-hidden />}
          label={t(($) => $.task.summary.merge_requests)}
          value="—"
          tone="faint"
          disabled
          statKey="merge"
        />
      </div>
    </section>
  );
}