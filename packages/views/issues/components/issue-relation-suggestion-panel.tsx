"use client";

import { useState } from "react";
import { AlertTriangle, ChevronDown, ExternalLink, Link2, Loader2Icon, Sparkles, X } from "@multica/ui/icons";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import type { IssueRelationSuggestion, IssueRelationType } from "@multica/core/types";
import { useWorkspacePaths, issueRouteRef } from "@multica/core/paths";
import { useWorkspaceId } from "@multica/core/hooks";
import { AppLink } from "../../navigation";
import { useT } from "../../i18n";
import { useStatusLabel } from "../utils/status-label";

export interface PendingIssueRelation {
  issue_id: string;
  relation_type: Exclude<IssueRelationType, "weak">;
  reason: string;
  source: "suggestion" | "manual";
}

const RELATION_TYPE_CLASS: Record<string, string> = {
  duplicate: "bg-destructive/10 text-destructive",
  related: "bg-info/10 text-info",
  parent: "bg-success/10 text-success",
  dependency: "bg-warning/10 text-warning",
  weak: "bg-muted text-muted-foreground",
};

/**
 * "Possibly related tasks" panel for the create-issue forms (VTX-447, option A):
 * inline under the description, at most 3 items, nothing rendered when empty.
 */
export function IssueRelationSuggestionPanel({
  items,
  loading,
  failed,
  pending,
  onView,
  onAppend,
  onLink,
  onUnlink,
  onIgnore,
  className,
}: {
  className?: string;
  items: readonly IssueRelationSuggestion[];
  loading: boolean;
  failed: boolean;
  pending: readonly PendingIssueRelation[];
  onView: (item: IssueRelationSuggestion) => void;
  onAppend: (item: IssueRelationSuggestion) => void;
  onLink: (item: IssueRelationSuggestion) => void;
  onUnlink: (issueId: string) => void;
  onIgnore: () => void;
}) {
  const { t } = useT("modals");
  const paths = useWorkspacePaths();
  const wsId = useWorkspaceId();
  const statusLabel = useStatusLabel(wsId);
  const [appendingId, setAppendingId] = useState<string | null>(null);
  const high = items.find((item) => item.high_similarity);
  const linkedIds = new Set(pending.map((p) => p.issue_id));

  // No suggestions yet: never mount the bordered shell just to show a spinner —
  // a lookup that finds nothing would mount then unmount it, making the create
  // box grow and snap back (VTX-491). The spinner only rides along with an
  // already-visible list while a newer lookup runs.
  if (items.length === 0) {
    if (loading || !failed) return null;
    return (
      <div className={cn("mx-5 mb-2 text-caption text-muted-foreground", className)}>
        {t(($) => $.create_issue.relation_suggestions.failed)}
      </div>
    );
  }

  const relationLabel = (type: string) => {
    switch (type) {
      case "duplicate":
        return t(($) => $.create_issue.relation_suggestions.types.duplicate);
      case "related":
        return t(($) => $.create_issue.relation_suggestions.types.related);
      case "parent":
        return t(($) => $.create_issue.relation_suggestions.types.parent);
      case "dependency":
        return t(($) => $.create_issue.relation_suggestions.types.dependency);
      default:
        return t(($) => $.create_issue.relation_suggestions.types.weak);
    }
  };

  return (
    <div
      aria-live="polite"
      data-testid="issue-relation-suggestions"
      className={cn(
        "mx-5 mb-2 max-h-64 min-h-0 shrink overflow-y-auto rounded-lg border bg-muted/30 p-2",
        className,
      )}
    >
      <div className="mb-1 flex items-center gap-1.5 text-caption text-muted-foreground">
        <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{t(($) => $.create_issue.relation_suggestions.title)}</span>
        {loading && <Loader2Icon className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="ml-auto"
          aria-label={t(($) => $.create_issue.relation_suggestions.ignore)}
          onClick={onIgnore}
        >
          <X />
        </Button>
      </div>

      {high && (
        <div className="mb-2 rounded-md border border-warning/40 bg-warning/10 p-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-label font-medium">
                {t(($) => $.create_issue.relation_suggestions.high_similarity_title, {
                  identifier: high.issue.identifier,
                  title: high.issue.title,
                })}
              </p>
              <p className="text-caption text-muted-foreground">{high.reason}</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <Button type="button" size="sm" variant="outline" onClick={() => onView(high)}>
                  {t(($) => $.create_issue.relation_suggestions.view_existing)}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={appendingId === high.issue.id}
                  onClick={() => {
                    setAppendingId(high.issue.id);
                    void Promise.resolve(onAppend(high)).finally(() => setAppendingId(null));
                  }}
                >
                  {t(($) => $.create_issue.relation_suggestions.append_existing)}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={linkedIds.has(high.issue.id)}
                  onClick={() => onLink(high)}
                >
                  {t(($) => $.create_issue.relation_suggestions.link_existing)}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={onIgnore}>
                  {t(($) => $.create_issue.relation_suggestions.create_anyway)}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ul className="space-y-1">
        {items.map((item) => {
          const linked = linkedIds.has(item.issue.id);
          return (
            <li
              key={item.issue.id}
              className="flex min-w-0 items-start gap-2 rounded-md px-1 py-1 text-caption"
            >
              <span
                className={cn(
                  "mt-0.5 inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-micro font-medium",
                  RELATION_TYPE_CLASS[item.relation_type] ?? RELATION_TYPE_CLASS.weak,
                )}
              >
                {relationLabel(item.relation_type)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 font-mono text-muted-foreground">{item.issue.identifier}</span>
                  <AppLink
                    href={paths.issueDetail(issueRouteRef(item.issue))}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 flex-1 truncate hover:underline"
                    title={item.issue.title}
                  >
                    {item.issue.title}
                  </AppLink>
                  <span className="shrink-0 text-muted-foreground">{statusLabel(item.issue.status)}</span>
                </div>
                <p className="truncate text-muted-foreground">
                  {[
                    item.issue.project?.name,
                    item.issue.assignee?.name,
                    item.issue.updated_at ? item.issue.updated_at.slice(0, 10) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <p className="text-muted-foreground">
                  {t(($) => $.create_issue.relation_suggestions.reason_prefix)} {item.reason}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(($) => $.create_issue.relation_suggestions.view_existing)}
                  onClick={() => onView(item)}
                >
                  <ExternalLink />
                </Button>
                {item.relation_type !== "weak" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={linked
                      ? t(($) => $.create_issue.relation_suggestions.unlink)
                      : t(($) => $.create_issue.relation_suggestions.link)}
                    aria-pressed={linked}
                    onClick={() => (linked ? onUnlink(item.issue.id) : onLink(item))}
                  >
                    <Link2 className={linked ? "text-brand" : undefined} />
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {failed && (
        <p className="pt-1 text-caption text-muted-foreground">
          {t(($) => $.create_issue.relation_suggestions.failed)}
        </p>
      )}
    </div>
  );
}

/**
 * Compact form of the relation suggestions for the create-issue dialog footer
 * (VTX-516): a single-line hint with a count bubble, hidden until a lookup
 * finds something. Clicking it opens the list below; each task stays on one
 * line with its title truncated.
 */
export function IssueRelationSuggestionHint({
  items,
  loading,
  failed,
  pending,
  onView,
  onAppend,
  onLink,
  onUnlink,
  onIgnore,
  className,
}: {
  className?: string;
  items: readonly IssueRelationSuggestion[];
  loading: boolean;
  failed: boolean;
  pending: readonly PendingIssueRelation[];
  onView: (item: IssueRelationSuggestion) => void;
  onAppend: (item: IssueRelationSuggestion) => void;
  onLink: (item: IssueRelationSuggestion) => void;
  onUnlink: (issueId: string) => void;
  onIgnore: () => void;
}) {
  const { t } = useT("modals");
  const paths = useWorkspacePaths();
  const wsId = useWorkspaceId();
  const statusLabel = useStatusLabel(wsId);
  const [open, setOpen] = useState(false);
  const [appendingId, setAppendingId] = useState<string | null>(null);
  const high = items.find((item) => item.high_similarity);
  const linkedIds = new Set(pending.map((p) => p.issue_id));

  if (items.length === 0) {
    if (loading || !failed) return null;
    return (
      <span className={cn("text-caption text-muted-foreground", className)}>
        {t(($) => $.create_issue.relation_suggestions.failed)}
      </span>
    );
  }

  const relationLabel = (type: string) => {
    switch (type) {
      case "duplicate":
        return t(($) => $.create_issue.relation_suggestions.types.duplicate);
      case "related":
        return t(($) => $.create_issue.relation_suggestions.types.related);
      case "parent":
        return t(($) => $.create_issue.relation_suggestions.types.parent);
      case "dependency":
        return t(($) => $.create_issue.relation_suggestions.types.dependency);
      default:
        return t(($) => $.create_issue.relation_suggestions.types.weak);
    }
  };

  const ignore = () => {
    setOpen(false);
    onIgnore();
  };

  return (
    <div className={cn("min-w-0", className)} data-testid="issue-relation-hint">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <button
              type="button"
              className="flex min-h-7 max-w-full items-center gap-1.5 rounded-md px-1.5 text-caption text-muted-foreground transition-colors duration-150 ease-ui-out hover:bg-surface-hover hover:text-foreground motion-reduce:transition-none"
              aria-label={`${t(($) => $.create_issue.relation_suggestions.title)} (${items.length})`}
            >
              <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{t(($) => $.create_issue.relation_suggestions.title)}</span>
              <span
                data-testid="issue-relation-count"
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-brand/10 px-1 text-micro font-medium tabular-nums text-brand"
              >
                {items.length}
              </span>
              {loading && (
                <Loader2Icon className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              )}
              <ChevronDown
                className={cn(
                  "size-3 shrink-0 transition-transform duration-150 ease-ui-out motion-reduce:transition-none",
                  open && "rotate-180",
                )}
                aria-hidden="true"
              />
            </button>
          }
        />
        <PopoverContent
          side="bottom"
          align="start"
          collisionPadding={8}
          className="max-h-[min(22rem,var(--available-height))] w-[min(30rem,calc(100vw-2rem))] overflow-y-auto p-2"
        >
          <div className="mb-1 flex items-center gap-1.5 px-1 text-caption text-muted-foreground">
            <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{t(($) => $.create_issue.relation_suggestions.title)}</span>
            <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-brand/10 px-1 text-micro font-medium tabular-nums text-brand">
              {items.length}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="ml-auto"
              aria-label={t(($) => $.create_issue.relation_suggestions.ignore)}
              onClick={ignore}
            >
              <X />
            </Button>
          </div>

          {high && (
            <div className="mb-2 rounded-md border border-warning/40 bg-warning/10 p-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-label font-medium">
                    {t(($) => $.create_issue.relation_suggestions.high_similarity_title, {
                      identifier: high.issue.identifier,
                      title: high.issue.title,
                    })}
                  </p>
                  <p className="text-caption text-muted-foreground">{high.reason}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <Button type="button" size="sm" variant="outline" onClick={() => onView(high)}>
                      {t(($) => $.create_issue.relation_suggestions.view_existing)}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={appendingId === high.issue.id}
                      onClick={() => {
                        setAppendingId(high.issue.id);
                        void Promise.resolve(onAppend(high)).finally(() => setAppendingId(null));
                      }}
                    >
                      {t(($) => $.create_issue.relation_suggestions.append_existing)}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={linkedIds.has(high.issue.id)}
                      onClick={() => onLink(high)}
                    >
                      {t(($) => $.create_issue.relation_suggestions.link_existing)}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={ignore}>
                      {t(($) => $.create_issue.relation_suggestions.create_anyway)}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          <ul className="space-y-0.5">
            {items.map((item) => {
              const linked = linkedIds.has(item.issue.id);
              return (
                <li
                  key={item.issue.id}
                  className="flex min-w-0 items-center gap-2 whitespace-nowrap rounded-md px-1.5 py-1.5 text-caption hover:bg-surface-hover"
                >
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-micro font-medium",
                      RELATION_TYPE_CLASS[item.relation_type] ?? RELATION_TYPE_CLASS.weak,
                    )}
                  >
                    {relationLabel(item.relation_type)}
                  </span>
                  <span className="shrink-0 font-mono text-muted-foreground">{item.issue.identifier}</span>
                  <AppLink
                    href={paths.issueDetail(issueRouteRef(item.issue))}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 flex-1 truncate whitespace-nowrap hover:underline"
                    title={item.issue.title}
                  >
                    {item.issue.title}
                  </AppLink>
                  <span className="shrink-0 text-muted-foreground">{statusLabel(item.issue.status)}</span>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t(($) => $.create_issue.relation_suggestions.view_existing)}
                      onClick={() => onView(item)}
                    >
                      <ExternalLink />
                    </Button>
                    {item.relation_type !== "weak" && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={linked
                          ? t(($) => $.create_issue.relation_suggestions.unlink)
                          : t(($) => $.create_issue.relation_suggestions.link)}
                        aria-pressed={linked}
                        onClick={() => (linked ? onUnlink(item.issue.id) : onLink(item))}
                      >
                        <Link2 className={linked ? "text-brand" : undefined} />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {failed && (
            <p className="px-1 pt-1 text-caption text-muted-foreground">
              {t(($) => $.create_issue.relation_suggestions.failed)}
            </p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
