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
  onConfirm: () => void;
  pending?: boolean;
}) {
  const description =
    target != null
      ? experienceFeedbackDeclineConfirmMessage(target.display_id, target.type_key)
      : "";

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>未接纳</AlertDialogTitle>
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
