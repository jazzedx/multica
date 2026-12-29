"use client";

import type { ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useReducedMotion } from "@multica/core/appearance";
import { ArrowDown, ArrowUp } from "@multica/ui/icons";
import { Button } from "@multica/ui/components/ui/button";
import { UI_EASE_IN, UI_EASE_OUT, UI_MOTION_DURATION } from "@multica/ui/lib/motion";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";

/**
 * What floats over the end of the timeline, centered just above the composer:
 * the waiting hint and/or the single scroll button. Takes no layout so the
 * reading column never shifts when it appears or leaves.
 */
export function ComposerDock({
  question,
  questionSlot,
  jump,
  className,
}: {
  question?: ReactNode;
  /** Self-contained animated question pill slot that owns its own `AnimatePresence`. */
  questionSlot?: ReactNode;
  jump: ReactNode;
  /** Where the row sits: over the sticky composer, or pinned to the viewport bottom. */
  className: string;
}) {
  return (
    <div
      data-composer-dock=""
      className={cn(
        "pointer-events-none absolute inset-x-0 flex min-h-8 items-center justify-center gap-2 px-4",
        className,
      )}
    >
      {questionSlot}
      <AnimatePresence initial={false}>
        {question}
        {jump}
      </AnimatePresence>
    </div>
  );
}

/** Compact waiting states that share the island with the scroll button. */
export type IslandWaitingState = "loading" | "processing";

const WAITING_DOTS = [0, 1, 2];

/**
 * The centered floating island above the composer (VTX-242, VTX-333):
 *  - alone, the waiting pill says the agent is working ("dynamic island" while
 *    running), with no scroll action;
 *  - alone, the scroll button is the dark `↓ Jump to latest` pill off the
 *    bottom or the light `↑ Back to top` pill at the bottom;
 *  - together, both merge into one capsule so the waiting bubble and the jump
 *    label read as one element rather than two disconnected pills.
 */
