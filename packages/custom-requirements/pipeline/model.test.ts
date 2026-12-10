// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DocFolder, DocTree, Issue } from "@multica/core/types";
import {
  ARCHITECTURE_FOLDER_TITLE,
  DESIGN_FOLDER_TITLE,
  PIPELINE_GATES,
  PIPELINE_STAGES,
  actionKey,
  briefDocContent,
  canDispatch,
  derivePipelineState,
  dispatchComment,
  featureListProblems,
  featureRows,
  firstDocMention,
  gateComment,
  gateMissingArtifacts,
  hasArtifact,
  missingRolesForStage,
  nextActions,
  parsePipelineState,
  pipelineIssueDescription,
  pipelinePath,
  pipelineProgress,
  requirementListProblems,
  resolvePipelineAgents,
  resolvePipelineFolders,
  returnComment,
  stageRound,
  stageStatus,
  type PipelineAgents,
  type PipelineContext,
  type PipelineDraft,
} from "./model";

const draft: PipelineDraft = {
  title: "导出报表",
  targetUsers: "运营同学",
  scenario: "每周一汇总上月数据",
  source: "客户",
  priority: "high",
  targetVersion: "v2.4",
  materials: "客户访谈纪要 https://example.com/notes",
};

const agents: PipelineAgents = {
  researcher: { id: "a-researcher", name: "Researcher" },
  productManager: { id: "a-pm", name: "ProductManager" },
  designer: { id: "a-designer", name: "Designer" },
  architect: { id: "a-architect", name: "Architect" },
};

const context: PipelineContext = {
  issueIdentifier: "MUL-28",
  topic: "导出报表",
  agents,
  brief: { id: "doc-brief", title: "导出报表 调研简报" },
  artifacts: {
    research: { id: "doc-research", title: "导出报表 原始调研" },
    prd: { id: "doc-prd", title: "导出报表 PRD" },
    uiDraft: { id: "doc-ui-draft", title: "导出报表 交互草案" },
    uiFinal: { id: "doc-ui-final", title: "导出报表 UI 终稿" },
    architecture: { id: "doc-4a", title: "导出报表 4A 架构" },
  },
};

function folder(over: Partial<DocFolder>): DocFolder {
  return {
    id: "folder-1",
    workspaceId: "ws-1",
    parentId: null,
    title: "需求池",
    createdByType: "member",
    createdById: "u-1",
    createdAt: "2026-12-09T00:00:00Z",
    updatedAt: "2026-12-09T00:00:00Z",
    ...over,
  } as DocFolder;
}

describe("stage and gate catalog", () => {
  it("keeps the confirmed order: 调研 → PRD ∥ 交互草案 → UI 终稿 ∥ 4A 架构 → 特性拆分 → 需求拆解 → 覆盖率校验", () => {
    expect(PIPELINE_STAGES.map((stage) => stage.id)).toEqual([
      "research",
      "prd",
      "ui_draft",
      "ui_final",
      "architecture",
      "features",
      "breakdown",
      "coverage",
    ]);
  });

  it("puts the five human gates after the stage they approve", () => {
    expect(PIPELINE_GATES.map((gate) => gate.id)).toEqual([
      "materials",
      "scope",
      "interface",
      "feature_list",
      "granularity",
    ]);
    expect(PIPELINE_STAGES.find((s) => s.id === "research")?.gate).toBe("materials");
    expect(PIPELINE_STAGES.find((s) => s.id === "prd")?.gate).toBe("scope");
    expect(PIPELINE_STAGES.find((s) => s.id === "ui_final")?.gate).toBe("interface");
    expect(PIPELINE_STAGES.find((s) => s.id === "architecture")?.gate).toBe("interface");
    expect(PIPELINE_STAGES.find((s) => s.id === "features")?.gate).toBe("feature_list");
    expect(PIPELINE_STAGES.find((s) => s.id === "breakdown")?.gate).toBe("granularity");
  });

  it("lets the product role split the PRD into features after the interface gate", () => {
    const features = PIPELINE_STAGES.find((s) => s.id === "features");
    expect(features?.role).toBe("productManager");
    expect(features?.requires).toBe("interface");
    expect(features?.artifactLabel).toBe("特性清单");
    // The requirement breakdown may only start once the feature list is confirmed.
    expect(PIPELINE_STAGES.find((s) => s.id === "breakdown")?.requires).toBe("feature_list");
  });

  it("lets PRD and the interaction draft run in parallel after the materials gate", () => {
    const prd = PIPELINE_STAGES.find((s) => s.id === "prd");
    const uiDraft = PIPELINE_STAGES.find((s) => s.id === "ui_draft");
    expect(prd?.requires).toBe("materials");
    expect(uiDraft?.requires).toBe("materials");
    expect(prd?.parallelGroup).toBe(uiDraft?.parallelGroup);
  });

  it("holds the UI final draft and the 4A architecture until the PRD scope gate is approved", () => {
    const uiFinal = PIPELINE_STAGES.find((s) => s.id === "ui_final");
    const architecture = PIPELINE_STAGES.find((s) => s.id === "architecture");
    expect(uiFinal?.requires).toBe("scope");
    expect(architecture?.requires).toBe("scope");
    expect(architecture?.role).toBe("architect");
    // The two run side by side, and the interface gate reviews both.
    expect(architecture?.parallelGroup).toBe(uiFinal?.parallelGroup);
    expect(architecture?.gate).toBe("interface");
    expect(PIPELINE_STAGES.find((s) => s.id === "features")?.requires).toBe("interface");
    // The requirement breakdown waits for the feature list, not the interface.
    expect(PIPELINE_STAGES.find((s) => s.id === "breakdown")?.requires).toBe("feature_list");
  });
});

