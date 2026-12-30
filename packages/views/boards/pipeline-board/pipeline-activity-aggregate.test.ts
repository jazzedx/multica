// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { RepositoryActivity } from "@multica/core/resources";
import {
  aggregateActivitySummary,
  aggregateAuthors,
  aggregateDayBuckets,
  countContributors,
  sumOriginTotals,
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
        origin: null,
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
        origin: null,
        contributors: [],
        commits: [],
        merges: [],
        buckets: [{ date: "2026-01-01", commits: 2, merges: 1, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0, origin: null }],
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
        origin: null,
        contributors: [],
        commits: [],
        merges: [],
        buckets: [{ date: "2026-01-01", commits: 2, merges: 1, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0, origin: null }],
        page: 1,
        per_page: 20,
        has_more: false,
        has_more_merges: false,
        open_merges: [],
        partial: false,
      },
      {
        summary: { commits: 0, merges: 0, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0 },
        origin: null,
        contributors: [],
        commits: [],
        merges: [],
        buckets: [{ date: "2026-01-01", commits: 3, merges: 0, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0, origin: null }],
        page: 1,
        per_page: 20,
        has_more: false,
        has_more_merges: false,
        open_merges: [],
        partial: false,
      },
    ]);
    expect(buckets).toEqual([{ date: "2026-01-01", commits: 5, merges: 1, origin: null }]);
  });

  const origin = (scope: number, multica: number, multicaInferred = 0, aiOutside = 0) => ({
    scope,
    multica,
    multica_inferred: multicaInferred,
    ai_outside: aiOutside,
    other: scope - multica - multicaInferred - aiOutside,
  });
  const dataset = (bucket: { date: string; commits: number; merges: number; origin?: ReturnType<typeof origin> }) => ({
    summary: { commits: 0, merges: 0, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0, origin: null },
    contributors: [],
    commits: [],
    merges: [],
    authors: [],
    buckets: [bucket],
    page: 1,
    per_page: 20,
    has_more: false,
    has_more_merges: false,
    open_merges: [],
    partial: false,
  });

  it("sums the origin counts of a day across repositories", () => {
    const buckets = aggregateDayBuckets([
      dataset({ date: "2026-01-01", commits: 3, merges: 0, origin: origin(3, 1, 2) }),
      dataset({ date: "2026-01-01", commits: 5, merges: 0, origin: origin(5, 0, 0, 5) }),
    ] as never);
    expect(buckets[0]?.origin).toEqual({ scope: 8, multica: 1, multica_inferred: 2, ai_outside: 5, other: 0 });
  });

  it("reports a day as not classified when any repository did not report origins", () => {
    const buckets = aggregateDayBuckets([
      dataset({ date: "2026-01-01", commits: 3, merges: 0, origin: origin(3, 1, 2) }),
      dataset({ date: "2026-01-01", commits: 5, merges: 0 }),
    ] as never);
    expect(buckets[0]?.origin).toBeNull();
  });
});

describe("sumOriginTotals", () => {
  const origin = (scope: number, multica: number) => ({ scope, multica, multica_inferred: 0, ai_outside: 0, other: scope - multica });

  it("adds every count and answers not-reported when an input is missing", () => {
    expect(sumOriginTotals([origin(3, 1), origin(5, 2)])).toEqual({ scope: 8, multica: 3, multica_inferred: 0, ai_outside: 0, other: 5 });
    expect(sumOriginTotals([])).toBeNull();
    expect(sumOriginTotals([origin(3, 1), null])).toBeNull();
    expect(sumOriginTotals([undefined])).toBeNull();
  });
});

describe("aggregateAuthors", () => {
  const origin = (scope: number, multica: number) => ({ scope, multica, multica_inferred: 0, ai_outside: 0, other: scope - multica });
  const author = (name: string, commits: number, counts: ReturnType<typeof origin>) => ({
    name,
    kind: "author",
    commits,
    merges: 0,
    upstream_commits: 0,
    commit_additions: 0,
    commit_deletions: 0,
    merge_additions: 0,
    merge_deletions: 0,
    additions: 0,
    deletions: 0,
    origin: counts,
  });
  const dataset = (authors: unknown[]) => ({
    summary: { commits: 0, merges: 0, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0, origin: null },
    contributors: [], commits: [], merges: [], authors, buckets: [], page: 1, per_page: 20, has_more: false, has_more_merges: false, open_merges: [], partial: false,
  }) as unknown as RepositoryActivity;

  it("merges the same git author across repositories and sums their origin counts", () => {
    const authors = aggregateAuthors([
      dataset([author("ann", 3, origin(3, 1)), author("bob", 1, origin(1, 1))]),
      dataset([author("ann", 5, origin(5, 2))]),
    ]);
    expect(authors.map((row) => [row.name, row.commits])).toEqual([["ann", 8], ["bob", 1]]);
    expect(authors[0]?.origin).toEqual({ scope: 8, multica: 3, multica_inferred: 0, ai_outside: 0, other: 5 });
  });

  it("keeps the author list missing when no repository reported one", () => {
    expect(aggregateAuthors([dataset([])])).toEqual([]);
    expect(aggregateAuthors([dataset([]), { ...dataset([]), authors: undefined } as unknown as RepositoryActivity])).toEqual([]);
  });
});
describe("countContributors", () => {
  const base = {
    summary: { commits: 0, merges: 0, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0 },
    origin: null,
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
  } as unknown as RepositoryActivity;

  it("counts distinct authors across repositories", () => {
    const first = {
      ...base,
      authors: [
        { name: "Ada", kind: "author", commits: 2, merges: 0, additions: 1, deletions: 0, merge_additions: 0, merge_deletions: 0 },
        { name: "Lin", kind: "author", commits: 1, merges: 0, additions: 1, deletions: 0, merge_additions: 0, merge_deletions: 0 },
      ],
    } as unknown as RepositoryActivity;
    const second = {
      ...base,
      authors: [
        { name: "Ada", kind: "author", commits: 3, merges: 0, additions: 1, deletions: 0, merge_additions: 0, merge_deletions: 0 },
      ],
    } as unknown as RepositoryActivity;
    expect(countContributors([first, second])).toBe(2);
  });

  it("falls back to contributors when the backend omits authors", () => {
    const data = {
      ...base,
      authors: undefined,
      contributors: [
        { name: "agent-a", kind: "agent", agent_id: "a1", commits: 2, merges: 0, additions: 1, deletions: 0, merge_additions: 0, merge_deletions: 0 },
        { name: "agent-b", kind: "agent", agent_id: "a2", commits: 1, merges: 0, additions: 1, deletions: 0, merge_additions: 0, merge_deletions: 0 },
      ],
    } as unknown as RepositoryActivity;
    expect(countContributors([data])).toBe(2);
  });
});
