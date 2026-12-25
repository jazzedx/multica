"use client";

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
import { useT } from "../../i18n";

/**
 * Confirms moving an issue to another project from the Projects tree. The
 * workflow handoff case, which carries more context, uses
 * `WorkflowHandoffConfirmDialog` instead.
 */
export function IssueMoveConfirmDialog({
  issue,
  fromProject,
  toProject,
  onCancel,
  onConfirm,
}: {
  /** The issue being moved; null keeps the dialog closed. */
  issue: { identifier: string; title: string } | null;
  /** The issue's current project; null when it belongs to none. */
  fromProject: { title: string } | null;
  /** The target project; null when the move clears the project. */
  toProject: { title: string } | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useT("layout");
  const { t: tCommon } = useT("common");
  const from = fromProject?.title ?? t(($) => $.panels.work.no_project);
  return (
    <AlertDialog open={issue !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {toProject
              ? t(($) => $.panels.work.issue_move_title, { issue: issue?.identifier ?? "", project: toProject.title })
              : t(($) => $.panels.work.issue_move_title_no_project, { issue: issue?.identifier ?? "" })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {toProject
              ? t(($) => $.panels.work.issue_move_description, { from, to: toProject.title })
              : t(($) => $.panels.work.issue_move_description_no_project, { from })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{tCommon(($) => $.cancel)}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>
            {toProject
              ? t(($) => $.panels.work.issue_move_confirm, { project: toProject.title })
              : t(($) => $.panels.work.issue_move_confirm_no_project)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
