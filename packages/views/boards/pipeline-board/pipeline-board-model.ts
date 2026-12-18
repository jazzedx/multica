// @vitest-environment node

import type { Repository, RepositoryActivity } from "@multica/core/resources";

export const PIPELINE_TOOL_REPO_NAMES = ["multica"];
export const PIPELINE_AGGREGATE_REPO_NAMES = ["ps-vertex-solution"];
export const SLOW_MERGE_HOURS = 72;
const TASK_ID_RE = /\b[a-z][a-z0-9]{0,9}-\d+\b/gi;

export type PipelineDayRange = 7 | 30;

export function sortedReadyRepositories(repositories: Repository[]) {
  return repositories
    .filter((repo) => repo.status === "ready")
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type PipelineDayBucket = {
  date: string;
  commits: number;
  merges: number;
};

export type PipelineMergeRow = {
  key: string;
  number: number;
  title: string;
  createdAt: string | null;
  mergedAt: string;
  author: string;
  isAgent: boolean;
  additions: number | null;
  deletions: number | null;
  taskId: string | null;
  waitHours: number | null;
  repositoryId?: string;
  repositoryName?: string;
};

export type PipelineCommitRow = {
  key: string;
  sha: string;
  shortSha: string;
  subject: string;
  author: string;
  isAgent: boolean;
  additions: number | null;
  deletions: number | null;
  taskId: string | null;
  committedAt: string;
  repositoryId?: string;
  repositoryName?: string;
};

export type PipelineOpenRow = {
  key: string;
  number: number;
  title: string;
  author: string;
  isAgent: boolean;
  createdAt: string;
  waitHours: number;
  taskId: string | null;
  /** Optional stall reason from task automation; demo / future VERT-33050 fields */
  stuckLabel: string | null;
};

type MergeRecord = RepositoryActivity["merges"][number];
type CommitRecord = RepositoryActivity["commits"][number];

/**
 * The first task id in `text` under the workspace's issue prefix. Without a
 * known prefix (another workspace's, or before the workspace has loaded)
 * nothing is linked: guessing a namespace would attribute commits to tasks
 * that are not this workspace's.
 */
export function extractTaskId(text: string, prefix?: string | null): string | null {
  if (!prefix) return null;
  const key = `${prefix.toUpperCase()}-`;
  for (const id of text.match(TASK_ID_RE) ?? []) {
    const candidate = id.toUpperCase();
    if (candidate.startsWith(key)) return candidate;
  }
  return null;
}

export function resolveTaskId(merge: { title: string; branch?: string | null }, prefix?: string | null): string | null {
  return extractTaskId(merge.title, prefix) ?? (merge.branch ? extractTaskId(merge.branch, prefix) : null);
}

export function computeWaitHours(
  createdIso: string | null | undefined,
  endIso: string | null | undefined,
): number | null {
  if (!createdIso || !endIso || createdIso.startsWith("0001-01-01")) return null;
  const start = Date.parse(createdIso);
  const end = Date.parse(endIso);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return (end - start) / 3_600_000;
}

export function pickPipelineRepos(repositories: Repository[]) {
  const ready = sortedReadyRepositories(repositories);
  const primary =
    ready.find((repo) =>
      PIPELINE_AGGREGATE_REPO_NAMES.some((name) => repo.name.toLowerCase().includes(name)),
    ) ??
    ready.find(
      (repo) => !PIPELINE_TOOL_REPO_NAMES.some((name) => repo.name.toLowerCase().includes(name)),
    ) ??
    ready[0];
  const tool = ready.find((repo) =>
    PIPELINE_TOOL_REPO_NAMES.some((name) => repo.name.toLowerCase().includes(name)),
  );
  return { primary, tool };
}

export function isAgentAttribution(attribution: string): boolean {
  return attribution === "agent" || attribution === "unknown_agent";
}

export function mapMergeRow(merge: MergeRecord, prefix?: string | null): PipelineMergeRow {
  const author = merge.agent_name || merge.author;
  const mergedAt = merge.merged_at ?? "";
  const createdAt = merge.pr_created_at ?? null;
  return {
    key: String(merge.number),
    number: merge.number,
    title: merge.title,
    createdAt,
    mergedAt,
    author,
    isAgent: isAgentAttribution(merge.attribution),
    additions: merge.additions ?? null,
    deletions: merge.deletions ?? null,
    taskId: resolveTaskId(merge, prefix),
    waitHours: computeWaitHours(createdAt, mergedAt || null),
  };
}

export function countUnlinkedMerges(merges: PipelineMergeRow[]): number {
  return merges.filter((row) => !row.taskId).length;
}

export function countAgentMerges(merges: PipelineMergeRow[]): number {
  return merges.filter((row) => row.isAgent).length;
}

export function averageWaitHours(merges: PipelineMergeRow[]): number | null {
  const values = merges
    .map((row) => row.waitHours)
    .filter((hours): hours is number => hours != null && Number.isFinite(hours));
  if (!values.length) return null;
  return values.reduce((sum, hours) => sum + hours, 0) / values.length;
}

export function formatAverageWait(hours: number | null): string | null {
  if (hours == null) return null;
  if (hours < 24) return `${hours < 10 ? hours.toFixed(1) : Math.round(hours).toString()}h`;
  return formatDurationHours(hours);
}

export function compareWaitDelta(
  current: number | null,
  previous: number | null,
): number | null {
  if (current == null || previous == null || previous <= 0) return null;
  return ((current - previous) / previous) * 100;
}

export function openRowsFromActivity(
  activity: RepositoryActivity | undefined,
  nowMs: number,
  prefix?: string | null,
): PipelineOpenRow[] {
  if (!activity?.open_merges?.length) return [];
  const endIso = new Date(nowMs).toISOString();
  const rows: PipelineOpenRow[] = [];
  for (const merge of activity.open_merges) {
    const createdAt = merge.pr_created_at;
    if (!createdAt) continue;
    const waitHours = computeWaitHours(createdAt, endIso);
    if (waitHours == null) continue;
    const author = merge.agent_name || merge.author;
    rows.push({
      key: `open-${merge.number}`,
      number: merge.number,
      title: merge.title,
      author,
      isAgent: isAgentAttribution(merge.attribution),
      createdAt,
      waitHours,
      taskId: resolveTaskId(merge, prefix),
      stuckLabel: null,
    });
  }
  return rows.sort((a, b) => b.waitHours - a.waitHours);
}

export function mergeRowsFromActivity(
  activity: RepositoryActivity | undefined,
  repository?: Repository,
  prefix?: string | null,
): PipelineMergeRow[] {
  if (!activity?.merges?.length) return [];
  return [...activity.merges]
    .filter((merge) => Boolean(merge.merged_at))
    .map((merge) => {
      const row = mapMergeRow(merge, prefix);
      if (!repository) return row;
      return {
        ...row,
        key: `${repository.id}-${merge.number}`,
        repositoryId: repository.id,
        repositoryName: repository.name,
      };
    })
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
}

export function formatDurationHours(hours: number): string {
  let minutes = Math.round(hours * 60);
  const days = minutes >= 2880 ? Math.floor(minutes / 1440) : 0;
  minutes -= days * 1440;
  const wholeHours = Math.floor(minutes / 60);
  minutes -= wholeHours * 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (wholeHours > 0) parts.push(`${wholeHours}h`);
  if (minutes > 0 && days === 0) parts.push(`${minutes}m`);
  return parts.join(" ") || "0m";
}

export function mapCommitRow(commit: CommitRecord, prefix?: string | null): PipelineCommitRow {
  const sha = commit.sha ?? "";
  return {
    key: sha,
    sha,
    shortSha: sha.slice(0, 7),
    subject: commit.subject,
    author: commit.agent_name || commit.author,
    isAgent: isAgentAttribution(commit.attribution),
    additions: commit.additions ?? null,
    deletions: commit.deletions ?? null,
    taskId: extractTaskId(commit.subject, prefix),
    committedAt: commit.committed_at,
  };
}

export function commitRowsFromActivity(
  activity: RepositoryActivity | undefined,
  repository?: Repository,
  prefix?: string | null,
): PipelineCommitRow[] {
  if (!activity?.commits?.length) return [];
  return activity.commits
    .filter((commit) => Boolean(commit.sha))
    .map((commit) => {
      const row = mapCommitRow(commit, prefix);
      if (!repository) return row;
      return {
        ...row,
        key: `${repository.id}-${row.sha}`,
        repositoryId: repository.id,
        repositoryName: repository.name,
      };
    })
    .sort((a, b) => b.committedAt.localeCompare(a.committedAt));
}

export function countAgentCommits(commits: PipelineCommitRow[]): number {
  return commits.filter((row) => row.isAgent).length;
}

export function agentCommitRatio(commits: PipelineCommitRow[]): {
  agent: number;
  total: number;
  pct: number | null;
} {
  const total = commits.length;
  const agent = countAgentCommits(commits);
  return { agent, total, pct: total > 0 ? Math.round((agent / total) * 100) : null };
}

/** Slice after combining repositories and applying the active filter. */
export function pipelinePage<T>(rows: T[], requested: number, size: number) {
  const last = Math.max(1, Math.ceil(rows.length / size));
  const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(last, requested)) : 1;
  const start = (page - 1) * size;
  return { rows: rows.slice(start, start + size), page, hasMore: page < last };
}
