"use client";

import { useT } from "../i18n";
import type { ExperienceFeedbackComment } from "@multica/core/experience-feedback/types";
import {
  orderStandaloneAttachments,
  selectStandaloneAttachments,
} from "@multica/core/attachments/image-sequence";
import { cn } from "@multica/ui/lib/utils";
import { RelativeTime } from "../common/relative-time";
import {
  Attachment,
  AttachmentDownloadProvider,
  ImageThumbnailsProvider,
} from "../editor";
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
    <div className="flex flex-col gap-2 pb-1">
      {comments.map((c) => {
        const isReporter = c.author_type === "member" && c.author_id === reporterUserId;
        const attachments = c.attachments ?? [];
        // Images already embedded in the markdown render inline; only the
        // ones outside the body (e.g. an image-only comment) need thumbnails.
        const standalone = orderStandaloneAttachments(
          selectStandaloneAttachments(c.content, attachments),
        );
        return (
          <article
            key={c.id}
            className={cn(
              "box-border w-fit max-w-[75%] rounded-lg border px-3 py-2 text-label leading-normal",
              isReporter
                ? "self-start border-border bg-page-canvas rounded-bl-sm"
                : "self-end border-brand/20 bg-surface rounded-br-sm",
            )}
          >
            <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-caption font-medium text-foreground">
                {c.author_name?.trim() || c.author_id}
              </span>
              <RelativeTime value={c.created_at} className="text-micro text-muted-foreground" />
            </div>
            {c.content.trim() ? (
              <div className="text-foreground">
                <FeedbackCommentContent content={c.content} attachments={attachments} />
              </div>
            ) : null}
            {standalone.length > 0 ? (
              <AttachmentDownloadProvider attachments={attachments}>
                <ImageThumbnailsProvider enabled>
                  <div
                    data-feedback-comment-images
                    className={cn(
                      "flex max-w-full flex-wrap items-start gap-2",
                      c.content.trim() && "mt-2",
                    )}
                  >
                    {standalone.map((a) => (
                      <Attachment
                        key={a.id}
                        attachment={{ kind: "record", attachment: a }}
                        layout="card"
                        className="max-w-full [&_.image-content]:!max-h-48"
                      />
                    ))}
                  </div>
                </ImageThumbnailsProvider>
              </AttachmentDownloadProvider>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}
