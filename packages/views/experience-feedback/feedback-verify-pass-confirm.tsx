"use client";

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
  const description =
    target != null
      ? experienceFeedbackVerifyPassConfirmMessage(target.display_id, target.type_key)
      : "";

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>通过</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
          <AlertDialogAction disabled={pending} onClick={onConfirm}>
            继续
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}