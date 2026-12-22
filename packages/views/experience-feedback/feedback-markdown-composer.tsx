"use client";

import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { FeedbackRichTextField } from "./feedback-rich-text-field";

/** Rounded composer shell: drawer comments attach footer actions via `footerEnd`. */
export function FeedbackMarkdownComposer({
  value,
  onChange,
  onSubmit,
  disabled,
  pending,
  footerStart,
  footerEnd,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit?: () => void;
  disabled?: boolean;
  pending?: boolean;
  footerStart?: ReactNode;
  footerEnd?: ReactNode;
  className?: string;
}) {
  const { t } = useT("issues");
  const onKeyDown = onSubmit
    ? (e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && value.trim()) {
          e.preventDefault();
          onSubmit();
        }
      }
    : undefined;

  return (
    <div className={cn("flex flex-col overflow-hidden rounded-xl border border-border bg-surface", className)}>
      <div className="px-3 pt-2">
        {footerStart ? <div className="mb-1">{footerStart}</div> : null}
        <FeedbackRichTextField
          variant="plain"
          value={value}
          onChange={onChange}
          rows={3}
          placeholder={t(($) => $.feedback_ui.editor.comment_placeholder)}
          aria-label={t(($) => $.feedback_ui.editor.comment_label)}
          disabled={disabled || pending}
          textareaClassName="max-h-32 min-h-11 w-full resize-none border-0 bg-transparent px-1 py-2 md:text-label shadow-none focus-visible:ring-0"
          onKeyDown={onKeyDown}
        />
      </div>
      {footerEnd ? (
        <div className="flex justify-end gap-2 px-3 pb-2.5 pt-1">{footerEnd}</div>
      ) : null}
    </div>
  );
}