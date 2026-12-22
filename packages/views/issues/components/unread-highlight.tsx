"use client";

import { useEffect, useState } from "react";
import { Button } from "@multica/ui/components/ui/button";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../../i18n";
import { UNREAD_HIGHLIGHT_MS, UNREAD_HIGHLIGHT_WARN_MS, unreadCountdownSeconds } from "../utils/unread-landing";

/** The light-blue unread block (VTX-242): background, hairline border and 4px left bar. */
export const unreadHighlightBackgroundClass =
  "bg-[color-mix(in_srgb,var(--card)_93%,var(--brand)_7%)]";
export const unreadHighlightFrameClass =
  "border border-brand/40 border-l-4 border-l-brand";

/** Stable props describing which unread highlight is running and how it ends. */
export interface UnreadHighlightOptions {
  /**
   * Wall-clock time (ms) the page clears the highlight, or null while the
   * countdown waits for the app to come to the foreground.
   */
  expiresAt: number | null;
  /** Clears the highlight early ("Mark as read"). */
  onDismiss: () => void;
  /** Comment ids (or a bare run's task id) that get the unread block styling. */
  ids: ReadonlySet<string>;
}

/** Display only: `useUnreadHighlight` ends the highlight. */
function useUnreadCountdown(expiresAt: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (expiresAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  const remainingMs = expiresAt === null ? UNREAD_HIGHLIGHT_MS : Math.max(0, expiresAt - now);
  const warning = remainingMs > 0 && remainingMs <= UNREAD_HIGHLIGHT_WARN_MS;
  return {
    seconds: unreadCountdownSeconds(remainingMs),
    warning,
    percent: Math.max(0, Math.min(100, (remainingMs / UNREAD_HIGHLIGHT_MS) * 100)),
  };
}

/** Divider before the first unread update: "以下为 N 条未读更新". */
export function UnreadDivider({ count, className }: { count: number; className?: string }) {
  const { t } = useT("issues");
  return (
    <div
      data-unread-divider=""
      role="separator"
      aria-label={t(($) => $.timeline.unread_updates, { count })}
      className={cn("flex items-center gap-2 pb-3 pt-1", className)}
    >
      <span aria-hidden className="h-px flex-1 bg-brand/30" />
      <span className="inline-flex items-center gap-1.5 rounded-full bg-brand px-2.5 py-1 text-caption font-medium text-brand-foreground">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-brand-foreground" />
        <span data-unread-divider-label="">{t(($) => $.timeline.unread_updates, { count })}</span>
      </span>
      <span aria-hidden className="h-px flex-1 bg-brand/30" />
    </div>
  );
}

/**
 * The unread block's top chrome: countdown pill, "Mark as read" button and
 * the "未读" corner badge. Ticks locally so the rest of the timeline never
 * re-renders per second. Rendered inside an unread block (position: relative).
 */
export function UnreadHighlightChrome({ expiresAt, onDismiss }: { expiresAt: number | null; onDismiss: () => void }) {
  const { t } = useT("issues");
  const { seconds, warning } = useUnreadCountdown(expiresAt);
  const tone = warning ? "bg-warning text-foreground" : "bg-brand text-brand-foreground";
  return (
    <div data-unread-highlight-chrome="" className="relative flex items-center gap-2 pl-3 pr-14 pt-2">
      <span
        data-unread-countdown=""
        className={cn(
          "inline-flex items-center rounded-full px-2 py-0.5 text-caption font-medium tabular-nums transition-colors duration-150 ease-ui-out motion-reduce:transition-none",
          tone,
        )}
      >
        {t(($) => $.timeline.unread_countdown, { seconds })}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-unread-mark-read=""
        className="h-6 px-2 text-caption text-muted-foreground"
        onClick={onDismiss}
      >
        {t(($) => $.actions.mark_read)}
      </Button>
      <span
        data-unread-badge=""
        className={cn(
          "absolute right-3 top-2 inline-flex items-center rounded-full px-2 py-0.5 text-micro font-medium transition-colors duration-150 ease-ui-out motion-reduce:transition-none",
          tone,
        )}
      >
        {t(($) => $.timeline.unread_badge)}
      </span>
    </div>
  );
}

/** The thin progress bar at the bottom of an unread block, shrinking with the countdown. */
export function UnreadHighlightProgress({ expiresAt }: { expiresAt: number | null }) {
  const { percent, warning } = useUnreadCountdown(expiresAt);
  return (
    <div data-unread-progress="" className="px-3 pb-2 pt-1.5">
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        className="h-1 w-full overflow-hidden rounded-full bg-brand/15"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-200 ease-linear motion-reduce:transition-none",
            warning ? "bg-warning" : "bg-brand",
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
