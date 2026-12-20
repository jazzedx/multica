"use client";

import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import type { UpdateIssueRequest } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import { useT } from "../i18n";
import { CollectionEmptyValue } from "../layout/collection-list";
import { AssigneePicker } from "../issues/components/pickers/assignee-picker";

type Handler = { type: "member" | "agent"; id: string };

/**
 * 当前处理人 cell. The handler itself is the control: clicking the name (or
 * the「未指派」placeholder) opens the assignee picker, so there is no separate
 * 指派处理人 button. Works in any status, terminal ones included.
 */
export function FeedbackHandlerCell({
  row,
  onAssign,
  className,
  label,
  showEmptyValue = true,
  fullCell = false,
}: {
  row: ExperienceFeedbackListItem;
  onAssign?: (row: ExperienceFeedbackListItem, handler: Handler) => void;
  className?: string;
  /** Optional prefix, e.g.「处理人」in the detail header. */
  label?: string;
  showEmptyValue?: boolean;
  /** Fill the entire table cell as the click target (pair with a `p-0`
   *  cell so no dead padding opens the row detail instead). */
  fullCell?: boolean;
}) {
  const { t } = useT("issues");
  const name = row.handler?.name?.trim() ?? "";
  const handler = row.handler;
  const assigneeType =
    handler?.type === "agent" ? "agent" : handler?.type === "member" ? "member" : null;
  const assigneeId = handler?.id ?? null;
  const agentLabel = name && assigneeType === "agent" ? (
    <span className="shrink-0 text-caption text-muted-foreground">
      {t(($) => $.feedback_board.agent_label)}
    </span>
  ) : null;

  if (!row.permissions.can_assign || !onAssign) {
    const hint = row.linked_issue ? t(($) => $.feedback_links.sync_hint) : undefined;
    if (!name && !showEmptyValue) return null;
    return (
      <span
        title={hint}
        className={cn(
          fullCell
            ? "flex max-w-full items-center gap-1 px-3.5 py-3"
            : "inline-flex max-w-full items-center gap-1",
          className,
        )}
      >
        {label ? <span className="shrink-0 text-muted-foreground">{label}</span> : null}
        {name ? <span className="truncate">{name}</span> : <CollectionEmptyValue />}
        {agentLabel}
      </span>
    );
  }

  return (
    <AssigneePicker
      assigneeType={assigneeType}
      assigneeId={assigneeId}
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
        <button
          type="button"
          title={t(($) => $.feedback_ui.handler.assign_hint)}
          aria-label={
            name ? t(($) => $.feedback_ui.handler.reassign, { name }) : t(($) => $.feedback_ui.handler.assign)
          }
          className={cn(
            fullCell
              ? "absolute inset-0 flex w-full items-center gap-1 px-3.5 text-left transition-colors hover:bg-surface-hover hover:text-foreground"
              : "inline-flex max-w-full items-center gap-1 rounded-md px-1 -mx-1 text-left transition-colors hover:bg-surface-hover hover:text-foreground",
            className,
          )}
          onClick={(event) => event.stopPropagation()}
        >
          {label ? <span className="shrink-0 text-muted-foreground">{label}</span> : null}
          {name ? (
            <span className="truncate">{name}</span>
          ) : (
            <span className="truncate text-muted-foreground">{t(($) => $.feedback_board.unassigned)}</span>
          )}
          {agentLabel}
        </button>
      }
    />
  );
}
