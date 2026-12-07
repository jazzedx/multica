// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { AgentTask, TaskPhaseTiming, TaskPhaseUsage } from "@multica/core/types";
import {
  buildPhaseBreakdown,
  phaseBreakdownReported,
  type PhaseBreakdownRow,
} from "./phase-model";

function task(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "t1",
    agent_id: "a1",
    runtime_id: "r1",
    issue_id: "i1",
    status: "completed",
    priority: 0,
    created_at: "2026-01-01T10:00:00Z",
    started_at: "2026-01-01T10:02:00Z",
    completed_at: "2026-01-01T10:04:00Z",
    result: null,
    error: null,
    ...overrides,
  } as AgentTask;
}

function timing(phase: string, elapsedMs: number, totalMs: number, kind: TaskPhaseTiming["kind"] = "activity"): TaskPhaseTiming {
  return { kind, phase, phase_elapsed_ms: elapsedMs, total_elapsed_ms: totalMs };
}

function usage(phase: string, overrides: Partial<TaskPhaseUsage> = {}): TaskPhaseUsage {
  return {
    phase,
    provider: "anthropic",
    model: "claude-opus-5",
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    ...overrides,
  };
}

function row(rows: PhaseBreakdownRow[], phase: string): PhaseBreakdownRow {
  const found = rows.find((entry) => entry.phase === phase);
  if (!found) throw new Error(`phase ${phase} missing from ${rows.map((r) => r.phase).join(", ")}`);
  return found;
}

describe("phaseBreakdownReported", () => {
  it("reports false for a run that never collected phases", () => {
    expect(phaseBreakdownReported(task())).toBe(false);
    expect(phaseBreakdownReported(task({ phase_timings: [] }))).toBe(false);
  });

  it("reports true once the daemon measured anything", () => {
    expect(phaseBreakdownReported(task({ phase_timings: [timing("prepare", 100, 100)] }))).toBe(true);
  });
});

