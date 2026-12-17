"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { useWorkspaceId } from "@multica/core/hooks";
import { cn } from "@multica/ui/lib/utils";
import { useDebouncedValue } from "../common/use-debounced-value";
import { CollectionEmptyValue } from "../layout/collection-list";
import {
  PickerEmpty,
  PickerItem,
  PropertyPicker,
} from "../issues/components/pickers/property-picker";

export type LinkedIssueChoice = { id: string; identifier: string; title?: string };

/**
 * 关联任务号 cell. Like the 当前处理人 cell, the value itself is the control:
 * clicking the identifier (or the「未关联」placeholder) opens a searchable list
 * of the workspace's tasks, and picking one binds it to the feedback. An
 * already-bound task can be replaced, or cleared with「取消关联」.
 */
export function FeedbackLinkedIssueCell({
  row,
  onLink,
  className,
  label,
  showEmptyValue = true,
  fullCell = false,
}: {
  row: ExperienceFeedbackListItem;
  onLink?: (row: ExperienceFeedbackListItem, issue: LinkedIssueChoice | null) => void;
  className?: string;
  /** Optional prefix, e.g.「关联任务」in the detail header. */
  label?: string;
  showEmptyValue?: boolean;
  /** Fill the entire table cell as the click target (pair with a `p-0`
   *  cell so no dead padding opens the row detail instead). */
  fullCell?: boolean;
}) {
  const wsId = useWorkspaceId() ?? "";
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const query = useDebouncedValue(filter.trim(), 250);
  const linked = row.linked_issue;
  const identifier = linked?.identifier?.trim() ?? "";

  const issuesQuery = useQuery({
    queryKey: ["experience-feedback", "linked-issue-picker", wsId, query],
    queryFn: () =>
      api.listIssues({
        workspace_id: wsId || undefined,
        q: query || undefined,
        limit: 20,
        sort_by: "updated_at",
        sort_direction: "desc",
      }),
    enabled: open && !!wsId,
  });

  const issues = useMemo(() => issuesQuery.data?.issues ?? [], [issuesQuery.data]);

  if (!onLink) {
    if (!identifier) return showEmptyValue ? <CollectionEmptyValue /> : null;
    return (
      <span
        className={cn(
          fullCell
            ? "flex max-w-full items-center gap-1 px-3.5 py-3"
            : "inline-flex max-w-full items-center gap-1",
          className,
        )}
      >
        {label ? <span className="shrink-0 text-muted-foreground">{label}</span> : null}
        <span className="truncate font-mono tabular-nums text-info">{identifier}</span>
      </span>
    );
  }

  return (
    <PropertyPicker
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setFilter("");
      }}
      width="w-72"
      align="start"
      searchable
      searchPlaceholder="搜索任务号或标题"
      onSearchChange={setFilter}
      triggerRender={
        <button
          type="button"
          title="点击关联任务"
          aria-label={identifier ? `更换关联任务：${identifier}` : "关联任务"}
          className={cn(
            fullCell
              ? "absolute inset-0 flex w-full items-center gap-1 px-3.5 text-left transition-colors hover:bg-surface-hover hover:text-foreground"
              : "inline-flex max-w-full items-center gap-1 rounded-md px-1 -mx-1 text-left transition-colors hover:bg-surface-hover hover:text-foreground",
            className,
          )}
          onClick={(event) => event.stopPropagation()}
        >
          {label ? <span className="shrink-0 text-muted-foreground">{label}</span> : null}
          {identifier ? (
            <span className="truncate font-mono tabular-nums text-info">{identifier}</span>
          ) : (
            <span className="truncate text-muted-foreground">未关联</span>
          )}
        </button>
      }
      trigger={<span />}
    >
      {linked ? (
        <PickerItem
          selected={false}
          emptyValue
          onClick={() => {
            onLink(row, null);
            setOpen(false);
          }}
        >
          <span className="text-muted-foreground">取消关联</span>
        </PickerItem>
      ) : null}
      {issuesQuery.isLoading ? (
        <div className="px-2 py-3 text-center text-body text-muted-foreground">加载中…</div>
      ) : issues.length === 0 ? (
        <PickerEmpty />
      ) : (
        issues.map((issue) => (
          <PickerItem
            key={issue.id}
            selected={linked?.id === issue.id}
            onClick={() => {
              onLink(row, { id: issue.id, identifier: issue.identifier, title: issue.title });
              setOpen(false);
            }}
          >
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 font-mono tabular-nums text-caption text-info">
                {issue.identifier}
              </span>
              <span className="min-w-0 truncate text-body">{issue.title}</span>
            </span>
          </PickerItem>
        ))
      )}
    </PropertyPicker>
  );
}
