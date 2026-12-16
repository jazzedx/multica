"use client";

import { Button } from "@multica/ui/components/ui/button";
import { FeedbackMarkdownComposer } from "./feedback-markdown-composer";

export function FeedbackCommentComposer({
  value,
  onChange,
  onSubmit,
  disabled,
  pending,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  pending?: boolean;
}) {
  return (
    <div className="shrink-0 border-t border-border bg-page-canvas px-5 pb-4 pt-3">
      <span className="sr-only">发表评论</span>
      <FeedbackMarkdownComposer
        value={value}
        onChange={onChange}
        onSubmit={onSubmit}
        disabled={disabled}
        pending={pending}
        footerEnd={
          <Button
            type="button"
            size="sm"
            disabled={disabled || pending || !value.trim()}
            onClick={onSubmit}
          >
            发送
          </Button>
        }
      />
    </div>
  );
}