// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createDefaultFlow } from "./template";
import { EMPTY_RESEARCH_BRIEF, isResearchStep, researchBriefFromDescription } from "./research-brief";

describe("isResearchStep", () => {
  it("recognizes the seeded discovery station and the default template step", () => {
    const flow = createDefaultFlow();
    expect(isResearchStep(flow.steps[0]!)).toBe(true);
    expect(isResearchStep(flow.steps[1]!)).toBe(false);
    expect(
      isResearchStep({
        id: "station_1",
        order: 1,
        title: "需求调研",
        summary: "",
        handler: null,
        role: null,
        expectedOutputs: [],
        assistants: [],
      }),
    ).toBe(true);
  });
});

describe("researchBriefFromDescription", () => {
  it("maps unresolved open questions into the brief", () => {
    const brief = researchBriefFromDescription(
      "## 开放问题\n- [阻塞] 黑名单校验是否需要对接外部工商API？\n- 审批金额阈值是多少？",
    );
    expect(brief.questions).toEqual([
      {
        id: "Q1",
        text: "黑名单校验是否需要对接外部工商API？",
        blocking: true,
        priority: "P0",
        suggestion: null,
        source: null,
      },
      {
        id: "Q2",
        text: "审批金额阈值是多少？",
        blocking: false,
        priority: "P1",
        suggestion: null,
        source: null,
      },
    ]);
    expect(brief.painPoints).toEqual([]);
    expect(brief.flowNodes).toEqual([]);
  });

  it("returns an empty brief without a description", () => {
    expect(researchBriefFromDescription(null)).toEqual(EMPTY_RESEARCH_BRIEF);
    expect(researchBriefFromDescription("")).toEqual(EMPTY_RESEARCH_BRIEF);
  });
});
