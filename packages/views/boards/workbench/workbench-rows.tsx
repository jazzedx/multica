"use client";

import { useMemo } from "react";
import { useWorkspaceId } from "@multica/core/hooks";
import { useActorName } from "@multica/core/workspace/hooks";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import type { Project } from "@multica/core/types";
import type { WorkbenchIssue } from "@multica/core/workbench";
import { ArrowUpRight, CornerDownRight } from "@multica/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@multica/ui/components/ui/tooltip";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "../../navigation";
import { useStatusLabel } from "../../issues/utils/status-label";
import { BoardStatusIcon, BoardIssueLink } from "../board-issue-link";
import { useBoardsT } from "../i18n";
import { waitMsSince } from "../task-board/task-board-format";

type Translate = ReturnType<typeof useBoardsT>["t"];
export function formatWorkbenchAge(t: Translate, at: string, now: string) {
  const mins = Math.floor(waitMsSince(at, now) / 60000);
  if (mins < 1) return t(($) => $.workbench.age.just);
  if (mins < 60) return t(($) => $.workbench.age.minutes, { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t(($) => $.workbench.age.hours, { count: hours });
  const days = Math.floor(hours / 24);
  const left = hours % 24;
  return left
    ? t(($) => $.workbench.age.both, { days, hours: left })
    : t(($) => $.workbench.age.days, { count: days });
}

function nextStep(item: WorkbenchIssue, t: Translate) {
  if (item.review) return t(($) => $.workbench.actions.review);
  if (
    item.reason === "blocked" ||
    item.reason === "failed" ||
    item.reason === "children" ||
    item.reason === "directory" ||
    item.reason === "queue" ||
    item.reason === "scheduled"
  )
    return t(($) => $.workbench.reasons[item.reason]);
  if (item.mentioned) return t(($) => $.workbench.actions.mention);
  if (item.reason === "review" || item.reason === "running")
    return t(($) => $.workbench.reasons[item.reason]);
  if (!item.assignee_id) return t(($) => $.workbench.actions.assign);
  if (item.stale) return t(($) => $.workbench.actions.follow);
  return t(($) => $.workbench.actions.open);
}

const grid =
  "grid grid-cols-1 items-center gap-x-3 gap-y-2 px-3 @xl:px-4 @3xl:grid-cols-[minmax(0,2.5fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_1rem]";

export function WorkbenchRows({
  items,
  projects,
  now,
  onOpen,
  onOpenMention,
  compact = false,
}: {
  items: readonly WorkbenchIssue[];
  projects: readonly Project[] | undefined;
  now: string;
  onOpen: (item: WorkbenchIssue) => void;
  /** Opens a mention row at the comment that mentioned the viewer. */
  onOpenMention?: (item: WorkbenchIssue) => void;
  compact?: boolean;
}) {
  const { t } = useBoardsT();
  const paths = useWorkspacePaths();
  const statusLabel = useStatusLabel(useWorkspaceId());
  const { getActorName } = useActorName();
  const projectNames = useMemo(() => new Map(projects?.map((p) => [p.id, p.title])), [projects]);
  const openItem = (item: WorkbenchIssue) => {
    if (item.mentioned && onOpenMention) onOpenMention(item);
    else onOpen(item);
  };
  return (
    <>
      {!compact && (
        <div
          aria-hidden
          className={cn(
            grid,
            "hidden border-b bg-muted/25 py-2 text-caption text-muted-foreground @3xl:grid",
          )}
        >
          <span>{t(($) => $.workbench.columns.task)}</span>
          <span>{t(($) => $.workbench.columns.owner)}</span>
          <span>{t(($) => $.workbench.columns.signal)}</span>
          <span>{t(($) => $.workbench.columns.time)}</span>
        </div>
      )}
      <ul className="divide-y">
        {items.map((item) => {
          const waiting = !!item.waiting_since;
          const age = formatWorkbenchAge(t, item.waiting_since ?? item.last_active, now);
          const old = waiting && waitMsSince(item.waiting_since!, now) > 86400000;
          const actor =
            item.assignee_type && item.assignee_id
              ? getActorName(item.assignee_type, item.assignee_id)
              : null;
          const project = item.project_id && projectNames.get(item.project_id);
          const action = nextStep(item, t);
          return (
            <li
              key={item.id}
              className={cn(
                grid,
                "group py-3 transition-colors duration-150 ease-ui-out hover:bg-surface-hover motion-reduce:transition-none",
              )}
            >
              <div className="col-span-full min-w-0 space-y-1 @3xl:col-span-1">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        className="block w-full truncate rounded-sm text-left text-label font-medium hover:text-brand focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => openItem(item)}
                      />
                    }
                  >
                    {item.title}
                  </TooltipTrigger>
                  <TooltipContent>{item.title}</TooltipContent>
                </Tooltip>
                <div className="flex min-w-0 items-center gap-2 text-caption text-muted-foreground">
                  <BoardIssueLink issue={item} />
                  {project && item.project_id ? (
                    <AppLink
                      className="min-w-0 truncate hover:text-foreground"
                      href={paths.projectDetail(item.project_id)}
                    >
                      {project}
                    </AppLink>
                  ) : null}
                  {item.parent_identifier ? (
                    <AppLink
                      className="flex min-w-0 items-center gap-1 truncate text-caption text-muted-foreground hover:text-foreground"
                      href={paths.issueDetail(
                        issueRouteRef({ id: item.parent_identifier, identifier: item.parent_identifier }),
                      )}
                    >
                      <CornerDownRight className="size-3 shrink-0" aria-hidden />
                      <span
                        className="truncate"
                        title={t(($) => $.workbench.parent, {
                          id: item.parent_identifier,
                          title: item.parent_title,
                        })}
                      >
                        {t(($) => $.workbench.parent, { id: item.parent_identifier, title: item.parent_title })}
                      </span>
                    </AppLink>
                  ) : null}
                  {item.mentioned && (
                    <span className="shrink-0 text-brand">{t(($) => $.workbench.mention)}</span>
                  )}
                </div>
              </div>
              <div className="min-w-0 space-y-1 text-caption">
                <span className="block truncate font-medium">
                  {actor ??
                    (item.assignee_id
                      ? t(($) => $.workbench.unknown)
                      : t(($) => $.workbench.scopes.unassigned))}
                </span>
                <span className="flex items-center gap-1 text-muted-foreground">
                  <BoardStatusIcon status={item.status} />
                  <span className="truncate">{statusLabel(item.status)}</span>
                </span>
              </div>
              <div className="min-w-0 space-y-1 text-caption">
                <button
                  type="button"
                  onClick={() => openItem(item)}
                  className={cn(
                    "block max-w-full truncate rounded-sm text-left font-medium text-brand hover:underline focus-visible:ring-2 focus-visible:ring-ring",
                    item.reason === "failed" && "text-destructive",
                    (item.reason === "blocked" || item.stale) && "text-warning",
                  )}
                >
                  {action}
                </button>
                <span className="block truncate text-muted-foreground">
                  {item.trouble && item.reason !== "blocked" && item.reason !== "failed"
                    ? t(($) => $.workbench.trouble)
                    : item.assignee_type
                      ? t(($) => $.workbench.types[item.assignee_type!])
                      : t(($) => $.workbench.types.none)}
                </span>
              </div>
              <div className="col-span-full flex flex-wrap items-center justify-between gap-1 text-caption tabular-nums text-muted-foreground @3xl:col-span-1 @3xl:block @3xl:space-y-1">
                <span className={cn("block", old && "font-medium text-warning")}>
                  {waiting ? t(($) => $.workbench.wait, { age }) : t(($) => $.workbench.last, { age })}
                </span>
                {item.due_date ? (
                  <time
                    dateTime={item.due_date}
                    className={cn(
                      "block",
                      item.overdue && "font-medium text-destructive",
                      item.due_soon && "font-medium text-warning",
                    )}
                  >
                    {item.overdue
                      ? t(($) => $.workbench.late_date, { day: item.due_date })
                      : item.due_soon
                        ? t(($) => $.workbench.near_date, { day: item.due_date })
                        : t(($) => $.workbench.due, { day: item.due_date })}
                  </time>
                ) : null}
              </div>
              <AppLink
                aria-label={t(($) => $.workbench.open_issue, { id: item.identifier })}
                href={paths.issueDetail(issueRouteRef(item))}
                className="hidden text-muted-foreground hover:text-brand @3xl:block"
              >
                <ArrowUpRight className="size-4" aria-hidden />
              </AppLink>
            </li>
          );
        })}
      </ul>
    </>
  );
}
