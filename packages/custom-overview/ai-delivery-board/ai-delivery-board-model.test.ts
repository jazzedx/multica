// @vitest-environment node
import { describe, expect, it } from "vitest";
import { AI_DELIVERY_MOCK } from "./ai-delivery-board-mock";
import { AI_DELIVERY_AUTO_REFRESH_MS, isOnlineStatus } from "./ai-delivery-board-model";

describe("AI delivery board mock snapshot", () => {
  it("has the seven KPIs and the six-stage overview", () => {
    expect(AI_DELIVERY_MOCK.kpis).toHaveLength(7);
    expect(AI_DELIVERY_MOCK.kpis.map((kpi) => kpi.key)).toContain("active-members");
    expect(AI_DELIVERY_MOCK.stageNav.stages.map((stage) => stage.key)).toEqual([
      "01",
      "02",
      "03-04",
      "05",
      "06",
    ]);
    expect(AI_DELIVERY_MOCK.flowLabels.map((label) => label.id)).toEqual([
      "req-doc",
      "design-spec",
      "mr-test",
      "bug-return",
      "merge-delivery",
    ]);
  });

  it("keeps the three-column pipeline sections and the closure rule", () => {
    expect(AI_DELIVERY_MOCK.pipeline.requirement.agents).toHaveLength(3);
    expect(AI_DELIVERY_MOCK.pipeline.design.agents).toHaveLength(3);
    expect(AI_DELIVERY_MOCK.pipeline.dev.items).toHaveLength(3);
    expect(AI_DELIVERY_MOCK.pipeline.fix.items).toHaveLength(2);
    expect(AI_DELIVERY_MOCK.pipeline.ci.checks).toHaveLength(3);
    expect(AI_DELIVERY_MOCK.pipeline.test.coverage.map((item) => item.value)).toEqual([69.8, 77.6]);
    expect(AI_DELIVERY_MOCK.pipeline.closureRule.no.badge).toBe("NO");
    expect(AI_DELIVERY_MOCK.pipeline.closureRule.yes.badge).toBe("YES");
  });

  it("uses real system avatar URLs and online/idle statuses", () => {
    const agents = [
      ...AI_DELIVERY_MOCK.pipeline.requirement.agents,
      ...AI_DELIVERY_MOCK.pipeline.design.agents,
      ...AI_DELIVERY_MOCK.pipeline.test.agents,
    ];
    expect(agents.every((agent) => agent.avatarUrl?.startsWith("/api/agent-avatars/v1/"))).toBe(true);
    expect(AI_DELIVERY_MOCK.pipeline.design.agents.every((agent) => agent.status === "idle")).toBe(true);
    expect(AI_DELIVERY_MOCK.pipeline.requirement.agents.every((agent) => agent.status === "online")).toBe(true);
    expect(isOnlineStatus("online")).toBe(true);
    expect(isOnlineStatus("idle")).toBe(false);
    expect(AI_DELIVERY_AUTO_REFRESH_MS).toBe(180_000);
  });
});
