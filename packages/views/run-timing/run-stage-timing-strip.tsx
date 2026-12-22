"use client";

import { useEffect, useMemo, useState } from "react";
import type { AgentTask } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import { useRunTimingT } from "./i18n";
import { firstMessageTime } from "./first-message-time";
import { buildRunStageTiming, notableRunWaitMs } from "./run-stage-timing";

type RunTimingT = ReturnType<typeof useRunTimingT>["t"];

function formatStageDuration(ms: number, t: RunTimingT): string {
  const total = Math.floor(ms / 1000);
  if (total < 1) return t(($) => $.duration.under_second);
  if (total < 60) return t(($) => $.duration.seconds, { seconds: total });
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return t(($) => $.duration.minutes, { minutes, seconds: total % 60 });
  return t(($) => $.duration.hours, { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

function useNow(ticking: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/** Time per stage of one run, from its creation to its end. */
export function RunStageTimingStrip({ task, items, isLive, transcriptPending = false }: {
  task: AgentTask;
  items: readonly { created_at?: string }[];
  isLive: boolean;
  /** The run log is not on screen yet, so its first message is unknown. */
  transcriptPending?: boolean;
}) {
  const { t } = useRunTimingT();
  const live = isLive && !task.completed_at;
  const now = useNow(live);
  const firstMessageAt = useMemo(() => firstMessageTime(items), [items]);
  const { stages, totalMs } = buildRunStageTiming(task, { firstMessageAt, now: live ? now : undefined });
  const value = (ms: number | null) => ms === null ? t(($) => $.not_recorded) : formatStageDuration(ms, t);
  // An agent's creation run ends once the issue exists.
  const createdIssue = task.kind === "quick_create" && task.status === "completed" && !!task.issue_id;

  return (
    <section aria-label={t(($) => $.title)} data-run-stage-timing className="shrink-0 border-b px-4 py-1.5">
      <dl className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-caption text-muted-foreground">
        {stages.map(({ id, ms }) => {
          const pending = transcriptPending && (id === "first_reply" || id === "working");
          return (
            <div key={id} data-stage={id} className="flex items-baseline gap-1.5">
              <dt>{t(($) => $.stage[id])}</dt>
              <dd className={cn("tabular-nums", ms === null || pending ? "text-faint-foreground" : "text-foreground")}>
                {pending ? "—" : value(ms)}
              </dd>
            </div>
          );
        })}
        <div data-stage="total" className="ml-auto flex items-baseline gap-1.5">
          <dt>{createdIssue ? t(($) => $.total_created) : t(($) => $.total)}</dt>
          <dd className={cn("tabular-nums", totalMs === null ? "text-faint-foreground" : "font-medium text-foreground")}>
            {value(totalMs)}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** "waited N s" beside a run's own duration, once the wait was noticeable. */
export function RunWaitSuffix({ task, className }: { task: AgentTask; className?: string }) {
  const { t } = useRunTimingT();
  const waitedMs = notableRunWaitMs(task);
  if (waitedMs === null) return null;
  return (
    <span data-run-waited className={cn("shrink-0 whitespace-nowrap text-caption tabular-nums text-faint-foreground", className)}>
      {t(($) => $.waited, { duration: formatStageDuration(waitedMs, t) })}
    </span>
  );
}