describe("comment marker parsing", () => {
  it("reads artifact, gate and dispatch markers", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:dispatch stage=research -->\n开始调研" },
      {
        content:
          "<!-- pipeline:artifact stage=research -->\n调研：[导出报表 原始调研](mention://doc/doc-research)",
      },
      { content: "<!-- pipeline:gate gate=materials -->\n材料确认通过" },
    ]);

    expect(state.dispatched.research).toBe(true);
    expect(state.artifacts.research).toEqual({ docId: "doc-research", title: "导出报表 原始调研" });
    expect(state.gates.materials).toBe(true);
    expect(state.artifacts.prd).toBeUndefined();
  });

  it("keeps the newest registration when a stage is re-delivered", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=prd -->\nPRD：[v1](mention://doc/doc-1)" },
      { content: "<!-- pipeline:artifact stage=prd -->\nPRD：[v2](mention://doc/doc-2)" },
    ]);
    expect(state.artifacts.prd).toEqual({ docId: "doc-2", title: "v2" });
  });

  it("keeps the PRD registration when the product stage also registers a UED", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=prd kind=prd -->\nPRD：[v1](mention://doc/doc-1)" },
      { content: "<!-- pipeline:artifact stage=prd kind=ued -->\nUED：[v1](mention://doc/doc-2)" },
    ]);
    expect(state.artifacts.prd).toEqual({ docId: "doc-1", title: "v1" });
  });

  it("ignores an artifact example inside our own instruction comment", () => {
    const state = parsePipelineState([
      {
        content: [
          "<!-- pipeline:dispatch stage=research -->",
          "<!-- pipeline:instruction -->",
          "产物登记（示例）：",
          "<!-- pipeline:artifact stage=research -->",
          "调研：[<Doc 标题>](mention://doc/<doc id>)",
        ].join("\n"),
      },
    ]);
    expect(state.dispatched.research).toBe(true);
    expect(state.artifacts.research).toBeUndefined();
  });

  it("ignores unknown marker ids and comments without markers", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=unknown -->" },
      { content: "<!-- pipeline:gate gate=unknown -->" },
      { content: "普通评论，没有任何标记" },
      { content: null },
      { content: "" },
    ]);
    expect(state).toEqual({ artifacts: {}, gates: {}, dispatched: {}, returns: {} });
  });

  it("keeps an artifact registration that carries no doc link", () => {
    const state = parsePipelineState([{ content: "<!-- pipeline:artifact stage=ui_draft -->" }]);
    expect(state.artifacts.ui_draft).toEqual({});
    expect(hasArtifact(state, "ui_draft")).toBe(true);
  });

  it("treats the root's direct sub-issues as the feature list", () => {
    const state = derivePipelineState({
      comments: [{ content: "<!-- pipeline:dispatch stage=features -->" }],
      childIssueCount: 3,
    });
    expect(state.artifacts.features).toEqual({ subIssueCount: 3 });
    expect(hasArtifact(state, "features")).toBe(true);
    expect(hasArtifact(state, "breakdown")).toBe(false);
  });

  it("keeps a registered breakdown artifact when no sub-issue exists yet", () => {
    const state = derivePipelineState({
      comments: [{ content: "<!-- pipeline:artifact stage=breakdown -->" }],
      childIssueCount: 0,
    });
    expect(state.artifacts.breakdown).toEqual({});
  });

  it("needs a PRD and a registered breakdown before the coverage check has anything to verify", () => {
    const prdOnly = derivePipelineState({
      comments: [{ content: "<!-- pipeline:artifact stage=prd -->\nPRD：[x](mention://doc/d)" }],
      childIssueCount: 0,
    });
    expect(hasArtifact(prdOnly, "coverage")).toBe(false);

    // The root's direct children are features now, not the requirement breakdown.
    const featuresOnly = derivePipelineState({
      comments: [{ content: "<!-- pipeline:artifact stage=prd -->\nPRD：[x](mention://doc/d)" }],
      childIssueCount: 2,
    });
    expect(hasArtifact(featuresOnly, "coverage")).toBe(false);

    const both = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:artifact stage=prd -->\nPRD：[x](mention://doc/d)" },
        { content: "<!-- pipeline:artifact stage=breakdown -->" },
      ],
      childIssueCount: 2,
    });
    expect(hasArtifact(both, "coverage")).toBe(true);
  });
});

