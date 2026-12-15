// @vitest-environment node
import type { Collaboration } from "@multica/core/collaboration";
import { describe, expect, it } from "vitest";
import { buildTaskRows, indexCollaboration } from "../boards-model";
import { buildDeliveryTrendBuckets, segmentsForRow } from "./task-stats-data";

describe("buildDeliveryTrendBuckets", () => {
  it("counts completed and failed runs on completed days", () => {
    const snapshot = {
      window_hours: 168,
      truncated: false,
      generated_at: "2026-12-10T12:00:00.000Z",
      issues: [
        {
          id: "a",
          identifier: "MUL-1",
          title: "One",
          status: "dev",
          status_category: "started",
        },
      ],
      runs: [
        {
          id: "r1",
          agent_id: "bot",
          issue_id: "a",
          status: "succeeded",
          created_at: "2026-12-10T08:00:00.000Z",
          started_at: "2026-12-10T08:01:00.000Z",
          completed_at: "2026-12-10T09:00:00.000Z",
        },
        {
          id: "r2",
          agent_id: "bot",
          issue_id: "a",
          status: "failed",
          created_at: "2026-12-09T08:00:00.000Z",
          started_at: "2026-12-09T08:01:00.000Z",
          completed_at: "2026-12-09T10:00:00.000Z",
        },
      ],
      unattached: [],
    } as unknown as Collaboration;
    const index = indexCollaboration(snapshot);
    const buckets = buildDeliveryTrendBuckets(index, 7);
    const dec10 = buckets.find((b) => b.date.endsWith("-12-10"));
    const dec9 = buckets.find((b) => b.date.endsWith("-12-09"));
    expect(dec10?.completed).toBe(1);
    expect(dec9?.failed).toBe(1);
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