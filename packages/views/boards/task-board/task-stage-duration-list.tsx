"use client";

import { cn } from "@multica/ui/lib/utils";
import type { IssueStageEntry } from "../boards-model";
import { useBoardsT } from "../i18n";
import { formatWaitSpan } from "./task-board-format";
import { stageTone } from "./task-stage-data";

/** One task's time per stage, in the same colours as the delivery chart. */
export function TaskStageDurationList({
  entries,
  order,
  stageTones,
  stageLabel,
}: {
  entries: readonly IssueStageEntry[];
  order: readonly string[];
  stageTones?: ReadonlyMap<string, string>;
  stageLabel: (statusKey: string) => string;
}) {
  const { t } = useBoardsT();
  const timed = entries.filter((entry) => entry.durationMs > 0);
  const total = timed.reduce((sum, entry) => sum + entry.durationMs, 0);
  if (total <= 0) {
    return <p className="text-caption text-muted-foreground">{t(($) => $.task.drawer.stage_duration_empty)}</p>;
  }

  const rank = new Map(order.map((key, position) => [key, position]));
  const toneFor = (statusKey: string) =>
    stageTones?.get(statusKey) ?? stageTone(rank.get(statusKey) ?? order.length);
  const sorted = [...timed].sort(
    (a, b) =>
      (rank.get(a.statusKey) ?? order.length) - (rank.get(b.statusKey) ?? order.length) ||
      b.durationMs - a.durationMs,
  );
  const aria = sorted
    .map((entry) =>
      t(($) => $.task.delivery.tooltip_share, {
        stage: stageLabel(entry.statusKey),
        span: formatWaitSpan(entry.durationMs),
        pct: Math.round((entry.durationMs / total) * 100),
      }),
    )
    .join(" · ");

  return (
    <div className="space-y-2">
      <div className="flex h-3 w-full overflow-hidden rounded-sm bg-muted" role="img" aria-label={aria}>
        {sorted.map((entry) => (
          <span
            key={entry.statusKey}
            className={cn("min-w-px", toneFor(entry.statusKey))}
            style={{ width: `${(entry.durationMs / total) * 100}%` }}
          />
        ))}
      </div>
      <ul className="m-0 list-none space-y-1 p-0">
        {sorted.map((entry) => {
          const sharePct = Math.round((entry.durationMs / total) * 100);
          return (
            <li key={entry.statusKey} className="flex items-center gap-2 text-caption">
              <span
                className={cn("inline-block size-2.5 shrink-0 rounded-xs", toneFor(entry.statusKey))}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate text-foreground">{stageLabel(entry.statusKey)}</span>
              {entry.inProgress ? (
                <span className="shrink-0 text-muted-foreground">
                  {t(($) => $.task.drawer.stage_duration_in_progress)}
                </span>
              ) : null}
              <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                {formatWaitSpan(entry.durationMs)}
              </span>
              <span className="w-9 shrink-0 text-right tabular-nums text-muted-foreground">{sharePct}%</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