describe("buildPhaseBreakdown", () => {
  // The acceptance criterion: a 34-minute execution must be explainable.
  it("splits a long execution into real measured phases", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [
        timing("prepare", 4_300, 4_300),
        timing("waiting", 12_000, 16_300),
        timing("reasoning", 300_000, 316_300),
        timing("tool", 1_700_000, 2_016_300),
        timing("finalize", 38_000, 2_054_300),
      ],
    }));

    expect(rows.map((entry) => entry.phase)).toEqual([
      "prepare",
      "waiting",
      "reasoning",
      "tool",
      "finalize",
    ]);
    expect(row(rows, "tool").seconds).toBe(1700);
    expect(row(rows, "reasoning").seconds).toBe(300);
    // Every phase is a real measurement, so the breakdown must account for the
    // whole run rather than leaving an unexplained remainder.
    const total = rows.reduce((sum, entry) => sum + (entry.seconds ?? 0), 0);
    expect(total).toBe(2054);
  });

  it("keeps phase order stable regardless of the order the server returned", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [
        timing("finalize", 10, 100),
        timing("tool", 20, 90),
        timing("prepare", 30, 30),
      ],
    }));
    expect(rows.map((entry) => entry.phase)).toEqual(["prepare", "tool", "finalize"]);
  });

  it("shows real per-phase tokens instead of the run total", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [
        timing("reasoning", 300_000, 316_300),
        timing("tool", 1_700_000, 2_016_300),
      ],
      phase_usage: [
        usage("reasoning", { input_tokens: 900_000, output_tokens: 120_000, cache_read_tokens: 5_000_000, cache_write_tokens: 40_000 }),
        usage("tool", { input_tokens: 300_000, output_tokens: 60_000, cache_read_tokens: 2_000_000, cache_write_tokens: 10_000 }),
      ],
    }));

    const reasoning = row(rows, "reasoning");
    expect(reasoning.tokens).toEqual({
      input: 900_000,
      output: 120_000,
      cacheRead: 5_000_000,
      cacheWrite: 40_000,
      tokens: 6_060_000,
    });
    expect(row(rows, "tool").tokens?.tokens).toBe(2_370_000);
  });

  it("folds several models within one phase into that phase's total", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [timing("reasoning", 1000, 1000)],
      phase_usage: [
        usage("reasoning", { model: "a", input_tokens: 10, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0 }),
        usage("reasoning", { model: "b", input_tokens: 20, output_tokens: 2, cache_read_tokens: 0, cache_write_tokens: 0 }),
      ],
    }));
    expect(row(rows, "reasoning").tokens).toEqual({
      input: 30,
      output: 3,
      cacheRead: 0,
      cacheWrite: 0,
      tokens: 33,
    });
  });

  // A phase that exists in the timing breakdown but reported no tokens has no
  // token number — showing 0 would assert the phase was free.
  it("leaves a phase's tokens unreported when it reported none", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [timing("prepare", 4_300, 4_300), timing("tool", 100, 4_400)],
      phase_usage: [usage("tool", { input_tokens: 5 })],
    }));
    expect(row(rows, "prepare").tokens).toBeNull();
    expect(row(rows, "prepare").tokenScope).toBe("none");
    expect(row(rows, "tool").tokenScope).toBe("phase");
  });

  // Token rows for a phase the daemon never timed must still surface: they are
  // real measurements, and dropping them would lose reported spend.
  it("keeps usage for a phase that has no timing row", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [timing("tool", 100, 100)],
      phase_usage: [usage("reasoning", { input_tokens: 7 })],
    }));
    expect(row(rows, "reasoning").seconds).toBeNull();
    expect(row(rows, "reasoning").tokens?.input).toBe(7);
  });

  // The central honesty rule: a historical run has no phase data at all, and
  // the board must say so rather than rendering a zero breakdown.
  it("returns nothing for a run that never reported phases", () => {
    expect(buildPhaseBreakdown(task())).toEqual([]);
    expect(buildPhaseBreakdown(task({ phase_timings: [], phase_usage: [] }))).toEqual([]);
  });

  it("ignores mark rows so a lifecycle boundary is never shown as a phase", () => {
    const rows = buildPhaseBreakdown(task({
      phase_marks: [timing("claimed", 120, 120, "mark"), timing("finished", 40, 2_054_300, "mark")],
      phase_timings: [timing("tool", 1_700_000, 2_016_300)],
    }));
    expect(rows.map((entry) => entry.phase)).toEqual(["tool"]);
  });

  it("skips a timing row with no phase name rather than showing a blank phase", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [timing("", 100, 100), timing("tool", 200, 300)],
    }));
    expect(rows.map((entry) => entry.phase)).toEqual(["tool"]);
  });

  it("keeps a phase a newer daemon reported that this build does not know", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [timing("future_phase", 500, 500), timing("tool", 100, 600)],
    }));
    // Unknown phases sort after the known lifecycle order rather than being
    // dropped, so the reported run time never silently shrinks.
    expect(rows.map((entry) => entry.phase)).toEqual(["tool", "future_phase"]);
  });

  it("treats a negative or non-finite measurement as unreported", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [
        { kind: "activity", phase: "tool", phase_elapsed_ms: -5, total_elapsed_ms: 10 },
        { kind: "activity", phase: "waiting", phase_elapsed_ms: Number.NaN, total_elapsed_ms: 10 },
        timing("prepare", 100, 100),
      ],
    }));
    expect(row(rows, "tool").seconds).toBeNull();
    expect(row(rows, "waiting").seconds).toBeNull();
    expect(row(rows, "prepare").seconds).toBe(0);
  });

  it("exposes the models that contributed to a phase", () => {
    const rows = buildPhaseBreakdown(task({
      phase_timings: [timing("reasoning", 1000, 1000)],
      phase_usage: [
        usage("reasoning", { model: "zeta", input_tokens: 1 }),
        usage("reasoning", { model: "alpha", input_tokens: 1 }),
      ],
    }));
    expect(row(rows, "reasoning").models).toEqual(["alpha", "zeta"]);
  });
});
