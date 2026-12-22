// @vitest-environment node

import { describe, expect, it } from "vitest";
import { detectResearchDocsBoundIntent, researchDocsRedirect } from "./routing";

describe("research/docs boundary routing (MULT-218)", () => {
  it.each([
    ["帮我生成 PRD", "spec-draft"],
    ["把客户反馈整理成 PRD 并补全 UED", "spec-draft"],
    ["做一下接口契约", "spec-draft"],
    ["输出 4A 架构", "spec-draft"],
    ["签认 G3 门禁", "gate"],
    ["帮我通过范围确认", "gate"],
    ["起草阶段交流材料", "stage-doc"],
    ["生成交付与培训文档", "stage-doc"],
  ] as const)("routes %s to the docs workbench as %s", (input, expected) => {
    expect(detectResearchDocsBoundIntent(input)).toBe(expected);
  });

  it.each([
    "这个素材说了什么？",
    "退款规则是什么？",
    "项目里有哪些待确认问题？",
    "先整理所选素材，再扫描知识缺口",
    "帮我提炼知识草稿",
    "新建候选需求",
  ])("leaves research-side intent %s on the research workbench", (input) => {
    expect(detectResearchDocsBoundIntent(input)).toBeNull();
  });

  it("builds a docs handoff card for each boundary kind", () => {
    for (const kind of ["spec-draft", "gate", "stage-doc"] as const) {
      const route = researchDocsRedirect(kind);
      expect(route.kind).toBe(kind);
      expect(route.title).toContain("文档工作台");
      expect(route.nextStepAction).toContain("去文档工作台");
    }
  });
});
