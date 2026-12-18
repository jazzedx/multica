"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { experienceFeedbackKeys } from "@multica/core/experience-feedback/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths, issueRouteRef } from "@multica/core/paths";
import { useStatusLabel } from "../issues/utils/status-label";
import { AppLink } from "../navigation";
import { useT } from "../i18n";
import { cn } from "@multica/ui/lib/utils";
import { useDebouncedValue } from "../common/use-debounced-value";
import { CollectionEmptyValue } from "../layout/collection-list";
import {
  PickerEmpty,
  PickerItem,
  PropertyPicker,
} from "../issues/components/pickers/property-picker";

export type LinkedIssueChoice = {
  id: string;
  identifier: string;
  title?: string;
  action?: "link_issue" | "add_issue" | "remove_issue";
};

export function FeedbackLinkedIssueCell({
  row,
  onLink: onLinkProp,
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
  fullCell?: boolean;
}) {
  const wsId = useWorkspaceId() ?? "";
  // The picker lists the current workspace's issues, which the server only
  // accepts where the viewer manages the feedback (can_link).
  const onLink = row.permissions.can_link ? onLinkProp : undefined;
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const query = useDebouncedValue(filter.trim(), 250);
  const linked = row.linked_issue;
  const links = row.linked_issues ?? (linked ? [linked] : []);
  const count = links.filter((issue) => issue.status_category === "in_progress").length;
  const paths = useWorkspacePaths();
  const statusLabel = useStatusLabel(wsId);
  const { t } = useT("issues");
  const [replace, setReplace] = useState(false);

  const issuesQuery = useQuery({
    queryKey: [...experienceFeedbackKeys.all(wsId), "linked-issue-picker", query],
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

  if (!onLink && !links.length) return showEmptyValue ? <CollectionEmptyValue /> : null;
  const close = () => {
    setOpen(false);
    setFilter("");
    setReplace(false);
  };

  return (
    <div
      className={cn(
        "inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1",
        fullCell && "px-3.5 py-2",
        className,
      )}
    >
      {label && <span className="text-muted-foreground">{label}</span>}
      {links.map((issue) => (
        <span key={issue.id} className="inline-flex min-w-0 max-w-full items-center gap-1">
          <AppLink
            href={paths.issueDetail(issueRouteRef(issue))}
            onClick={(e) => e.stopPropagation()}
            className="shrink-0 font-mono text-info hover:underline"
          >
            {issue.identifier}
          </AppLink>
          {issue.status && (
            <span
              className={cn(
                "truncate text-caption",
                issue.status_category === "in_progress"
                  ? "text-info"
                  : issue.status_category === "done"
                    ? "text-success"
                    : "text-muted-foreground",
              )}
            >
              {statusLabel(issue.status)}
            </span>
          )}
        </span>
      ))}
      {count > 1 && (
        <span className="text-caption font-medium text-warning">
          {t(($) => $.feedback_links.warning, { count })}
        </span>
      )}
      {onLink && (
        <PropertyPicker
          open={open}
          onOpenChange={(next) => (next ? setOpen(true) : close())}
          width="w-72"
          align="start"
          searchable
          searchPlaceholder={t(($) => $.feedback_links.search)}
          onSearchChange={setFilter}
          triggerRender={
            <button
              type="button"
              onClick={(e) => e.stopPropagation()}
              className="rounded-md px-1 text-caption text-muted-foreground hover:bg-surface-hover hover:text-foreground"
            >
              {links.length ? t(($) => $.feedback_links.manage) : t(($) => $.feedback_links.link)}
            </button>
          }
          trigger={<span />}
        >
          {linked && (
            <PickerItem selected={replace} onClick={() => setReplace(!replace)}>
              {t(($) => $.feedback_links.replace, { id: linked.identifier })}
            </PickerItem>
          )}
          {links.map((issue) => (
            <PickerItem
              key={issue.id}
              selected={false}
              emptyValue
              onClick={() => {
                onLink(row, { ...issue, action: "remove_issue" });
                close();
              }}
            >
              {t(($) => $.feedback_links.remove, { id: issue.identifier })}
            </PickerItem>
          ))}
          <div className="px-2 py-1 text-caption text-muted-foreground">
            {replace && linked
              ? t(($) => $.feedback_links.replace, { id: linked.identifier })
              : t(($) => $.feedback_links.add)}
          </div>
          {issuesQuery.isLoading ? (
            <div className="px-2 py-3 text-center text-body text-muted-foreground">
              {t(($) => $.feedback_links.loading)}
            </div>
          ) : issues.length === 0 ? (
            <PickerEmpty />
          ) : (
            issues.map((issue) => (
              <PickerItem
                key={issue.id}
                selected={links.some((item) => item.id === issue.id)}
                onClick={() => {
                  onLink(row, {
                    id: issue.id,
                    identifier: issue.identifier,
                    title: issue.title,
                    action: replace ? "link_issue" : "add_issue",
                  });
                  close();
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
      )}
    </div>
  );
}
