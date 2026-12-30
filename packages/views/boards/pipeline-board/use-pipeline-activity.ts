"use client";

import { useCallback, useMemo, useRef } from "react";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { collaborationOptions } from "@multica/core/collaboration";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentWorkspace } from "@multica/core/paths";
import { humanMembers, memberListOptions } from "@multica/core/workspace";
import {
  BUILD_DEPLOYMENTS_MAX_LIMIT,
  activityWindowOptions,
  buildDeploymentsOptions,
  repositoryListOptions,
  type RepositoryActivity,
} from "@multica/core/resources";
import { indexCollaboration, type CollaborationIndex } from "../boards-model";
import {
  ambiguousRepositoryNames,
  commitRowsFromActivity,
  listableCommits,
  memberFilterOptions,
  mergeRowsFromActivity,
  openRowsFromActivity,
  originShare,
  pickPipelineRepos,
  sortedReadyRepositories,
} from "./pipeline-board-model";
import {
  aggregateActivitySummary,
  aggregateAuthors,
  aggregateDayBuckets,
  countContributors,
  rowsFromQueries,
  sumOriginTotals,
} from "./pipeline-activity-aggregate";
import { repositoryLoadState } from "./pipeline-loading";
import type { usePipelineFilters } from "./pipeline-filters";

type PipelineFilterState = ReturnType<typeof usePipelineFilters>;

/**
 * Flattens the per-repository window queries into parallel arrays. Without a
 * combine, useQueries hands back a new array every render and every memo
 * below it recomputes; the combined result is structurally shared, so its
 * arrays keep their identity until a query actually changes.
 */
export function combineActivity(results: UseQueryResult<RepositoryActivity>[]) {
  return {
    data: results.map((r) => r.data),
    dataUpdatedAt: results.map((r) => r.dataUpdatedAt),
    isPending: results.map((r) => r.isPending),
    isError: results.map((r) => r.isError),
    refetch: results.map((r) => r.refetch),
  };
}

/**
 * Repositories whose window failed with nothing loaded earlier: they are
 * missing from every total. One that kept earlier data is only a little stale.
 */
export function unreadableRepositories<R>(
  scoped: readonly R[],
  activity: Pick<ReturnType<typeof combineActivity>, "data" | "isError">,
): R[] {
  return scoped.filter((_, i) => activity.isError[i] && !activity.data[i]);
}

/**
 * One unreadable repository must not hide the others: the board fails as a
 * whole only when the repository list or every scoped repository is unreadable.
 */
export function pipelineUnreadable(listError: boolean, scoped: number, failed: number) {
  return listError || (scoped > 0 && failed === scoped);
}

