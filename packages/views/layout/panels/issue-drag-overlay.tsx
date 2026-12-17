"use client";

import { ArrowRight, Ban } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import type { Issue } from "@multica/core/types";
import { useT } from "../../i18n";
import { ISSUE_DRAG_OVERLAY_CLASS } from "../../issues/components/drag-drop-animation";

/**
 * The issue row lifted under the pointer while dragging a task out of a
 * project list. Over a project row it shows where the task goes; anywhere the
 * row cannot be dropped it shows a blocked mark instead.
 */
export function IssueDragOverlay({ issue, targetLabel }: { issue: Issue; targetLabel: string | null }) {
  const { t } = useT("layout");
  return (
    <div
      className={cn(
        "flex w-60 cursor-grabbing items-center gap-2 rounded-lg bg-surface-raised px-2 py-[3px] text-label ring-1 ring-surface-border",
        ISSUE_DRAG_OVERLAY_CLASS,
      )}
    >
      <span className="min-w-0 flex-1 truncate">{issue.title}</span>
      {targetLabel !== null ? (
        <span className="flex shrink-0 items-center gap-1 text-caption text-muted-foreground">
          <ArrowRight aria-hidden className="size-3" />
          {targetLabel}
        </span>
      ) : (
        <span role="img" aria-label={t(($) => $.panels.work.issue_drag_blocked)} className="flex shrink-0 items-center text-destructive">
          <Ban className="size-3.5" />
        </span>
      )}
    </div>
  );
}