describe("feature list returns", () => {
  const deliveredFeatures = [
    { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
    { content: "<!-- pipeline:gate gate=materials -->" },
    { content: "<!-- pipeline:gate gate=scope -->" },
    { content: "<!-- pipeline:gate gate=interface -->" },
    { content: "<!-- pipeline:dispatch stage=features -->" },
    { content: "<!-- pipeline:artifact stage=features -->\n特性清单：3 个一级特性" },
  ];

  it("reopens the feature stage when its gate is returned", () => {
    const state = parsePipelineState([
      ...deliveredFeatures,
      { content: "<!-- pipeline:gate gate=feature_list -->" },
      { content: "<!-- pipeline:return gate=feature_list round=1 -->" },
    ]);

    expect(state.gates.feature_list).toBeUndefined();
    expect(state.artifacts.features).toBeUndefined();
    expect(state.returns.feature_list).toBe(1);
    // The return carries the rework dispatch, so the stage reads as in progress.
    expect(state.dispatched.features).toBe(true);
    expect(stageStatus(state, "features")).toBe("dispatched");
  });

  it("no longer counts the stale sub-issues as a feature list after a return", () => {
    const state = derivePipelineState({
      comments: [{ content: "<!-- pipeline:return gate=feature_list round=1 -->" }],
      childIssueCount: 3,
    });
    expect(state.artifacts.features).toBeUndefined();
    expect(hasArtifact(state, "features")).toBe(false);
  });

  it("accepts the re-split registration as the next round", () => {
    const state = parsePipelineState([
      ...deliveredFeatures,
      { content: "<!-- pipeline:return gate=feature_list round=1 -->" },
      { content: "<!-- pipeline:artifact stage=features -->\n特性清单：2 个一级特性" },
    ]);
    expect(hasArtifact(state, "features")).toBe(true);
    expect(stageStatus(state, "features")).toBe("delivered");
    expect(stageRound(state, "features")).toBe(2);
  });

  it("reads the round from the return marker and falls back to counting", () => {
    expect(stageRound(parsePipelineState([]), "features")).toBe(1);
    expect(
      stageRound(parsePipelineState([{ content: "<!-- pipeline:return gate=feature_list round=4 -->" }]), "features"),
    ).toBe(4);
    expect(stageRound(parsePipelineState([{ content: "<!-- pipeline:return gate=feature_list -->" }]), "features")).toBe(2);
  });
});

describe("stage status", () => {
  it("walks a stage from pending to approved", () => {
    const empty = parsePipelineState([]);
    expect(stageStatus(empty, "research")).toBe("pending");

    const dispatched = parsePipelineState([{ content: "<!-- pipeline:dispatch stage=research -->" }]);
    expect(stageStatus(dispatched, "research")).toBe("dispatched");

    const delivered = parsePipelineState([
      { content: "<!-- pipeline:dispatch stage=research -->" },
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
    ]);
    expect(stageStatus(delivered, "research")).toBe("delivered");

    const approved = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
      { content: "<!-- pipeline:gate gate=materials -->" },
    ]);
    expect(stageStatus(approved, "research")).toBe("approved");
  });

  it("does not mark a stage approved just because it was dispatched", () => {
    const state = parsePipelineState([{ content: "<!-- pipeline:dispatch stage=prd -->" }]);
    expect(stageStatus(state, "prd")).toBe("dispatched");
  });

  it("approves a stage that has no gate of its own once its artifact lands", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:dispatch stage=ui_draft -->" },
      { content: "<!-- pipeline:artifact stage=ui_draft -->\n交互草案：[x](mention://doc/d)" },
    ]);
    expect(stageStatus(state, "ui_draft")).toBe("approved");
  });

  it("reports the coverage check as ready once a PRD and a breakdown exist", () => {
    const state = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:artifact stage=prd -->\nPRD：[x](mention://doc/d)" },
        { content: "<!-- pipeline:artifact stage=breakdown -->" },
      ],
      childIssueCount: 1,
    });
    expect(stageStatus(state, "coverage")).toBe("delivered");
  });

  it("reports the coverage check as approved once the granularity gate is approved", () => {
    const state = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:artifact stage=prd -->\nPRD：[x](mention://doc/d)" },
        { content: "<!-- pipeline:gate gate=granularity -->" },
      ],
      childIssueCount: 1,
    });
    expect(stageStatus(state, "coverage")).toBe("approved");
  });
});

