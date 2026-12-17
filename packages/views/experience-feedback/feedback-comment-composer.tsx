"use client";

import { useT } from "../i18n";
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
  const { t } = useT("issues");
  return (
    <div className="shrink-0 border-t border-border bg-page-canvas px-5 pb-4 pt-3">
      <span className="sr-only">{t(($) => $.feedback_board.comment)}</span>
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
            {t(($) => $.feedback_board.send)}
          </Button>
        }
      />
    </div>
  );
}