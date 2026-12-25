// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  axisCeiling,
  metricAt,
  nextSpan,
  selectedRuntime,
  summarizeSpan,
  usageSamples,
} from "./usage-series";

const row = {
  date: "2026-03-08",
  provider: "demo",
  model: "fixture",
  input_tokens: 10,
  output_tokens: 8,
  cache_read_tokens: 1,
  cache_write_tokens: 1,
  task_count: 1,
};

describe("usage chart", () => {
  it("fills the local calendar across a DST boundary without inventing missing data", () => {
    const s = usageSamples(
      [row, { ...row, date: "2026-03-06" }, { ...row, date: "2026-03-10" }],
      "2026-03-09",
      3,
    );
    expect(s.map((d) => d.date)).toEqual(["2026-03-07", "2026-03-08", "2026-03-09"]);
    expect(s.map((d) => metricAt(d.facts, "tokens"))).toEqual([null, 20, null]);
    expect(summarizeSpan(s, null).reported).toBe(1);
    expect(summarizeSpan(s, { anchor: 0, end: 0 }).facts).toBeNull();
  });
  it("keeps missing prices separate from an explicit free charge and a zero sample", () => {
    const s = usageSamples(
      [
        row,
        { ...row, date: "2026-03-09", cost_usd_ticks: 0 },
        {
          ...row,
          date: "2026-03-10",
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
        },
      ],
      "2026-03-10",
      3,
    );
    expect(s.map((d) => metricAt(d.facts, "costUsd"))).toEqual([null, 0, null]);
    expect(metricAt(s[2]!.facts, "input")).toBe(0);
  });
  it("combines reversed and bounded selections including multiple model rows and providers", () => {
    const s = usageSamples(
      [row, { ...row, provider: "other", cost_usd_ticks: 2e10 }, { ...row, date: "2026-03-09" }],
      "2026-03-09",
      4,
    );
    const a = summarizeSpan(s, { anchor: 20, end: 2 });
    expect(a.facts).toMatchObject({ tokens: 60, costUsd: 2, costCoverage: "partial" });
    expect(a.models.map((m) => m.facts.tokens)).toEqual([40, 20]);
    expect(a.start).toBe("2026-03-08");
    expect(a.end).toBe("2026-03-09");
  });
  it("extends from an anchor, clamps, and resets for keyboard users", () => {
    const s = nextSpan("Home", 30, null, false);
    expect(nextSpan("End", 30, s, true)).toEqual({ anchor: 0, end: 29 });
    expect(nextSpan("ArrowLeft", 30, s, false)).toEqual(s);
    expect(nextSpan("ArrowLeft", 30, null, false)).toEqual({ anchor: 28, end: 28 });
    expect(nextSpan("Escape", 30, s, false)).toBeNull();
  });
  it("weights latency by completed runs within both boundaries and skips unreported dates", () => {
    const runs = { task_count: 2, total_seconds: 6, failed_count: 1, cancelled_count: 0, date: "2026-03-08" };
    expect(
      selectedRuntime(
        [runs, { ...runs, date: "2026-03-09", task_count: 1 }, { ...runs, date: "2026-03-10" }],
        "2026-03-08",
        "2026-03-09",
      ),
    ).toEqual({ runs: 3, avgSeconds: 4 });
    expect(selectedRuntime([], runs.date, runs.date)).toEqual({ runs: 0, avgSeconds: null });
    expect(selectedRuntime(undefined, runs.date, runs.date)).toEqual({ runs: null, avgSeconds: null });
  });
  it("keeps sub-cent charges visible, even for very sparse samples", () => {
    expect(axisCeiling(0)).toBe(1);
    expect(axisCeiling(0.000013)).toBeCloseTo(0.000015, 9);
    expect(axisCeiling(635070)).toBe(650000);
  });
});
