"use client";

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useReducedMotion } from "@multica/core/appearance";
import { api, ApiError } from "@multica/core/api";
import { refreshExperienceFeedback } from "@multica/core/experience-feedback/queries";
import type { ExperienceFeedbackAttachment } from "@multica/core/experience-feedback/types";
import { useFileUpload } from "@multica/core/hooks/use-file-upload";
import { Button } from "@multica/ui/components/ui/button";
import { IconButton } from "@multica/ui/components/common/icon-button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@multica/ui/components/ui/alert-dialog";
import { Paperclip, Upload, X } from "@multica/ui/icons";
import { UI_EASE_OUT, UI_MOTION_DURATION } from "@multica/ui/lib/motion";
import { toast } from "sonner";
import { formatBytes } from "../common/format-bytes";
import { useT } from "../i18n";

// A 4xx answer means the server decided and did not bind the attachment.
// Timeouts and rate limits are retryable, so they stay ambiguous.
function isDefinitiveRejection(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 408 &&
    err.status !== 429
  );
}

export function FeedbackDetailAttachments({
  workspaceId, feedbackId, canEdit, attachments,
}: {
  workspaceId: string;
  feedbackId: string;
  canEdit: boolean;
  attachments: ExperienceFeedbackAttachment[];
}) {
  const { t } = useT("issues");
  const input = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState<ExperienceFeedbackAttachment | null>(null);
  const reduceMotion = useReducedMotion();
  const client = useQueryClient();
  const { upload } = useFileUpload(api);
  const refresh = () => refreshExperienceFeedback(client, workspaceId);
  const add = useMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        let uploadedId: string | undefined;
        try {
          const result = await upload(file, { workspaceId });
          uploadedId = result?.id;
          if (!uploadedId || !await api.addExperienceFeedbackAttachment(workspaceId, feedbackId, uploadedId)) {
            throw new Error("Missing attachment");
          }
        } catch (err) {
          // A definitive rejection of the bind (e.g. 403 after a permission
          // change, 404 after the feedback was deleted) leaves the uploaded
          // file unbound for good, so delete it. A lost response or a server
          // error may hide a successful bind: re-read instead of deleting.
          if (uploadedId && isDefinitiveRejection(err)) {
            await api.deleteAttachment(uploadedId, { workspaceId }).catch(() => {});
          }
          toast.error(`${t(($) => $.feedback_board.upload_failed)} · ${file.name}`);
        }
      }
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteAttachment(id, { workspaceId }),
    onError: () => toast.error(t(($) => $.feedback_board.remove_attachment_failed)),
    onSettled: refresh,
  });

  if (!canEdit && attachments.length === 0) return null;
  const busy = add.isPending || remove.isPending;
  const removeLabel = t(($) => $.feedback_board.remove_attachment);
  return (
    <div className="mt-4 border-t border-border pt-3">
      <div className="mb-2 flex items-center gap-3">
        <h3 className="text-label font-semibold text-muted-foreground">
          {t(($) => $.feedback_board.attachments)}
        </h3>
        {canEdit ? (
          <>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>
              <Upload className="size-3.5" />
              {add.isPending ? t(($) => $.feedback_board.uploading) : t(($) => $.feedback_board.upload_attachment)}
            </Button>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (files.length && !busy) add.mutate(files);
              }}
            />
          </>
        ) : null}
      </div>
      <ul className="flex flex-col gap-1.5" aria-live="polite">
        <AnimatePresence initial={false}>
          {attachments.map((file) => (
            <motion.li
              key={file.id}
              className="flex min-w-0 items-center gap-1.5 overflow-hidden text-caption"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: reduceMotion ? 0 : UI_MOTION_DURATION.fast, ease: UI_EASE_OUT }}
            >
              <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
              {file.url ? (
                <a href={file.url} target="_blank" rel="noreferrer" className="truncate text-info hover:underline">
                  {file.filename}
                </a>
              ) : (
                <span className="truncate text-muted-foreground">{file.filename}</span>
              )}
              <span className="shrink-0 text-faint-foreground">{formatBytes(file.size_bytes)}</span>
              {/* Files stay in the workspace that accepted the upload; say so
                  instead of leaving a dead filename. */}
              {file.url ? null : (
                <span className="min-w-0 truncate text-faint-foreground">
                  {t(($) => $.feedback_board.restricted_attachment)}
                </span>
              )}
              {file.can_remove ? (
                <IconButton
                  type="button"
                  size="icon-xs"
                  label={`${removeLabel} ${file.filename}`}
                  disabled={busy}
                  onClick={() => setTarget(file)}
                >
                  <X className="size-3" />
                </IconButton>
              ) : null}
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
      <AlertDialog open={!!target} onOpenChange={(open) => !open && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{removeLabel}</AlertDialogTitle>
            <AlertDialogDescription className="break-all">{target?.filename}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.feedback_board.cancel)}</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={() => target && remove.mutate(target.id)}>
              {removeLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
