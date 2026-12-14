"use client";

import { useMemo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueWorkflowListOptions } from "@multica/core/issue-workflows";
import { useIssueStatuses } from "@multica/core/issue-statuses";
import { Badge } from "@multica/ui/components/ui/badge";
import { UNIFIED_COPY } from "./copy";
import {
  findUnifiedWorkflow,
  groupUnifiedStages,
  type UnifiedStageGroup,
} from "./stage-model";

/**
 * The four blocks of the unified full-chain pipeline. Each block lists the
 * columns it owns and marks whether a column is a human gate or an agent step,
 * so a reader sees the whole chain without opening the workflow editor.
 */
export function UnifiedStageBlocks({ groups }: { groups: readonly UnifiedStageGroup[] }) {
  if (groups.length === 0) return null;
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-auto p-4">
      {groups.map((group) => (
        <section
          key={group.key}
          aria-label={group.title}
          className="rounded-lg border border-border bg-card p-4"
        >
          <header className="flex items-baseline justify-between gap-3">
            <h2 className="font-heading text-title-sm font-semibold">{group.title}</h2>
            <span className="text-caption text-muted-foreground">
              {UNIFIED_COPY.columnCount(group.columns.length)}
            </span>
          </header>
          {group.columns.length === 0 ? (
            <p className="mt-2 text-caption text-muted-foreground">
              {UNIFIED_COPY.emptyBlock}
            </p>
          ) : (
            <ol className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {group.columns.map((column, index) => (
                <li
                  key={column.key}
                  className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2"
                >
                  <span className="text-body">
                    <span className="mr-2 tabular-nums text-muted-foreground">
                      {index + 1}
                    </span>
                    {column.title}
                  </span>
                  <Badge
                    variant={column.gate ? "secondary" : "outline"}
                    className="shrink-0"
                  >
                    {column.gate ? UNIFIED_COPY.gate : UNIFIED_COPY.agent}
                  </Badge>
                </li>
              ))}
            </ol>
          )}
        </section>
      ))}
    </div>
  );
}

/**
 * Workspace-level page for the unified pipeline. It resolves the seeded
 * workflow by name and folds its columns into the four blocks; an unseeded
 * workspace says so instead of showing an empty chain.
 */
export function UnifiedPipelineView() {
  const wsId = useWorkspaceId();
  const workflowsQuery = useQuery(issueWorkflowListOptions(wsId));
  const statuses = useIssueStatuses(wsId);

  const workflow = useMemo(
    () => findUnifiedWorkflow(workflowsQuery.data ?? []),
    [workflowsQuery.data],
  );
  const groups = useMemo(() => {
    if (!workflow) return [];
    const statusNames = Object.fromEntries(
      statuses.statuses.map((status) => [status.key, status.name]),
    );
    return groupUnifiedStages(workflow, statusNames);
  }, [workflow, statuses.statuses]);

  if (workflowsQuery.isLoading) {
    return <CenteredNote>{UNIFIED_COPY.loading}</CenteredNote>;
  }
  if (workflowsQuery.isError) {
    return (
      <CenteredNote role="alert" tone="destructive">
        {UNIFIED_COPY.loadFailed}
      </CenteredNote>
    );
  }
  if (!workflow) {
    return <CenteredNote role="status">{UNIFIED_COPY.notSeeded}</CenteredNote>;
  }
  return <UnifiedStageBlocks groups={groups} />;
}

function CenteredNote({
  role,
  tone,
  children,
}: {
  role?: "alert" | "status";
  tone?: "destructive";
  children: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center p-4">
      <p
        role={role}
        className={
          tone === "destructive"
            ? "max-w-md text-center text-body text-destructive"
            : "max-w-md text-center text-body text-muted-foreground"
        }
      >
        {children}
      </p>
    </div>
  );
}
