"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { memberListOptions } from "@multica/core/workspace/queries";
import { useCurrentWorkspace } from "@multica/core/paths";
import { useFileUpload, type UploadResult } from "@multica/core/hooks/use-file-upload";
import { contentReferencesAttachment } from "@multica/core/types/attachment-url";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { Button } from "@multica/ui/components/ui/button";
import { ImagePlus } from "@multica/ui/icons";
import { toast } from "sonner";
import { ContentEditor, type ContentEditorRef } from "../editor";
import {
  FEEDBACK_COMMENT_MAX_IMAGE_BYTES,
  FEEDBACK_COMMENT_MAX_IMAGES,
  isFeedbackCommentImage,
} from "./feedback-errors";

/**
 * Comment composer for an experience feedback ticket. Rich text with a
 * people-only `@` picker, plus images: picked, pasted or dropped images are
 * uploaded immediately and inserted into the comment body; sending also binds
 * their attachment ids so the server can authorize and list them (VTX-549).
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
  onSubmit: (content: string, attachmentIds?: string[]) => void | Promise<void>;
  disabled?: boolean;
  pending?: boolean;
}) {
  const { t } = useT("issues");
  const editorRef = useRef<ContentEditorRef>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id ?? "";
  // The @ picker reads the member list from the query cache; make sure it is
  // loaded even when the feedback page is opened directly.
  useQuery({ ...memberListOptions(workspaceId), enabled: !!workspaceId });

  const { upload } = useFileUpload(api);
  const uploadedRef = useRef<UploadResult[]>([]);
  const valueRef = useRef(value);
  valueRef.current = value;
  const pendingUploadsRef = useRef(0);
  const mountedRef = useRef(true);
  const [uploaded, setUploaded] = useState<UploadResult[]>([]);
  const [pendingUploads, setPendingUploads] = useState(0);
  const [editorUploading, setEditorUploading] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Uploads still unbound when the composer goes away (feedback switched,
      // sheet closed) would otherwise stay orphaned in storage.
      const ids = uploadedRef.current.map((a) => a.id);
      uploadedRef.current = [];
      for (const id of ids) {
        void api.deleteAttachment(id, { workspaceId }).catch(() => {});
      }
    };
  }, [workspaceId]);

  const discard = useCallback(
    (ids: string[]) => {
      for (const id of ids) {
        void api.deleteAttachment(id, { workspaceId }).catch(() => {});
      }
    },
    [workspaceId],
  );

  const onUploadFile = useCallback(
    async (file: File): Promise<UploadResult | null> => {
      if (disabled) return null;
      if (!isFeedbackCommentImage(file)) {
        toast.error(t(($) => $.feedback_board.comment_image_invalid_type));
        return null;
      }
      if (file.size > FEEDBACK_COMMENT_MAX_IMAGE_BYTES) {
        toast.error(t(($) => $.feedback_board.comment_image_too_large));
        return null;
      }
      const activeUploads = uploadedRef.current.filter((a) =>
        contentReferencesAttachment(valueRef.current, a),
      ).length;
      if (activeUploads + pendingUploadsRef.current >= FEEDBACK_COMMENT_MAX_IMAGES) {
        toast.error(
          t(($) => $.feedback_board.comment_image_limit, { max: FEEDBACK_COMMENT_MAX_IMAGES }),
        );
        return null;
      }
      pendingUploadsRef.current += 1;
      setPendingUploads(pendingUploadsRef.current);
      try {
        const result = await upload(file, { workspaceId: workspaceId || undefined });
        if (!result) throw new Error(t(($) => $.feedback_board.upload_failed));
        if (!mountedRef.current) {
          void api.deleteAttachment(result.id, { workspaceId }).catch(() => {});
          return null;
        }
        uploadedRef.current = [...uploadedRef.current, result];
        setUploaded(uploadedRef.current);
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : "";
        toast.error(
          message
            ? t(($) => $.feedback_ui.toast.upload_failed_reason, { name: file.name, reason: message })
            : t(($) => $.feedback_ui.toast.upload_failed, { name: file.name }),
        );
        return null;
      } finally {
        pendingUploadsRef.current = Math.max(0, pendingUploadsRef.current - 1);
        if (mountedRef.current) setPendingUploads(pendingUploadsRef.current);
      }
    },
    [disabled, t, upload, workspaceId],
  );

  const uploading = pendingUploads > 0 || editorUploading;
  const activeCount = uploaded.filter((a) =>
    contentReferencesAttachment(value, a),
  ).length;

  const submit = () => {
    if (disabled || pending || uploading) return;
    // Read the live document: a keystroke may still be inside the editor's
    // update debounce when the button is clicked.
    const content = (editorRef.current?.getMarkdown() ?? value).trim();
    const active = uploadedRef.current.filter((a) => contentReferencesAttachment(content, a));
    const attachmentIds = active.map((a) => a.id);
    if (!content && attachmentIds.length === 0) return;
    const orphanIds = uploadedRef.current
      .filter((a) => !active.some((kept) => kept.id === a.id))
      .map((a) => a.id);
    const clear = () => {
      uploadedRef.current = [];
      setUploaded([]);
      discard(orphanIds);
    };
    const result =
      attachmentIds.length > 0 ? onSubmit(content, attachmentIds) : onSubmit(content);
    if (result && typeof (result as Promise<void>).then === "function") {
      void Promise.resolve(result).then(clear).catch(() => {});
    } else {
      clear();
    }
  };

  const pickImages = (files: File[]) => {
    for (const file of files) editorRef.current?.uploadFile(file);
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
            onUploadFile={onUploadFile}
            onUploadingChange={setEditorUploading}
            placeholder={t(($) => $.feedback_ui.editor.comment_placeholder)}
            ariaLabel={t(($) => $.feedback_ui.editor.comment_label)}
            debounceMs={0}
            showBubbleMenu={false}
            mentionMembersOnly
            mentionHideGuests
            mentionHideSquads
            className="max-h-32 min-h-11 w-full overflow-y-auto px-1 py-2 text-body"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2 pt-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled || pending || uploading || activeCount >= FEEDBACK_COMMENT_MAX_IMAGES}
              onClick={() => inputRef.current?.click()}
            >
              <ImagePlus className="size-3.5" />
              {t(($) => $.feedback_board.comment_image_add)}
            </Button>
            <span className="text-micro text-muted-foreground">
              {uploading
                ? t(($) => $.feedback_board.comment_image_uploading)
                : t(($) => $.feedback_board.comment_image_hint)}
            </span>
            <input
              ref={inputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif"
              multiple
              className="hidden"
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (files.length > 0) pickImages(files);
              }}
            />
          </div>
          <Button
            type="button"
            size="sm"
            disabled={disabled || pending || uploading || (!value.trim() && activeCount === 0)}
            onClick={submit}
          >
            {t(($) => $.feedback_board.send)}
          </Button>
        </div>
      </div>
    </div>
  );
}
