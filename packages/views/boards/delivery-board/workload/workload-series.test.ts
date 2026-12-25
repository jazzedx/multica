// @vitest-environment node
import { describe, expect, it } from "vitest";
import { summarizeWorkload } from "./workload-model";
import { measure, ratios, workSegments } from "./workload-series";

const row = {
  ...summarizeWorkload([]),
  issues_created: 10,
  issues_active: 5,
  issues_done: 4,
  issues_completed: 7,
  issues_carried: 3,
  runs: 20,
  runs_succeeded: 7,
  runs_failed: 3,
  tokens: 500,
  failed_tokens: 50,
  success: 70,
  priced_records: 4,
  unpriced_records: 1,
};
describe("workload plots", () => {
  it("uses a different denominator for each rate", () => {
    const values = ratios(row);
    expect(values.issues_created).toEqual({ top: 4, total: 10, fraction: 0.4 });
    expect(values.runs).toEqual({ top: 7, total: 10, fraction: 0.7 });
    expect(values.tokens).toEqual({ top: 4, total: 5, fraction: 0.8 });
  });
  it("does not silently price missing data or count cancellations as successes", () => {
    expect(measure(0, 0)).toBeNull();
    expect(measure(0, 5)?.fraction).toBe(0);
    expect(measure(4, undefined)).toBeNull();
    expect(ratios({ ...row, success: null }).runs).toBeNull();
    expect(workSegments({ ...row, runs_succeeded: undefined }, "runs")).toBeNull();
    expect(workSegments({ ...row, failed_tokens: undefined }, "tokens")).toBeNull();
    expect(workSegments({ ...row, issues_carried: 20 }, "issues_completed")).toBeNull();
  });
  it("prefers client-side pricing coverage when the server sent usage rows", () => {
    // Provider-reported counts say nothing was priced; the per-model fold says
    // the rate table covers 4 of 5 records.
    expect(ratios({ ...row, pricedRecords: 4, unpricedRecords: 0 }).tokens)
      .toEqual({ top: 4, total: 4, fraction: 1 });
    expect(ratios({ ...row, pricedRecords: 0, unpricedRecords: 5 }).tokens)
      .toEqual({ top: 0, total: 5, fraction: 0 });
  });
  it("reconciles each bar to its own total, including work started earlier", () => {
    expect(workSegments(row, "issues_created")).toEqual([4, 5, 1]);
    expect(workSegments(row, "issues_completed")).toEqual([4, 3]);
    expect(workSegments(row, "runs")).toEqual([7, 3, 10]);
    expect(workSegments(row, "tokens")).toEqual([450, 50]);
  });
});