describe("next actions", () => {
  it("keys an action by what it does", () => {
    expect(actionKey({ kind: "dispatch", stage: "prd" })).toBe("dispatch:prd");
    expect(actionKey({ kind: "gate", gate: "materials" })).toBe("gate:materials");
    expect(actionKey({ kind: "return", gate: "feature_list" })).toBe("return:feature_list");
  });

  it("starts by dispatching research", () => {
    expect(nextActions(parsePipelineState([]))).toEqual([
      { kind: "dispatch", stage: "research" },
    ]);
  });

  it("offers the materials gate once research is delivered", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:dispatch stage=research -->" },
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
    ]);
    expect(nextActions(state)).toEqual([{ kind: "gate", gate: "materials" }]);
  });

  it("dispatches the PRD and the interaction draft in parallel after the materials gate", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
      { content: "<!-- pipeline:gate gate=materials -->" },
    ]);
    expect(nextActions(state)).toEqual([
      { kind: "dispatch", stage: "prd" },
      { kind: "dispatch", stage: "ui_draft" },
    ]);
  });

  it("never offers a stage whose prerequisite gate is still open", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
    ]);
    expect(nextActions(state).some((action) => action.kind === "dispatch" && action.stage === "prd")).toBe(
      false,
    );
  });

  it("offers no dispatch for a stage already dispatched or delivered", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
      { content: "<!-- pipeline:gate gate=materials -->" },
      { content: "<!-- pipeline:dispatch stage=prd -->" },
    ]);
    expect(nextActions(state)).toEqual([{ kind: "dispatch", stage: "ui_draft" }]);
  });

  it("offers the scope gate once the PRD draft is delivered, and the UI final draft after it", () => {
    const beforeScope = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
      { content: "<!-- pipeline:gate gate=materials -->" },
      { content: "<!-- pipeline:dispatch stage=ui_draft -->" },
      { content: "<!-- pipeline:artifact stage=prd -->\nPRD：[x](mention://doc/d2)" },
    ]);
    expect(nextActions(beforeScope)).toEqual([{ kind: "gate", gate: "scope" }]);

    const afterScope = parsePipelineState([
      { content: "<!-- pipeline:gate gate=materials -->" },
      { content: "<!-- pipeline:dispatch stage=ui_draft -->" },
      { content: "<!-- pipeline:gate gate=scope -->" },
    ]);
    // UI 终稿与 4A 架构同时解锁，两者并行推进。
    expect(nextActions(afterScope)).toEqual([
      { kind: "dispatch", stage: "ui_final" },
      { kind: "dispatch", stage: "architecture" },
    ]);
  });

  it("does not offer the interface gate until both the UI final draft and the 4A architecture are registered", () => {
    const started = [
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[r](mention://doc/d0)" },
      { content: "<!-- pipeline:gate gate=materials -->" },
      { content: "<!-- pipeline:artifact stage=prd -->\nPRD：[p](mention://doc/dp)" },
      { content: "<!-- pipeline:artifact stage=ui_draft -->\n交互草案：[u](mention://doc/du)" },
      { content: "<!-- pipeline:gate gate=scope -->" },
    ];
    const onlyUi = parsePipelineState([
      ...started,
      { content: "<!-- pipeline:artifact stage=ui_final -->\nUI 终稿：[x](mention://doc/d1)" },
    ]);
    expect(gateMissingArtifacts(onlyUi, "interface")).toEqual(["architecture"]);
    // The UI final draft cannot carry the interface gate for the missing 4A.
    expect(nextActions(onlyUi)).toEqual([{ kind: "dispatch", stage: "architecture" }]);

    const both = parsePipelineState([
      ...started,
      { content: "<!-- pipeline:artifact stage=ui_final -->\nUI 终稿：[x](mention://doc/d1)" },
      { content: "<!-- pipeline:artifact stage=architecture -->\n4A 架构：[y](mention://doc/d2)" },
    ]);
    expect(gateMissingArtifacts(both, "interface")).toEqual([]);
    expect(nextActions(both)).toEqual([{ kind: "gate", gate: "interface" }]);
  });

  it("ends with the feature list gate, then the granularity gate, and then no action at all", () => {
    const afterInterface = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:gate gate=materials -->" },
        { content: "<!-- pipeline:dispatch stage=ui_draft -->" },
        { content: "<!-- pipeline:gate gate=scope -->" },
        { content: "<!-- pipeline:gate gate=interface -->" },
      ],
      childIssueCount: 0,
    });
    expect(nextActions(afterInterface)).toEqual([{ kind: "dispatch", stage: "features" }]);

    const featuresDelivered = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:gate gate=materials -->" },
        { content: "<!-- pipeline:dispatch stage=ui_draft -->" },
        { content: "<!-- pipeline:gate gate=scope -->" },
        { content: "<!-- pipeline:gate gate=interface -->" },
        { content: "<!-- pipeline:dispatch stage=features -->" },
        { content: "<!-- pipeline:artifact stage=features -->\n特性清单：2 个一级特性" },
      ],
      childIssueCount: 2,
    });
    // A delivered feature list may be approved or sent back for another split.
    expect(nextActions(featuresDelivered)).toEqual([
      { kind: "gate", gate: "feature_list" },
      { kind: "return", gate: "feature_list" },
    ]);

    const confirmed = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:gate gate=materials -->" },
        { content: "<!-- pipeline:dispatch stage=ui_draft -->" },
        { content: "<!-- pipeline:gate gate=scope -->" },
        { content: "<!-- pipeline:gate gate=interface -->" },
        { content: "<!-- pipeline:artifact stage=features -->\n特性清单：2 个一级特性" },
        { content: "<!-- pipeline:gate gate=feature_list -->" },
      ],
      childIssueCount: 2,
    });
    expect(nextActions(confirmed)).toEqual([{ kind: "dispatch", stage: "breakdown" }]);

    const brokenDown = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:gate gate=materials -->" },
        { content: "<!-- pipeline:dispatch stage=ui_draft -->" },
        { content: "<!-- pipeline:gate gate=scope -->" },
        { content: "<!-- pipeline:gate gate=interface -->" },
        { content: "<!-- pipeline:artifact stage=features -->" },
        { content: "<!-- pipeline:gate gate=feature_list -->" },
        { content: "<!-- pipeline:artifact stage=breakdown -->" },
      ],
      childIssueCount: 2,
    });
    expect(nextActions(brokenDown)).toEqual([{ kind: "gate", gate: "granularity" }]);

    const done = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:gate gate=materials -->" },
        { content: "<!-- pipeline:dispatch stage=ui_draft -->" },
        { content: "<!-- pipeline:gate gate=scope -->" },
        { content: "<!-- pipeline:gate gate=interface -->" },
        { content: "<!-- pipeline:artifact stage=features -->" },
        { content: "<!-- pipeline:gate gate=feature_list -->" },
        { content: "<!-- pipeline:artifact stage=breakdown -->" },
        { content: "<!-- pipeline:gate gate=granularity -->" },
      ],
      childIssueCount: 2,
    });
    expect(nextActions(done)).toEqual([]);
  });

  it("never offers the return action for a gate that cannot re-open its stage", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
    ]);
    expect(nextActions(state)).toEqual([{ kind: "gate", gate: "materials" }]);
  });
});

