// @vitest-environment node
import type { Collaboration } from "@multica/core/collaboration";
import { describe, expect, it } from "vitest";
import { buildTaskRows, indexCollaboration } from "../boards-model";
import { buildTaskTrendBuckets, segmentsForRow } from "./task-stats-data";

function trendIndex(
  issues: Array<{ id: string; created_at: string; completed_at?: string | null }>,
  over: { window_hours?: number; generated_at?: string } = {},
) {
  const snapshot = {
    window_hours: over.window_hours ?? 168,
    truncated: false,
    generated_at: over.generated_at ?? "2026-12-10T12:00:00.000Z",
    issues: issues.map((issue) => ({
      identifier: "MUL-" + issue.id,
      title: "Task " + issue.id,
      status: "in_progress",
      status_category: "started",
      ...issue,
    })),
    runs: [],
    unattached: [],
  } as unknown as Collaboration;
  return indexCollaboration(snapshot);
}

describe("buildTaskTrendBuckets", () => {
  it("counts completed and created tasks on their own days", () => {
    const index = trendIndex([
      { id: "a", created_at: "2026-12-09T08:00:00.000Z", completed_at: "2026-12-10T09:00:00.000Z" },
      { id: "b", created_at: "2026-12-10T02:00:00.000Z" },
    ]);
    const buckets = buildTaskTrendBuckets(index, 7);
    const dec10 = buckets.find((b) => b.date.endsWith("-12-10"));
    const dec9 = buckets.find((b) => b.date.endsWith("-12-09"));
    expect(dec10).toEqual({ ...dec10, created: 1, completed: 1 });
    expect(dec9).toEqual({ ...dec9, created: 1, completed: 0 });
  });

  it("counts a task created earlier and completed in the window on both days", () => {
    const index = trendIndex([
      { id: "a", created_at: "2026-12-01T08:00:00.000Z", completed_at: "2026-12-10T09:00:00.000Z" },
    ]);
    const buckets = buildTaskTrendBuckets(index, 7);
    expect(buckets.find((b) => b.date.endsWith("-12-10"))?.completed).toBe(1);
    // Its creation is outside the 7-day window, so it is not counted as created.
    expect(buckets.reduce((sum, b) => sum + b.created, 0)).toBe(0);
  });

  it("counts a task without a completion time as created only", () => {
    const index = trendIndex([{ id: "a", created_at: "2026-12-10T02:00:00.000Z", completed_at: null }]);
    const buckets = buildTaskTrendBuckets(index, 7);
    expect(buckets.reduce((sum, b) => sum + b.created, 0)).toBe(1);
    expect(buckets.reduce((sum, b) => sum + b.completed, 0)).toBe(0);
  });

  it("books a reopened task's completion on the day it last finished", () => {
    const index = trendIndex([
      { id: "a", created_at: "2026-12-06T02:00:00.000Z", completed_at: "2026-12-09T10:00:00.000Z" },
    ]);
    const buckets = buildTaskTrendBuckets(index, 7);
    expect(buckets.find((b) => b.date.endsWith("-12-09"))?.completed).toBe(1);
    expect(buckets.find((b) => b.date.endsWith("-12-08"))?.completed).toBe(0);
  });

  it("fills empty days with zero and returns no bucket for empty data", () => {
    const empty = buildTaskTrendBuckets(trendIndex([]), 7);
    expect(empty).toHaveLength(7);
    expect(empty.every((b) => b.created === 0 && b.completed === 0)).toBe(true);
    expect(buildTaskTrendBuckets(trendIndex([], { window_hours: 0, generated_at: "2026-12-10T12:00:00.000Z" }), 0)).toEqual([]);
  });
});

describe("segmentsForRow", () => {
  it("uses server issue_durations when the snapshot carries them", () => {
    const snapshot = {
      window_hours: 24,
      truncated: false,
      generated_at: "2026-12-10T12:00:00.000Z",
      issues: [
        {
          id: "a",
          identifier: "VTX-1",
          title: "One",
          status: "in_review",
          status_category: "in_review",
        },
      ],
      runs: [],
      issue_durations: {
        a: { agent_ms: 1000, human_ms: 5000, runtime_ms: 2000, queue_ms: 3000 },
      },
    } as unknown as Collaboration;
    const index = indexCollaboration(snapshot);
    const row = buildTaskRows(index)[0]!;
    expect(segmentsForRow(row, snapshot.generated_at, index)).toEqual({
      agentMs: 1000,
      humanMs: 5000,
      runtimeMs: 2000,
      queueMs: 3000,
    });
  });
});