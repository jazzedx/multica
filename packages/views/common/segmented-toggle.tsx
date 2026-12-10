"use client";

import { useId, type ReactNode } from "react";
import { motion } from "motion/react";
import { useReducedMotion } from "@multica/core/appearance";
import { UI_INDICATOR_SPRING } from "@multica/ui/lib/motion";
import { cn } from "@multica/ui/lib/utils";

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
  /** `board` matches协作看板页头与统计粒度条（描边轨道 + 24px 高）。 */
  size?: "default" | "board";
  /** Optional caption inside the track (e.g. 汇总粒度). */
  label?: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  const indicatorId = useId();
  const prefersReducedMotion = useReducedMotion();
  const transition = prefersReducedMotion ? { duration: 0 } : UI_INDICATOR_SPRING;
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
          isBoard ? "rounded-[7px]" : "rounded-sm",
          buttonSize,
          active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
      >
        {active && (
          <motion.span
            layoutId={indicatorId}
            transition={transition}
            aria-hidden="true"
            data-slot="segmented-toggle-indicator"
            className={cn(
              "pointer-events-none absolute inset-0 bg-background shadow-sm",
              isBoard ? "rounded-[7px]" : "rounded-sm",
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
    return (
      <div
        className={cn(
          "inline-flex max-w-full shrink-0 items-center gap-0.5 rounded-[9px] border border-border bg-muted p-0.5",
          className,
        )}
        role={label ? undefined : "group"}
        aria-label={label ? undefined : ariaLabel}
      >
        {label ? (
          <span className="shrink-0 pl-2 pr-0.5 text-caption text-muted-foreground">{label}</span>
        ) : null}
        <div
          className="grid auto-cols-fr grid-flow-col gap-0.5"
          role={label ? "group" : undefined}
          aria-label={label ? ariaLabel : undefined}
        >
          {buttons}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn("grid auto-cols-fr grid-flow-col gap-1 rounded-md bg-muted p-1", className)}
      role="group"
      aria-label={ariaLabel}
    >
      {buttons}
    </div>
  );
}
