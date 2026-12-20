"use client";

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
import { experienceFeedbackVerifyPassConfirmMessage } from "./feedback-labels";

type VerifyPassTarget = Pick<ExperienceFeedbackListItem, "display_id" | "type_key">;

export function FeedbackVerifyPassConfirmDialog({
  target,
  open,
  onOpenChange,
  onConfirm,
  pending,
}: {
  target: VerifyPassTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  pending?: boolean;
}) {
  const { t } = useT("issues");
  const description =
    target != null
      ? experienceFeedbackVerifyPassConfirmMessage(t, target.display_id, target.type_key)
      : "";

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(($) => $.feedback_board.pass)}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t(($) => $.feedback_board.cancel)}</AlertDialogCancel>
          <AlertDialogAction disabled={pending} onClick={onConfirm}>
            {t(($) => $.feedback_board.continue)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}