export function IssueTimelineIsland({
  waiting,
  jumpVisible,
  onClick,
  label,
  atBottomLabel,
  atBottom = false,
  count = 0,
  unreadCount = 0,
  animateEnter = true,
}: {
  waiting: IslandWaitingState | null;
  jumpVisible: boolean;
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
  const { t } = useT("issues");
  const reduceMotion = useReducedMotion();
  const isPresent = useIsPresent();
  const skipEnter = reduceMotion || !animateEnter;
  const showWaiting = waiting !== null;
  const showJump = jumpVisible;
  const merged = showWaiting && showJump;
  // The dark (off-bottom) capsule is emphasized; once at the bottom it turns
  // into the light "Back to top" capsule.
  const dark = showJump && !atBottom;
  const jumpText = atBottom ? atBottomLabel : label;
  const hasNew = count > 0 && !atBottom;
  const hasUnread = unreadCount > 0 && !atBottom;

  const waitingContent = showWaiting ? (
    <span
      data-issue-waiting-float={waiting}
      role="status"
      aria-live="polite"
      className={cn(
        "flex shrink-0 items-center gap-2 whitespace-nowrap text-label",
        merged
          ? dark ? "pl-3 text-background/85" : "pl-3 text-muted-foreground"
          : "text-muted-foreground",
      )}
    >
      <span className="inline-flex shrink-0 items-center gap-1" aria-hidden="true" data-waiting-dots>
        {WAITING_DOTS.map((index) => (
          <span
            key={index}
            className="size-1.5 rounded-full bg-brand motion-safe:animate-[issue-waiting-dot_1.2s_ease-in-out_infinite] motion-reduce:animate-none"
            style={{ animationDelay: `${index * 160}ms` }}
          />
        ))}
      </span>
      <span className="min-w-0 break-words">
        {waiting === "loading"
          ? t(($) => $.timeline.waiting_loading)
          : t(($) => $.timeline.waiting_processing)}
      </span>
    </span>
  ) : null;

  const jumpButton = showJump ? (
    <button
      type="button"
      data-jump-direction={atBottom ? "top" : "latest"}
      aria-label={jumpText}
      onClick={onClick}
      className={cn(
        // eslint-disable-next-line no-restricted-syntax -- floating timeline island / Jump-to-latest pill (VTX-242, VTX-333)
        "pointer-events-auto flex shrink-0 items-center gap-1.5 rounded-full text-caption font-medium transition-colors duration-150 ease-ui-out motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        merged ? "h-8 px-3" : "h-8 px-3 shadow-floating",
        merged
          ? dark
            ? "text-background hover:bg-background/15 hover:text-background"
            : "text-foreground hover:bg-muted hover:text-foreground"
          : dark
            // The dark pill must keep its light label on hover; without this the
            // generic outline-button hover text (foreground) paints dark-on-dark.
            ? "border border-foreground bg-foreground text-background hover:bg-foreground/90 hover:text-background dark:border-foreground dark:bg-foreground dark:text-background dark:hover:bg-foreground/90 dark:hover:text-background"
            : "border border-surface-border bg-card text-foreground hover:bg-muted hover:text-foreground dark:border-surface-border dark:bg-card dark:hover:bg-muted",
      )}
    >
      {hasNew && (
        <span
          data-jump-new-pill=""
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-brand"
        />
      )}
      {hasUnread && (
        <span
          data-jump-unread-count=""
          aria-hidden="true"
          className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-micro font-medium tabular-nums text-brand-foreground"
        >
          {unreadCount}
        </span>
      )}
      {atBottom ? <ArrowUp className="size-3.5 shrink-0" /> : <ArrowDown className="size-3.5 shrink-0" />}
      <span data-jump-label="">{jumpText}</span>
    </button>
  ) : null;

  const capsule = merged ? (
    <div
      data-issue-island="merged"
      className={cn(
        "pointer-events-auto flex h-8 max-w-full items-center rounded-full border shadow-floating backdrop-blur-sm",
        dark ? "border-foreground bg-foreground text-background" : "border-surface-border bg-card text-foreground",
      )}
    >
      {waitingContent}
      <span
        aria-hidden="true"
        className={cn("mx-1 h-4 w-px shrink-0", dark ? "bg-background/20" : "bg-border")}
      />
      {jumpButton}
    </div>
  ) : showWaiting ? (
    <div
      data-issue-island="waiting"
      className="pointer-events-none flex h-8 max-w-full items-center rounded-full border border-surface-border bg-surface/90 px-4 shadow-surface backdrop-blur-sm"
    >
      {waitingContent}
    </div>
  ) : (
    jumpButton
  );

  return (
    <motion.div
      data-issue-island-present={merged ? "merged" : showWaiting ? "waiting" : "jump"}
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
      className="pointer-events-none flex max-w-full justify-center"
    >
      {capsule}
    </motion.div>
  );
}

/**
 * Standalone scroll button kept for callers that do not have a waiting hint;
 * renders the same island with no waiting segment.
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
  return (
    <IssueTimelineIsland
      waiting={null}
      jumpVisible
      onClick={onClick}
      label={label}
      atBottomLabel={atBottomLabel}
      atBottom={atBottom}
      count={count}
      unreadCount={unreadCount}
      animateEnter={animateEnter}
    />
  );
}

/**
 * Offscreen open agent question jump pill (MUL-11773). Appears in the composer
 * dock only while an unanswered question card is scrolled out of the viewport,
 * keeping the issue header uncluttered and staying hidden while the card is on
 * screen.
 */
export function OpenQuestionDockPill({
  direction,
  label,
  actionLabel,
  onClick,
  animateEnter = true,
}: {
  direction: "above" | "below";
  label: string;
  actionLabel: string;
  onClick: () => void;
  /** Skip entrance slide/fade when appearing from initial mount layout measurement. */
  animateEnter?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const isPresent = useIsPresent();
  const skipEnter = reduceMotion || !animateEnter;
  const DirectionIcon = direction === "above" ? ArrowUp : ArrowDown;

  return (
    <motion.div
      data-question-animate-enter={animateEnter ? "true" : "false"}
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
      className="pointer-events-none min-w-0 max-w-full"
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="issue-question-dock-pill"
        data-direction={direction}
        onClick={onClick}
        className={cn(
          "rounded-lg bg-background shadow-menu dark:bg-background dark:hover:bg-muted",
          "pointer-events-auto h-8 max-w-full gap-2 px-3 text-caption font-normal text-muted-foreground",
        )}
      >
        <DirectionIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-brand" />
        <span className="min-w-0 truncate text-foreground">{label}</span>
        <span aria-hidden="true" className="hidden shrink-0 text-faint-foreground sm:inline">·</span>
        <span className="hidden shrink-0 font-medium text-brand sm:inline">{actionLabel}</span>
      </Button>
    </motion.div>
  );
}
