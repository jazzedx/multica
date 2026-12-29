"use client";

import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { MessageSquare } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";

/**
 * 评论数量 cell: a count bubble that opens the feedback's comments tab.
 * Zero stays clickable — the comments tab is also where a comment is written.
 */
export function FeedbackCommentCountCell({
  row,
  onOpenComments,
  className,
}: {
  row: ExperienceFeedbackListItem;
  onOpenComments?: (row: ExperienceFeedbackListItem) => void;
  className?: string;
}) {
  const { t } = useT("issues");
  const count = row.comment_count ?? 0;
  const label = t(($) => $.feedback_ui.list.open_comments, { n: count });
  const tone =
    count > 0
      ? "border-border bg-muted text-foreground hover:bg-surface-hover"
      : "border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground";
  const body = (
    <>
      <MessageSquare className="size-3 shrink-0" aria-hidden />
      <span className="tabular-nums">{count}</span>
    </>
  );
  if (!onOpenComments) {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption",
          tone,
          className,
        )}
      >
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onOpenComments(row);
      }}
      className={cn(
        // eslint-disable-next-line no-restricted-syntax -- count chip: a named exception, counts stay round
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption transition-colors focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring",
        tone,
        className,
      )}
    >
      {body}
    </button>
  );
}
