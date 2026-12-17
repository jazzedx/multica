"use client";

import { useT } from "../i18n";
import type { ExperienceFeedbackComment } from "@multica/core/experience-feedback/types";
import { cn } from "@multica/ui/lib/utils";
import { RelativeTime } from "../common/relative-time";
import { FeedbackCommentContent } from "./feedback-comment-content";

export function FeedbackCommentThread({
  comments,
  reporterUserId,
}: {
  comments: readonly ExperienceFeedbackComment[];
  reporterUserId: string;
}) {
  const { t } = useT("issues");
  if (comments.length === 0) {
    return <p className="m-0 text-caption text-muted-foreground">{t(($) => $.feedback_board.empty_comments)}</p>;
  }

  return (
    <div className="flex flex-col gap-2.5 pb-1">
      {comments.map((c) => {
        const isReporter = c.author_type === "member" && c.author_id === reporterUserId;
        return (
          <article
            key={c.id}
            className={cn(
              "box-border w-fit max-w-[75%] rounded-lg border px-3 py-2.5 text-body-sm leading-normal",
              isReporter
                ? "self-start border-border bg-page-canvas rounded-bl-sm"
                : "self-end border-brand/20 bg-surface rounded-br-sm",
            )}
          >
            <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-caption font-semibold text-foreground">
                {c.author_name?.trim() || c.author_id}
              </span>
              <RelativeTime value={c.created_at} className="text-[11px] text-faint-foreground" />
            </div>
            <div className="text-foreground">
              <FeedbackCommentContent content={c.content} />
            </div>
          </article>
        );
      })}
    </div>
  );
}