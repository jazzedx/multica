"use client";

import { useCallback, useMemo, useRef } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { collaborationOptions } from "@multica/core/collaboration";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentWorkspace } from "@multica/core/paths";
import { activityOptions, activityWindowOptions, repositoryListOptions } from "@multica/core/resources";
import { indexCollaboration, type CollaborationIndex } from "../boards-model";
import { shiftCalendarDay } from "../../resources/activity-time";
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
  rowsFromQueries,
} from "./pipeline-activity-aggregate";
import type { usePipelineFilters } from "./pipeline-filters";

type PipelineFilterState = ReturnType<typeof usePipelineFilters>;

export function usePipelineActivity(filters: PipelineFilterState) {
  const wsId = useWorkspaceId();
  const { calendar } = filters;
  const tz = calendar.timeZone;
  const { range, repositoryId, dayCount, sinceDate } = filters;
  const prefix = useCurrentWorkspace()?.issue_prefix;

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
    const untilDate = shiftCalendarDay(sinceDate, -1);
    return calendar.range(shiftCalendarDay(untilDate, -(dayCount - 1)), untilDate);
  }, [calendar, dayCount, sinceDate]);

  const activityQueries = useQueries({
    queries: scopedRepos.map((repo) =>
      activityWindowOptions(wsId, repo.id, range, tz, {
        includeOpen: repo.id === openRepoId,
      }),
    ),
  });
  // The wait-time delta compares against the window before this one and reads
  // merge timings only, so it skips each repository's commit sweep.
  const priorQueries = useQueries({
    queries: scopedRepos.map((repo) =>
      activityWindowOptions(wsId, repo.id, priorRange, tz, { mergesOnly: true }),
    ),
  });
  // The tool repository is normally one of the scoped windows; only a filter
  // that hides it needs a read of its own.
  const needsTool = !!wsId && !!toolId && !scopedRepos.some((repo) => repo.id === toolId);
  const toolQuery = useQuery({
    ...activityOptions(wsId, toolId ?? "", range, 1, tz, 1),
    enabled: needsTool,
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
        .flatMap(({ repository, data }) => mergeRowsFromActivity(data, repository, prefix))
        .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt)),
    [repoRows, prefix],
  );
  const openRows = useMemo(
    () => openRowsFromActivity(openQuery?.data, openQuery?.dataUpdatedAt ?? Date.now(), prefix),
    [openQuery?.data, openQuery?.dataUpdatedAt, prefix],
  );
  const priorMerges = useMemo(
    () =>
      scopedRepos.flatMap((repo, index) => mergeRowsFromActivity(priorQueries[index]?.data, repo)),
    [priorQueries, scopedRepos],
  );

  const avgWaitHours = useMemo(() => averageWaitHours(merges), [merges]);
  const partial = datasets.some((data) => data.partial) || datasets.length !== scopedRepos.length;
  const priorIncomplete = priorQueries.some((q) => q.isError || !q.data || q.data.partial);
  const priorAvgWaitHours = priorIncomplete || partial ? null : averageWaitHours(priorMerges);
  const waitDeltaPct = useMemo(
    () => compareWaitDelta(avgWaitHours, priorAvgWaitHours),
    [avgWaitHours, priorAvgWaitHours],
  );

  const toolRow = toolId ? repoRows.find((row) => row.repository.id === toolId) : undefined;
  const toolCommits = toolRow?.data.summary.commits ?? toolQuery.data?.summary.commits ?? 0;
  const activityPending = activityQueries.some((q) => q.isPending && !q.isError);

  // Query results are fresh objects every render; read them through a ref so
  // `refetch` keeps one identity and the header sync never sees a new callback.
  const latest = useRef({ repos, activityQueries, priorQueries, toolQuery, collaborationQuery, needsTool });
  latest.current = { repos, activityQueries, priorQueries, toolQuery, collaborationQuery, needsTool };
  const refetch = useCallback(async () => {
    const q = latest.current;
    await Promise.all([
      q.repos.refetch(),
      ...q.activityQueries.map((query) => query.refetch()),
      ...q.priorQueries.map((query) => query.refetch()),
      ...(q.needsTool ? [q.toolQuery.refetch()] : []),
      q.collaborationQuery.refetch(),
    ]);
  }, []);

  return {
    tz,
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
    openRepository: scopedRepos.find((repo) => repo.id === openRepoId)?.name,
    waitSamples: merges.filter((row) => row.waitHours !== null).length,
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
  };
}
