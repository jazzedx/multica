"use client";

import { useCallback, useMemo, useRef, type KeyboardEvent } from "react";
import { api } from "@multica/core/api";
import { useFileUpload } from "@multica/core/hooks/use-file-upload";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { X } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { toast } from "sonner";
import { useT } from "../i18n";

const IMAGE_MD_RE = /!\[([^\]]*)\]\(([^)]+)\)/g;

function listMarkdownImages(markdown: string): { alt: string; url: string; full: string }[] {
  const images: { alt: string; url: string; full: string }[] = [];
  for (const match of markdown.matchAll(IMAGE_MD_RE)) {
    images.push({
      alt: match[1] ?? "",
      url: match[2] ?? "",
      full: match[0],
    });
  }
  return images;
}

function removeImageMarkdown(markdown: string, full: string): string {
  return markdown
    .replace(full, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimStart();
}

export function FeedbackRichTextField({
  id,
  value,
  onChange,
  placeholder,
  rows = 4,
  disabled,
  variant = "default",
  className,
  textareaClassName,
  "aria-label": ariaLabel,
  onKeyDown,
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  rows?: number;
  disabled?: boolean;
  /** `default`: bordered shell (新建说明). `plain`: borderless, for composer chrome. */
  variant?: "default" | "plain";
  className?: string;
  textareaClassName?: string;
  "aria-label"?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const { t } = useT("issues");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { uploadWithToast, uploading } = useFileUpload(api, (err, file) => {
    toast.error(
      err.message
        ? t(($) => $.feedback_ui.toast.upload_failed_reason, { name: file.name, reason: err.message })
        : t(($) => $.feedback_ui.toast.upload_failed, { name: file.name }),
    );
  });

  const images = useMemo(() => listMarkdownImages(value), [value]);

  const insertAtCursor = useCallback(
    (snippet: string) => {
      const el = textareaRef.current;
      if (!el) {
        onChange(value ? `${value}\n${snippet}` : snippet);
        return;
      }
      const start = el.selectionStart ?? value.length;
      const end = el.selectionEnd ?? value.length;
      const next = value.slice(0, start) + snippet + value.slice(end);
      onChange(next);
      requestAnimationFrame(() => {
        const pos = start + snippet.length;
        el.focus();
        el.setSelectionRange(pos, pos);
      });
    },
    [onChange, value],
  );

  const onPaste = useCallback(
    async (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const pasted: File[] = [];
      const seen = new Set<string>();
      const pushImage = (file: File | null) => {
        if (!file || !file.type.startsWith("image/")) return;
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (seen.has(key)) return;
        seen.add(key);
        pasted.push(file);
      };

      const items = event.clipboardData?.items;
      if (items) {
        for (const item of items) {
          if (item.kind === "file") pushImage(item.getAsFile());
        }
      }
      const files = event.clipboardData?.files;
      if (files) {
        for (const file of files) pushImage(file);
      }
      if (pasted.length === 0) return;

      event.preventDefault();
      for (const file of pasted) {
        const result = await uploadWithToast(file);
        if (!result) continue;
        const alt = file.name.replace(/[[\]]/g, "") || "image";
        const snippet = `![${alt}](${result.markdownLink})`;
        insertAtCursor(value.trim() && !value.endsWith("\n") ? `\n${snippet}\n` : `${snippet}\n`);
      }
    },
    [insertAtCursor, uploadWithToast, value],
  );

  const shellClass =
    variant === "default"
      ? "rounded-input border border-input bg-transparent transition-[border-color,box-shadow] focus-within:border-brand focus-within:ring-0 dark:bg-input/30"
      : "min-w-0 flex flex-1 flex-col gap-2";

  return (
    <div className={cn(shellClass, className)}>
      <Textarea
        ref={textareaRef}
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        rows={rows}
        placeholder={placeholder ?? t(($) => $.feedback_ui.editor.rich_placeholder)}
        aria-label={ariaLabel}
        disabled={disabled || uploading}
        className={cn(
          variant === "default" &&
            "min-h-0 resize-y border-0 bg-transparent shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent",
          textareaClassName,
        )}
      />
      {images.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap gap-2",
            variant === "default" ? "border-t border-border px-2.5 py-2" : "px-1 pb-0.5",
          )}
          aria-label={t(($) => $.feedback_ui.editor.pasted_images)}
        >
          {images.map((img) => (
            <figure
              key={img.full}
              className="group/thumb relative size-14 shrink-0 overflow-hidden rounded-md border border-border bg-muted/30"
            >
              <img src={img.url} alt={img.alt || t(($) => $.feedback_ui.editor.image)} className="size-full object-cover" />
              <IconButton
                type="button"
                size="icon-xs"
                label={t(($) => $.feedback_ui.editor.remove_image)}
                className="absolute right-0.5 top-0.5 bg-background/90 opacity-0 shadow-surface transition-opacity group-hover/thumb:opacity-100 group-focus-within/thumb:opacity-100"
                disabled={disabled || uploading}
                onClick={() => onChange(removeImageMarkdown(value, img.full))}
              >
                <X className="size-3" />
              </IconButton>
            </figure>
          ))}
        </div>
      ) : null}
    </div>
  );
}