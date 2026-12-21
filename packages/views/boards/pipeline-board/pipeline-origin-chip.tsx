"use client";

import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import { displayOrigin, type DisplayOrigin, type PipelineOrigin } from "./pipeline-board-model";
import { ORIGIN_STYLE, type OriginFilter } from "./pipeline-origin";

/** Small coloured chip naming how a commit was produced; "—" when unclassified. */
export function PipelineOriginChip({ origin }: { origin: PipelineOrigin | null }) {
  const { t } = useBoardsT();
  if (!origin) return <span className="text-muted-foreground">—</span>;
  const display = displayOrigin(origin);
  return (
    <span
      className={cn(
        "inline-flex h-[18px] max-w-full items-center gap-1 rounded-md px-1.5 text-caption",
        ORIGIN_STYLE[display].chip,
      )}
    >
      <span className={cn("size-1.5 shrink-0 rounded-full", ORIGIN_STYLE[display].bar)} aria-hidden />
      <span className="truncate">{t(($) => $.pipeline.origin[display])}</span>
    </span>
  );
}

/** Legend swatch: the same chip without a background, for the chart legend. */
export function PipelineOriginLegend({ origin }: { origin: DisplayOrigin }) {
  const { t } = useBoardsT();
  return (
    <span className="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
      <span className={cn("size-2 shrink-0 rounded-sm", ORIGIN_STYLE[origin].bar)} aria-hidden />
      {t(($) => $.pipeline.origin[origin])}
    </span>
  );
}

/** Filter chip that doubles as the legend; the count hides when unknown. */
export function PipelineOriginFilterChip({
  filter,
  count,
  pressed,
  onClick,
}: {
  filter: OriginFilter;
  count: number | null;
  pressed: boolean;
  onClick: () => void;
}) {
  const { t } = useBoardsT();
  const origin = filter === "all" ? null : filter;
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-md border px-2.5 text-caption font-medium transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
        pressed ? "border-foreground/20 bg-surface-hover text-foreground" : "border-border bg-card text-muted-foreground",
      )}
    >
      {origin ? (
        <span className={cn("size-2 shrink-0 rounded-sm", ORIGIN_STYLE[origin].bar)} aria-hidden />
      ) : null}
      {filter === "all" ? t(($) => $.pipeline.origin_all) : t(($) => $.pipeline.origin[filter])}
      {count != null ? (
        <span className="font-mono tabular-nums text-muted-foreground">{count}</span>
      ) : null}
    </button>
  );
}
