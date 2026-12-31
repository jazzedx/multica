"use client";

import { Badge } from "@multica/ui/components/ui/badge";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { formatWaitSpan } from "./task-board-format";
import type { DeliveryStageSummary } from "./task-delivery-chart-model";
import { stageTone } from "./task-stage-data";

/**
 * Aggregate stage share: one thin 100% stacked line with the stage legend in
 * an aligned grid below it. Clicking or hovering a stage focuses it, matching
 * the task rows and the stage matrix.
 */
export function TaskDeliveryStageSummary({
  stages,
  stageTones,
  stageLabel,
  focusStage,
  hoverStage,
  bottleneckMode,
  bottleneckKey,
  onToggleStage,
  onHoverStage,
}: {
  stages: readonly DeliveryStageSummary[];
  stageTones: ReadonlyMap<string, string>;
  stageLabel: (statusKey: string) => string;
  focusStage: string | null;
  hoverStage: string | null;
  bottleneckMode: boolean;
  bottleneckKey: string | null;
  onToggleStage: (statusKey: string) => void;
  onHoverStage: (statusKey: string | null) => void;
}) {
  const { t } = useBoardsT();
  const visible = stages.filter((stage) => stage.durationMs > 0);
  const toneFor = (statusKey: string) => stageTones.get(statusKey) ?? stageTone(stages.length);
  const highlighted = (statusKey: string) => {
    if (hoverStage) return hoverStage === statusKey;
    if (focusStage) return focusStage === statusKey;
    if (bottleneckMode && bottleneckKey) return bottleneckKey === statusKey;
    return true;
  };
  const summaryParts = visible.map((stage) =>
    t(($) => $.task.delivery.summary_part, { stage: stageLabel(stage.statusKey), pct: stage.sharePct }),
  );
  const summaryAria = t(($) => $.task.delivery.summary_aria, { parts: summaryParts.join(" · ") });

  return (
    <div className="space-y-2">
      <div
        className="flex h-2.5 w-full items-stretch gap-0.5 overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={summaryAria}
      >
        {visible.map((stage) => (
          <span
            key={stage.statusKey}
            data-stage={stage.statusKey}
            className={cn(
              "min-w-px transition-opacity duration-150 ease-ui-out motion-reduce:transition-none",
              toneFor(stage.statusKey),
              !highlighted(stage.statusKey) && "opacity-15 grayscale",
            )}
            style={{ flexGrow: stage.durationMs, flexBasis: 0 }}
            onMouseEnter={() => onHoverStage(stage.statusKey)}
            onMouseLeave={() => onHoverStage(null)}
          />
        ))}
      </div>

      <ul className="m-0 grid list-none grid-cols-1 gap-x-6 gap-y-1 p-0 text-caption @xl:grid-cols-2 @5xl:grid-cols-3 @7xl:grid-cols-4">
        {visible.map((stage) => {
          const focused = focusStage === stage.statusKey;
          const dim = !highlighted(stage.statusKey);
          const label = stageLabel(stage.statusKey);
          return (
            <li key={stage.statusKey}>
              <button
                type="button"
                aria-pressed={focused}
                aria-label={`${label} ${stage.sharePct}%`}
                onClick={() => onToggleStage(stage.statusKey)}
                onMouseEnter={() => onHoverStage(stage.statusKey)}
                onMouseLeave={() => onHoverStage(null)}
                className={cn(
                  "grid w-full grid-cols-[minmax(0,1fr)_2.5rem_4.5rem_3.5rem] items-center gap-x-2 rounded-sm px-1.5 py-0.5 text-left transition-colors duration-150 ease-ui-out hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                  focused && "bg-surface-selected",
                  dim && "opacity-30",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn("inline-block size-2.5 shrink-0 rounded-xs", toneFor(stage.statusKey))}
                    aria-hidden
                  />
                  <span className={cn("min-w-0 truncate text-foreground", stage.bottleneck && "font-medium")}>
                    {label}
                  </span>
                  {stage.bottleneck ? (
                    <Badge variant="default">{t(($) => $.task.delivery.bottleneck_tag)}</Badge>
                  ) : null}
                </span>
                <span className="text-right tabular-nums text-foreground">{stage.sharePct}%</span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {t(($) => $.task.delivery.legend_avg, { span: formatWaitSpan(stage.avgMs) })}
                </span>
                <span className="text-right tabular-nums text-muted-foreground">
                  {t(($) => $.task.delivery.legend_longest, { count: stage.longestCount })}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
