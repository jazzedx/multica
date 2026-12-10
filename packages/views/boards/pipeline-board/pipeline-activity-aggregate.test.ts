// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  aggregateActivitySummary,
  aggregateDayBuckets,
} from "./pipeline-activity-aggregate";

describe("aggregateActivitySummary", () => {
  it("sums commits across datasets", () => {
    const summary = aggregateActivitySummary([
      {
        summary: {
          commits: 3,
          merges: 1,
          commit_additions: 10,
          commit_deletions: 1,
          merge_additions: 5,
          merge_deletions: 0,
        },
        contributors: [],
        commits: [],
        merges: [],
        buckets: [],
        page: 1,
        per_page: 20,
        has_more: false,
        has_more_merges: false,
        open_merges: [],
        partial: false,
      },
      {
        summary: {
          commits: 10,
          merges: 2,
          commit_additions: 20,
          commit_deletions: 2,
          merge_additions: 7,
          merge_deletions: 1,
        },
        contributors: [],
        commits: [],
        merges: [],
        buckets: [{ date: "2026-01-01", commits: 2, merges: 1, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0 }],
        page: 1,
        per_page: 20,
        has_more: false,
        has_more_merges: false,
        open_merges: [],
        partial: false,
      },
    ]);
    expect(summary.commits).toBe(13);
    expect(summary.merges).toBe(3);
  });
});

describe("aggregateDayBuckets", () => {
  it("merges buckets by date", () => {
    const buckets = aggregateDayBuckets([
      {
        summary: { commits: 0, merges: 0, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0 },
        contributors: [],
        commits: [],
        merges: [],
        buckets: [{ date: "2026-01-01", commits: 2, merges: 1, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0 }],
        page: 1,
        per_page: 20,
        has_more: false,
        has_more_merges: false,
        open_merges: [],
        partial: false,
      },
      {
        summary: { commits: 0, merges: 0, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0 },
        contributors: [],
        commits: [],
        merges: [],
        buckets: [{ date: "2026-01-01", commits: 3, merges: 0, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0 }],
        page: 1,
        per_page: 20,
        has_more: false,
        has_more_merges: false,
        open_merges: [],
        partial: false,
      },
    ]);
    expect(buckets).toEqual([{ date: "2026-01-01", commits: 5, merges: 1 }]);
  });
});