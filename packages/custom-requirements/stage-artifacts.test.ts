import { describe, expect, it } from "vitest";
import {
  aggregateStageArtifacts,
  artifactsOfStage,
  classifyComment,
  parseStageDocHeader,
  STAGE_BY_DOC_CATEGORY,
} from "./stage-artifacts";
import {
  LIGHTWEIGHT_CHANNEL_WORKFLOW,
  STANDARD_CHANNEL_WORKFLOW,
  WORKBENCH_STAGES,
  mapChannelWorkflows,
  returnTargetStatusKey,
} from "./workflow-stages";

function stageDoc(category: string, body = "正文内容"): string {
  return [
    "- 项目：试运行项目",
    "- 关联需求：MULT-200",
    `- 文档类型：${category}`,
    "- 状态/版本说明：v2",
    "- 来源知识条目：BP-001、BR-002",
    "- 来源 REQ：REQ-001、REQ-002",
    "- 上游 revision：doc-prd@3",
    "- 生成方式：AI 草稿",
    "",
    "## 正文",
    "",
    body,
  ].join("\n");
}

describe("stage document metadata header", () => {
  it("parses the 03 阶段文档 metadata header written by the docs model", () => {
    expect(parseStageDocHeader(stageDoc("PRD"))).toEqual({
      project: "试运行项目",
      relatedRequirements: ["MULT-200"],
      category: "PRD",
      versionNote: "v2",
      sourceKnowledgeIds: ["BP-001", "BR-002"],
      sourceRequirementIds: ["REQ-001", "REQ-002"],
      upstreamRevision: "doc-prd@3",
      generationMethod: "AI 草稿",
    });
  });

  it("returns empty fields for content without a header", () => {
    expect(parseStageDocHeader("普通正文\n- 项目：不是头部")).toEqual({
      project: null,
      relatedRequirements: [],
      category: null,
      versionNote: null,
      sourceKnowledgeIds: [],
      sourceRequirementIds: [],
      upstreamRevision: null,
      generationMethod: null,
    });
    expect(parseStageDocHeader(null).category).toBeNull();
  });

  it("maps document categories onto the seven stages explicitly", () => {
    expect(STAGE_BY_DOC_CATEGORY["PRD"]).toBe("design");
    expect(STAGE_BY_DOC_CATEGORY["UED"]).toBe("design");
    expect(STAGE_BY_DOC_CATEGORY["4A 架构"]).toBe("design");
    expect(STAGE_BY_DOC_CATEGORY["契约与决策"]).toBe("design");
    expect(STAGE_BY_DOC_CATEGORY["交付与培训"]).toBe("release");
    expect(STAGE_BY_DOC_CATEGORY["业务沟通材料"]).toBe("analysis");
    expect(STAGE_BY_DOC_CATEGORY["阶段交流材料"]).toBe("review");
  });
});

describe("comment classification", () => {
  it("classifies analysis-package blocks and analysis markers as analysis", () => {
    expect(
      classifyComment('```analysis-package\n{"goal":"目标"}\n```'),
    ).toMatchObject({ stageId: "analysis", kind: "analysis" });
    expect(
      classifyComment("/note\n<!-- analysis:session requirement=MULT-200 role=assistant -->\n分析内容"),
    ).toMatchObject({ stageId: "analysis", kind: "analysis" });
    expect(
      classifyComment("/note\n<!-- analysis:decision requirement=MULT-200 -->\n范围确认"),
    ).toMatchObject({ stageId: "analysis", kind: "analysis" });
    expect(
      classifyComment("/note\n<!-- analysis:impact requirement=MULT-200 -->\n架构影响"),
    ).toMatchObject({ stageId: "design", kind: "comment" });
  });

  it("routes pipeline:artifact and pipeline:gate markers to their mapped stage", () => {
    expect(
      classifyComment("/note\n<!-- pipeline:artifact stage=station_3 kind=prd -->\nPRD：[doc](mention://doc/1)"),
    ).toMatchObject({ stageId: "design", kind: "comment", meta: "产物登记：prd" });
    expect(
      classifyComment("/note\n<!-- pipeline:artifact stage=station_4 kind=ued -->"),
    ).toMatchObject({ stageId: "design", kind: "comment" });
    expect(
      classifyComment("/note\n<!-- pipeline:artifact stage=station_8 kind=test_report -->"),
    ).toMatchObject({ stageId: "test", kind: "comment" });
    expect(
      classifyComment("/note\n<!-- pipeline:gate gate=gate_3 -->\n\nG3 PRD 确认已通过。"),
    ).toMatchObject({ stageId: "design", kind: "comment", meta: "门禁记录：gate_3" });
    expect(
      classifyComment("/note\n<!-- pipeline:gate gate=gate_8 -->"),
    ).toMatchObject({ stageId: "review", kind: "comment" });
    expect(
      classifyComment("/note\n<!-- pipeline:artifact kind=contract -->"),
    ).toMatchObject({ stageId: "design", kind: "comment" });
  });

  it("routes handoff, dispatch and return markers", () => {
    expect(
      classifyComment("/note\n<!-- collab:handoff dispatch_key=k step=station_1 -->\n交接"),
    ).toMatchObject({ stageId: "analysis", kind: "comment" });
    expect(
      classifyComment("/note\n<!-- collab:dispatch key=k parent=p step=station_7 target=agent:a mode=now stage=1 -->"),
    ).toMatchObject({ stageId: "develop", kind: "comment" });
    expect(
      classifyComment("/note\n<!-- collab:return from=station_9 to=station_7 -->\n打回"),
    ).toMatchObject({ stageId: "release", kind: "comment" });
  });

  it("keeps a plain note without markers unassigned instead of guessing", () => {
    expect(classifyComment("/note\n\n随手备注")).toEqual({
      stageId: null,
      kind: "comment",
      meta: null,
    });
    expect(classifyComment("").stageId).toBeNull();
  });
});

