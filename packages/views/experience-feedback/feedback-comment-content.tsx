"use client";

import { RichContent } from "../rich-content";

/** Read-only comment body (markdown + inline images). */
export function FeedbackCommentContent({ content }: { content: string }) {
  return (
    <RichContent
      content={content}
      density="compact"
      phase="settled"
      className="rich-content-compact max-w-none text-foreground [&_img]:max-h-64 [&_img]:rounded-md"
    />
  );
}