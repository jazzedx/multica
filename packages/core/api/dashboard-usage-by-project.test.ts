// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseWithFallback } from "./schema";
import { DashboardUsageByProjectListSchema } from "./dashboard-usage-by-project";

describe("usage by project schema", () => {
  it("fills defaults and tolerates new fields", () => {
    const parsed = parseWithFallback(
      [{ project_id: "p1", models: [{ model: "m", input_tokens: 3, extra: true }], task_count: 2, future: 1 }],
      DashboardUsageByProjectListSchema,
      [],
      { endpoint: "test" },
    );
    expect(parsed[0]).toMatchObject({
      project_id: "p1",
      task_count: 2,
      failed_count: 0,
      cancelled_count: 0,
      total_seconds: 0,
      models: [{ provider: "", model: "m", input_tokens: 3, output_tokens: 0, task_count: 0 }],
    });
  });

  it("keeps the row when its model list is malformed", () => {
    const parsed = parseWithFallback(
      [{ project_id: "", models: "nope", task_count: 1 }],
      DashboardUsageByProjectListSchema,
      [],
      { endpoint: "test" },
    );
    expect(parsed).toEqual([expect.objectContaining({ project_id: "", models: [], task_count: 1 })]);
  });
});
