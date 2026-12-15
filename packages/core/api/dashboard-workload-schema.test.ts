// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DashboardWorkloadSchema } from "./schemas";

describe("workload outcome measurements", () => {
  it("distinguishes zero completed runs from unknown or malformed counts", () => {
    const data = DashboardWorkloadSchema.parse({
      people: [
        { runs: 2 },
        { runs: 1, runs_succeeded: 0, runs_cancelled: 1 },
        { runs: 1, runs_succeeded: "no", runs_cancelled: -2, runs_running: null, runs_queued: 0.5 },
      ],
      totals: { runs: 4, runs_succeeded: 1, runs_running: 1, runs_queued: 1, runs_cancelled: 1 },
    });
    expect(data.people.map((p) => p.runs_succeeded)).toEqual([undefined, 0, undefined]);
    expect(data.people[1]?.runs_cancelled).toBe(1);
    expect(data.people[2]).toMatchObject({
      runs_cancelled: undefined, runs_running: undefined, runs_queued: undefined,
    });
    expect(data.totals).toMatchObject({ runs_succeeded: 1, runs_running: 1, runs_queued: 1, runs_cancelled: 1 });
  });
});
