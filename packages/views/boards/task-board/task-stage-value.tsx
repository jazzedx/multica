"use client";

import type { ReactNode } from "react";
import { cn } from "@multica/ui/lib/utils";
import { useBoardsT } from "../i18n";
import type { ValueTone } from "./task-stage-data";

/** A numeric cell coloured by where it sits against its column average.
 *
 * The arrow carries the direction next to the colour, so the comparison is
 * readable without colour vision. `near` (exactly at the average) stays in
 * the cell's neutral colour. */
export function ToneValue({
  tone,
  children,
  className,
}: {
  tone: ValueTone | null;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useBoardsT();
  if (!tone || tone === "near") return <span className={className}>{children}</span>;
  const above = tone === "above";
  return (
    <span
      className={cn("inline-flex items-center justify-end gap-0.5", above ? "text-value-above-fg" : "text-value-below-fg", className)}
      title={t(($) => (above ? $.task.stats.value_above_avg : $.task.stats.value_below_avg))}
    >
      <span aria-hidden>{above ? "↑" : "↓"}</span>
      {children}
    </span>
  );
}
