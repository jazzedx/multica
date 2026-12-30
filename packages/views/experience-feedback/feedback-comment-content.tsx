"use client";

import type { Attachment } from "@multica/core/types";
import { RichContent } from "../rich-content";

/** Read-only comment body (markdown + inline images). */
export function FeedbackCommentContent({
  content,
  attachments,
}: {
  content: string;
  attachments?: Attachment[];
}) {
  return (
    <RichContent
      content={content}
      attachments={attachments}
      density="compact"
      phase="settled"
      className="rich-content-compact max-w-none text-foreground [&_img]:max-h-64 [&_img]:rounded-md"
    />
  );
}
