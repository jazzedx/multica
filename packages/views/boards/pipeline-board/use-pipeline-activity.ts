"use client";

import { useCallback, useMemo, useRef } from "react";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { collaborationOptions } from "@multica/core/collaboration";
import { useWorkspaceId } from "@multica/core/hooks";
import { useCurrentWorkspace } from "@multica/core/paths";
import { memberListOptions } from "@multica/core/workspace/queries";
import {
  activityOptions,
  activityWindowOptions,
  buildDeploymentsOptions,
  ISSUE_OWNERS_MAX_IDENTIFIERS,
  issueOwnersOptions,
  repositoryListOptions,
  type RepositoryActivity,
} from "@multica/core/resources";
import { indexCollaboration, type CollaborationIndex } from "../boards-model";
import {
  agentCommitRatio,
  commitRowsFromActivity,
  countAgentMerges,
  countUnlinkedMerges,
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
import { aggregateMemberOutput } from "./pipeline-contributors";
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

  const activity = useQueries({
    queries: scopedRepos.map((repo) =>
      activityWindowOptions(wsId, repo.id, range, tz, {
        includeOpen: repo.id === openRepoId,
      }),
    ),
    combine: combineActivity,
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
  const membersQuery = useQuery({ ...memberListOptions(wsId), enabled: !!wsId, staleTime: 60_000 });
  const memberNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of membersQuery.data ?? []) {
      if (member.user_id) map.set(member.user_id, member.name ?? member.user_id);
    }
    return map;
  }, [membersQuery.data]);
  // Builds follow the repository filter once it names a known repository,
  // like every other section of the board.
  const buildRepositoryId =
    repositoryId && scopedRepos.length === 1 && scopedRepos[0]!.id === repositoryId
      ? repositoryId
      : undefined;
  const deploymentsQuery = useQuery({
    ...buildDeploymentsOptions(wsId, 20, buildRepositoryId),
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
  const buckets = useMemo(() => aggregateDayBuckets(datasets), [datasets]);
  const contributors = useMemo(() => aggregateContributors(datasets), [datasets]);

  const merges = useMemo(
    () =>
      repoRows
        .flatMap(({ repository, data }) => mergeRowsFromActivity(data, repository, prefix))
        .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt)),
    [repoRows, prefix],
  );
  const commits = useMemo(
    () =>
      repoRows
        .flatMap(({ repository, data }) => commitRowsFromActivity(data, repository, prefix))
        .sort((a, b) => b.committedAt.localeCompare(a.committedAt)),
    [repoRows, prefix],
  );
  // Resolve every task the window's commits and merges name, not only the
  // ones in the recent collaboration snapshot.
  const taskIds = useMemo(() => {
    const ids = new Set<string>();
    for (const row of [...commits, ...merges]) {
      if (row.taskId) ids.add(row.taskId.toUpperCase());
    }
    return [...ids].sort().slice(0, ISSUE_OWNERS_MAX_IDENTIFIERS);
  }, [commits, merges]);
  const ownersQuery = useQuery(issueOwnersOptions(wsId, taskIds));
  const issueOwners = useMemo(() => {
    if (!ownersQuery.data) return null;
    const map = new Map<string, string | null>();
    for (const owner of ownersQuery.data) map.set(owner.identifier.toUpperCase(), owner.owner_id);
    return map;
  }, [ownersQuery.data]);
  const memberOutput = useMemo(
    () =>
      aggregateMemberOutput({
        commits,
        merges,
        collaborationIndex,
        issueOwners,
        memberNames,
      }),
    [collaborationIndex, commits, issueOwners, memberNames, merges],
  );
  const openRows = useMemo(
    () => openRowsFromActivity(openQuery?.data, openQuery?.dataUpdatedAt ?? Date.now(), prefix),
    [openQuery?.data, openQuery?.dataUpdatedAt, prefix],
  );

  const failedRepos = useMemo(
    () => unreadableRepositories(scopedRepos, activity),
    [activity, scopedRepos],
  );
  const partial = datasets.some((data) => data.partial) || datasets.length !== scopedRepos.length;

  const toolRow = toolId ? repoRows.find((row) => row.repository.id === toolId) : undefined;
  const toolCommits = toolRow?.data.summary.commits ?? toolQuery.data?.summary.commits ?? 0;
  const activityPending = activity.isPending.some((pending, i) => pending && !activity.isError[i]);
  const commitRatio = useMemo(() => agentCommitRatio(commits), [commits]);

  // Query results are fresh objects every render; read them through a ref so
  // `refetch` keeps one identity and the header sync never sees a new callback.
  const latest = useRef({
    repos,
    activity,
    toolQuery,
    collaborationQuery,
    ownersQuery,
    ownersEnabled: !!wsId && taskIds.length > 0,
    membersQuery,
    deploymentsQuery,
    needsTool,
  });
  latest.current = {
    repos,
    activity,
    toolQuery,
    collaborationQuery,
    ownersQuery,
    ownersEnabled: !!wsId && taskIds.length > 0,
    membersQuery,
    deploymentsQuery,
    needsTool,
  };
  const refetch = useCallback(async () => {
    const q = latest.current;
    await Promise.all([
      q.repos.refetch(),
      ...q.activity.refetch.map((refetchOne) => refetchOne()),
      ...(q.needsTool ? [q.toolQuery.refetch()] : []),
      q.collaborationQuery.refetch(),
      ...(q.ownersEnabled ? [q.ownersQuery.refetch()] : []),
      q.membersQuery.refetch(),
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
    picked,
    repoRows,
    contributors,
    merges,
    commits,
    memberOutput,
    buckets,
    summary,
    collaborationIndex,
    deployments: deploymentsQuery.data?.build_deployments,
    deploymentsError: deploymentsQuery.isError,
    deploymentsLoading: deploymentsQuery.isPending,
    // An empty list under a repository filter says nothing about whether
    // build reporting is set up, so the CI/CD panel must tell the two apart.
    deploymentsFiltered: buildRepositoryId !== undefined,
    openRepository: scopedRepos.find((repo) => repo.id === openRepoId)?.name,
    commitsTotal: summary.commits,
    mergeTotal: summary.merges,
    unlinked: countUnlinkedMerges(merges),
    agentMerges: countAgentMerges(merges),
    agentCommits: commitRatio.agent,
    agentCommitPct: commitRatio.pct,
    toolCommits,
    partial,
    noReadyRepos: !repos.isPending && repos.isSuccess && readyRepos.length === 0,
    isLoading: repos.isPending || (scopedRepos.length > 0 && activityPending),
    isError: pipelineUnreadable(repos.isError, scopedRepos.length, failedRepos.length),
    failedRepos,
    openSectionError: !!openQuery?.isError,
    openSectionLoading: openQuery ? openQuery.isPending : false,
    refetch,
    dataUpdatedAt: Math.max(
      ...activity.dataUpdatedAt,
      toolQuery.dataUpdatedAt,
      0,
    ),
    openRows,
    openCount: openRows.length,
    longestOpenHours: openRows[0]?.waitHours ?? null,
  };
}
