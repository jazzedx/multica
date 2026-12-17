"use client";

import { useCallback, useState } from "react";
import { api } from "@multica/core/api";
import { useFileUpload } from "@multica/core/hooks/use-file-upload";
import { ContentEditor } from "../editor";
import { cn } from "@multica/ui/lib/utils";
import { toast } from "sonner";

/**
 * Rich-text (Tiptap) input for a feedback body, shared by the create form and
 * the detail modal.
 *
 * `FeedbackRichTextField` (the plain textarea) is still what the comment
 * composer uses; this one is for the body the reporter owns. The editor is
 * markdown end to end, so the value handed back is exactly what the server
 * stores and what `ReadonlyContent` renders.
 */
export function FeedbackRichEditorField({
  id,
  value,
  onChange,
  placeholder,
  disabled,
  ariaLabel,
  className,
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  const { uploadWithToast, uploading } = useFileUpload(api, (err, file) => {
    toast.error(`「${file.name}」上传失败${err.message ? `：${err.message}` : ""}`);
  });
  const [editorUploading, setEditorUploading] = useState(false);

  const onUploadFile = useCallback(
    (file: File) => uploadWithToast(file),
    [uploadWithToast],
  );

  return (
    <div
      id={id}
      className={cn(
        // A column box: the editor takes the height the caller gives and the
        // status line pins to the bottom, so a two-line placeholder on a phone
        // never runs into it.
        "flex min-h-0 min-w-0 max-w-full flex-col overflow-hidden rounded-input border border-input bg-transparent transition-[border-color,box-shadow] focus-within:border-brand dark:bg-input/30",
        disabled && "pointer-events-none opacity-60",
        className,
      )}
      aria-disabled={disabled || undefined}
    >
      <div className="min-h-0 min-w-0 flex-1 px-3 py-2.5">
        <ContentEditor
          defaultValue={value}
          placeholder={placeholder}
          onUpdate={(markdown) => onChange(markdown)}
          ariaLabel={ariaLabel}
          debounceMs={150}
          showBubbleMenu
          onUploadFile={onUploadFile}
          onUploadingChange={setEditorUploading}
        />
      </div>
      <p className="border-t border-border px-3 py-1.5 text-micro text-muted-foreground">
        {uploading || editorUploading
          ? "图片上传中，请稍候…"
          : "支持加粗、列表、代码块等格式；可直接粘贴或拖入图片。"}
      </p>
    </div>
  );
}
