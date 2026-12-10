// @vitest-environment node

import type { Repository, RepositoryActivity } from "@multica/core/resources";

export const PIPELINE_TOOL_REPO_NAMES = ["multica"];
export const PIPELINE_AGGREGATE_REPO_NAMES = ["ps-vertex-solution"];
export const SLOW_MERGE_HOURS = 72;
export const TASK_ID_RE = /\b(?:VTX|VERT)-\d+\b/i;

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

export function extractTaskId(text: string): string | null {
  const match = text.match(TASK_ID_RE);
  return match ? match[0]!.toUpperCase() : null;
}

export function resolveTaskId(merge: { title: string; branch?: string | null }): string | null {
  return extractTaskId(merge.title) ?? (merge.branch ? extractTaskId(merge.branch) : null);
}

export function computeWaitHours(
  createdIso: string | null | undefined,
  endIso: string | null | undefined,
): number | null {
  if (!createdIso || !endIso) return null;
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

export function mapMergeRow(merge: MergeRecord): PipelineMergeRow {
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
    taskId: resolveTaskId(merge),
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
      taskId: resolveTaskId(merge),
      stuckLabel: null,
    });
  }
  return rows.sort((a, b) => b.waitHours - a.waitHours);
}

export function sortBuckets(buckets: PipelineDayBucket[]): PipelineDayBucket[] {
  return [...buckets].sort((a, b) => a.date.localeCompare(b.date));
}

export function bucketsFromActivity(activity: RepositoryActivity | undefined): PipelineDayBucket[] {
  if (!activity?.buckets?.length) return [];
  return sortBuckets(
    activity.buckets.map((bucket) => ({
      date: bucket.date,
      commits: bucket.commits,
      merges: bucket.merges,
    })),
  );
}

export function mergeRowsFromActivity(
  activity: RepositoryActivity | undefined,
  repository?: Repository,
): PipelineMergeRow[] {
  if (!activity?.merges?.length) return [];
  return [...activity.merges]
    .filter((merge) => Boolean(merge.merged_at))
    .map((merge) => {
      const row = mapMergeRow(merge);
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