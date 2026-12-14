// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  buildPipelineMetrics,
  median,
  splitDuration,
  type MetricIssue,
} from "./metrics-model";

/** Local time on purpose: "today" is the viewer's calendar day. */
const NOW = new Date(2026, 2, 10, 9, 0, 0);

function at(day: number, hour: number, minute = 0): string {
  return new Date(2026, 2, day, hour, minute, 0).toISOString();
}

function issue(overrides: Partial<MetricIssue> = {}): MetricIssue {
  return {
    id: "i-1",
    state: "running",
    createdAt: at(10, 8),
    updatedAt: at(10, 8, 30),
    ...overrides,
  };
}

describe("median", () => {
  it("answers null for an empty sample", () => {
    expect(median([])).toBeNull();
  });

  it("takes the middle value of an odd sample, whatever the order", () => {
    expect(median([30, 10, 20])).toBe(20);
  });

  it("averages the two middle values of an even sample", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("returns the only value of a single sample", () => {
    expect(median([7])).toBe(7);
  });
});

describe("splitDuration", () => {
  it("splits a duration into whole days, hours and minutes", () => {
    expect(splitDuration(26 * 60 * 60_000)).toEqual({ days: 1, hours: 2, minutes: 0 });
    expect(splitDuration(90 * 60_000)).toEqual({ days: 0, hours: 1, minutes: 30 });
  });

  it("floors anything under a minute, and a negative duration, to zero", () => {
    expect(splitDuration(59_000)).toEqual({ days: 0, hours: 0, minutes: 0 });
    expect(splitDuration(-5_000)).toEqual({ days: 0, hours: 0, minutes: 0 });
  });
});

describe("buildPipelineMetrics", () => {
  it("counts what is still in flight, what AI is running and what waits for a person", () => {
    const metrics = buildPipelineMetrics(
      [
        issue({ id: "i-1", state: "running" }),
        issue({ id: "i-2", state: "waiting" }),
        issue({ id: "i-3", state: "waiting" }),
        issue({ id: "i-4", state: "done", createdAt: at(9, 8), updatedAt: at(9, 12) }),
      ],
      new Set(["i-1", "i-4"]),
      NOW,
    );

    expect(metrics.active).toBe(3);
    expect(metrics.aiRunning).toBe(2);
    expect(metrics.waitingHuman).toBe(2);
    expect(metrics.deliveredTotal).toBe(1);
  });

  it("counts a delivery only when its last update falls on the viewer's today", () => {
    const metrics = buildPipelineMetrics(
      [
        issue({ id: "today", state: "done", createdAt: at(10, 1), updatedAt: at(10, 2) }),
        issue({ id: "yesterday", state: "done", createdAt: at(9, 1), updatedAt: at(9, 23) }),
      ],
      new Set(),
      NOW,
    );

    expect(metrics.deliveredToday).toBe(1);
    expect(metrics.deliveredTotal).toBe(2);
  });

  it("takes the median cycle from delivered issues only", () => {
    const metrics = buildPipelineMetrics(
      [
        issue({ id: "a", state: "done", createdAt: at(10, 1), updatedAt: at(10, 2) }),
        issue({ id: "b", state: "done", createdAt: at(10, 1), updatedAt: at(10, 4) }),
        issue({ id: "c", state: "done", createdAt: at(10, 1), updatedAt: at(10, 3) }),
        issue({ id: "open", state: "running", createdAt: at(10, 1), updatedAt: at(10, 8) }),
      ],
      new Set(),
      NOW,
    );

    expect(metrics.medianCycleMs).toBe(2 * 60 * 60_000);
  });

  it("leaves the median unset when nothing is delivered or no duration is usable", () => {
    expect(
      buildPipelineMetrics([issue({ state: "running" })], new Set(), NOW).medianCycleMs,
    ).toBeNull();
    expect(
      buildPipelineMetrics(
        [issue({ state: "done", createdAt: "not-a-date", updatedAt: at(10, 2) })],
        new Set(),
        NOW,
      ).medianCycleMs,
    ).toBeNull();
  });

  it("reports zeroes for an empty pipeline", () => {
    expect(buildPipelineMetrics([], new Set(), NOW)).toEqual({
      active: 0,
      aiRunning: 0,
      waitingHuman: 0,
      deliveredToday: 0,
      deliveredTotal: 0,
      medianCycleMs: null,
    });
  });
});