export function usePipelineActivity(filters: PipelineFilterState) {
  const wsId = useWorkspaceId();
  const { calendar } = filters;
  const tz = calendar.timeZone;
  const { range, repositoryId } = filters;
  const prefix = useCurrentWorkspace()?.issue_prefix;

  const repos = useQuery(repositoryListOptions(wsId));
  // The workspace roster. The multica repository is a fork of an open-source
  // project, so its author list carries upstream contributors, bots and a
  // synced GitHub account; the member filter should offer the team only.
  // Until the roster loads (or if it fails) the filter keeps every author
  // rather than going empty.
  const members = useQuery({ ...memberListOptions(wsId), enabled: !!wsId });
  // People only: the workspace's service account signs in as a member but is
  // not anyone's commits.
  const memberNames = useMemo(() => humanMembers(members.data ?? []).map((m) => m.name), [members.data]);
  const allRepos = useMemo(() => repos.data?.repositories ?? [], [repos.data]);
  const readyRepos = useMemo(() => sortedReadyRepositories(allRepos), [allRepos]);
  const ambiguousNames = useMemo(() => ambiguousRepositoryNames(readyRepos), [readyRepos]);
  const picked = useMemo(() => pickPipelineRepos(allRepos), [allRepos]);
  const scopedRepos = useMemo(() => {
    const hit = repositoryId ? readyRepos.find((repo) => repo.id === repositoryId) : undefined;
    return hit ? [hit] : readyRepos;
  }, [readyRepos, repositoryId]);
  // The open-pull tab reads one repository, and that repository already has
  // a window request, so its pulls ride along instead of costing a second sweep.
  const openRepo = scopedRepos.length === 1 ? scopedRepos[0]! : (picked.primary ?? null);
  const openRepoId = openRepo?.id ?? "";

  const activity = useQueries({
    queries: scopedRepos.map((repo) =>
      activityWindowOptions(wsId, repo.id, range, tz, {
        includeOpen: repo.id === openRepoId,
      }),
    ),
    combine: combineActivity,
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
  // Builds follow the repository filter once it names a known repository,
  // like every other section of the board.
  const buildRepositoryId =
    repositoryId && scopedRepos.length === 1 && scopedRepos[0]!.id === repositoryId
      ? repositoryId
      : undefined;
  const deploymentsQuery = useQuery({
    ...buildDeploymentsOptions(wsId, BUILD_DEPLOYMENTS_MAX_LIMIT, buildRepositoryId),
    enabled: !!wsId,
  });

  const openIndex = scopedRepos.findIndex((repo) => repo.id === openRepoId);
  const openQuery =
    openIndex >= 0
      ? {
          data: activity.data[openIndex],
          dataUpdatedAt: activity.dataUpdatedAt[openIndex] ?? 0,
          isPending: activity.isPending[openIndex] ?? false,
          isError: activity.isError[openIndex] ?? false,
        }
      : undefined;
  const repoRows = useMemo(
    () => rowsFromQueries(scopedRepos, activity.data),
    [activity.data, scopedRepos],
  );
  const datasets = useMemo(() => repoRows.map((row) => row.data), [repoRows]);
  const summary = useMemo(() => aggregateActivitySummary(datasets), [datasets]);
  // The share reads the window totals, not the loaded rows: they cover the
  // whole window even when a repository reports more rows than it returns.
  const origin = useMemo(() => sumOriginTotals(datasets.map((data) => data.origin)), [datasets]);
  const share = useMemo(() => originShare(origin), [origin]);
  const buckets = useMemo(() => aggregateDayBuckets(datasets), [datasets]);
  const authorRows = useMemo(() => aggregateAuthors(datasets), [datasets]);
  const memberCount = useMemo(() => countContributors(datasets), [datasets]);
  const authorOrigins = useMemo(() => {
    // An author row without origin counts (an older backend) reads as "not
    // reported", the same as a missing author.
    const map = new Map<string, NonNullable<RepositoryActivity["origin"]> | null>();
    for (const author of authorRows) map.set(author.name, author.origin ?? null);
    return map;
  }, [authorRows]);

  const merges = useMemo(() => mergeRowsFromActivity(repoRows, prefix), [repoRows, prefix]);
  const commits = useMemo(() => commitRowsFromActivity(repoRows, prefix), [repoRows, prefix]);
  // Merge and upstream commits are counted in the merge block and excluded
  // from the origin totals, so the commit list leaves them out by default.
  const ownCommits = useMemo(() => listableCommits(commits), [commits]);
  // Member filter options: the window's author list, else the names on the
  // rows — narrowed to workspace members once the roster is in.
  const authors = useMemo(() => {
    const names =
      authorRows.length > 0
        ? authorRows.map((author) => author.name)
        : [...new Set(ownCommits.map((row) => row.author))];
    return memberFilterOptions(names, members.isSuccess ? memberNames : null);
  }, [authorRows, ownCommits, members.isSuccess, memberNames]);

  const openRows = useMemo(
    () => openRowsFromActivity(openQuery?.data, openRepo ?? undefined, openQuery?.dataUpdatedAt ?? Date.now(), prefix),
    [openQuery?.data, openQuery?.dataUpdatedAt, openRepo, prefix],
  );

  const refreshedAt = useMemo(() => {
    let latest = 0;
    for (const data of datasets) {
      const at = data.refreshed_at ? Date.parse(data.refreshed_at) : NaN;
      if (Number.isFinite(at) && at > latest) latest = at;
    }
    return latest;
  }, [datasets]);
  const failedRepos = useMemo(
    () => unreadableRepositories(scopedRepos, activity),
    [activity, scopedRepos],
  );
  const repositoryLoad = useMemo(() => repositoryLoadState(activity), [activity]);
  const partial = datasets.some((data) => data.partial) || repositoryLoad.incomplete;

  // Query results are fresh objects every render; read them through a ref so
  // `refetch` keeps one identity and the header sync never sees a new callback.
  const latest = useRef({ repos, activity, collaborationQuery, deploymentsQuery });
  latest.current = { repos, activity, collaborationQuery, deploymentsQuery };
  const refetch = useCallback(async () => {
    const q = latest.current;
    await Promise.all([
      q.repos.refetch(),
      ...q.activity.refetch.map((refetchOne) => refetchOne()),
      q.collaborationQuery.refetch(),
      q.deploymentsQuery.refetch(),
    ]);
  }, []);

  return {
    tz,
    range,
    repos,
    allRepos,
    readyRepos,
    scopedRepos,
    repositoryId,
    ambiguousNames,
    repoRows,
    repoCount: scopedRepos.length,
    memberCount,
    lineChanges: {
      added: summary.commit_additions,
      removed: summary.commit_deletions,
    },
    merges,
    commits: ownCommits,
    authors,
    authorOrigins,
    buckets,
    summary,
    origin,
    share,
    collaborationIndex,
    deployments: deploymentsQuery.data?.build_deployments,
    currentBuild: deploymentsQuery.data?.current_build ?? null,
    durationStats: deploymentsQuery.data?.duration_stats ?? null,
    deploymentsError: deploymentsQuery.isError,
    deploymentsLoading: deploymentsQuery.isPending,
    // An empty list under a repository filter says nothing about whether
    // build reporting is set up, so the CI/CD panel must tell the two apart.
    deploymentsFiltered: buildRepositoryId !== undefined,
    openRepository: openRepo?.name,
    commitsTotal: summary.commits,
    mergeTotal: summary.merges,
    partial,
    noReadyRepos: !repos.isPending && repos.isSuccess && readyRepos.length === 0,
    /** Nothing to show yet; one answered repository is enough to show the board. */
    isLoading: repos.isPending || (repositoryLoad.pending && repositoryLoad.loaded === 0),
    repositoryLoad,
    isError: pipelineUnreadable(repos.isError, scopedRepos.length, failedRepos.length),
    failedRepos,
    openSectionError: !!openQuery?.isError,
    openSectionLoading: openQuery ? openQuery.isPending : false,
    refetch,
    dataUpdatedAt: Math.max(...activity.dataUpdatedAt, 0),
    refreshedAt,
    openRows,
    openCount: openRows.length,
  };
}
