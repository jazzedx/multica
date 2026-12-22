"use client";

import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { chatCreatedIssuesOptions } from "@multica/core/issues/queries";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { Button } from "@multica/ui/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@multica/ui/components/ui/popover";
import { ListTodo } from "@multica/ui/icons";
import { useT } from "../../i18n";
import { StatusIcon } from "../../issues/components/status-icon";
import { useStatusLabel } from "../../issues/utils/status-label";
import { AppLink } from "../../navigation";

export function ChatCreatedIssues({ sessionId }: { sessionId: string }) {
  const { t } = useT("chat");
  const label = t(($) => $.created_issues.title);
  return (
    <Popover key={sessionId}>
      <PopoverTrigger
        aria-label={label}
        title={label}
        className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-caption text-muted-foreground outline-none transition-colors hover:bg-accent data-[popup-open]:bg-accent focus-visible:ring-1 focus-visible:ring-brand"
      >
        <ListTodo aria-hidden className="size-3.5" />
        <span className="hidden @md:inline">{t(($) => $.created_issues.short)}</span>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} aria-label={label} className="w-80 max-w-[calc(100vw-2rem)] gap-0 p-0">
        <IssueList sessionId={sessionId} />
      </PopoverContent>
    </Popover>
  );
}

function IssueList({ sessionId }: { sessionId: string }) {
  const { t } = useT("chat");
  const { t: common } = useT("common");
  const wsId = useWorkspaceId();
  const paths = useWorkspacePaths();
  const statusLabel = useStatusLabel(wsId);
  const { entryOf } = useIssueStatuses(wsId);
  const { data, isError, refetch } = useQuery(chatCreatedIssuesOptions(wsId, sessionId));
  const rows = isError ? undefined : data;

  return (
    <>
      <div className="flex items-center justify-between border-b px-3 py-2 text-label font-medium">
        {t(($) => $.created_issues.title)}
        {rows && <span className="text-caption tabular-nums text-muted-foreground">{rows.length}</span>}
      </div>
      {isError ? (
        <div className="flex items-center justify-between gap-2 p-3 text-caption" role="alert">
          {t(($) => $.created_issues.error)}
          <Button size="sm" variant="outline" onClick={() => void refetch()}>{t(($) => $.wakeup.retry)}</Button>
        </div>
      ) : !rows?.length ? (
        <p className="p-3 text-caption text-muted-foreground" role="status">
          {rows ? t(($) => $.created_issues.empty) : common(($) => $.loading)}
        </p>
      ) : (
        <ul className="max-h-[min(60vh,28rem)] overflow-y-auto overscroll-contain p-1">
          {rows.map((issue) => {
            const status = entryOf(issue.status);
            return (
              <li key={issue.id}>
                <AppLink
                  href={paths.issueDetail(issueRouteRef(issue))}
                  className="flex flex-col gap-1 rounded-md px-2 py-2 outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-brand"
                >
                  <span className="flex items-center gap-1.5 text-caption text-muted-foreground">
                    <StatusIcon status={issue.status} category={status?.category} color={status?.color} icon={status?.icon} className="size-3.5" />
                    {issue.identifier}
                    <span className="ml-auto truncate">{statusLabel(issue.status)}</span>
                  </span>
                  <span className="line-clamp-2 text-body wrap-anywhere" title={issue.title}>{issue.title}</span>
                </AppLink>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
