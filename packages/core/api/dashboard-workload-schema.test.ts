// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DashboardWorkloadSchema } from "./schemas";

describe("workload outcome measurements", () => {
  it("distinguishes zero completed runs from unknown or malformed counts", () => {
    const data = DashboardWorkloadSchema.parse({
      people: [
        { runs: 2 },
        { runs: 1, runs_succeeded: 0, runs_cancelled: 1 },
        { runs: 1, runs_succeeded: "no", runs_cancelled: -2, runs_running: null, runs_queued: 0.5 },
      ],
      totals: { runs: 4, runs_succeeded: 1, runs_running: 1, runs_queued: 1, runs_cancelled: 1 },
    });
    expect(data.people.map((p) => p.runs_succeeded)).toEqual([undefined, 0, undefined]);
    expect(data.people[1]?.runs_cancelled).toBe(1);
    expect(data.people[2]).toMatchObject({
      runs_cancelled: undefined,
      runs_running: undefined,
      runs_queued: undefined,
    });
    expect(data.totals).toMatchObject({
      runs_succeeded: 1,
      runs_running: 1,
      runs_queued: 1,
      runs_cancelled: 1,
    });
  });
});

describe("workload coverage", () => {
  it("retains free records, missing prices and separate attribution", () => {
    const data = DashboardWorkloadSchema.parse({
      generated_at: "2026-08-01T00:00:00Z",
      people: [{ issues_completed: 1, issues_carried: 1, runs_timed: 0, runs_unreported: 2 }],
      unattributed: { unpriced_records: 3, unpriced_tokens: 42 },
      projects: [{ project_id: null, priced_records: 1, cost_usd_ticks: 0 }],
      totals: { review_returns: 1, issues_reopened: 2, failed_cost_usd_ticks: 100, failed_tokens: 7 },
    });
    expect(data.generated_at).toBe("2026-08-01T00:00:00Z");
    expect(data.people[0]).toMatchObject({
      issues_completed: 1,
      issues_carried: 1,
      runs_timed: 0,
      runs_unreported: 2,
    });
    expect(data.unattributed).toMatchObject({ unpriced_records: 3, unpriced_tokens: 42 });
    expect(data.projects?.[0]).toMatchObject({ project_id: null, priced_records: 1, cost_usd_ticks: 0 });
    expect(data.totals).toMatchObject({
      review_returns: 1,
      issues_reopened: 2,
      failed_cost_usd_ticks: 100,
      failed_tokens: 7,
    });
  });

  it("keeps the roster if a new section or count is malformed", () => {
    const data = DashboardWorkloadSchema.parse({
      people: [{ user_id: "x", issues_completed: -1, priced_records: "bad", runs_unreported: null }],
      projects: [{ project_id: 0 }],
      unattributed: [],
      totals: { failed_tokens: -0.5 },
    });
    expect(data.projects).toBeUndefined();
    expect(data.unattributed).toBeUndefined();
    expect(data.people[0]).toMatchObject({
      user_id: "x",
      issues_completed: undefined,
      priced_records: undefined,
      runs_unreported: undefined,
    });
    expect(data.totals?.failed_tokens).toBeUndefined();
  });
});

describe("workload usage by model", () => {
  it("keeps the per-model pricing rows and drops a malformed list", () => {
    const data = DashboardWorkloadSchema.parse({
      people: [{ user_id: "u1" }],
      usage_by_model: [{
        user_id: "u1", project_id: null, provider: "anthropic", model: "claude-opus-5", failed: true,
        input_tokens: 120, output_tokens: 30, cost_usd_ticks: 5, uncosted_input_tokens: 120,
        records: 3, uncosted_records: 2,
      }, {
        user_id: "u1", provider: "anthropic", model: "claude-opus-5", records: -1, uncosted_records: "bad",
      }],
    });
    expect(data.usage_by_model).toHaveLength(2);
    expect(data.usage_by_model?.[0]).toMatchObject({
      user_id: "u1", project_id: null, provider: "anthropic", model: "claude-opus-5", failed: true,
      input_tokens: 120, uncosted_input_tokens: 120, uncosted_output_tokens: 0,
      records: 3, uncosted_records: 2,
    });
    expect(data.usage_by_model?.[1]).toMatchObject({ records: undefined, uncosted_records: undefined });
    // Older servers send none; a broken list must not take the roster down.
    expect(DashboardWorkloadSchema.parse({ people: [] }).usage_by_model).toBeUndefined();
    expect(DashboardWorkloadSchema.parse({ people: [], usage_by_model: "bad" }).usage_by_model).toBeUndefined();
  });
});
