// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { chainStageOfRequirement } from "./model";
import { RequirementStageBadge, RequirementStageTrail } from "./stage-badge";

afterEach(() => cleanup());

describe("MULT-261 shared requirement stage badge and trail", () => {
  it("shows only the stage name on the badge and keeps the trace in title/aria", () => {
    const stage = chainStageOfRequirement({ statusKey: "flow_dev", requirementType: "标准" });
    const { container } = render(<RequirementStageBadge stage={stage} />);
    const badge = container.querySelector("[data-chain-stage]") as HTMLElement;
    expect(badge.textContent).toBe("研发");
    expect(badge.dataset.chainStage).toBe("develop");
    expect(badge.dataset.stageTraceKind).toBe("pipeline-node");
    expect(badge.dataset.stageTraceKey).toBe("flow_dev");
    expect(badge.getAttribute("title")).toBe(
      "当前阶段：研发 · 底层节点：flow_dev「开发中」 · 工位：研发流水线（方案设计 → 方案确认 → 开发中 → AI 代码自审 → 业务验证） · 下一步：等待开发与自测",
    );
    expect(badge.getAttribute("aria-label")).toBe(badge.getAttribute("title"));
    expect(screen.queryByText("开发中")).toBeNull();
  });

  it("shows a blocked marker without repeating the node label", () => {
    const stage = chainStageOfRequirement({ statusKey: "flow_blocked", requirementType: "标准" });
    render(<RequirementStageBadge stage={stage} />);
    const badge = screen.getByText("研发 · 阻塞");
    expect(badge.getAttribute("aria-label")).toContain("当前阶段：研发（阻塞）");
    expect(badge.getAttribute("aria-label")).toContain("flow_blocked「阻塞/需介入」");
    expect(screen.queryByText("阻塞/需介入")).toBeNull();
  });

  it("renders the four trace rows on the trail including station and next action", () => {
    const stage = chainStageOfRequirement({ statusKey: "flow_test", requirementType: "标准" });
    const { container } = render(<RequirementStageTrail stage={stage} ownerLabel="FlowTester" />);
    const trail = container.querySelector("[data-stage-trail]") as HTMLElement;
    expect(trail.dataset.chainStage).toBe("develop");
    const text = trail.textContent ?? "";
    expect(text).toContain("当前阶段");
    expect(text).toContain("底层节点或门禁");
    expect(text).toContain("flow_test「业务验证」");
    expect(text).toContain("工位·负责人");
    expect(text).toContain("FlowTester");
    expect(text).toContain("下一步动作");
    expect(text).toContain("等待业务验证");
  });

  it("renders gate traces for a requirement waiting on G2", () => {
    const stage = chainStageOfRequirement({
      statusKey: "backlog",
      requirementType: "标准",
      specStatus: "draft",
    });
    render(<RequirementStageTrail stage={stage} />);
    expect(screen.getByText("范围确认")).toBeTruthy();
    expect(screen.getByText(/G2「范围确认」（未读取门禁记录）/)).toBeTruthy();
  });
});
