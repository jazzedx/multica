"use client";

import { useEffect, useState } from "react";
import { useT } from "../i18n";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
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
import { Label } from "@multica/ui/components/ui/label";
import { Textarea } from "@multica/ui/components/ui/textarea";
import { experienceFeedbackDeclineConfirmMessage } from "./feedback-labels";

type DeclineTarget = Pick<ExperienceFeedbackListItem, "display_id" | "type_key">;

export function FeedbackDeclineConfirmDialog({
  target,
  open,
  onOpenChange,
  onConfirm,
  pending,
}: {
  target: DeclineTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Receives the trimmed reason; empty when the user gave none. */
  onConfirm: (note: string) => void;
  pending?: boolean;
}) {
  const { t } = useT("issues");
  const [note, setNote] = useState("");
  // A reason belongs to the feedback it was typed for.
  useEffect(() => {
    if (open) setNote("");
  }, [open, target?.display_id]);
  const description =
    target != null
      ? experienceFeedbackDeclineConfirmMessage(t, target.display_id, target.type_key)
      : "";

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(($) => $.feedback_board.declined)}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="feedback-decline-reason" className="text-label">
            {t(($) => $.feedback_board.decline_reason)}
          </Label>
          <Textarea
            id="feedback-decline-reason"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={t(($) => $.feedback_board.decline_reason_placeholder)}
            maxLength={20000}
            rows={3}
            disabled={pending}
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t(($) => $.feedback_board.cancel)}</AlertDialogCancel>
          <AlertDialogAction disabled={pending} onClick={() => onConfirm(note.trim())}>
            {t(($) => $.feedback_board.continue)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
