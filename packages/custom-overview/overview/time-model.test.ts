// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { AgentTask } from "@multica/core/types";
import {
  dailyRunTimeTrend,
  durationSeconds,
  foldRunTimesByRole,
  formatDuration,
  runTime,
  summarizeRunTimes,
} from "./time-model";

function task(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "t1",
    agent_id: "a1",
    runtime_id: "r1",
    issue_id: "i1",
    status: "completed",
    priority: 0,
    dispatched_at: null,
    started_at: "2026-01-01T10:00:00Z",
    completed_at: "2026-01-01T10:01:30Z",
    result: null,
    error: null,
    created_at: "2026-01-01T09:59:00Z",
    ...overrides,
  } as AgentTask;
}

describe("time-model", () => {
  it("truncates duration to whole seconds like the backend rollup", () => {
    expect(durationSeconds(task({ completed_at: "2026-01-01T10:00:01.999Z" }))).toBe(1);
  });

  it("returns null when either timestamp is missing", () => {
    expect(durationSeconds(task({ started_at: null }))).toBeNull();
    expect(durationSeconds(task({ completed_at: null }))).toBeNull();
  });

  it("clamps clock-skew negative spans to zero", () => {
    expect(durationSeconds(task({ completed_at: "2026-01-01T09:00:00Z" }))).toBe(0);
  });

  it("keeps non-terminal runs as in-flight with no duration", () => {
    const row = runTime(task({ status: "running", completed_at: null }));
    expect(row.inFlight).toBe(true);
    expect(row.reported).toBe(false);
    expect(row.seconds).toBeNull();
  });

  it("marks terminal runs without timestamps as unreported, not zero", () => {
    const row = runTime(task({ status: "failed", started_at: null, completed_at: null }));
    expect(row.inFlight).toBe(false);
    expect(row.reported).toBe(false);
    expect(row.seconds).toBeNull();
  });

  it("counts only reported runs toward the total", () => {
    const summary = summarizeRunTimes([
      runTime(task({ id: "1", completed_at: "2026-01-01T10:01:00Z" })),
      runTime(task({ id: "2", status: "cancelled", completed_at: "2026-01-01T10:02:00Z" })),
      runTime(task({ id: "3", status: "failed", started_at: null, completed_at: null })),
      runTime(task({ id: "4", status: "running", completed_at: null })),
    ]);
    expect(summary).toEqual({
      totalSeconds: 180,
      reportedRuns: 2,
      unreportedRuns: 1,
      inFlightRuns: 1,
      totalRuns: 4,
    });
  });

  it("folds runs by executing agent with squad ids", () => {
    const rows = foldRunTimesByRole([
      { ...runTime(task({ id: "1", agent_id: "a1", squad_id: "s1" })), seconds: 60 },
      { ...runTime(task({ id: "2", agent_id: "a2" })), seconds: 30 },
      { ...runTime(task({ id: "3", agent_id: "a1" })), seconds: null },
    ]);
    expect(rows.map((r) => r.agentId)).toEqual(["a1", "a2"]);
    expect(rows[0]).toMatchObject({ seconds: 60, reportedRuns: 1, unreportedRuns: 1, squadIds: ["s1"] });
  });

  it("buckets reported runs by completed_at date in the viewer timezone", () => {
    const trend = dailyRunTimeTrend([
      { ...runTime(task()), seconds: 90, completedAt: "2026-01-02T23:30:00Z" },
      { ...runTime(task()), seconds: 30, completedAt: "2026-01-03T00:30:00Z" },
      { ...runTime(task()), seconds: 60, completedAt: "2026-01-01T12:00:00Z" },
      { ...runTime(task()), seconds: 60, completedAt: null },
    ], "UTC");
    expect(trend).toEqual([
      { date: "2026-01-01", seconds: 60, runs: 1 },
      { date: "2026-01-02", seconds: 90, runs: 1 },
      { date: "2026-01-03", seconds: 30, runs: 1 },
    ]);
  });

  it("slices the day boundary in a non-UTC timezone", () => {
    const trend = dailyRunTimeTrend([
      { ...runTime(task()), seconds: 45, completedAt: "2026-01-02T23:30:00Z" },
    ], "Asia/Shanghai");
    expect(trend[0]!.date).toBe("2026-01-03");
  });

  it("formats durations compactly and leaves null to the caller", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(90)).toBe("1m 30s");
    expect(formatDuration(3661)).toBe("1h 1m");
    expect(formatDuration(90000)).toBe("1d 1h");
  });
});
