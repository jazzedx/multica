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
  type RepoActivityRow,
} from "./pipeline-activity-aggregate";
import type { usePipelineFilters } from "./pipeline-filters";

type PipelineFilterState = ReturnType<typeof usePipelineFilters>;

function usePipelineActivityLive(filters: PipelineFilterState) {
  const wsId = useWorkspaceId();
  const tz = useViewingTimezone();
  const { range, repositoryId, page, perPage, dayCount } = filters;

  const priorRange = useMemo(() => {
    const untilDate = shiftCalendarDay(todayInTz(tz), -dayCount);
    const sinceDate = shiftCalendarDay(untilDate, -(dayCount - 1));
    return localCalendarDayRange(sinceDate, untilDate);
  }, [dayCount, tz]);

  const repos = useQuery(repositoryListOptions(wsId));
  const allRepos = repos.data?.repositories ?? [];
  const readyRepos = useMemo(() => sortedReadyRepositories(allRepos), [allRepos]);
  const picked = useMemo(() => pickPipelineRepos(allRepos), [allRepos]);

  const scopedRepos = useMemo(() => {
    if (!repositoryId) return readyRepos;
    const hit = readyRepos.find((repo) => repo.id === repositoryId);
    return hit ? [hit] : readyRepos;
  }, [readyRepos, repositoryId]);

  const singleRepo = scopedRepos.length === 1 ? scopedRepos[0] : null;
  const openRepoId = singleRepo?.id ?? picked.primary?.id ?? "";

  const activityQueries = useQueries({
    queries: scopedRepos.map((repo) => ({
      ...activityOptions(wsId, repo.id, range, page, tz, perPage, false),
      enabled: !!wsId && scopedRepos.length > 0,
      // Auto-refresh is driven by `BoardLiveSync` so the header progress bar matches the fetch.
    })),
  });

  const openQuery = useQuery({
    ...activityOptions(wsId, openRepoId, range, 1, tz, perPage, true),
    enabled: !!wsId && !!openRepoId,
    staleTime: 60_000,
  });

  const priorQueries = useQueries({
    queries: scopedRepos.map((repo) => ({
      ...activityOptions(wsId, repo.id, priorRange, 1, tz, perPage, false),
      enabled: !!wsId && scopedRepos.length > 0,
      staleTime: 60_000,
    })),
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

  const toolQuery = useQuery({
    ...activityOptions(wsId, picked.tool?.id ?? "", range, 1, tz, perPage, false),
    enabled: !!picked.tool?.id,
    staleTime: 60_000,
  });

  const repoRows: RepoActivityRow[] = useMemo(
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
    () => openRowsFromActivity(openQuery.data, Date.now()),
    [openQuery.data, openQuery.dataUpdatedAt],
  );

  const priorMerges = useMemo(
    () =>
      scopedRepos.flatMap((repo, index) =>
        mergeRowsFromActivity(priorQueries[index]?.data, repo),
      ),
    [priorQueries, scopedRepos],
  );

  const avgWaitHours = useMemo(() => averageWaitHours(merges), [merges]);
  const priorAvgWaitHours = useMemo(() => averageWaitHours(priorMerges), [priorMerges]);
  const waitDeltaPct = useMemo(
    () => compareWaitDelta(avgWaitHours, priorAvgWaitHours),
    [avgWaitHours, priorAvgWaitHours],
  );
  const avgWaitLabel = formatAverageWait(avgWaitHours);

  const commits = summary.commits;
  const mergeTotal = summary.merges;
  const unlinked = countUnlinkedMerges(merges);
  const agentMerges = countAgentMerges(merges);
  const toolCommits = toolQuery.data?.summary.commits ?? 0;

  const hasMore =
    activityQueries.some((q) => q.data?.has_more_merges || q.data?.has_more) ||
    openQuery.data?.has_more_merges;
  const openSectionError = openQuery.isError;
  const partial =
    activityPartial(datasets, scopedRepos.length, readyRepos.length) || openSectionError;

  const noReadyRepos = !repos.isPending && repos.isSuccess && readyRepos.length === 0;
  const activityPending = activityQueries.some((q) => q.isPending && !q.isError);
  const isLoading = repos.isPending || (scopedRepos.length > 0 && activityPending);
  const isError = repos.isError || activityQueries.some((q) => q.isError);

  const dataUpdatedAt = Math.max(
    ...activityQueries.map((q) => q.dataUpdatedAt),
    openQuery.dataUpdatedAt,
    toolQuery.dataUpdatedAt,
    0,
  );

  const refetch = useCallback(async () => {
    await Promise.all([
      repos.refetch(),
      ...activityQueries.map((q) => q.refetch()),
      openQuery.refetch(),
      ...priorQueries.map((q) => q.refetch()),
      toolQuery.refetch(),
      collaborationQuery.refetch(),
    ]);
  }, [
    activityQueries,
    collaborationQuery.refetch,
    openQuery.refetch,
    priorQueries,
    repos.refetch,
    toolQuery.refetch,
  ]);

  const loadMoreMerges = useCallback(() => {
    filters.update({ page: String(page + 1) });
  }, [filters, page]);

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
    loadMoreMerges,
    mergesLoadingMore: activityQueries.some((q) => q.isFetching),
    commits,
    mergeTotal,
    unlinked,
    agentMerges,
    toolCommits,
    partial,
    noReadyRepos,
    isLoading,
    isError,
    openSectionError,
    openSectionLoading: openQuery.isPending,
    refetch,
    dataUpdatedAt,
    openRows,
    openCount: openRows.length,
    avgWaitLabel,
    waitDeltaPct,
    longestOpenHours: openRows[0]?.waitHours ?? null,
    page,
  };
}

export function usePipelineActivity(filters: PipelineFilterState) {
  return usePipelineActivityLive(filters);
}