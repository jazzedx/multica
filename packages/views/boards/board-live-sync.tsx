"use client";

import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "@multica/core/appearance";
import { cn } from "@multica/ui/lib/utils";
import {
  BOARD_AUTO_REFRESH_MS,
  autoRefreshDue,
  autoRefreshProgress,
} from "./board-auto-refresh";
import type { BoardView } from "./board-views";
import { useBoardsT } from "./i18n";
import { useLocale } from "../i18n/use-locale";

export { BOARD_AUTO_REFRESH_MS };

export type BoardLiveSyncProps = {
  variant: BoardView;
  layout?: "title" | "toolbar";
  updatedAt: number;
  syncing: boolean;
  onRefresh: () => void;
  autoRefresh?: boolean;
};

const TICK_MS = 250;

export function BoardLiveSync({
  variant,
  layout = "title",
  updatedAt,
  syncing,
  onRefresh,
  autoRefresh = true,
}: BoardLiveSyncProps) {
  const { t } = useBoardsT();
  const locale = useLocale();
  const reduceMotion = useReducedMotion();
  const [now, setNow] = useState(() => Date.now());
  const autoRefreshStarted = useRef(false);
  const intervalMinutes = String(Math.round(BOARD_AUTO_REFRESH_MS / 60_000));

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    autoRefreshStarted.current = false;
  }, [updatedAt]);

  useEffect(() => {
    if (!autoRefresh || syncing || updatedAt <= 0) return;
    if (!autoRefreshDue(updatedAt, now, BOARD_AUTO_REFRESH_MS)) return;
    if (autoRefreshStarted.current) return;
    autoRefreshStarted.current = true;
    onRefresh();
  }, [autoRefresh, now, onRefresh, syncing, updatedAt]);

  const progress =
    updatedAt > 0 ? autoRefreshProgress(updatedAt, now, BOARD_AUTO_REFRESH_MS) : 0;
  const showProgressBar = updatedAt > 0;

  // Every board's copy lives under its own key, so a new board names itself in
  // the bundle instead of borrowing another board's wording.
  const syncKey = variant;

  const hint = t(($) => $[syncKey].sync_auto_hint, { minutes: intervalMinutes });

  const label = (() => {
    if (syncing) {
      return t(($) => $[syncKey].sync_refreshing);
    }
    if (updatedAt <= 0) {
      return t(($) => $[syncKey].sync_pending);
    }
    const seconds = Math.floor((now - updatedAt) / 1000);
    if (seconds < 45) {
      return t(($) => $[syncKey].sync_just_now);
    }
    if (seconds < 3600) {
      const minutes = Math.max(1, Math.floor(seconds / 60));
      return t(($) => $[syncKey].sync_ago, { time: String(minutes) });
    }
    const clock = new Date(updatedAt).toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
    return t(($) => $[syncKey].sync_at, { time: clock });
  })();

  const titleLayout = layout === "title";

  return (
    <button
      type="button"
      onClick={() => onRefresh()}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-caption font-normal text-muted-foreground transition-colors hover:text-foreground",
        titleLayout
          ? "h-6 rounded-md px-1.5 hover:bg-surface-hover"
          : "h-7 rounded-full px-2.5 hover:bg-surface-hover hover:text-foreground",
        syncing && "pointer-events-none opacity-80",
      )}
      aria-live="polite"
      aria-busy={syncing}
      aria-label={titleLayout ? (syncing ? label : `${label}. ${hint}`) : undefined}
      title={hint}
    >
      <span
        className={cn(
          "relative size-2 shrink-0 rounded-full bg-success",
          !reduceMotion &&
            !syncing &&
            "after:absolute after:inset-[-3px] after:animate-pulse after:rounded-full after:border after:border-success/50 after:content-['']",
          syncing && "animate-pulse bg-brand",
        )}
        aria-hidden="true"
      />
      <span className={cn(titleLayout && "hidden sm:inline")}>{label}</span>
      {showProgressBar ? (
        <span
          className={cn(
            "relative block h-0.5 shrink-0 overflow-hidden rounded-full bg-border",
            titleLayout ? "w-8" : "w-10",
          )}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          aria-label={hint}
        >
          <span
            className={cn(
              "absolute inset-y-0 left-0 min-w-px rounded-full bg-muted-foreground",
              syncing && !reduceMotion && "animate-pulse",
            )}
            style={{ width: `${Math.max(syncing ? 100 : progress * 100, 0)}%` }}
          />
        </span>
      ) : null}
    </button>
  );
}