"use client";

import { useCallback, useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { collaborationOptions } from "@multica/core/collaboration";
import { useWorkspaceId } from "@multica/core/hooks";
import { activityOptions, repositoryListOptions } from "@multica/core/resources";
import { indexCollaboration, type CollaborationIndex } from "../boards-model";
import { shiftCalendarDay, todayInTz, localCalendarDayRange } from "../../resources/activity-time";
import { useViewingTimezone } from "../../common/use-viewing-timezone";
import {
  averageWaitHours,
  compareWaitDelta,
  countAgentMerges,
  countUnlinkedMerges,
  formatAverageWait,
  mergeRowsFromActivity,
  openRowsFromActivity,
  pickPipelineRepos,
  sortedReadyRepositories,
} from "./pipeline-board-model";
import {
  aggregateActivitySummary,
  aggregateContributors,
  aggregateDayBuckets,
  activityPartial,
  rowsFromQueries,
} from "./pipeline-activity-aggregate";
import type { usePipelineFilters } from "./pipeline-filters";

type PipelineFilterState = ReturnType<typeof usePipelineFilters>;

export function usePipelineActivity(filters: PipelineFilterState) {
  const wsId = useWorkspaceId();
  const tz = useViewingTimezone();
  const { range, repositoryId, page, perPage, dayCount } = filters;

  const repos = useQuery(repositoryListOptions(wsId));
  const allRepos = useMemo(() => repos.data?.repositories ?? [], [repos.data]);
  const readyRepos = useMemo(() => sortedReadyRepositories(allRepos), [allRepos]);
  const picked = useMemo(() => pickPipelineRepos(allRepos), [allRepos]);
  const scopedRepos = useMemo(() => {
    const hit = repositoryId ? readyRepos.find((repo) => repo.id === repositoryId) : undefined;
    return hit ? [hit] : readyRepos;
  }, [readyRepos, repositoryId]);
  // The open-pull section reads one repository, and that repository already has
  // a window request, so its pulls ride along instead of costing a second sweep.
  const openRepoId = scopedRepos.length === 1 ? scopedRepos[0]!.id : picked.primary?.id ?? "";
  const toolId = picked.tool?.id;

  const priorRange = useMemo(() => {
    const untilDate = shiftCalendarDay(todayInTz(tz), -dayCount);
    return localCalendarDayRange(shiftCalendarDay(untilDate, -(dayCount - 1)), untilDate);
  }, [dayCount, tz]);

  const activityQueries = useQueries({
    queries: scopedRepos.map((repo) =>
      activityOptions(wsId, repo.id, range, page, tz, perPage, {
        includeOpen: repo.id === openRepoId,
      }),
    ),
  });
  // The wait-time delta compares against the window before this one and reads
  // merge timings only, so it skips each repository's commit sweep.
  const priorQueries = useQueries({
    queries: scopedRepos.map((repo) => ({
      ...activityOptions(wsId, repo.id, priorRange, 1, tz, perPage, { mergesOnly: true }),
      staleTime: 60_000,
    })),
  });
  // The tool repository is normally one of the scoped windows; only a filter
  // that hides it needs a read of its own.
  const toolQuery = useQuery({
    ...activityOptions(wsId, toolId ?? "", range, 1, tz, perPage),
    enabled: !!wsId && !!toolId && !scopedRepos.some((repo) => repo.id === toolId),
    staleTime: 60_000,
  });
  const collaborationQuery = useQuery({
    ...collaborationOptions(wsId, 24),
    enabled: !!wsId,
    staleTime: 60_000,
  });
  const collaborationIndex: CollaborationIndex | null = useMemo(
    () => (collaborationQuery.data ? indexCollaboration(collaborationQuery.data) : null),
    [collaborationQuery.data],
  );

  const openQuery = activityQueries[scopedRepos.findIndex((repo) => repo.id === openRepoId)];
  const repoRows = useMemo(
    () => rowsFromQueries(scopedRepos, activityQueries.map((q) => q.data)),
    [activityQueries, scopedRepos],
  );
  const datasets = useMemo(() => repoRows.map((row) => row.data), [repoRows]);
  const summary = useMemo(() => aggregateActivitySummary(datasets), [datasets]);
  const buckets = useMemo(() => aggregateDayBuckets(datasets), [datasets]);
  const contributors = useMemo(() => aggregateContributors(datasets), [datasets]);

  const merges = useMemo(
    () =>
      repoRows
        .flatMap(({ repository, data }) => mergeRowsFromActivity(data, repository))
        .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt)),
    [repoRows],
  );
  const openRows = useMemo(
    () => openRowsFromActivity(openQuery?.data, Date.now()),
    [openQuery?.data, openQuery?.dataUpdatedAt],
  );
  const priorMerges = useMemo(
    () =>
      scopedRepos.flatMap((repo, index) => mergeRowsFromActivity(priorQueries[index]?.data, repo)),
    [priorQueries, scopedRepos],
  );

  const avgWaitHours = useMemo(() => averageWaitHours(merges), [merges]);
  const priorAvgWaitHours = useMemo(() => averageWaitHours(priorMerges), [priorMerges]);
  const waitDeltaPct = useMemo(
    () => compareWaitDelta(avgWaitHours, priorAvgWaitHours),
    [avgWaitHours, priorAvgWaitHours],
  );

  const toolRow = toolId ? repoRows.find((row) => row.repository.id === toolId) : undefined;
  const toolCommits = toolRow?.data.summary.commits ?? toolQuery.data?.summary.commits ?? 0;
  const hasMore = activityQueries.some((q) => q.data?.has_more_merges || q.data?.has_more);
  const partial = activityPartial(datasets, scopedRepos.length, readyRepos.length) || !!openQuery?.isError;
  const activityPending = activityQueries.some((q) => q.isPending && !q.isError);

  const refetch = useCallback(async () => {
    await Promise.all([
      repos.refetch(),
      ...activityQueries.map((q) => q.refetch()),
      ...priorQueries.map((q) => q.refetch()),
      toolQuery.refetch(),
      collaborationQuery.refetch(),
    ]);
  }, [activityQueries, collaborationQuery, priorQueries, repos, toolQuery]);

  return {
    tz,
    perPage,
    range,
    dayCount,
    repos,
    allRepos,
    readyRepos,
    scopedRepos,
    repositoryId,
    picked,
    repoRows,
    contributors,
    merges,
    buckets,
    summary,
    collaborationIndex,
    hasMoreMerges: hasMore,
    loadMoreMerges: useCallback(() => filters.update({ page: String(page + 1) }), [filters, page]),
    mergesLoadingMore: activityQueries.some((q) => q.isFetching),
    commits: summary.commits,
    mergeTotal: summary.merges,
    unlinked: countUnlinkedMerges(merges),
    agentMerges: countAgentMerges(merges),
    toolCommits,
    partial,
    noReadyRepos: !repos.isPending && repos.isSuccess && readyRepos.length === 0,
    isLoading: repos.isPending || (scopedRepos.length > 0 && activityPending),
    isError: repos.isError || activityQueries.some((q) => q.isError),
    openSectionError: !!openQuery?.isError,
    openSectionLoading: openQuery ? openQuery.isPending : false,
    refetch,
    dataUpdatedAt: Math.max(
      ...activityQueries.map((q) => q.dataUpdatedAt),
      toolQuery.dataUpdatedAt,
      0,
    ),
    openRows,
    openCount: openRows.length,
    avgWaitLabel: formatAverageWait(avgWaitHours),
    waitDeltaPct,
    longestOpenHours: openRows[0]?.waitHours ?? null,
    page,
  };
}