describe("progress", () => {
  it("reports no progress and the first stage as current on an empty pipeline", () => {
    expect(pipelineProgress(parsePipelineState([]))).toEqual({
      done: 0,
      total: 8,
      ratio: 0,
      currentStageId: "research",
    });
  });

  it("counts approved stages and points at the first unfinished one", () => {
    const state = parsePipelineState([
      { content: "<!-- pipeline:artifact stage=research -->\n调研：[x](mention://doc/d)" },
      { content: "<!-- pipeline:gate gate=materials -->" },
      { content: "<!-- pipeline:dispatch stage=prd -->" },
    ]);
    expect(pipelineProgress(state)).toEqual({
      done: 1,
      total: 8,
      ratio: 1 / 8,
      currentStageId: "prd",
    });
  });

  it("finishes with a full ratio and no current stage", () => {
    const state = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:gate gate=materials -->" },
        { content: "<!-- pipeline:artifact stage=ui_draft -->\n交互草案：[x](mention://doc/d)" },
        { content: "<!-- pipeline:gate gate=scope -->" },
        { content: "<!-- pipeline:gate gate=interface -->" },
        { content: "<!-- pipeline:gate gate=feature_list -->" },
        { content: "<!-- pipeline:gate gate=granularity -->" },
      ],
      childIssueCount: 1,
    });
    expect(pipelineProgress(state)).toEqual({
      done: 8,
      total: 8,
      ratio: 1,
      currentStageId: null,
    });
  });
});

describe("stage contracts", () => {
  it("dispatches research with the brief link and the registration format", () => {
    const content = dispatchComment("research", context);
    expect(content).toContain("<!-- pipeline:dispatch stage=research -->");
    expect(content).toContain("<!-- pipeline:instruction -->");
    expect(content).toContain("[@Researcher](mention://agent/a-researcher)");
    expect(content).toContain("[导出报表 调研简报](mention://doc/doc-brief)");
    expect(content).toContain("<!-- pipeline:artifact stage=research -->");
    expect(content).toContain("可信度");
  });

  it("dispatches the PRD with the research doc as its input", () => {
    const content = dispatchComment("prd", context);
    expect(content).toContain("<!-- pipeline:dispatch stage=prd -->");
    expect(content).toContain("[@ProductManager](mention://agent/a-pm)");
    expect(content).toContain("[导出报表 原始调研](mention://doc/doc-research)");
    expect(content).toContain("验收标准");
  });

  it("tells the designer the interaction draft does not wait for the PRD", () => {
    const content = dispatchComment("ui_draft", context);
    expect(content).toContain("[@Designer](mention://agent/a-designer)");
    expect(content).toContain("不等 PRD 定稿");
  });

  it("asks the architect for the four-part 4A document in the architecture folder", () => {
    const content = dispatchComment("architecture", context);
    expect(content).toContain("<!-- pipeline:dispatch stage=architecture -->");
    expect(content).toContain("[@Architect](mention://agent/a-architect)");
    expect(content).toContain(ARCHITECTURE_FOLDER_TITLE);
    expect(content).toContain("业务架构");
    expect(content).toContain("应用架构");
    expect(content).toContain("数据架构");
    expect(content).toContain("技术架构");
    expect(content).toContain("<!-- pipeline:artifact stage=architecture -->");
  });

  it("asks the architect to hang sub-issues under the requirement and cite them in the PRD", () => {
    const content = dispatchComment("breakdown", context);
    expect(content).toContain("[@Architect](mention://agent/a-architect)");
    expect(content).toContain("MUL-28");
    expect(content).toContain("mention://issue/");
    expect(content).toContain("[导出报表 PRD](mention://doc/doc-prd)");
    expect(content).toContain("[导出报表 UI 终稿](mention://doc/doc-ui-final)");
  });

  it("asks the product role to split the PRD into first-level features under the requirement", () => {
    const content = dispatchComment("features", context);
    expect(content).toContain("<!-- pipeline:dispatch stage=features -->");
    expect(content).toContain("[@ProductManager](mention://agent/a-pm)");
    expect(content).toContain("[MUL-28](mention://issue/MUL-28)");
    expect(content).toContain("一级特性");
    expect(content).toContain("parent");
    expect(content).toContain("<!-- pipeline:artifact stage=features -->");
  });

  it("refuses to build a dispatch for the automatic coverage stage", () => {
    expect(() => dispatchComment("coverage", context)).toThrow();
  });
});