describe("artifact aggregation into seven stage areas", () => {
  it("standard channel sample: all seven stages populated and artifacts placed correctly", () => {
    const summary = aggregateStageArtifacts({
      subIssues: [
        { id: "task-1", identifier: "MULT-201", title: "接口开发", statusKey: "station_7" },
        { id: "task-2", identifier: "MULT-202", title: "业务回归", statusKey: "station_8" },
        { id: "task-3", identifier: "MULT-203", title: "复盘记录", statusKey: "archive_summary" },
      ],
      stageDocs: [
        { id: "doc-prd", title: "PRD - 需求", content: stageDoc("PRD") },
        { id: "doc-ued", title: "UED - 交互", content: stageDoc("UED") },
        { id: "doc-arch", title: "4A 架构基线", content: stageDoc("4A 架构") },
        { id: "doc-contract", title: "契约与决策", content: stageDoc("契约与决策") },
        { id: "doc-retro", title: "复盘纪要", content: "## 复盘\n\n- 改进项", category: "" },
      ],
      comments: [
        { id: "c-analysis", content: '```analysis-package\n{"goal":"目标"}\n```' },
        { id: "c-gate3", content: "/note\n<!-- pipeline:gate gate=gate_3 -->\n\nG3 PRD 确认已通过。" },
        { id: "c-prd", content: "/note\n<!-- pipeline:artifact stage=station_3 kind=prd -->" },
        { id: "c-gate8", content: "/note\n<!-- pipeline:gate gate=gate_8 -->" },
        { id: "c-return", content: "/note\n<!-- collab:return from=station_9 to=station_7 -->\n打回修改" },
      ],
      attachments: [
        { id: "att-test", filename: "业务测试用例.xlsx", stageKey: "station_8" },
        { id: "att-prd", filename: "PRD-v2.pdf" },
        { id: "att-retro", filename: "复盘纪要.md" },
        { id: "att-unknown", filename: "misc.bin" },
      ],
      linkedMRs: [
        {
          id: "mr-71",
          number: 71,
          title: "接口开发",
          state: "merged",
          href: "https://gl.example/mr/71",
          mergedAt: "2026-12-19T10:00:00Z",
          taskId: "task-1",
          taskLabel: "MULT-201 接口开发",
        },
      ],
      returns: [{ fromStep: "station_9", toStep: "station_7", open: false }],
    });

    expect(summary.stages).toHaveLength(7);
    expect(summary.stages.map((group) => group.stage.id)).toEqual(
      WORKBENCH_STAGES.map((stage) => stage.id),
    );
    expect(summary.stages.every((group) => !group.isEmpty)).toBe(true);
    expect(summary.stages.every((group) => group.expected === group.stage.expected)).toBe(true);

    expect(artifactsOfStage(summary, "analysis").map((item) => item.id)).toEqual(["comment:c-analysis"]);
    expect(artifactsOfStage(summary, "design").map((item) => item.kind)).toEqual([
      "doc",
      "doc",
      "doc",
      "doc",
      "attachment",
      "comment",
      "comment",
    ]);
    expect(artifactsOfStage(summary, "develop").map((item) => item.title)).toEqual([
      "MULT-201 接口开发",
    ]);
    expect(artifactsOfStage(summary, "test").map((item) => item.title)).toEqual([
      "MULT-202 业务回归",
      "业务测试用例.xlsx",
    ]);
    expect(artifactsOfStage(summary, "review").map((item) => item.id)).toEqual(["comment:c-gate8"]);
    expect(artifactsOfStage(summary, "release").map((item) => item.kind)).toEqual([
      "comment",
      "return",
      "mr",
    ]);
    expect(artifactsOfStage(summary, "retro").map((item) => item.kind)).toEqual([
      "sub_issue",
      "doc",
      "attachment",
    ]);
    expect(summary.unassigned.map((item) => item.title)).toEqual(["misc.bin"]);
  });

  it("lightweight sample: docs, merged gate, test evidence, MR and return land in stages", () => {
    const { lightweight } = mapChannelWorkflows({ currentStep: "gate_4" });
    const summary = aggregateStageArtifacts({
      subIssues: [
        { id: "story-todo", identifier: "MULT-210", title: "待开始 Story", statusKey: "todo" },
        { id: "task-dev", identifier: "MULT-211", title: "Story 开发", statusKey: "station_7" },
        { id: "task-retro", identifier: "MULT-212", title: "复盘确认", statusKey: "archive_confirm" },
      ],
      stageDocs: [
        { id: "doc-prd", title: "轻量 Story PRD", content: stageDoc("PRD"), step: "gate_4" },
        { id: "doc-ued", title: "轻量 Story UED", content: stageDoc("UED") },
      ],
      comments: [
        { id: "c-analysis", content: "/note\n<!-- analysis:session requirement=MULT-210 -->\n分析" },
        { id: "c-merged", content: "/note\n<!-- pipeline:gate gate=gate_4 -->\n\n合并设计确认通过。" },
        { id: "c-review", content: "/note\n<!-- pipeline:gate gate=gate_8 -->\n\n人工审核通过。" },
      ],
      attachments: [{ id: "att-test", filename: "test-report.pdf", stageKey: "station_8" }],
      linkedMRs: [
        { id: "mr-88", number: 88, title: "轻量 Story 合并", state: "merged", href: "https://gl.example/mr/88" },
      ],
      returns: [{ fromStep: "gate_8", toStep: "gate_4", open: false }],
    });

    expect(summary.stages).toHaveLength(7);
    expect(summary.stages.every((group) => !group.isEmpty)).toBe(true);
    expect(artifactsOfStage(summary, "analysis").map((item) => item.id)).toEqual(["comment:c-analysis"]);
    expect(artifactsOfStage(summary, "design").map((item) => item.kind)).toEqual([
      "doc",
      "doc",
      "comment",
    ]);
    expect(artifactsOfStage(summary, "develop").map((item) => item.title)).toEqual([
      "MULT-211 Story 开发",
    ]);
    expect(artifactsOfStage(summary, "test").map((item) => item.title)).toEqual(["test-report.pdf"]);
    expect(artifactsOfStage(summary, "review").map((item) => item.title)).toContain("人工审核通过。");
    expect(artifactsOfStage(summary, "release").map((item) => item.kind)).toEqual([
      "return",
      "mr",
    ]);
    expect(artifactsOfStage(summary, "retro").map((item) => item.title)).toEqual([
      "MULT-212 复盘确认",
    ]);
    expect(summary.unassigned.map((item) => item.title)).toEqual(["MULT-210 待开始 Story"]);

    // Lightweight return target is a real existing column in an earlier stage.
    expect(lightweight.stages).toHaveLength(7);
    expect(returnTargetStatusKey(lightweight, "review", "design")).toBe("gate_4");
    expect(returnTargetStatusKey(lightweight, "review", "develop")).toBe("station_7");
    expect(STANDARD_CHANNEL_WORKFLOW.workflow.steps.length).toBeGreaterThan(
      LIGHTWEIGHT_CHANNEL_WORKFLOW.workflow.steps.length,
    );
  });

  it("keeps exactly seven stage groups even when there are no artifacts", () => {
    const summary = aggregateStageArtifacts({});
    expect(summary.stages).toHaveLength(7);
    expect(summary.stages.every((group) => group.isEmpty)).toBe(true);
    expect(summary.unassigned).toEqual([]);
  });

  it("uses a task's stage lookup for records without their own marker", () => {
    const summary = aggregateStageArtifacts({
      taskStageByIssueId: { "task-1": "develop" },
      comments: [{ id: "c1", taskId: "task-1", content: "普通进展说明" }],
      attachments: [{ id: "a1", taskId: "task-1", filename: "changes.bin" }],
    });
    expect(artifactsOfStage(summary, "develop").map((item) => item.kind)).toEqual([
      "attachment",
      "comment",
    ]);
  });
});
