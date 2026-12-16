"use client";

import { useReducedMotion } from "@multica/core/appearance";
import { cn } from "@multica/ui/lib/utils";

/**
 * The delivery table's progress bar. A full bar is green and still; a bar with
 * work in flight breathes, because "a run is going" is the one thing on this
 * table that changes between refreshes. Under reduced motion it stays still.
 */
export function BoardCompactProgress({
  percent,
  active,
  label,
  className,
}: {
  percent: number;
  active: boolean;
  label: string;
  className?: string;
}) {
  const reduceMotion = useReducedMotion();
  const clamped = Math.min(100, Math.max(0, percent));
  const full = clamped >= 100;
  const live = active && !full && !reduceMotion;

  return (
    <span
      className={cn(
        "relative block h-1.5 w-full min-w-12 overflow-hidden rounded-full bg-border",
        className,
      )}
      role="img"
      aria-label={label}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-0 rounded-full",
          full ? "bg-success" : "bg-brand",
          live && "animate-pulse motion-reduce:animate-none",
        )}
        style={{ width: `${full ? 100 : clamped}%` }}
      />
    </span>
  );
}