describe("feature list returns", () => {
  it("writes a return that carries the next round's split dispatch", () => {
    const content = returnComment("feature_list", { ...context, featureCount: 3 }, {
      note: "特性粒度过粗，支付与退款应分开",
      round: 2,
    });
    expect(content).toContain("<!-- pipeline:return gate=feature_list round=2 -->");
    expect(content).toContain("<!-- pipeline:dispatch stage=features round=2 -->");
    expect(content).toContain("<!-- pipeline:instruction -->");
    expect(content).toContain("特性粒度过粗，支付与退款应分开");
    expect(content).toContain("[@ProductManager](mention://agent/a-pm)");
  });

  it("lets the return marker reopen the stage it came from", () => {
    const content = returnComment("feature_list", context, { note: "再拆细一点", round: 2 });
    const state = parsePipelineState([{ content }]);
    expect(state.returns.feature_list).toBe(1);
    expect(state.gates.feature_list).toBeUndefined();
    expect(state.dispatched.features).toBe(true);
  });

  it("refuses to return a gate that has no rework to send back", () => {
    expect(() => returnComment("materials", context, { note: "重来", round: 2 })).toThrow();
  });
});

function issue(over: Partial<Issue> & { id: string; identifier: string }): Issue {
  return {
    title: "特性",
    status: "todo",
    status_category: "unstarted",
    parent_issue_id: null,
    stage: null,
    priority: "none",
    blocked_by: [],
    ...over,
  } as Issue;
}

describe("feature list checks", () => {
  const rootId = "root-1";

  it("accepts a non-empty list of direct children", () => {
    const children = [
      issue({ id: "f1", identifier: "MUL-101", parent_issue_id: rootId }),
      issue({ id: "f2", identifier: "MUL-102", parent_issue_id: rootId }),
    ];
    expect(featureListProblems(children, rootId)).toEqual([]);
  });

  it("reports an empty list", () => {
    expect(featureListProblems([], rootId)).toEqual([
      "特性清单为空：请先创建一级特性子 Issue",
    ]);
  });

  it("reports a child that is not hanging under the requirement", () => {
    const children = [issue({ id: "f1", identifier: "MUL-101", parent_issue_id: "other" })];
    expect(featureListProblems(children, rootId)[0]).toContain("MUL-101");
  });

  it("reports a feature that carries features of its own", () => {
    const children = [
      issue({ id: "f1", identifier: "MUL-101", parent_issue_id: rootId }),
      issue({ id: "f2", identifier: "MUL-102", parent_issue_id: "f1" }),
    ];
    expect(featureListProblems(children, rootId).join("")).toContain("只能有一级");
  });

  it("lays the hierarchy out for the board, root children first", () => {
    const rows = featureRows(
      [
        issue({ id: "f1", identifier: "MUL-101", parent_issue_id: rootId, title: "支付" }),
        issue({ id: "r1", identifier: "MUL-201", parent_issue_id: "f1", title: "支付风控" }),
        issue({ id: "f2", identifier: "MUL-102", parent_issue_id: rootId, title: "退款" }),
      ],
      rootId,
    );
    expect(rows.map((row) => [row.identifier, row.depth, row.title])).toEqual([
      ["MUL-101", 1, "支付"],
      ["MUL-201", 2, "支付风控"],
      ["MUL-102", 1, "退款"],
    ]);
  });
});

describe("requirement list checks", () => {
  const features = [
    { id: "f1", identifier: "MUL-101", title: "支付", parent_issue_id: "root-1" },
    { id: "f2", identifier: "MUL-102", title: "退款", parent_issue_id: "root-1" },
  ];

  it("accepts second-level requirements that hang under a feature", () => {
    const requirements = [
      { id: "r1", identifier: "MUL-201", title: "支付风控", parent_issue_id: "f1" },
      { id: "r2", identifier: "MUL-202", title: "退款审核", parent_issue_id: "f2" },
    ];
    expect(requirementListProblems(features, requirements)).toEqual([]);
  });

  it("reports an empty requirement list", () => {
    expect(requirementListProblems(features, [])).toEqual([
      "需求清单为空：请先把特性拆成二级需求",
    ]);
  });

  it("reports a requirement that is not hanging under a feature", () => {
    const requirements = [
      { id: "r1", identifier: "MUL-201", title: "支付风控", parent_issue_id: "root-1" },
    ];
    expect(requirementListProblems(features, requirements).join("")).toContain("MUL-201");
  });

  it("reports a requirement nested under another requirement", () => {
    const requirements = [
      { id: "r1", identifier: "MUL-201", title: "支付风控", parent_issue_id: "f1" },
      { id: "r2", identifier: "MUL-202", title: "风控规则", parent_issue_id: "r1" },
    ];
    expect(requirementListProblems(features, requirements).join("")).toContain("只能挂在一级特性下");
  });

  it("reports a feature that has no requirement yet", () => {
    const requirements = [
      { id: "r1", identifier: "MUL-201", title: "支付风控", parent_issue_id: "f1" },
    ];
    expect(requirementListProblems(features, requirements).join("")).toContain("MUL-102");
  });
});

