"use client";

import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { formatWaitSpan } from "./task-board-format";
import { stageTone } from "./task-stage-data";

export type StageShareSegment = {
  statusKey: string;
  label: string;
  durationMs: number;
  sharePct: number;
  bottleneck?: boolean;
};

/** The 100% stacked bar of stage durations, with its labels underneath. */
export function TaskStageShareBar({
  segments,
  className,
}: {
  segments: readonly StageShareSegment[];
  className?: string;
}) {
  const { t } = useBoardsT();
  const withTone = segments.map((segment, index) => ({ ...segment, tone: stageTone(index) }));
  const shown = withTone.filter((s) => s.durationMs > 0);
  const total = shown.reduce((sum, s) => sum + s.durationMs, 0);
  if (total <= 0) {
    return (
      <p className="py-3 text-caption text-muted-foreground">{t(($) => $.task.stats.stage_empty)}</p>
    );
  }
  return (
    <div className={cn("space-y-2", className)}>
      <div
        className="flex h-3 w-full overflow-hidden rounded-md bg-muted"
        role="img"
        aria-label={shown
          .map((s) => `${s.label} ${s.sharePct}%`)
          .join(" · ")}
      >
        {shown.map((s) => (
          <span
            key={s.statusKey}
            className={cn("min-w-px", s.tone)}
            style={{ width: `${(s.durationMs / total) * 100}%` }}
            title={`${s.label} ${formatWaitSpan(s.durationMs)} · ${s.sharePct}%`}
          />
        ))}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-caption text-muted-foreground">
        {withTone.map((s) => (
          <li key={s.statusKey} className="inline-flex items-center gap-1.5">
            <span className={cn("inline-block size-2.5 shrink-0 rounded-xs", s.tone)} aria-hidden />
            <span>{s.label}</span>
            <span className="tabular-nums text-foreground">{s.sharePct}%</span>
            {s.bottleneck ? (
              <span className="rounded-xs bg-muted px-1.5 text-caption text-foreground">
                {t(($) => $.task.stats.bottleneck)}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
