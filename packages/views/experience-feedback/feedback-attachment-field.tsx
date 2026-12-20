"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import { api } from "@multica/core/api";
import { useFileUpload } from "@multica/core/hooks/use-file-upload";
import { Button } from "@multica/ui/components/ui/button";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { Loader2, Paperclip, Upload, X } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { toast } from "sonner";
import { useT } from "../i18n";
import { formatBytes } from "../common/format-bytes";
import { FEEDBACK_MAX_CREATE_ATTACHMENTS } from "./feedback-errors";

export interface FeedbackAttachmentDraft {
  key: string;
  id?: string;
  filename: string;
  sizeBytes: number;
  contentType?: string;
  status: "uploading" | "done" | "error";
  error?: string;
}

function makeDraftKey(): string {
  return globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Attachment upload area for a new feedback item. Files are uploaded as soon
 * as they are picked (or dropped), listed with a remove action, and the
 * completed attachment ids are handed to the create request by the caller.
 * Any file type is accepted: screenshots, logs, Markdown, Word documents, etc.
 */
export function FeedbackAttachmentField({
  workspaceId,
  value,
  onChange,
  disabled,
}: {
  workspaceId: string;
  value: FeedbackAttachmentDraft[];
  onChange: React.Dispatch<React.SetStateAction<FeedbackAttachmentDraft[]>>;
  disabled?: boolean;
}) {
  const { t } = useT("issues");
  const inputRef = useRef<HTMLInputElement>(null);
  const removedKeysRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const { upload } = useFileUpload(api);
  // Files picked in quick succession arrive before the parent re-renders, so
  // the cap counts against the latest list, not the last rendered one.
  const countRef = useRef(0);
  countRef.current = value.filter((item) => item.status !== "error").length;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const discardUploaded = useCallback(
    (id: string) => {
      void api.deleteAttachment(id, { workspaceId }).catch(() => {});
    },
    [workspaceId],
  );

  const uploadOne = useCallback(
    async (file: File) => {
      const key = makeDraftKey();
      removedKeysRef.current.delete(key);
      onChange((prev) => [
        ...prev,
        {
          key,
          filename: file.name,
          sizeBytes: file.size,
          contentType: file.type || undefined,
          status: "uploading",
        },
      ]);
      try {
        const result = await upload(file, { workspaceId });
        if (!result) throw new Error(t(($) => $.feedback_board.upload_failed));
        // The user removed the row, or closed the dialog, while the request
        // was in flight: drop the server row rather than leave it orphaned.
        if (!mountedRef.current || removedKeysRef.current.has(key)) {
          discardUploaded(result.id);
          return;
        }
        onChange((prev) =>
          prev.map((item) =>
            item.key === key
              ? {
                  ...item,
                  id: result.id,
                  filename: result.filename || file.name,
                  sizeBytes: result.size_bytes || file.size,
                  status: "done" as const,
                }
              : item,
          ),
        );
      } catch (err) {
        if (!mountedRef.current || removedKeysRef.current.has(key)) return;
        const message = err instanceof Error ? err.message : "";
        toast.error(
          message
            ? t(($) => $.feedback_ui.toast.upload_failed_reason, { name: file.name, reason: message })
            : t(($) => $.feedback_ui.toast.upload_failed, { name: file.name }),
        );
        onChange((prev) =>
          prev.map((item) =>
            item.key === key
              ? {
                  ...item,
                  status: "error" as const,
                  error: message || t(($) => $.feedback_board.upload_failed),
                }
              : item,
          ),
        );
      }
    },
    [discardUploaded, onChange, t, upload, workspaceId],
  );

  const addFiles = useCallback(
    (files: File[]) => {
      // The server refuses a feedback with more attachments than this, which
      // would only surface as a failed submit.
      const room = Math.max(0, FEEDBACK_MAX_CREATE_ATTACHMENTS - countRef.current);
      if (files.length > room) {
        toast.error(t(($) => $.feedback_board.attachment_limit, { max: FEEDBACK_MAX_CREATE_ATTACHMENTS }));
      }
      const accepted = files.slice(0, room);
      countRef.current += accepted.length;
      for (const file of accepted) void uploadOne(file);
    },
    [t, uploadOne],
  );

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length > 0) addFiles(files);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    setDragOver(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length > 0) addFiles(files);
  };

  const removeItem = async (item: FeedbackAttachmentDraft) => {
    if (item.status === "done" && item.id) {
      setRemovingKey(item.key);
      try {
        await api.deleteAttachment(item.id, { workspaceId });
      } catch {
        toast.error(t(($) => $.feedback_board.remove_attachment_failed));
        setRemovingKey(null);
        return;
      }
      setRemovingKey(null);
    }
    removedKeysRef.current.add(item.key);
    onChange((prev) => prev.filter((entry) => entry.key !== item.key));
  };

  return (
    <div className="grid min-w-0 gap-1.5">
      <div
        onDragOver={(event) => {
          if (disabled) return;
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        className={cn(
          "rounded-input border border-dashed border-input bg-transparent px-3 py-2.5 transition-colors",
          dragOver && "border-brand bg-brand/5",
          disabled && "pointer-events-none opacity-60",
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            <Upload className="size-3.5" />
            {t(($) => $.feedback_board.upload_attachment)}
          </Button>
          <span className="text-caption text-muted-foreground">
            {t(($) => $.feedback_board.attachment_hint)}
          </span>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleInputChange}
          />
        </div>

        {value.length > 0 ? (
          <ul
            className="mt-2 flex flex-col gap-1.5"
            aria-label={t(($) => $.feedback_board.attachments)}
          >
            {value.map((item) => (
              <li
                key={item.key}
                className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-surface px-2 py-1.5 text-caption"
              >
                {item.status === "uploading" ? (
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
                ) : (
                  <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate" title={item.filename}>
                  {item.filename}
                </span>
                {item.status === "uploading" ? (
                  <span className="shrink-0 text-muted-foreground">
                    {t(($) => $.feedback_board.uploading)}
                  </span>
                ) : item.status === "error" ? (
                  <span
                    className="shrink-0 text-destructive"
                    title={item.error}
                  >
                    {t(($) => $.feedback_board.upload_failed)}
                  </span>
                ) : (
                  <span className="shrink-0 text-faint-foreground">
                    {formatBytes(item.sizeBytes)}
                  </span>
                )}
                <IconButton
                  type="button"
                  size="icon-xs"
                  label={t(($) => $.feedback_board.remove_attachment)}
                  disabled={disabled || removingKey === item.key}
                  onClick={() => void removeItem(item)}
                >
                  <X className="size-3" />
                </IconButton>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
