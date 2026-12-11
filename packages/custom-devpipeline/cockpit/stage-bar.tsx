"use client";

import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { cn } from "@multica/ui/lib/utils";
import { COCKPIT_COPY } from "./copy";
import type { StageCounts, StageKey } from "./stage-model";

/**
 * The five stages, each with what is running inside it and what is parked on
 * one of its gates. A task sits in one stage and one state, so the numbers
 * never count it twice.
 */
const STATE_ROWS = [
  { key: "running", label: COCKPIT_COPY.stage.running, tone: "text-info" },
  { key: "waiting", label: COCKPIT_COPY.stage.waiting, tone: "text-warning" },
  { key: "done", label: COCKPIT_COPY.stage.done, tone: "text-success" },
] as const;

export function StageBar({
  counts,
  selectedStageKey,
}: {
  counts: readonly StageCounts[];
  /** The stage the selected task sits in; null when nothing is selected. */
  selectedStageKey: StageKey | null;
}) {
  return (
    <ol className="grid gap-2 md:grid-cols-5">
      {counts.map((stage) => {
        const selected = stage.key === selectedStageKey;
        return (
          <li
            key={stage.key}
            aria-current={selected ? "step" : undefined}
            className={cn(
              "flex min-w-0 flex-col gap-2 rounded-lg border p-3 transition-colors",
              // The selected stage keeps its own hover colour so pointing at it
              // never makes it read like an unselected one.
              selected
                ? "border-brand bg-brand/5 hover:bg-brand/10"
                : "border-surface-border bg-surface hover:bg-surface-hover",
            )}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-label font-medium">
                {COCKPIT_COPY.stage.names[stage.key]}
              </span>
              <span className="flex shrink-0 items-baseline gap-1 text-caption text-muted-foreground">
                {COCKPIT_COPY.stage.inFlight}
                <NumberFlow value={stage.total - stage.done} />
              </span>
            </div>
            <dl className="flex flex-col gap-1">
              {STATE_ROWS.map((row) => (
                <div key={row.key} className="flex items-baseline justify-between gap-2">
                  <dt
                    className={cn(
                      "truncate text-caption",
                      stage[row.key] > 0 ? row.tone : "text-muted-foreground",
                    )}
                  >
                    {row.label}
                  </dt>
                  <dd className="text-caption tabular-nums">
                    <NumberFlow value={stage[row.key]} />
                  </dd>
                </div>
              ))}
              {stage.idle > 0 && (
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="truncate text-caption text-muted-foreground">
                    {COCKPIT_COPY.stage.idle}
                  </dt>
                  <dd className="text-caption tabular-nums">
                    <NumberFlow value={stage.idle} />
                  </dd>
                </div>
              )}
            </dl>
            {selected && <span className="sr-only">{COCKPIT_COPY.stage.selected}</span>}
          </li>
        );
      })}
    </ol>
  );
}
