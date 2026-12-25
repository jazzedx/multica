"use client";

import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { memberListOptions } from "@multica/core/workspace/queries";
import { useCurrentWorkspace } from "@multica/core/paths";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { Button } from "@multica/ui/components/ui/button";
import { ContentEditor, type ContentEditorRef } from "../editor";

/**
 * Comment composer for an experience feedback ticket. Rich text with a
 * people-only `@` picker: mentioning a workspace member links to their
 * profile and notifies them, so they can follow the ticket.
 */
export function FeedbackCommentComposer({
  value,
  onChange,
  onSubmit,
  disabled,
  pending,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: (content: string) => void;
  disabled?: boolean;
  pending?: boolean;
}) {
  const { t } = useT("issues");
  const editorRef = useRef<ContentEditorRef>(null);
  const workspace = useCurrentWorkspace();
  // The @ picker reads the member list from the query cache; make sure it is
  // loaded even when the feedback page is opened directly.
  useQuery({ ...memberListOptions(workspace?.id ?? ""), enabled: !!workspace?.id });

  const submit = () => {
    if (disabled || pending) return;
    // Read the live document: a keystroke may still be inside the editor's
    // update debounce when the button is clicked.
    const content = (editorRef.current?.getMarkdown() ?? value).trim();
    if (!content) return;
    onSubmit(content);
  };

  return (
    <div className="shrink-0 border-t border-border bg-page-canvas px-5 pb-4 pt-3">
      <span className="sr-only">{t(($) => $.feedback_board.comment)}</span>
      <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface">
        <div
          className={cn(
            "px-3 pt-2",
            pending && "pointer-events-none opacity-60",
          )}
          aria-busy={pending || undefined}
        >
          <ContentEditor
            ref={editorRef}
            value={value}
            onUpdate={onChange}
            onSubmit={submit}
            placeholder={t(($) => $.feedback_ui.editor.comment_placeholder)}
            ariaLabel={t(($) => $.feedback_ui.editor.comment_label)}
            debounceMs={0}
            showBubbleMenu={false}
            mentionMembersOnly
            mentionHideGuests
            mentionHideSquads
            className="max-h-32 min-h-11 w-full overflow-y-auto px-1 py-2 text-body-sm"
          />
        </div>
        <div className="flex justify-end gap-2 px-3 pb-2.5 pt-1">
          <Button
            type="button"
            size="sm"
            disabled={disabled || pending || !value.trim()}
            onClick={submit}
          >
            {t(($) => $.feedback_board.send)}
          </Button>
        </div>
      </div>
    </div>
  );
}
