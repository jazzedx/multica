"use client";

import { useBoardsT } from "../i18n";
import type { TaskBoardFilter } from "../board-views";

const FILTER_LABEL_KEYS: Record<
  Exclude<TaskBoardFilter, "all">,
  "confirm" | "failed" | "blocked" | "running" | "queued"
> = {
  confirm: "confirm",
  failed: "failed",
  blocked: "blocked",
  running: "running",
  queued: "queued",
};

export function TaskFilterBar({
  filter,
  matchCount,
  onClear,
}: {
  filter: TaskBoardFilter;
  matchCount: number;
  onClear: () => void;
}) {
  const { t } = useBoardsT();
  if (filter === "all") return null;
  const labelKey = FILTER_LABEL_KEYS[filter];
  const label = t(($) => $.task.filter[labelKey]);

  return (
    <div className="mt-2.5 inline-flex max-w-full flex-wrap items-center gap-2 rounded-lg bg-brand/10 px-2.5 py-1.5 text-label text-brand">
      <span className="text-muted-foreground">{t(($) => $.task.filter.active_prefix)}</span>
      <span className="font-semibold text-foreground">{label}</span>
      <span className="text-muted-foreground" aria-hidden>
        ·
      </span>
      <span className="font-mono font-semibold tabular-nums text-foreground">{matchCount}</span>
      <span className="text-muted-foreground">{t(($) => $.task.filter.active_suffix)}</span>
      <button
        type="button"
        className="font-semibold text-brand underline decoration-brand/40 underline-offset-[3px] hover:opacity-80"
        onClick={onClear}
      >
        {t(($) => $.task.filter.clear)}
      </button>
    </div>
  );
}