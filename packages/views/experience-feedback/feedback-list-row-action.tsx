"use client";

import { useState } from "react";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { IconButton } from "@multica/ui/components/common/icon-button";
import { ArrowLeftRight, Eye, Pencil, Trash2, type IconComponent } from "@multica/ui/icons";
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
import { CollectionEmptyValue } from "../layout/collection-list";

type RowAction = {
  key: string;
  label: string;
  icon: IconComponent;
  onClick: () => void;
  hidden: boolean;
  pending: boolean;
  destructive: boolean;
};

/**
 * The row's 操作 column: one tooltipped icon per action. A fixed-width icon
 * per action keeps the column aligned with the header and stops the column
 * from reflowing as a row's state changes.
 *
 * Accepting, verifying and handing over all live here as well, so the row
 * never needs a separate button-shaped column.
 */
export function FeedbackListRowAction({
  row,
  onOpen,
  onEdit,
  onHandover,
  onDelete,
  handoverPending,
  deletePending,
}: {
  row: ExperienceFeedbackListItem;
  onOpen?: (row: ExperienceFeedbackListItem) => void;
  onEdit?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  onDelete?: (row: ExperienceFeedbackListItem, onDone: () => void) => void;
  handoverPending?: boolean;
  deletePending?: boolean;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const terminal = row.status === "closed" || row.status === "declined";
  const canHandover =
    row.permissions.can_handover &&
    !row.linked_issue &&
    (row.status === "accepted" || row.status === "in_progress");
  const canVerify = row.permissions.can_verify && row.status === "awaiting_verification";

  const actions: RowAction[] = [
    {
      key: "view",
      label: "查看详情",
      icon: Eye,
      onClick: () => onOpen?.(row),
      hidden: !onOpen,
      pending: false,
      destructive: false,
    },
    {
      key: "edit",
      label: "编辑",
      icon: Pencil,
      onClick: () => onEdit?.(row),
      hidden: !row.permissions.can_edit || terminal || !onEdit,
      pending: false,
      destructive: false,
    },
    {
      key: "handover",
      label: "交接任务",
      icon: ArrowLeftRight,
      onClick: () => onHandover?.(row),
      hidden: !canHandover || !onHandover,
      pending: !!handoverPending,
      destructive: false,
    },
    {
      key: "delete",
      label: "删除",
      icon: Trash2,
      onClick: () => setConfirmOpen(true),
      hidden: !row.permissions.can_delete || !onDelete,
      pending: !!deletePending,
      destructive: true,
    },
  ].filter((action) => !action.hidden);

  if (actions.length === 0 && !canVerify) return <CollectionEmptyValue />;

  return (
    <>
      <div className="flex items-center gap-0.5">
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <IconButton
              key={action.key}
              type="button"
              size="icon-sm"
              label={action.label}
              disabled={action.pending}
              className={
                action.destructive
                  ? "text-muted-foreground hover:text-destructive"
                  : "text-muted-foreground hover:text-foreground"
              }
              onClick={(event) => {
                event.stopPropagation();
                action.onClick();
              }}
            >
              <Icon className="size-3.5" aria-hidden />
            </IconButton>
          );
        })}
      </div>
      {onDelete ? (
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>删除这条反馈？</AlertDialogTitle>
              <AlertDialogDescription>
                {row.display_id}「{row.title}」及其评论、流转记录会被一并删除，无法恢复。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => onDelete(row, () => setConfirmOpen(false))}
              >
                删除
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  );
}
