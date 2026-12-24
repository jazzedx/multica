// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { SplitSourceOption } from "./analysis-model";
import {
  buildSplitArtifactFeatures,
  flattenSplitArtifactFeatures,
  mergeSplitArtifactStory,
  splitArtifactCanAccept,
  splitArtifactDecisions,
  splitArtifactPrecheck,
  splitArtifactDraftChildren,
  splitArtifactStoriesFromDraft,
  splitArtifactStoriesFromSuggestions,
  type SplitArtifactStory,
} from "./docs-split-artifact-model";

const OPTIONS: SplitSourceOption[] = [
  { id: "M-001", kind: "material", label: "M-001 调研纪要", status: "已处理" },
  { id: "BIZ-001", kind: "knowledge", label: "BIZ-001 拆分口径", status: "已确认" },
];

function story(overrides: Partial<SplitArtifactStory>): SplitArtifactStory {
  return {
    id: "",
    feature: "方案对比可视化",
    title: "对比表",
    scope: "列出维度与推荐理由",
    sources: ["M-001"],
    independentAcceptance: true,
    independentDelivery: true,
    origin: "ai",
    ...overrides,
  };
}

describe("VTX-341 split artifact model", () => {
  it("groups AI suggestions into Feature → Story, ordering the smallest slice first", () => {
    const stories = splitArtifactStoriesFromSuggestions([
      {
        title: "对比表",
        level: "L1",
        feature: "方案对比可视化",
        scope: "维度与推荐标签",
        exclusions: [],
        independentAcceptance: false,
        independentDelivery: false,
        affectedQualityAttributes: [],
        sources: ["M-001"],
      },
      {
        title: "窄屏降级",
        level: "L1",
        feature: "方案对比可视化",
        scope: "窄屏对比表变卡片",
        exclusions: [],
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: [],
        sources: ["BIZ-001"],
      },
      {
        title: "阶段进度入口",
        level: "L1",
        feature: "工作过程可视化",
        scope: "默认收起，可实时查看",
        exclusions: [],
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: [],
        sources: ["M-001"],
      },
    ]);
    const features = buildSplitArtifactFeatures(stories);
    expect(features.map((feature) => [feature.id, feature.title])).toEqual([
      ["F1", "方案对比可视化"],
      ["F2", "工作过程可视化"],
    ]);
    // Independent acceptance + delivery slices come first, stable within ties.
    const flat = flattenSplitArtifactFeatures(features);
    expect(flat.map((item) => item.id)).toEqual(["S1", "S2", "S3"]);
    expect(flat[0]!.title).toBe("窄屏降级");
    expect(features[0]!.stories.map((item) => item.id)).toEqual(["S1", "S2"]);
    expect(features[1]!.stories.map((item) => item.title)).toEqual(["阶段进度入口"]);
  });

  it("prechecks sources per item and reports missing and invalid references", () => {
    const stories = buildSplitArtifactFeatures([
      story({ title: "一", sources: ["M-001"] }),
      story({ title: "二", sources: [] }),
      story({ title: "三", sources: ["M-404"] }),
    ]).flatMap((feature) => feature.stories);
    const precheck = splitArtifactPrecheck(stories, OPTIONS);
    expect(precheck.passed).toBe(false);
    expect(precheck.items.map((item) => [item.storyId, item.kind, item.source])).toEqual([
      ["S2", "missing", null],
      ["S3", "invalid", "M-404"],
    ]);
    expect(precheck.checks[0]).toContain("1/2");
  });

  it("passes the precheck once every story carries a valid source", () => {
    const stories = buildSplitArtifactFeatures([
      story({ title: "一", sources: ["M-001"] }),
      story({ title: "二", sources: ["biz-001"] }),
    ]).flatMap((feature) => feature.stories);
    const precheck = splitArtifactPrecheck(stories, OPTIONS);
    expect(precheck.passed).toBe(true);
    expect(precheck.items).toEqual([]);
  });

  it("surfaces an overlapping story pair as a boundary decision and merges on choose", () => {
    const stories = buildSplitArtifactFeatures([
      story({ title: "阶段进度入口", scope: "任务阶段进度入口，默认收起可展开" }),
      story({ title: "日志按需展开", scope: "任务阶段进度日志按需展开，默认收起可展开" }),
    ]).flatMap((feature) => feature.stories);
    const decisions = splitArtifactDecisions(stories);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.title).toContain("日志按需展开");
    expect(decisions[0]!.title).toContain("阶段进度入口");
    expect(splitArtifactCanAccept(stories, splitArtifactPrecheck(stories, OPTIONS), decisions)).toBe(
      false,
    );
    const merged = mergeSplitArtifactStory(stories, decisions[0]!.storyId, decisions[0]!.targetStoryId);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.title).toBe("阶段进度入口");
    expect(merged[0]!.scope).toContain("日志按需展开");
  });

  it("keeps unrelated stories without decisions and lets the split be accepted", () => {
    const stories = buildSplitArtifactFeatures([
      story({ title: "对比表", scope: "维度、推荐标签与理由" }),
      story({ title: "待介入标签", scope: "文字加图标表达" }),
    ]).flatMap((feature) => feature.stories);
    const decisions = splitArtifactDecisions(stories);
    expect(decisions).toEqual([]);
    const precheck = splitArtifactPrecheck(stories, OPTIONS);
    expect(splitArtifactCanAccept(stories, precheck, decisions)).toBe(true);
  });

  it("cannot accept an empty or source-broken split", () => {
    const precheck = splitArtifactPrecheck([], OPTIONS);
    expect(splitArtifactCanAccept([], precheck, [])).toBe(false);
    const broken = buildSplitArtifactFeatures([story({ sources: [] })]).flatMap(
      (feature) => feature.stories,
    );
    expect(
      splitArtifactCanAccept(broken, splitArtifactPrecheck(broken, OPTIONS), []),
    ).toBe(false);
  });

  it("keeps the Feature label through the draft snapshot round-trip", () => {
    const stories = buildSplitArtifactFeatures([
      story({ title: "一", feature: "工作过程可视化" }),
      story({ title: "二", feature: "人工介入高亮", sources: ["BIZ-001"] }),
    ]).flatMap((feature) => feature.stories);
    const children = splitArtifactDraftChildren(stories);
    expect(children.map((child) => child.feature)).toEqual(["工作过程可视化", "人工介入高亮"]);
    const restored = splitArtifactStoriesFromDraft(
      JSON.parse(JSON.stringify(children)),
    );
    expect(buildSplitArtifactFeatures(restored).map((feature) => feature.title)).toEqual([
      "工作过程可视化",
      "人工介入高亮",
    ]);
  });
});
