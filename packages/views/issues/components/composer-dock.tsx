"use client";

import type { ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useReducedMotion } from "@multica/core/appearance";
import { ArrowDown, ArrowUp } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { UI_EASE_IN, UI_EASE_OUT, UI_MOTION_DURATION } from "@multica/ui/lib/motion";
import { cn } from "@multica/ui/lib/utils";

/**
 * The single floating scroll button, pinned to the bottom-right of the issue
 * timeline (VTX-242). It takes no layout, so the reading column never shifts.
 */
export function ComposerDock({
  jump,
  className,
}: {
  jump: ReactNode;
  /** Where the row sits: over the sticky composer, or pinned to the viewport bottom. */
  className: string;
}) {
  return (
    <div
      data-composer-dock=""
      className={cn(
        "pointer-events-none absolute inset-x-0 flex min-h-8 items-center justify-end px-4",
        className,
      )}
    >
      <AnimatePresence initial={false}>{jump}</AnimatePresence>
    </div>
  );
}

/**
 * One button, two states (VTX-242):
 *  - not at the bottom: dark `↓ Jump to latest` — scrolls to the newest entry;
 *  - at the bottom: light `↑ Back to top` — scrolls back to the top.
 * Carries a small unread count while an unread highlight is still running.
 */
export function JumpToLatestButton({
  onClick,
  label,
  atBottomLabel,
  atBottom = false,
  count = 0,
  unreadCount = 0,
  animateEnter = true,
}: {
  onClick: () => void;
  label: string;
  /** Label for the at-bottom state ("Back to top"). */
  atBottomLabel: string;
  atBottom?: boolean;
  /** Comments that arrived while the reader was away; `label` counts them too. */
  count?: number;
  /** Unread updates the issue opened with, shown as a badge while highlighting. */
  unreadCount?: number;
  /** Skip entrance slide/fade when appearing from initial mount layout measurement. */
  animateEnter?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const isPresent = useIsPresent();
  const skipEnter = reduceMotion || !animateEnter;
  const hasNew = count > 0 && !atBottom;
  const text = atBottom ? atBottomLabel : label;

  return (
    <motion.div
      data-jump-animate-enter={animateEnter ? "true" : "false"}
      inert={!isPresent || undefined}
      initial={skipEnter ? false : { opacity: 0, y: 8, scale: 0.92 }}
      animate={{
        opacity: 1,
        y: 0,
        scale: 1,
        transition: { duration: skipEnter ? 0 : UI_MOTION_DURATION.fast, ease: UI_EASE_OUT },
      }}
      exit={
        reduceMotion
          ? { opacity: 0, transition: { duration: 0 } }
          : {
              opacity: 0,
              y: 6,
              scale: 0.92,
              transition: { duration: UI_MOTION_DURATION.micro, ease: UI_EASE_IN },
            }
      }
      className="pointer-events-none"
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-jump-direction={atBottom ? "top" : "latest"}
        aria-label={text}
        onClick={onClick}
        className={cn(
          // eslint-disable-next-line no-restricted-syntax -- floating Jump-to-latest / Back-to-top pill (VTX-242)
          "pointer-events-auto h-8 gap-1.5 rounded-full px-3 text-caption font-medium shadow-floating transition-colors duration-150 ease-ui-out motion-reduce:transition-none",
          atBottom
            ? "border-surface-border bg-card text-foreground hover:bg-muted dark:border-surface-border dark:bg-card dark:hover:bg-muted"
            : "border-foreground bg-foreground text-background hover:bg-foreground/90 dark:border-foreground dark:bg-foreground dark:text-background dark:hover:bg-foreground/90",
        )}
      >
        {hasNew && (
          <span
            data-jump-new-pill=""
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-brand"
          />
        )}
        {!atBottom && unreadCount > 0 && (
          <span
            data-jump-unread-count=""
            aria-hidden="true"
            className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-micro font-semibold tabular-nums text-brand-foreground"
          >
            {unreadCount}
          </span>
        )}
        {atBottom ? <ArrowUp className="size-3.5 shrink-0" /> : <ArrowDown className="size-3.5 shrink-0" />}
        <span data-jump-label="">{text}</span>
      </Button>
    </motion.div>
  );
}
