// @vitest-environment node
import type { Collaboration } from "@multica/core/collaboration";
import { describe, expect, it } from "vitest";
import { indexCollaboration } from "../boards-model";
import { buildDeliveryTrendBuckets } from "./task-stats-data";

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