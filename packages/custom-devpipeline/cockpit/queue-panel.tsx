"use client";

import { Button } from "@multica/ui/components/ui/button";
import { NumberFlow } from "@multica/ui/components/ui/number-flow";
import { Bot } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { StatusIcon } from "@multica/views/issues/components/status-icon";
import type { IssueStatusCategory } from "@multica/core/types";
import { COCKPIT_COPY } from "./copy";
import type { StageKey, StageState } from "./stage-model";

/** One column as the status catalog describes it. */
export interface QueueRowStatus {
  key: string;
  label: string;
  category: IssueStatusCategory;
  color: string | null;
  icon: string | null;
}

export interface QueueRow {
  id: string;
  identifier: string;
  title: string;
  status: QueueRowStatus;
  stageKey: StageKey;
  state: StageState;
  /** An agent run is going on this task right now. */
  aiRunning: boolean;
}

export function QueuePanel({
  rows,
  loaded,
  total,
  selectedId,
  onSelect,
  onlyMine,
  mineCount,
  onOnlyMineChange,
}: {
  rows: readonly QueueRow[];
  /** Tasks the cockpit loaded, before the my-todos filter. */
  loaded: number;
  /** Tasks the pipeline has in total, so a truncated window can say so. */
  total: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onlyMine: boolean;
  mineCount: number;
  onOnlyMineChange: (next: boolean) => void;
}) {
  const copy = COCKPIT_COPY.queue;
  return (
    <section className="flex min-h-0 flex-col rounded-lg border border-surface-border bg-surface">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-surface-border p-3">
        <div className="min-w-0">
          <h2 className="truncate text-label font-medium">{copy.title}</h2>
          <p className="truncate text-caption text-muted-foreground">{copy.subtitle}</p>
        </div>
        <Button
          size="sm"
          variant={onlyMine ? "brand" : "outline"}
          aria-pressed={onlyMine}
          onClick={() => onOnlyMineChange(!onlyMine)}
        >
          {copy.onlyMine}
          <span className="flex items-baseline gap-1 text-caption">
            {copy.mineCount}
            <NumberFlow value={mineCount} />
          </span>
        </Button>
      </header>

      {total > loaded && (
        <p className="border-b border-surface-border px-3 py-2 text-caption text-muted-foreground">
          {copy.truncated.replace("{shown}", String(loaded)).replace("{total}", String(total))}
        </p>
      )}

      {/* Keyed by the filter: switching it swaps the whole list, so the new one
          fades in (`.animate-inbox-enter-fade` stops under reduced motion)
          instead of rows jumping in and out. */}
      <ul
        key={onlyMine ? "mine" : "all"}
        className="animate-inbox-enter-fade min-h-0 flex-1 overflow-y-auto p-2"
      >
        {rows.map((row) => {
          const selected = row.id === selectedId;
          return (
            <li key={row.id}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(row.id)}
                className={cn(
                  "flex w-full items-start gap-2 rounded-md p-2 text-left transition-colors outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
                  selected
                    ? "bg-brand/5 ring-1 ring-brand hover:bg-brand/10"
                    : "hover:bg-surface-hover",
                )}
              >
                <StatusIcon
                  status={row.status.key}
                  category={row.status.category}
                  color={row.status.color}
                  icon={row.status.icon}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-2 text-caption text-muted-foreground">
                    <span className="shrink-0">{row.identifier}</span>
                    {row.aiRunning && (
                      <span className="flex min-w-0 items-center gap-1 text-info">
                        <Bot className="size-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{copy.aiRunning}</span>
                      </span>
                    )}
                  </span>
                  <span className="truncate text-body">{row.title}</span>
                  <span className="truncate text-caption text-muted-foreground">
                    {COCKPIT_COPY.stage.names[row.stageKey]}
                    {COCKPIT_COPY.separator}
                    {row.status.label}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        {rows.length === 0 && (
          <li className="p-3 text-caption text-muted-foreground">
            {onlyMine ? copy.emptyMine : copy.empty}
          </li>
        )}
      </ul>
    </section>
  );
}
