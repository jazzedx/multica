"use client";

import { useT } from "../i18n";
import { useState, type ReactNode } from "react";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { IconButton } from "@multica/ui/components/common/icon-button";
import {
  ArrowLeftRight,
  ChevronDown,
  Pencil,
  Trash2,
  type IconComponent,
} from "@multica/ui/icons";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@multica/ui/components/ui/dropdown-menu";
import { cn } from "@multica/ui/lib/utils";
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

/** Actions that move the feedback through the workflow are shown first. */
const INLINE_ACTION_LIMIT = 2;

/**
 * The row's 操作 column: at most two tooltipped icon actions inline, with any
 * further actions folded into a「更多」menu. A fixed-width slot per action
 * keeps the column aligned with the header and stops it reflowing as a row's
 * state changes. Clicking the row itself opens the detail, so there is no
 * separate「查看详情」button.
 */
export function FeedbackListRowAction({
  row,
  onEdit,
  onHandover,
  onDelete,
  handoverPending,
  deletePending,
}: {
  row: ExperienceFeedbackListItem;
  onEdit?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  onDelete?: (row: ExperienceFeedbackListItem, onDone: () => void) => void;
  handoverPending?: boolean;
  deletePending?: boolean;
}) {
  const { t } = useT("issues");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const canHandover =
    row.permissions.can_handover &&
    !row.linked_issue &&
    (row.status === "accepted" || row.status === "in_progress");
  const canVerify = row.permissions.can_verify && row.status === "awaiting_verification";

  // Status-flow actions first (handover), then edit, then delete. Assigning a
  // handler lives on the 当前处理人 cell itself, not here.
  const actions: RowAction[] = [
    {
      key: "handover",
      label: t(($) => $.feedback_ui.row.handover),
      icon: ArrowLeftRight,
      onClick: () => onHandover?.(row),
      hidden: !canHandover || !onHandover,
      pending: !!handoverPending,
      destructive: false,
    },
    {
      key: "edit",
      label: t(($) => $.feedback_ui.row.edit),
      icon: Pencil,
      onClick: () => onEdit?.(row),
      hidden: !row.permissions.can_edit || !onEdit,
      pending: false,
      destructive: false,
    },
    {
      key: "delete",
      label: t(($) => $.feedback_ui.row.delete),
      icon: Trash2,
      onClick: () => setConfirmOpen(true),
      hidden: !row.permissions.can_delete || !onDelete,
      pending: !!deletePending,
      destructive: true,
    },
  ].filter((action) => !action.hidden);

  const iconButton = (action: RowAction) => {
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
  };

  type Slot = { key: string; node: ReactNode; action?: RowAction };
  const slots: Slot[] = [];
  for (const action of actions) slots.push({ key: action.key, node: iconButton(action), action });

  if (slots.length === 0 && !canVerify) return <CollectionEmptyValue />;

  const hasOverflow = slots.length > INLINE_ACTION_LIMIT;
  const inline = hasOverflow ? slots.slice(0, INLINE_ACTION_LIMIT) : slots;
  const overflow = hasOverflow ? slots.slice(INLINE_ACTION_LIMIT) : [];
  const overflowActions = overflow
    .map((slot) => slot.action)
    .filter((action): action is RowAction => !!action);

  return (
    <>
      <div className="flex items-center gap-0.5">
        {inline.map((slot) => (
          <span key={slot.key} className="inline-flex">
            {slot.node}
          </span>
        ))}
        {overflowActions.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label={t(($) => $.feedback_ui.row.more)}
                  className={cn(
                    "inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-caption text-muted-foreground transition-colors",
                    "hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  )}
                  onClick={(event) => event.stopPropagation()}
                >
                  {t(($) => $.feedback_board.more)}
                  <ChevronDown className="size-3" aria-hidden />
                </button>
              }
            />
            <DropdownMenuContent align="end" className="min-w-32">
              {overflowActions.map((action) => {
                const Icon = action.icon;
                return (
                  <DropdownMenuItem
                    key={action.key}
                    disabled={action.pending}
                    className={action.destructive ? "text-destructive focus:text-destructive" : undefined}
                    onClick={() => action.onClick()}
                  >
                    <Icon className="size-3.5" aria-hidden />
                    {action.label}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {onDelete ? (
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent onClick={(event) => event.stopPropagation()}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t(($) => $.feedback_board.confirm_delete)}</AlertDialogTitle>
              <AlertDialogDescription>
                {t(($) => $.feedback_board.delete_hint, { id: row.display_id, title: row.title })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t(($) => $.feedback_board.cancel)}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => onDelete(row, () => setConfirmOpen(false))}
              >
                {t(($) => $.feedback_board.delete)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  );
}
