import type { Issue } from "@multica/core/types";

/**
 * Fixed categorical tones from the plot palette. Owner colors follow the
 * owner across filters and selections; a ninth owner folds into "Other"
 * instead of cycling a hue that already means someone else.
 */
export const FOREST_OWNER_TONES = ["iris", "blue", "aqua", "pink", "amber", "green", "red", "dim"] as const;
const OTHER_BUCKET = "__other__";

export interface ForestOwnerBucket {
  id: string;
  label: string;
  count: number;
  tone: string;
  other?: boolean;
}

export interface ForestOwners {
  buckets: ForestOwnerBucket[];
  bucketOf: (issue: Issue) => string;
  colorOf: (bucketId: string) => string;
  /** Distinct owners with at least one task, excluding the unassigned bucket. */
  ownerCount: number;
  unassignedCount: number;
}

export function buildForestOwners(
  issues: readonly Issue[],
  ownerOf: (issue: Issue) => { id: string; label: string },
  otherLabel: (count: number) => string,
): ForestOwners {
  const grouped = new Map<string, { id: string; label: string; count: number }>();
  const issueOwnerIds = new Map<string, string>();
  for (const issue of issues) {
    const owner = ownerOf(issue);
    issueOwnerIds.set(issue.id, owner.id);
    const bucket = grouped.get(owner.id);
    if (bucket) bucket.count += 1;
    else grouped.set(owner.id, { id: owner.id, label: owner.label, count: 1 });
  }
  const sorted = [...grouped.values()].sort(
    (left, right) => right.count - left.count || left.label.localeCompare(right.label) || left.id.localeCompare(right.id),
  );
  const buckets: ForestOwnerBucket[] = [];
  if (sorted.length <= FOREST_OWNER_TONES.length) {
    sorted.forEach((owner, index) => {
      buckets.push({ ...owner, tone: FOREST_OWNER_TONES[index]! });
    });
  } else {
    const shown = sorted.slice(0, FOREST_OWNER_TONES.length - 1);
    shown.forEach((owner, index) => {
      buckets.push({ ...owner, tone: FOREST_OWNER_TONES[index]! });
    });
    const rest = sorted.slice(FOREST_OWNER_TONES.length - 1);
    const count = rest.reduce((sum, owner) => sum + owner.count, 0);
    buckets.push({
      id: OTHER_BUCKET,
      label: otherLabel(count),
      count,
      tone: FOREST_OWNER_TONES[FOREST_OWNER_TONES.length - 1]!,
      other: true,
    });
  }
  const bucketIds = new Set(buckets.map((bucket) => bucket.id));
  const bucketOf = (issue: Issue) => {
    const ownerId = issueOwnerIds.get(issue.id);
    if (ownerId && bucketIds.has(ownerId)) return ownerId;
    return OTHER_BUCKET;
  };
  const toneById = new Map(buckets.map((bucket) => [bucket.id, bucket.tone]));
  const colorOf = (bucketId: string) => `var(--viz-${toneById.get(bucketId) ?? FOREST_OWNER_TONES[FOREST_OWNER_TONES.length - 1]})`;
  return {
    buckets,
    bucketOf,
    colorOf,
    ownerCount: sorted.filter((owner) => owner.id !== "unassigned").length,
    unassignedCount: grouped.get("unassigned")?.count ?? 0,
  };
}