describe("dispatch dependencies", () => {
  it("does not let the requirement breakdown run before the feature list is confirmed", () => {
    const beforeConfirm = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:gate gate=materials -->" },
        { content: "<!-- pipeline:gate gate=scope -->" },
        { content: "<!-- pipeline:gate gate=interface -->" },
        { content: "<!-- pipeline:artifact stage=features -->" },
      ],
      childIssueCount: 2,
    });
    expect(canDispatch(beforeConfirm, "breakdown")).toBe(false);
    expect(
      nextActions(beforeConfirm).some(
        (action) => action.kind === "dispatch" && action.stage === "breakdown",
      ),
    ).toBe(false);

    const afterConfirm = derivePipelineState({
      comments: [
        { content: "<!-- pipeline:gate gate=materials -->" },
        { content: "<!-- pipeline:gate gate=scope -->" },
        { content: "<!-- pipeline:gate gate=interface -->" },
        { content: "<!-- pipeline:artifact stage=features -->" },
        { content: "<!-- pipeline:gate gate=feature_list -->" },
      ],
      childIssueCount: 2,
    });
    expect(canDispatch(afterConfirm, "breakdown")).toBe(true);
  });

  it("always allows the first stage, which has no dependency", () => {
    expect(canDispatch(parsePipelineState([]), "research")).toBe(true);
  });
});

describe("gate comments", () => {
  it("approves the materials and dispatches the PRD and the interaction draft together", () => {
    const content = gateComment("materials", context);
    expect(content).toContain("<!-- pipeline:gate gate=materials -->");
    expect(content).toContain("<!-- pipeline:dispatch stage=prd -->");
    expect(content).toContain("<!-- pipeline:dispatch stage=ui_draft -->");
    expect(content).toContain("[@ProductManager](mention://agent/a-pm)");
    expect(content).toContain("[@Designer](mention://agent/a-designer)");
  });

  it("approves the PRD scope and dispatches only the UI final draft", () => {
    const content = gateComment("scope", context);
    expect(content).toContain("<!-- pipeline:gate gate=scope -->");
    expect(content).toContain("<!-- pipeline:dispatch stage=ui_final -->");
    expect(content).not.toContain("<!-- pipeline:dispatch stage=prd -->");
    expect(content).toContain("[@Designer](mention://agent/a-designer)");
  });

  it("approves the interface after reviewing both the UI final draft and the 4A architecture, then dispatches the feature split", () => {
    const content = gateComment("interface", context);
    expect(content).toContain("<!-- pipeline:gate gate=interface -->");
    expect(content).toContain("<!-- pipeline:dispatch stage=features -->");
    expect(content).not.toContain("<!-- pipeline:dispatch stage=breakdown -->");
    expect(content).toContain("[@ProductManager](mention://agent/a-pm)");
  });

  it("approves the feature list and dispatches the requirement breakdown", () => {
    const content = gateComment("feature_list", { ...context, featureCount: 3 });
    expect(content).toContain("<!-- pipeline:gate gate=feature_list -->");
    expect(content).toContain("<!-- pipeline:dispatch stage=breakdown -->");
    expect(content).toContain("已确认一级特性 3 个");
    expect(content).toContain("[@Architect](mention://agent/a-architect)");
    expect(content).toContain("[导出报表 UI 终稿](mention://doc/doc-ui-final)");
    expect(content).toContain("[导出报表 4A 架构](mention://doc/doc-4a)");
  });

  it("approves the granularity and dispatches nothing further", () => {
    const content = gateComment("granularity", context);
    expect(content).toContain("<!-- pipeline:gate gate=granularity -->");
    expect(content).not.toContain("<!-- pipeline:dispatch");
    expect(content).toContain("覆盖率");
  });

  it("keeps its own example markers from being read as a registration", () => {
    const content = gateComment("materials", context);
    expect(content).toContain("<!-- pipeline:instruction -->");
    const state = parsePipelineState([{ content }]);
    expect(state.gates.materials).toBe(true);
    expect(state.dispatched.prd).toBe(true);
    expect(state.artifacts.prd).toBeUndefined();
  });
});

