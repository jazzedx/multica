"use client";

import { useId, type ReactNode } from "react";
import { motion } from "motion/react";
import { useReducedMotion } from "@multica/core/appearance";
import { UI_EASE_OUT } from "@multica/ui/lib/motion";
import { cn } from "@multica/ui/lib/utils";

/** The indicator glides to its new option with a short ease-out, never a spring. */
const INDICATOR_TRANSITION = { duration: 0.16, ease: UI_EASE_OUT } as const;

/** Shared button metrics for board toolbars (task / pipeline / ops). */
export const SEGMENTED_TOGGLE_BOARD_BUTTON_CLASS =
  "h-6 min-h-6 px-2.5 text-caption leading-4";

/** A pill-button group for picking between mutually exclusive modes: the active
 *  option lifts to the background, the rest stay muted. One control for every
 *  either/or, so switching mode always looks and works the same wherever it
 *  appears. */
export function SegmentedToggle<T extends string>({
  value,
  options,
  onChange,
  buttonClassName,
  size = "default",
  label,
  className,
  "aria-label": ariaLabel,
}: {
  value: T;
  options: ReadonlyArray<readonly [T, ReactNode]>;
  onChange: (value: T) => void;
  /** Overrides sizing from `size`. */
  buttonClassName?: string;
  /** `board` matches the boards page header and stat-granularity bars (bordered track, 24px tall). */
  size?: "default" | "board";
  /** Optional caption shown before the track (e.g. the aggregation granularity). */
  label?: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  const indicatorId = useId();
  const labelId = useId();
  const prefersReducedMotion = useReducedMotion();
  const transition = prefersReducedMotion ? { duration: 0 } : INDICATOR_TRANSITION;
  const isBoard = size === "board";
  const buttonSize =
    buttonClassName ??
    (isBoard ? SEGMENTED_TOGGLE_BOARD_BUTTON_CLASS : "px-2 py-1 text-caption");

  const buttons = options.map(([key, optionLabel]) => {
    const active = value === key;
    return (
      <button
        key={key}
        type="button"
        aria-pressed={active}
        onClick={() => {
          if (key !== value) onChange(key);
        }}
        className={cn(
          "relative font-medium transition-colors",
          isBoard ? "rounded-md" : "rounded-sm",
          buttonSize,
          active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
      >
        {active && (
          <motion.span
            layoutId={indicatorId}
            transition={transition}
            aria-hidden="true"
            data-mc="segmented-toggle-indicator"
            data-slot="segmented-toggle-indicator"
            className={cn(
              "pointer-events-none absolute inset-0 bg-background shadow-surface",
              isBoard ? "rounded-md" : "rounded-sm",
            )}
          />
        )}
        <span className="relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
          {optionLabel}
        </span>
      </button>
    );
  });

  if (isBoard) {
    const track = (
      <div
        data-mc="segmented-toggle"
        className={cn(
          "inline-flex max-w-full min-w-0 flex-1 items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5",
        )}
        role="group"
        aria-label={label ? undefined : ariaLabel}
        aria-labelledby={label ? labelId : undefined}
      >
        {/* Columns never shrink below their label, so a stretched track on a
            narrow screen keeps every option readable instead of clipping it. */}
        <div className="grid auto-cols-[minmax(max-content,1fr)] grid-flow-col gap-0.5">{buttons}</div>
      </div>
    );

    if (label) {
      return (
        <div className={cn("flex max-w-full flex-wrap items-center gap-2", className)}>
          <span id={labelId} className="shrink-0 text-caption text-muted-foreground">
            {label}
          </span>
          {track}
        </div>
      );
    }

    return (
      <div className={cn("inline-flex max-w-full shrink-0", className)}>
        {track}
      </div>
    );
  }

  return (
    <div
      data-mc="segmented-toggle"
      className={cn("grid auto-cols-fr grid-flow-col gap-1 rounded-md bg-muted p-1", className)}
      role="group"
      aria-label={ariaLabel}
    >
      {buttons}
    </div>
  );
}
