"use client";

import type { CollaborationIssue } from "@multica/core/collaboration";
import { useWorkspaceId } from "@multica/core/hooks";
import { useIssueStatuses } from "@multica/core/issue-statuses/hooks";
import { issueRouteRef, useWorkspacePaths } from "@multica/core/paths";
import { StatusIcon } from "../issues/components/status-icon";
import { cn } from "@multica/ui/lib/utils";
import { AppLink } from "../navigation";

export function BoardIssueLink({ issue }: { issue: Pick<CollaborationIssue, "id" | "identifier"> }) {
  const paths = useWorkspacePaths();
  return (
    <AppLink
      href={paths.issueDetail(issueRouteRef(issue))}
      newTabTitle={issue.identifier}
      className="shrink-0 tabular-nums text-muted-foreground transition-colors hover:text-foreground"
    >
      {issue.identifier}
    </AppLink>
  );
}

export function BoardStatusIcon({ status, className }: { status: string; className?: string }) {
  const wsId = useWorkspaceId();
  const { colorOf, iconOf, categoryOf } = useIssueStatuses(wsId);
  return (
    <StatusIcon
      status={status}
      color={colorOf(status)}
      icon={iconOf(status)}
      category={categoryOf(status)}
      className={cn("h-3.5 w-3.5 shrink-0", className)}
    />
  );
}