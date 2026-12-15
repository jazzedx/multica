// @vitest-environment node
import type { Issue } from "@multica/core/types";
import { expect, it } from "vitest";
import { distribution, issueGroup } from "./overview-series";
it("separates blocked tasks and respects custom status categories", () => {
  expect(issueGroup({ status: "blocked", status_category: "started" })).toBe("blocked");
  expect(issueGroup({ status: "custom", status_category: "closed" })).toBe("closed");
  expect(issueGroup({ status: "custom" })).toBe("unknown");
});
it("preserves every task across the group limit", () => {
  const issues = Array.from(
    { length: 10000 },
    (_, i) =>
      ({
        id: "id-" + i,
        status: i % 3 === 0 ? "blocked" : "done",
        updated_at: "2026-06-12",
        number: i,
      }) as Issue,
  );
  const result = distribution(issues, (i) => ({ id: i.id, label: "same" }), "Other");
  expect(result.left).toHaveLength(8);
  expect(result.links.reduce((n, e) => n + e.count, 0)).toEqual(issues.length);
  expect(result.rows.filter((row) => row.from === "others")).toHaveLength(9993);
  expect(result.totals.get("blocked")).toBe(3334);
  expect(result.totals.get("done")).toBe(6666);
});
