"use client";

import { useT } from "../i18n";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@multica/ui/components/ui/dialog";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { FeedbackWorkflowDiagram } from "./feedback-workflow-diagram";

/** 查看状态流程图 — the ones-style flow popup opened from the status cell. */
export function FeedbackWorkflowDialog({
  row,
  open,
  onOpenChange,
  onTransitionStatus,
  pending,
}: {
  row: ExperienceFeedbackListItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTransitionStatus?: (choice: { to_status: string; action: string }) => void;
  pending?: boolean;
}) {
  const { t } = useT("issues");
  return (
    <Dialog
      open={open && row != null}
      onOpenChange={onOpenChange}
      disablePointerDismissal
    >
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-baseline gap-2">
            {t(($) => $.feedback_board.diagram)}
            {row ? (
              <span className="font-mono text-[11px] text-faint-foreground">{row.display_id}</span>
            ) : null}
          </DialogTitle>
        </DialogHeader>
        {row ? (
          <FeedbackWorkflowDiagram
            row={row}
            onTransitionStatus={onTransitionStatus}
            pending={pending}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
