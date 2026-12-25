// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TaskMessagePayload } from "@multica/core/types/events";
import { buildTimeline } from "../common/task-transcript/build-timeline";
import { firstMessageTime } from "./first-message-time";
import { RUN_TIMING_BUNDLES } from "./i18n";
import { buildRunStageTiming, notableRunWaitMs } from "./run-stage-timing";

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
const ms = (seconds: number) => Date.parse(at(seconds));

const done = {
  status: "completed" as const,
  created_at: at(0), dispatched_at: at(5), started_at: at(25), completed_at: at(100),
};

function seconds(...args: Parameters<typeof buildRunStageTiming>) {
  const { stages, totalMs } = buildRunStageTiming(...args);
  return {
    ...Object.fromEntries(stages.map((stage) => [stage.id, stage.ms === null ? null : stage.ms / 1000])),
    total: totalMs === null ? null : totalMs / 1000,
  };
}

describe("buildRunStageTiming", () => {
  it("splits a finished run into its four stages, which add up to the total", () => {
    expect(seconds(done, { firstMessageAt: at(40) }))
      .toEqual({ queued: 5, preparing: 20, first_reply: 15, working: 60, total: 100 });
  });

  it("leaves the stages around a missing timestamp unrecorded", () => {
    expect(seconds(done)).toEqual({ queued: 5, preparing: 20, first_reply: null, working: null, total: 100 });
    expect(seconds({ ...done, dispatched_at: null }, { firstMessageAt: at(40) }))
      .toEqual({ queued: null, preparing: null, first_reply: 15, working: 60, total: 100 });
    expect(seconds({ ...done, completed_at: null }, { firstMessageAt: at(40) }))
      .toEqual({ queued: 5, preparing: 20, first_reply: 15, working: null, total: null });
    expect(seconds({ ...done, created_at: "" }, { firstMessageAt: at(40) }))
      .toEqual({ queued: null, preparing: 20, first_reply: 15, working: 60, total: null });
  });

  it("absorbs a small clock difference and discards a large one", () => {
    expect(seconds(done, { firstMessageAt: at(23) }))
      .toEqual({ queued: 5, preparing: 20, first_reply: 0, working: 75, total: 100 });
    expect(seconds(done, { firstMessageAt: at(102) }))
      .toEqual({ queued: 5, preparing: 20, first_reply: 75, working: 0, total: 100 });
    for (const skewed of [at(-600), at(700)]) {
      expect(seconds(done, { firstMessageAt: skewed }))
        .toEqual({ queued: 5, preparing: 20, first_reply: null, working: null, total: 100 });
    }
  });

  it("stops at the stage a run ended in when it never started", () => {
    const queued = { ...done, status: "cancelled" as const, dispatched_at: null, started_at: null, completed_at: at(30) };
    expect(seconds(queued)).toEqual({ queued: 30, total: 30 });
    expect(seconds({ ...queued, status: "failed", dispatched_at: at(10) }))
      .toEqual({ queued: 10, preparing: 20, total: 30 });
  });

  it("counts a live run's current stage up to now", () => {
    const live = { status: "running" as const, created_at: at(0), dispatched_at: at(5), started_at: at(25), completed_at: null };
    expect(seconds({ ...live, dispatched_at: null, started_at: null }, { now: ms(3) })).toEqual({ queued: 3, total: 3 });
    expect(seconds(live, { now: ms(30) })).toEqual({ queued: 5, preparing: 20, first_reply: 5, total: 30 });
    expect(seconds(live, { firstMessageAt: at(28), now: ms(30) }))
      .toEqual({ queued: 5, preparing: 20, first_reply: 3, working: 2, total: 30 });
    // The reader's clock trails the server's.
    expect(seconds(live, { now: ms(20) })).toEqual({ queued: 5, preparing: 20, first_reply: 0, total: 25 });
  });
});

describe("notableRunWaitMs", () => {
  it("reports only a wait over ten seconds on a run that started", () => {
    expect(notableRunWaitMs({ created_at: at(0), started_at: at(11) })).toBe(11_000);
    expect(notableRunWaitMs({ created_at: at(0), started_at: at(10) })).toBeNull();
    expect(notableRunWaitMs({ created_at: at(0), started_at: null })).toBeNull();
    expect(notableRunWaitMs({ created_at: at(20), started_at: at(0) })).toBeNull();
  });
});

describe("firstMessageTime", () => {
  it("uses the first fragment of a merged message, not its last", () => {
    const fragment = (seq: number, created_at?: string): TaskMessagePayload =>
      ({ task_id: "run", issue_id: "issue", seq, type: "thinking", content: "a", created_at });
    const items = buildTimeline([fragment(1, at(40)), fragment(2, at(90))]);
    expect(items).toHaveLength(1);
    expect(firstMessageTime(items)).toBe(at(40));
    expect(firstMessageTime(buildTimeline([fragment(1)]))).toBeUndefined();
    expect(firstMessageTime([])).toBeUndefined();
  });
});

describe("run timing copy", () => {
  it("has the same keys and placeholders in English and Simplified Chinese", () => {
    const shape = (value: unknown): unknown => typeof value === "string"
      ? (value.match(/{{\w+}}/g) ?? []).sort()
      : Object.fromEntries(Object.entries(value as object).map(([key, child]) => [key, shape(child)]));
    expect(shape(RUN_TIMING_BUNDLES["zh-Hans"])).toEqual(shape(RUN_TIMING_BUNDLES.en));
  });
});
