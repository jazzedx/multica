"use client";

import { useState, type ReactNode } from "react";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { IconButton } from "@multica/ui/components/common/icon-button";
import {
  ArrowLeftRight,
  ChevronDown,
  Ellipsis,
  Pencil,
  Trash2,
  UserPlus,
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
import { AssigneePicker } from "../issues/components/pickers/assignee-picker";
import type { UpdateIssueRequest } from "@multica/core/types";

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
  onAssign,
  handoverPending,
  deletePending,
}: {
  row: ExperienceFeedbackListItem;
  onEdit?: (row: ExperienceFeedbackListItem) => void;
  onHandover?: (row: ExperienceFeedbackListItem) => void;
  onDelete?: (row: ExperienceFeedbackListItem, onDone: () => void) => void;
  onAssign?: (row: ExperienceFeedbackListItem, handler: { type: "member" | "agent"; id: string }) => void;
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
  const canAssign = row.permissions.can_assign && !terminal;

  // Status-flow actions first (assign, handover), then edit, then delete.
  const actions: RowAction[] = [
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
      key: "edit",
      label: "编辑",
      icon: Pencil,
      onClick: () => onEdit?.(row),
      hidden: !row.permissions.can_edit || terminal || !onEdit,
      pending: false,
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

  const assignNode =
    canAssign && onAssign ? (
      <AssigneePicker
        assigneeType={row.handler?.type === "agent" ? "agent" : row.handler?.type === "member" ? "member" : null}
        assigneeId={row.handler?.id ?? null}
        recordPicks={false}
        align="start"
        onUpdate={(updates: Partial<UpdateIssueRequest>) => {
          const type = updates.assignee_type;
          const id = updates.assignee_id;
          if (type !== "member" && type !== "agent") return;
          if (!id) return;
          onAssign(row, { type, id });
        }}
        triggerRender={
          <IconButton
            type="button"
            size="icon-sm"
            label={row.handler?.name?.trim() ? "改派处理人" : "指派处理人"}
            className="text-muted-foreground hover:text-foreground"
            onClick={(event) => event.stopPropagation()}
          >
            <UserPlus className="size-3.5" aria-hidden />
          </IconButton>
        }
      />
    ) : null;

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
  if (assignNode) slots.push({ key: "assign", node: assignNode });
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
                  aria-label="更多操作"
                  className={cn(
                    "inline-flex h-7 items-center gap-0.5 rounded-md px-1.5 text-muted-foreground transition-colors",
                    "hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  )}
                  onClick={(event) => event.stopPropagation()}
                >
                  <Ellipsis className="size-3.5" aria-hidden />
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
