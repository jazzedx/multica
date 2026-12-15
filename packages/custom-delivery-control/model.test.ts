// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  DELIVERY_METRICS,
  DELIVERY_PHASES,
  OVERVIEW_STEPS,
  REQUIREMENTS,
  countRequirements,
  getGroupedRequirements,
  tabFromParam,
} from "./model";

describe("delivery control model", () => {
  it("groups every sample requirement in the mockup's fixed order", () => {
    const grouped = getGroupedRequirements();
    expect(grouped.map((entry) => entry.group.id)).toEqual([
      "human",
      "ai",
      "milestone",
      "abnormal",
      "terminal",
    ]);
    expect(grouped.reduce((total, entry) => total + entry.rows.length, 0)).toBe(7);
    expect(REQUIREMENTS).toHaveLength(7);
  });

  it("skips empty groups", () => {
    expect(getGroupedRequirements([], undefined)).toEqual([]);
  });

  it("counts requirements per group", () => {
    expect(countRequirements("human")).toBe(2);
    expect(countRequirements("terminal")).toBe(1);
  });

  it("exposes the mockup's metrics, phases and overview steps", () => {
    expect(DELIVERY_METRICS.map((metric) => metric.value)).toEqual(["7", "2", "3"]);
    expect(DELIVERY_PHASES.map((phase) => phase.id)).toEqual([
      "requirements",
      "development",
      "release",
      "retrospective",
    ]);
    expect(DELIVERY_PHASES.filter((phase) => phase.active).map((phase) => phase.id)).toEqual(["requirements"]);
    expect(OVERVIEW_STEPS.map((step) => step.name)).toEqual(["调研", "分析", "需求基线"]);
  });

  it("resolves only the known requirements tab", () => {
    expect(tabFromParam("requirements")).toBe("requirements");
    expect(tabFromParam("other")).toBe("overview");
    expect(tabFromParam(null)).toBe("overview");
  });
});
