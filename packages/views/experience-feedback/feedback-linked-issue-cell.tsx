"use client";

import { useMemo, useState, type ReactElement } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import type { ExperienceFeedbackListItem } from "@multica/core/experience-feedback/types";
import { issueKeys } from "@multica/core/issues/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { useWorkspacePaths, issueRouteRef } from "@multica/core/paths";
import { useStatusLabel } from "../issues/utils/status-label";
import { AppLink } from "../navigation";
import { useT } from "../i18n";
import { cn } from "@multica/ui/lib/utils";
import { useDebouncedValue } from "../common/use-debounced-value";
import { CollectionEmptyValue } from "../layout/collection-list";
import { DeferredPopup } from "../common/deferred-popup";
import { FeedbackLinkedIssueDialog } from "./feedback-linked-issue-dialog";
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
  const linked = row.linked_issue;
  const links = row.linked_issues ?? (linked ? [linked] : []);
  const count = links.filter((issue) => issue.status_category === "in_progress").length;
  const paths = useWorkspacePaths();
  const { t } = useT("issues");
  const [openIssueId, setOpenIssueId] = useState<string | null>(null);
  const openIssue = links.find((issue) => issue.id === openIssueId) ?? null;

  if (!onLink && !links.length) return showEmptyValue ? <CollectionEmptyValue /> : null;
  const trigger = (
    <button
      type="button"
      onClick={(e) => e.stopPropagation()}
      className="rounded-md px-1 text-caption text-muted-foreground hover:bg-surface-hover hover:text-foreground"
    >
      {links.length ? t(($) => $.feedback_links.manage) : t(($) => $.feedback_links.link)}
    </button>
  );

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
          {issue.read_only ? (
            // A task of another workspace opens here read-only instead of
            // navigating away to a workspace the viewer does not belong to.
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenIssueId(issue.id);
              }}
              className="shrink-0 rounded-sm font-mono text-info hover:underline"
            >
              {issue.identifier}
            </button>
          ) : (
            <AppLink
              href={paths.issueDetail(issueRouteRef(issue))}
              onClick={(e) => e.stopPropagation()}
              className="shrink-0 font-mono text-info hover:underline"
            >
              {issue.identifier}
            </AppLink>
          )}
          {issue.status && (
            <LinkedIssueStatus
              wsId={wsId}
              status={issue.status}
              category={issue.status_category}
              name={issue.status_name}
            />
          )}
          <LinkedIssueAssignee name={issue.assignee_name} />
        </span>
      ))}
      {count > 1 && (
        <span className="text-caption font-medium text-warning">
          {t(($) => $.feedback_links.warning, { count })}
        </span>
      )}
      {openIssue && (
        <span onClick={(e) => e.stopPropagation()}>
          <FeedbackLinkedIssueDialog
            wsId={wsId}
            refId={row.display_id}
            issueId={openIssue.id}
            identifier={openIssue.identifier}
            open
            onOpenChange={(next) => {
              if (!next) setOpenIssueId(null);
            }}
          />
        </span>
      )}
      {onLink && (
        // Rows mount one cell each; the picker, its issue search and its
        // popup machinery are mounted only once the trigger is used.
        <DeferredPopup triggerRender={trigger}>
          {(open, setOpen) => (
            <LinkedIssuePicker
              wsId={wsId}
              row={row}
              links={links}
              onLink={onLink}
              open={open}
              setOpen={setOpen}
              trigger={trigger}
            />
          )}
        </DeferredPopup>
      )}
    </div>
  );
}

function LinkedIssueStatus({
  wsId,
  status,
  category,
  name,
}: {
  wsId: string;
  status: string;
  category?: string;
  name?: string;
}) {
  const statusLabel = useStatusLabel(wsId);
  return (
    <span
      className={cn(
        "truncate text-caption",
        category === "in_progress"
          ? "text-info"
          : category === "done"
            ? "text-success"
            : "text-muted-foreground",
      )}
    >
      {name || statusLabel(status)}
    </span>
  );
}

/** Who owns the linked task; an unassigned task says so rather than reading blank. */
function LinkedIssueAssignee({ name }: { name?: string }) {
  const { t } = useT("issues");
  const label = name?.trim();
  return (
    <span className="truncate text-caption text-muted-foreground">
      {label || t(($) => $.feedback_board.unassigned)}
    </span>
  );
}

function LinkedIssuePicker({
  wsId,
  row,
  links,
  onLink,
  open,
  setOpen,
  trigger,
}: {
  wsId: string;
  row: ExperienceFeedbackListItem;
  links: NonNullable<ExperienceFeedbackListItem["linked_issues"]>;
  onLink: (row: ExperienceFeedbackListItem, issue: LinkedIssueChoice | null) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  trigger: ReactElement<Record<string, unknown>>;
}) {
  const { t } = useT("issues");
  const [filter, setFilter] = useState("");
  const [replace, setReplace] = useState(false);
  const query = useDebouncedValue(filter.trim(), 250);
  const linked = row.linked_issue;

  // Issue search results belong to the issue cache, so issue events refresh
  // an open picker and feedback events leave it alone.
  const issuesQuery = useQuery({
    queryKey: [...issueKeys.all(wsId), "feedback-link-picker", query],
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
  const close = () => {
    setOpen(false);
    setFilter("");
    setReplace(false);
  };

  return (
    <PropertyPicker
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      width="w-72"
      align="start"
      searchable
      searchPlaceholder={t(($) => $.feedback_links.search)}
      onSearchChange={setFilter}
      triggerRender={trigger}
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
  );
}
