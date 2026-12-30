// @vitest-environment node

import type { OriginTotals, Repository, RepositoryActivity } from "@multica/core/resources";
import type { PipelineDayBucket } from "./pipeline-board-model";

type Summary = RepositoryActivity["summary"];
type Author = NonNullable<RepositoryActivity["authors"]>[number];

function sumMetric(values: (number | null | undefined)[]): number | null {
  let sum = 0;
  for (const value of values) {
    if (value == null) return null;
    sum += value;
  }
  return sum;
}

/**
 * Sums origin totals across repositories. If any input is "not reported"
 * (an older backend), the result is too: a partial sum presented as the
 * whole window would understate the share.
 */
export function sumOriginTotals(values: (OriginTotals | null | undefined)[]): OriginTotals | null {
  let total: OriginTotals | null = null;
  for (const value of values) {
    if (!value) return null;
    total ??= { scope: 0, multica: 0, multica_inferred: 0, ai_outside: 0, other: 0 };
    total.scope += value.scope;
    total.multica += value.multica;
    total.multica_inferred += value.multica_inferred;
    total.ai_outside += value.ai_outside;
    total.other += value.other;
  }
  return total;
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
    base.commit_additions = sumMetric([base.commit_additions, s.commit_additions]);
    base.commit_deletions = sumMetric([base.commit_deletions, s.commit_deletions]);
    base.merge_additions = sumMetric([base.merge_additions, s.merge_additions]);
    base.merge_deletions = sumMetric([base.merge_deletions, s.merge_deletions]);
  }
  return base;
}

export function aggregateDayBuckets(datasets: RepositoryActivity[]): PipelineDayBucket[] {
  const byDate = new Map<string, { bucket: PipelineDayBucket; origins: (OriginTotals | null | undefined)[] }>();
  for (const data of datasets) {
    for (const bucket of data.buckets) {
      const prev = byDate.get(bucket.date);
      if (!prev) {
        byDate.set(bucket.date, {
          bucket: { date: bucket.date, commits: bucket.commits, merges: bucket.merges, origin: null },
          origins: [bucket.origin],
        });
      } else {
        prev.bucket.commits += bucket.commits;
        prev.bucket.merges += bucket.merges;
        prev.origins.push(bucket.origin);
      }
    }
  }
  return [...byDate.values()]
    .map(({ bucket, origins }) => ({ ...bucket, origin: sumOriginTotals(origins) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Per git author name, merged across repositories; a missing list stays missing. */
export function aggregateAuthors(datasets: RepositoryActivity[]): Author[] {
  if (!datasets.some((data) => data.authors)) return [];
  const byName = new Map<string, Author>();
  for (const data of datasets) {
    for (const author of data.authors ?? []) {
      const prev = byName.get(author.name);
      if (!prev) {
        byName.set(author.name, { ...author, origin: author.origin });
        continue;
      }
      prev.commits += author.commits;
      prev.upstream_commits = sumMetric([prev.upstream_commits, author.upstream_commits]) ?? undefined;
      prev.merges += author.merges;
      const metrics = ["additions", "deletions", "merge_additions", "merge_deletions"] as const;
      for (const metric of metrics) {
        const a = prev[metric];
        const b = author[metric];
        prev[metric] = a == null || b == null ? null : a + b;
      }
      prev.origin = sumOriginTotals([prev.origin, author.origin]);
    }
  }
  return [...byName.values()].sort(
    (a, b) => b.commits - a.commits || a.name.localeCompare(b.name),
  );
}

/**
 * Distinct contributors across repositories, the same rows the contributors
 * panel lists: git authors when the backend reports them, else the attributed
 * contributors. Each entry is keyed the way the panel keys its rows.
 */
export function countContributors(datasets: RepositoryActivity[]): number {
  const keys = new Set<string>();
  for (const data of datasets) {
    for (const contributor of data.authors ?? data.contributors) {
      keys.add(JSON.stringify([contributor.kind, contributor.agent_id || contributor.name]));
    }
  }
  return keys.size;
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