describe("missing agents", () => {
  it("names the roles a stage needs", () => {
    expect(missingRolesForStage("research", agents)).toEqual([]);
    expect(
      missingRolesForStage("prd", { ...agents, productManager: undefined }),
    ).toEqual(["productManager"]);
    expect(missingRolesForStage("coverage", {})).toEqual([]);
    // The 4A stage needs the architect seat; a missing agent is reported, never created.
    expect(missingRolesForStage("architecture", { ...agents, architect: undefined })).toEqual([
      "architect",
    ]);
  });

  it("names every role a gate unlocks", () => {
    expect(missingRolesForStage("materials", { ...agents, designer: undefined })).toEqual([
      "designer",
    ]);
  });
});

describe("brief doc and requirement description", () => {
  it("writes the research brief with the inputs the researcher needs", () => {
    const content = briefDocContent(draft, null);
    expect(content).toContain("# 导出报表 调研简报");
    expect(content).toContain("运营同学");
    expect(content).toContain("每周一汇总上月数据");
    expect(content).toContain("来源：客户");
    expect(content).toContain("客户访谈纪要");
    expect(content).not.toContain("mention://issue/");
  });

  it("links the brief back to the requirement item once it exists", () => {
    expect(briefDocContent(draft, "MUL-28")).toContain("[MUL-28](mention://issue/MUL-28)");
  });

  it("writes the requirement description with the brief link and the pipeline contract", () => {
    const description = pipelineIssueDescription(draft, {
      id: "doc-brief",
      title: "导出报表 调研简报",
    });
    expect(description).toContain("[导出报表 调研简报](mention://doc/doc-brief)");
    expect(description).toContain("目标用户：运营同学");
    expect(description).toContain("场景：每周一汇总上月数据");
    expect(description).toContain("来源：客户");
    expect(description).toContain("目标版本：v2.4");
    expect(description).toContain("pipeline:artifact");
  });

  it("omits an empty target version and empty materials", () => {
    const description = pipelineIssueDescription(
      { ...draft, targetVersion: "", materials: "  " },
      { id: "doc-brief", title: "简报" },
    );
    expect(description).not.toContain("目标版本");
    expect(description).not.toContain("人工材料");
  });
});

describe("folders and agents", () => {
  const tree: DocTree = {
    folders: [
      folder({ id: "f-pool", title: "需求池", parentId: null }),
      folder({ id: "f-research", title: "调研", parentId: "f-pool" }),
      folder({ id: "f-prd", title: "PRD", parentId: "f-pool" }),
      folder({ id: "f-design", title: DESIGN_FOLDER_TITLE, parentId: "f-pool" }),
      folder({ id: "f-arch", title: ARCHITECTURE_FOLDER_TITLE, parentId: "f-pool" }),
      folder({ id: "f-other", title: "调研", parentId: null }),
    ],
    docs: [],
  };

  it("resolves the seeded folders under 需求池", () => {
    expect(resolvePipelineFolders(tree)).toEqual({
      pool: expect.objectContaining({ id: "f-pool" }),
      research: expect.objectContaining({ id: "f-research" }),
      prd: expect.objectContaining({ id: "f-prd" }),
      design: expect.objectContaining({ id: "f-design" }),
      architecture: expect.objectContaining({ id: "f-arch" }),
    });
  });

  it("leaves the architecture folder unresolved until the 4A stage creates it on demand", () => {
    const withoutArch: DocTree = {
      folders: tree.folders.filter((entry) => entry.title !== ARCHITECTURE_FOLDER_TITLE),
      docs: [],
    };
    expect(resolvePipelineFolders(withoutArch).architecture).toBeUndefined();
  });

  it("resolves nothing when the workspace was never seeded", () => {
    expect(resolvePipelineFolders(undefined)).toEqual({});
    expect(resolvePipelineFolders({ folders: [], docs: [] })).toEqual({});
  });

  it("resolves the pipeline roles by agent name and skips archived agents", () => {
    const resolved = resolvePipelineAgents([
      { id: "a-researcher", name: "Researcher" },
      { id: "a-pm", name: "ProductManager" },
      { id: "a-designer-old", name: "Designer", archived_at: "2026-12-01T00:00:00Z" },
      { id: "a-architect", name: "Architect" },
    ]);
    expect(resolved).toEqual({
      researcher: { id: "a-researcher", name: "Researcher" },
      productManager: { id: "a-pm", name: "ProductManager" },
      designer: undefined,
      architect: { id: "a-architect", name: "Architect" },
    });
  });
});

describe("page addresses and doc links", () => {
  it("builds the pipeline page address under the workspace", () => {
    expect(pipelinePath("acme")).toBe("/acme/requirements/pipeline");
    expect(pipelinePath("acme", "issue-1")).toBe("/acme/requirements/pipeline/issue-1");
    expect(pipelinePath("a b", "id/1")).toBe("/a%20b/requirements/pipeline/id%2F1");
  });

  it("reads the first doc a text links to", () => {
    expect(firstDocMention("调研简报：[简报](mention://doc/doc-brief)\nPRD：[x](mention://doc/d)")).toEqual(
      { id: "doc-brief", title: "简报" },
    );
    expect(firstDocMention("没有链接")).toBeNull();
    expect(firstDocMention(null)).toBeNull();
  });
});
