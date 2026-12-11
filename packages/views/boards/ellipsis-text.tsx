"use client";

import type { ReactNode } from "react";
import { TruncatedTooltip } from "@multica/ui/components/common/truncated-tooltip";
import { cn } from "@multica/ui/lib/utils";

/**
 * One line of text inside a fixed-width box: it ends in an ellipsis when the
 * box is too narrow, and hovering (or focusing) it reveals the whole value.
 *
 * Board panels pin widths on their filter controls, list rows, and table
 * cells, so the same rule applies wherever text can outgrow its container —
 * use this instead of a bare `truncate` so nothing is silently lost.
 */
export function EllipsisText({
  content,
  className,
  children,
}: {
  /** Full text revealed on hover; defaults to the rendered children. */
  content: ReactNode;
  /** Layout classes for the text box (e.g. `flex-1`); truncation is built in. */
  className?: string;
  children?: ReactNode;
}) {
  return (
    <TruncatedTooltip content={content}>
      <span className={cn("block min-w-0 truncate", className)}>{children ?? content}</span>
    </TruncatedTooltip>
  );
}
