"use client";

import type { ReactNode } from "react";

/** Neutral ink tag for stage annotations (bottleneck / longest stage).
 *
 * Neutral rather than red or a muted grey: the tag marks the stage that
 * dominates the view, not an error. The leading dot repeats the meaning
 * without relying on the background colour alone. */
export function StageTag({ children }: { children: ReactNode }) {
  return (
    <span className="ml-1.5 inline-flex items-center gap-1 rounded-full bg-primary px-1.5 py-0.5 text-caption font-medium text-primary-foreground">
      <span className="size-1 shrink-0 rounded-full bg-current" aria-hidden />
      {children}
    </span>
  );
}
