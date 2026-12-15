"use client";

import { useMemo } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { projectDeliveryIssuesOptions } from "@multica/core/delivery/queries";
import {
  issueStatusWorkflow,
  issueWorkflowListOptions,
  workflowStep,
} from "@multica/core/issue-workflows/queries";
import { useWorkspaceId } from "@multica/core/hooks";
import { useActorName } from "@multica/core/workspace/hooks";
import type { Issue, Project } from "@multica/core/types";
import { cn } from "@multica/ui/lib/utils";
import { Button } from "@multica/ui/components/ui/button";
import { useBoardsT } from "../i18n";
import { BoardStatusIcon } from "../board-issue-link";
import type { CollaborationIndex } from "../boards-model";
import { formatWaitSpan, waitMsSince } from "../task-board/task-board-format";
import { useStatusLabel } from "../../issues/utils/status-label";
import { orderProjectIssues, workflowStepPercent } from "./delivery-model";
import { BoardCompactProgress } from "./board-compact-progress";

/**
 * A project's tasks, shown under its row when expanded. The list comes from the
 * tasks endpoint, not the collaboration snapshot: the snapshot is a recent
 * window and would silently show a subset as if it were everything. The
 * snapshot is still what supplies run state, so the copy says so when a task is
 * outside it.
 *
 * The endpoint pages, so a project with more tasks than one page shows how many
 * it has and offers the rest rather than presenting page one as the whole list.
 */
export function DeliveryDrilldown({
  project,
  index,
  nowIso,
  onOpenIssue,
}: {
  project: Project;
  index: CollaborationIndex | null;
  nowIso: string;
  onOpenIssue: (issue: Issue) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const statusLabel = useStatusLabel(wsId);
  const { getActorName } = useActorName();
  const workflowsQuery = useQuery(issueWorkflowListOptions(wsId));
  const issuesQuery = useInfiniteQuery(projectDeliveryIssuesOptions(wsId, project.id));
  // A task's step is read off the project's workflow, which is the same
  // resolution the task drawer uses — the issue carries no workflow of its own.
  const workflow = issueStatusWorkflow(workflowsQuery.data, [project], {
    project_id: project.id,
  });

  const pages = issuesQuery.data?.pages;
  const total = pages?.[0]?.total ?? 0;
  const hasMore = issuesQuery.hasNextPage;
  const issues = useMemo(() => orderProjectIssues((pages ?? []).flatMap((page) => page.issues)), [pages]);

  if (issuesQuery.isLoading) {
    return (
      <div className="px-4 py-3 text-caption text-muted-foreground">
        {t(($) => $.delivery.drill.loading)}
      </div>
    );
  }

  if (issuesQuery.isError) {
    return (
      <div className="px-4 py-3 text-caption text-destructive" role="alert">
        {t(($) => $.delivery.drill.error)}
      </div>
    );
  }

  if (issues.length === 0) {
    return (
      <div className="px-4 py-3 text-caption text-muted-foreground">
        {t(($) => $.delivery.drill.empty)}
      </div>
    );
  }

  return (
    <table className="w-full min-w-[880px] border-collapse text-caption">
      <caption className="sr-only">{t(($) => $.delivery.drill.caption)}</caption>
      <tbody>
        {issues.map((issue) => {
          const step = workflowStep(workflow, issue.status);
          const percent = workflowStepPercent(workflow?.steps ?? [], issue.status);
          const runs = index?.runsByIssue.get(issue.id) ?? [];
          const latest = runs[0];
          const running = !!latest && latest.status === "running";
          const waitedMs = latest ? waitMsSince(latest.created_at, nowIso) : 0;
          const assignee =
            issue.assignee_type && issue.assignee_id
              ? getActorName(issue.assignee_type, issue.assignee_id)
              : "—";

          return (
            <tr
              key={issue.id}
              className="border-t border-border/60 align-middle transition-colors hover:bg-surface-hover/50"
            >
              <td className="w-8 py-2 pl-4 pr-1">
                <BoardStatusIcon status={issue.status} />
              </td>
              <td className="min-w-0 py-2 pr-3">
                <button
                  type="button"
                  onClick={() => onOpenIssue(issue)}
                  className="block w-full min-w-0 rounded-input text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="block truncate">
                    <span className="tabular-nums text-muted-foreground">{issue.identifier}</span>{" "}
                    <span className="text-foreground">{issue.title}</span>
                  </span>
                  <span className="mt-0.5 inline-flex items-center gap-1 text-caption text-muted-foreground">
                    {statusLabel(issue.status)}
                    {running ? (
                      <span className="text-brand-ink">{t(($) => $.delivery.drill.running)}</span>
                    ) : null}
                  </span>
                </button>
              </td>
              <td className="max-w-32 truncate py-2 pr-3 text-muted-foreground">{assignee}</td>
              <td className="whitespace-nowrap py-2 pr-3 tabular-nums text-muted-foreground">
                {latest && waitedMs > 0 ? formatWaitSpan(waitedMs) : "—"}
              </td>
              <td className="py-2 pr-3 text-muted-foreground" aria-hidden="true">
                —
              </td>
              <td className="py-2 pr-3 text-muted-foreground" aria-hidden="true">
                —
              </td>
              <td className="py-2 pr-3 text-muted-foreground" aria-hidden="true">
                —
              </td>
              <td className="w-48 py-2 pr-3">
                <div className="flex flex-col gap-1">
                  <span className="flex items-baseline gap-1.5">
                    <span className="tabular-nums text-muted-foreground">{percent}%</span>
                    <span className={cn("truncate", running && "text-brand-ink")}>
                      {step ? statusLabel(step.status_key) : statusLabel(issue.status)}
                    </span>
                  </span>
                  <BoardCompactProgress
                    percent={percent}
                    active={running && percent < 100}
                    label={t(($) => $.delivery.drill.step_progress, { percent: String(percent) })}
                  />
                </div>
              </td>
              <td className="w-6 py-2 pr-4" aria-hidden="true" />
            </tr>
          );
        })}
      </tbody>
      {hasMore ? (
        <tfoot>
          <tr className="border-t border-border/60">
            <td colSpan={7} className="py-2 pl-4 pr-3 text-muted-foreground">
              {t(($) => $.delivery.drill.shown_of_total, {
                shown: String(issues.length),
                total: String(total),
              })}
            </td>
            <td colSpan={2} className="py-2 pr-4 text-right">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={issuesQuery.isFetchingNextPage}
                onClick={() => void issuesQuery.fetchNextPage()}
              >
                {t(($) => $.delivery.drill.load_more)}
              </Button>
            </td>
          </tr>
        </tfoot>
      ) : null}
    </table>
  );
}
