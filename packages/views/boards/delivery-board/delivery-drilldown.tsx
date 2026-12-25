"use client";

import { useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { noProjectDeliveryIssuesOptions, projectDeliveryIssuesOptions } from "@multica/core/delivery";
import { useWorkspaceId } from "@multica/core/hooks";
import { issueStatusWorkflow, issueWorkflowListOptions } from "@multica/core/issue-workflows/queries";
import { useActorName } from "@multica/core/workspace/hooks";
import type { DeliveryRiskItem, DeliveryRiskKind, Project } from "@multica/core/types";
import { useDebouncedValue } from "../../common/use-debounced-value";
import { Input } from "@multica/ui/components/ui/input";
import { Button } from "@multica/ui/components/ui/button";
import { useBoardsT } from "../i18n";
import { BoardStatusIcon } from "../board-issue-link";
import type { CollaborationIndex } from "../boards-model";
import { useStatusLabel } from "../../issues/utils/status-label";
import { ProjectPinBadge } from "../../issues/components/project-pin-badge";
import { BoardCompactProgress } from "./board-compact-progress";
import { loadedIssues, taskStepPercent } from "./delivery-model";
import { RiskKindBadges } from "./delivery-risk-section";

export function DeliveryDrilldown({
  project,
  index,
  risks = [],
  onOpenIssue,
}: {
  /** The project whose tasks to list; omit for the 无项目 group. */
  project?: Project;
  index: CollaborationIndex | null;
  /** Risk tasks of this list, marked inline on their rows. */
  risks?: DeliveryRiskItem[];
  onOpenIssue: (id: string) => void;
}) {
  const { t } = useBoardsT();
  const wsId = useWorkspaceId();
  const statusLabel = useStatusLabel(wsId);
  const { getActorName } = useActorName();
  const [search, setSearch] = useState("");
  const phrase = useDebouncedValue(search.trim(), 250);
  const projectQuery = useInfiniteQuery({
    ...projectDeliveryIssuesOptions(wsId, project?.id ?? "", phrase),
    enabled: !!project,
  });
  const noProjectQuery = useInfiniteQuery({
    ...noProjectDeliveryIssuesOptions(wsId, phrase),
    enabled: !project,
  });
  const query = project ? projectQuery : noProjectQuery;
  const issues = useMemo(() => loadedIssues(query.data?.pages ?? []), [query.data]);
  const total = query.data?.pages.at(-1)?.total ?? 0;
  const changed = !query.hasNextPage && issues.length !== total && !query.isError;
  // A task's step is read off its project's workflow — the same resolution the
  // task drawer uses, because an issue carries no workflow of its own. Tasks
  // outside every project use the workspace default workflow.
  const workflowsQuery = useQuery(issueWorkflowListOptions(wsId));
  const steps =
    issueStatusWorkflow(workflowsQuery.data, project ? [project] : [], {
      project_id: project?.id ?? null,
    })?.steps ?? [];
  const riskKinds = useMemo(() => {
    const map = new Map<string, DeliveryRiskKind[]>();
    for (const item of risks) map.set(item.id, item.kinds);
    return map;
  }, [risks]);

  const loading = query.isLoading || search.trim() !== phrase;
  const empty = !query.isError && !changed && !issues.length;
  const allowSearch = !!search || !!phrase || (project?.issue_count ?? total) > 10 || total > 10;

  return (
    <section aria-label={t(($) => $.delivery.drill.caption)} className="border-t border-border/60">
      {allowSearch ? (
        <div className="px-4 pt-2">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            type="search"
            className="max-w-sm"
            placeholder={t(($) => $.delivery.drill.search)}
            aria-label={t(($) => $.delivery.drill.search)}
          />
        </div>
      ) : null}
      {loading || empty ? (
        <p role="status" className="px-4 py-3 text-caption text-muted-foreground">
          {loading
            ? t(($) => $.delivery.drill.loading)
            : phrase
              ? t(($) => $.delivery.drill.no_match)
              : t(($) => $.delivery.drill.empty)}
        </p>
      ) : (
        <>
          <ul>
            {issues.map((issue) => {
              const latest = index?.runsByIssue.get(issue.id)?.[0];
              const percent = taskStepPercent(steps, issue);
              const running = latest?.status === "running";
              const assignee =
                issue.assignee_type && issue.assignee_id
                  ? getActorName(issue.assignee_type, issue.assignee_id)
                  : t(($) => $.delivery.unassigned);
              return (
                <li key={issue.id} className="border-b border-border/60">
                  <button
                    type="button"
                    onClick={() => onOpenIssue(issue.id)}
                    className="grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-3 py-2 text-left text-caption hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @2xl:grid-cols-[auto_minmax(0,1fr)_minmax(5rem,18%)_minmax(5rem,15%)] @2xl:gap-x-4 @2xl:px-6"
                  >
                    <BoardStatusIcon status={issue.status} />
                    <span className="min-w-0 break-words">
                      <RiskKindBadges kinds={riskKinds.get(issue.id) ?? []} />{" "}
                      <span className="mr-2 tabular-nums text-muted-foreground">{issue.identifier}</span>{" "}
                      <span>{issue.title}</span>
                      {issue.pinned_rank != null && (
                        <span className="ml-1 inline-flex align-middle">
                          <ProjectPinBadge />
                        </span>
                      )}
                    </span>
                    <span className="col-start-2 truncate text-muted-foreground @2xl:col-auto">
                      {assignee}
                    </span>
                    <span className="col-start-3 row-start-1 flex max-w-40 flex-col gap-1 @2xl:col-auto @2xl:row-auto">
                      <span className="flex items-baseline gap-1.5 tabular-nums">
                        {percent === null ? null : (
                          <span className="text-muted-foreground">{percent}%</span>
                        )}
                        <span className="truncate">{statusLabel(issue.status)}</span>
                        {running && issue.status !== "done" && issue.status !== "cancelled" ? (
                          <span className="text-brand">{t(($) => $.delivery.drill.running)}</span>
                        ) : null}
                      </span>
                      {percent === null ? null : (
                        <BoardCompactProgress
                          percent={percent}
                          active={running && percent < 100}
                          label={t(($) => $.delivery.drill.step_progress, { percent: String(percent) })}
                        />
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-caption">
            {query.isError || changed ? (
              <>
                <span role="alert" className="text-destructive">
                  {changed ? t(($) => $.delivery.drill.changed) : t(($) => $.delivery.drill.error)}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={query.isFetching}
                  onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}
                >
                  {t(($) => $.delivery.retry)}
                </Button>
              </>
            ) : (
              <>
                <span role="status" className="tabular-nums text-muted-foreground">
                  {t(($) => $.delivery.drill.loaded, { shown: issues.length, total })}
                </span>
                {query.hasNextPage ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void query.fetchNextPage()}
                    disabled={query.isFetching}
                  >
                    {query.isFetchingNextPage
                      ? t(($) => $.delivery.drill.loading)
                      : t(($) => $.delivery.drill.more)}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
