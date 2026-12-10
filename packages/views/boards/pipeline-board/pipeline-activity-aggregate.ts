// @vitest-environment node

import type { Repository, RepositoryActivity } from "@multica/core/resources";
import type { PipelineDayBucket } from "./pipeline-board-model";

type Summary = RepositoryActivity["summary"];

function sumMetric(values: (number | null | undefined)[]): number | null {
  let sum = 0;
  for (const value of values) {
    if (value == null) return null;
    sum += value;
  }
  return sum;
}

export function aggregateActivitySummary(
  datasets: RepositoryActivity[],
): Summary {
  const base: Summary = {
    commits: 0,
    merges: 0,
    commit_additions: 0,
    commit_deletions: 0,
    merge_additions: 0,
    merge_deletions: 0,
  };
  for (const data of datasets) {
    const s = data.summary;
    base.commits += s.commits;
    base.merges += s.merges;
    base.commit_additions = sumMetric([base.commit_additions, s.commit_additions]) ?? 0;
    base.commit_deletions = sumMetric([base.commit_deletions, s.commit_deletions]) ?? 0;
    base.merge_additions = sumMetric([base.merge_additions, s.merge_additions]) ?? 0;
    base.merge_deletions = sumMetric([base.merge_deletions, s.merge_deletions]) ?? 0;
  }
  return base;
}

export function aggregateDayBuckets(datasets: RepositoryActivity[]): PipelineDayBucket[] {
  const byDate = new Map<string, PipelineDayBucket>();
  for (const data of datasets) {
    for (const bucket of data.buckets) {
      const prev = byDate.get(bucket.date);
      if (!prev) {
        byDate.set(bucket.date, { date: bucket.date, commits: bucket.commits, merges: bucket.merges });
      } else {
        prev.commits += bucket.commits;
        prev.merges += bucket.merges;
      }
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function aggregateContributors(
  datasets: RepositoryActivity[],
): RepositoryActivity["contributors"] {
  const byKey = new Map<string, RepositoryActivity["contributors"][number]>();
  for (const data of datasets) {
    for (const c of data.contributors) {
      const key = `${c.kind}:${c.agent_id ?? c.name}`;
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, { ...c });
        continue;
      }
      prev.commits += c.commits;
      prev.merges += c.merges;
      const metrics = [
        "additions",
        "deletions",
        "merge_additions",
        "merge_deletions",
      ] as const;
      for (const metric of metrics) {
        const a = prev[metric];
        const b = c[metric];
        prev[metric] = a == null || b == null ? null : a + b;
      }
    }
  }
  return [...byKey.values()].sort(
    (a, b) => b.commits + b.merges - (a.commits + a.merges) || a.name.localeCompare(b.name),
  );
}

export function activityPartial(datasets: RepositoryActivity[], scopedCount: number, totalReady: number) {
  return (
    datasets.some((data) => data.partial) ||
    (scopedCount > 0 && totalReady > scopedCount) ||
    datasets.some((data) => data.has_more || data.has_more_merges)
  );
}

export type RepoActivityRow = { repository: Repository; data: RepositoryActivity };

export function rowsFromQueries(
  repositories: Repository[],
  datasets: (RepositoryActivity | undefined)[],
): RepoActivityRow[] {
  const rows: RepoActivityRow[] = [];
  for (let i = 0; i < repositories.length; i += 1) {
    const data = datasets[i];
    if (data) rows.push({ repository: repositories[i]!, data });
  }
  return rows;
}