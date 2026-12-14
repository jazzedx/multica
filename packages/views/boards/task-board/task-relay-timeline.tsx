"use client";

import { useMemo } from "react";
import { useActorName } from "@multica/core/workspace/hooks";
import { cn } from "@multica/ui/lib/utils";
import type { TaskTimeline } from "../boards-model";
import { formatMessageTime } from "../../chat/lib/format";
import { useLocale } from "../../i18n/use-locale";
import { formatWaitSpan } from "./task-board-format";

export function TaskRelayTimeline({ timeline }: { timeline: TaskTimeline | null }) {
  const locale = useLocale();
  const { getActorName } = useActorName();

  const ticks = useMemo(() => {
    if (!timeline) return [];
    const { from, to } = timeline;
    return [
      { at: 0, label: formatMessageTime(from, locale) },
      { at: 1, label: formatMessageTime(to, locale), end: true },
    ].filter((t) => t.label);
  }, [locale, timeline]);

  if (!timeline || timeline.bars.length === 0) return null;

  const pct = (x: number) => `${(x * 100).toFixed(2)}%`;

  return (
    <div className="relative mt-1 space-y-0">
      <div className="relative ml-[7.75rem] h-[18px] border-l border-border">
        {ticks.map((tick) => (
          <span
            key={tick.label}
            className={cn(
              "absolute top-0 text-caption tabular-nums text-muted-foreground",
              tick.end ? "right-0 font-semibold text-foreground" : "left-0",
            )}
            style={tick.end ? undefined : { left: pct(tick.at), transform: "translateX(-50%)" }}
          >
            {tick.label}
          </span>
        ))}
      </div>
      {timeline.lanes.map((agentId, lane) => (
        <div key={agentId} className="grid h-7 grid-cols-[7.75rem_1fr] items-center">
          <span className="truncate text-caption text-muted-foreground">
            {getActorName("agent", agentId)}
          </span>
          <span className="relative h-7 border-b border-dashed border-border/80 border-l border-border">
            {timeline.bars
              .filter((b) => b.lane === lane)
              .map((bar) => (
                <span key={bar.run.id} className="absolute top-1.5 h-4">
                  {bar.waitMs > 0 ? (
                    <i
                      className="absolute top-1/2 block h-px -translate-y-1/2 bg-muted-foreground/35"
                      style={{
                        left: pct(bar.queuedAt),
                        width: pct(Math.max(0, bar.start - bar.queuedAt)),
                      }}
                      aria-hidden
                    />
                  ) : null}
                  <i
                    className={cn(
                      "absolute top-0 block h-4 min-w-px rounded-sm",
                      bar.state === "failed" ? "bg-destructive" : "bg-brand",
                    )}
                    style={{
                      left: pct(bar.start),
                      width: pct(Math.max(0.01, bar.end - bar.start)),
                    }}
                    title={formatWaitSpan(bar.runMs)}
                    aria-hidden
                  />
                </span>
              ))}
          </span>
        </div>
      ))}
    </div>
  );
}