// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { AnalysisComment, SplitSourceOption } from "./analysis-model";
import type { DocsCatalog } from "./model";
import {
  buildSplitArtifactFeatures,
  flattenSplitArtifactFeatures,
  mergeSplitArtifactStory,
  splitArtifactActiveStories,
  splitArtifactCanAccept,
  splitArtifactDecisions,
  splitArtifactPrecheck,
  splitArtifactPrdSource,
  splitArtifactDraftChildren,
  splitArtifactStoriesFromDraft,
  splitArtifactStoriesFromSuggestions,
  splitArtifactStoryAcceptance,
  splitArtifactStoryStatus,
  splitArtifactVersion,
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
    expect(precheck.state).toBe("passed");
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
    expect(merged).toHaveLength(2);
    expect(merged[0]!.title).toBe("阶段进度入口");
    expect(merged[0]!.scope).toContain("日志按需展开");
    expect(merged[1]!.mergedInto).toBe("S1");
    // Merged placeholders are excluded from active stories and creation payloads.
    expect(splitArtifactActiveStories(merged).map((item) => item.id)).toEqual(["S1"]);
    expect(splitArtifactDraftChildren(merged).map((child) => child.title)).toEqual(["阶段进度入口"]);
    expect(splitArtifactPrecheck(merged, OPTIONS).passed).toBe(true);
    expect(splitArtifactDecisions(merged)).toEqual([]);
    expect(splitArtifactCanAccept(merged, splitArtifactPrecheck(merged, OPTIONS), [])).toBe(true);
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
    expect(precheck.passed).toBe(false);
    expect(precheck.state).toBe("empty");
    expect(precheck.checks).toEqual(["暂无拆分项，无法执行来源预检"]);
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

function comment(content: string, createdAt: string): AnalysisComment {
  return { content, created_at: createdAt };
}

function draftComment(requirementId: string, state: "draft" | "confirmed", createdAt: string) {
  return comment(
    `/note\n<!-- analysis:split-draft requirement=${requirementId} state=${state} -->\n${JSON.stringify({
      scope: [],
      exclusions: [],
      children: [],
    })}`,
    createdAt,
  );
}

function confirmComment(requirementId: string, createdAt: string) {
  return comment(
    `/note\n<!-- analysis:split requirement=${requirementId} confirmed=true -->\nL0→L1 拆分清单已由人工确认：`,
    createdAt,
  );
}

describe("MULT-280 split artifact real version, PRD source, acceptance and status", () => {
  it("derives the split version from real timeline records", () => {
    expect(splitArtifactVersion([], "REQ-0241")).toBeNull();
    expect(splitArtifactVersion([draftComment("REQ-0241", "draft", "2026-12-22T10:00:00Z")], "REQ-0241")).toBe(1);
    expect(
      splitArtifactVersion(
        [
          draftComment("REQ-0241", "draft", "2026-12-22T10:00:00Z"),
          draftComment("REQ-0241", "confirmed", "2026-12-22T11:00:00Z"),
        ],
        "REQ-0241",
      ),
    ).toBe(1);
    expect(splitArtifactVersion([confirmComment("REQ-0241", "2026-12-22T09:00:00Z")], "REQ-0241")).toBe(1);
    expect(
      splitArtifactVersion(
        [
          draftComment("REQ-0241", "confirmed", "2026-12-22T10:00:00Z"),
          draftComment("REQ-0241", "draft", "2026-12-23T10:00:00Z"),
        ],
        "REQ-0241",
      ),
    ).toBe(2);
    // Other requirements and unconfirmed markers do not count.
    expect(splitArtifactVersion([draftComment("REQ-9999", "confirmed", "2026-12-22T10:00:00Z")], "REQ-0241")).toBeNull();
  });

  it("resolves the PRD source revision from stage docs of the requirement", () => {
    const catalog = {
      stageDocs: [
        { docId: "doc-prd-1", docTitle: "PRD REQ-0241", revision: 3, category: "PRD", project: "", relatedRequirements: ["REQ-0241"], versionNote: "", sourceKnowledgeIds: [], issues: [] },
        { docId: "doc-prd-2", docTitle: "PRD REQ-9999", revision: 5, category: "PRD", project: "", relatedRequirements: ["REQ-9999"], versionNote: "", sourceKnowledgeIds: [], issues: [] },
        { docId: "doc-ued", docTitle: "UED REQ-0241", revision: 7, category: "UED", project: "", relatedRequirements: ["REQ-0241"], versionNote: "", sourceKnowledgeIds: [], issues: [] },
      ],
    } as unknown as DocsCatalog;
    expect(splitArtifactPrdSource(catalog, "REQ-0241")).toEqual({ docId: "doc-prd-1", revision: 3 });
    expect(splitArtifactPrdSource(catalog, "REQ-0000")).toBeNull();
    expect(splitArtifactPrdSource(null, "REQ-0241")).toBeNull();
    const zeroRevision = {
      stageDocs: [{ docId: "doc-prd", docTitle: "PRD REQ-0241", revision: 0, category: "PRD", project: "", relatedRequirements: ["REQ-0241"], versionNote: "", sourceKnowledgeIds: [], issues: [] }],
    } as unknown as DocsCatalog;
    expect(splitArtifactPrdSource(zeroRevision, "REQ-0241")).toBeNull();
  });

  it("prefers explicit acceptance and falls back to independence booleans", () => {
    expect(
      splitArtifactStoryAcceptance(story({ acceptance: "导出列表可见推荐标签" })),
    ).toBe("导出列表可见推荐标签");
    expect(splitArtifactStoryAcceptance(story({ acceptance: "  " }))).toBe("可独立验收、可独立交付");
    expect(
      splitArtifactStoryAcceptance(
        story({ independentAcceptance: true, independentDelivery: false }),
      ),
    ).toBe("可独立验收");
    expect(
      splitArtifactStoryAcceptance(
        story({ independentAcceptance: false, independentDelivery: false }),
      ),
    ).toBeNull();
  });

  it("derives per-story status from unresolved decisions and merge placeholders", () => {
    const stories = buildSplitArtifactFeatures([
      story({ title: "阶段进度入口", scope: "任务阶段进度入口，默认收起可展开" }),
      story({ title: "日志按需展开", scope: "任务阶段进度日志按需展开，默认收起可展开" }),
      story({ title: "待介入标签", scope: "文字加图标表达", independentAcceptance: false, independentDelivery: false }),
    ]).flatMap((feature) => feature.stories);
    const decisions = splitArtifactDecisions(stories);
    expect(splitArtifactStoryStatus(stories[0]!, decisions)).toBe("pending");
    expect(splitArtifactStoryStatus(stories[1]!, decisions)).toBe("pending");
    expect(splitArtifactStoryStatus(stories[2]!, decisions)).toBe("accepted");
    expect(splitArtifactStoryStatus(stories[0]!, [])).toBe("accepted");
    expect(splitArtifactStoryStatus({ ...stories[1]!, mergedInto: "S1" }, decisions)).toBe("merged");
  });

  it("passes optional acceptance through suggestion and draft conversions", () => {
    const fromSuggestions = splitArtifactStoriesFromSuggestions([
      {
        title: "对比表",
        level: "L1",
        scope: "维度与推荐标签",
        exclusions: [],
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: [],
        sources: ["M-001"],
        acceptance: "对比表展示推荐理由",
      },
    ]);
    expect(fromSuggestions[0]?.acceptance).toBe("对比表展示推荐理由");
    const fromDraft = splitArtifactStoriesFromDraft([
      {
        title: "对比表",
        scope: "维度与推荐标签",
        exclusions: [],
        affectedQualityAttributes: [],
        sources: ["M-001"],
        independentAcceptance: true,
        independentDelivery: true,
        acceptance: "草稿验收口径",
      },
    ]);
    expect(fromDraft[0]?.acceptance).toBe("草稿验收口径");
    // Acceptance is not part of the server creation payload.
    expect(
      "acceptance" in splitArtifactDraftChildren(fromDraft)[0]!,
    ).toBe(false);
  });
});
