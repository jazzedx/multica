import { describe, expect, it } from "vitest";
import type { RepositoryActivity } from "@multica/core/resources";
import { dailyMetric } from "./activity-summary";

const window = {
  summary: { commits: 5 },
  buckets: [{ date: "2026-12-14", commits: 5 }],
  partial: true,
} as unknown as RepositoryActivity;

describe("activity trend daily metric", () => {
  it("plots a day without a bucket as zero even when the window is partial", () => {
    expect(dailyMetric(window, "2026-12-14", "commits")).toBe(5);
    expect(dailyMetric(window, "2026-12-15", "commits")).toBe(0);
    expect(dailyMetric(window, "2026-11-26", "commits")).toBe(0);
  });
  it("keeps unknown only when the server sent no bucket breakdown", () => {
    expect(
      dailyMetric({ ...window, buckets: [] }, "2026-12-15", "commits"),
    ).toBeNull();
    expect(
      dailyMetric(
        { ...window, buckets: [], summary: { commits: 0 } as RepositoryActivity["summary"] },
        "2026-12-15",
        "commits",
      ),
    ).toBe(0);
  });
});
