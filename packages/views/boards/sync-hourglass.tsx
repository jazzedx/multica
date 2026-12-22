"use client";

import { useEffect, useState } from "react";
import { useReducedMotion } from "@multica/core/appearance";
import { cn } from "@multica/ui/lib/utils";

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * The refresh-cycle indicator: an hourglass whose sand drains over one
 * auto-refresh interval and resets when fresh data lands, so the reader can
 * see how close the next refresh is. It flips while a refresh is in flight and
 * only stops once the new data has arrived. Shared by every board's chip.
 */
export function SyncHourglass({
  durationMs,
  syncing,
  updatedAt,
}: {
  durationMs: number;
  syncing: boolean;
  updatedAt: number;
}) {
  const reduceMotion = useReducedMotion();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (reduceMotion) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [reduceMotion]);

  const progress = updatedAt > 0 ? clamp01((now - updatedAt) / durationMs) : 0;
  const top = 1 - progress;
  const bottom = progress;

  return (
    <svg
      viewBox="0 0 24 24"
      className={cn(
        "size-3.5 shrink-0 text-muted-foreground",
        syncing && !reduceMotion && "animate-spin motion-reduce:animate-none",
      )}
      aria-hidden="true"
    >
      <defs>
        <clipPath id="multica-sand-top-clip">
          <path d="M7 2.75v2.6c0 1.45.65 2.8 1.8 3.7L12 12l3.2-2.95A4.75 4.75 0 0 0 17 5.35v-2.6Z" />
        </clipPath>
        <clipPath id="multica-sand-bottom-clip">
          <path d="M7 21.25v-2.6c0-1.45.65-2.8 1.8-3.7L12 12l3.2 2.95A4.75 4.75 0 0 1 17 18.65v2.6Z" />
        </clipPath>
      </defs>
      {/* glass outline */}
      <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <path d="M5.5 2.75h13" />
        <path d="M5.5 21.25h13" />
        <path d="M7 2.75v2.6c0 1.45.65 2.8 1.8 3.7L12 12l3.2-2.95A4.75 4.75 0 0 0 17 5.35v-2.6" />
        <path d="M7 21.25v-2.6c0-1.45.65-2.8 1.8-3.7L12 12l3.2 2.95A4.75 4.75 0 0 1 17 18.65v2.6" />
      </g>
      <g className="text-warning">
        <line x1="12" y1="12" x2="12" y2="20.5" stroke="currentColor" strokeWidth="1" opacity="0.6" />
        <g clipPath="url(#multica-sand-top-clip)">
          <rect
            x="7" y="2.75" width="10" height="9.25" fill="currentColor"
            style={{ transformBox: "fill-box", transformOrigin: "50% 100%", transform: `scaleY(${top})` }}
          />
        </g>
        <g clipPath="url(#multica-sand-bottom-clip)">
          <rect
            x="7" y="12" width="10" height="9.25" fill="currentColor"
            style={{ transformBox: "fill-box", transformOrigin: "50% 100%", transform: `scaleY(${bottom})` }}
          />
        </g>
      </g>
    </svg>
  );
}
