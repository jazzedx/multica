// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseDocsCatalog } from "./model";
import {
  buildStudioArtifacts,
  buildStudioContextCapsules,
  buildStudioSteps,
  formatG3RiskNote,
  readG3RiskRecord,
} from "./spec-workspace-model";

const catalog = parseDocsCatalog({
  project_id: "p1",
  project_name: "项目一",
  exists: true,
  tree: {
    root_folder: { id: "f-root", title: "项目知识库" },
    project_folder: { id: "f-project", title: "项目一" },
    folders: {
      materials: { id: "f-materials", title: "01 原始素材" },
      knowledge: { id: "f-knowledge", title: "02 业务知识" },
      stages: { id: "f-stages", title: "03 阶段文档" },
      archive: { id: "f-archive", title: "04 复盘归档" },
    },
  },
  materials: [],
  knowledge: [],
  stage_docs: [
    {
      doc_id: "doc-prd",
      doc_title: "REQ-0241 PRD",
      revision: 2,
      category: "PRD",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "AI 草稿 · v2",
      source_knowledge_ids: [],
    },
    {
      doc_id: "doc-other",
      doc_title: "其他需求 PRD",
      revision: 1,
      category: "PRD",
      project: "项目一",
      related_requirements: ["REQ-0001"],
      version_note: "v1",
      source_knowledge_ids: [],
    },
    {
      doc_id: "doc-ued",
      doc_title: "REQ-0241 UED",
      revision: 1,
      category: "UED",
      project: "项目一",
      related_requirements: ["REQ-0241"],
      version_note: "待审 · v1",
      source_knowledge_ids: [],
    },
  ],
  archive_docs: [],
  validation_issues: [],
})!;

describe("studio-model step bar", () => {
  it("derives done / now / pending states and the next gate hint from real gates", () => {
    const steps = buildStudioSteps({
      approvedGates: ["gate_2"],
      nextGate: "gate_3",
      artifactReady: { gate_3: false },
    });
    expect(steps.map((step) => [step.gateId, step.state, step.hint])).toEqual([
      ["gate_2", "done", null],
      ["gate_3", "now", "generate"],
      ["gate_4", "pending", null],
      ["gate_5", "pending", null],
    ]);

    const confirmed = buildStudioSteps({
      approvedGates: ["gate_2", "gate_3"],
      nextGate: "gate_4",
      artifactReady: { gate_4: true },
    });
    expect(confirmed.map((step) => [step.state, step.hint])).toEqual([
      ["done", null],
      ["done", null],
      ["now", "confirm"],
      ["pending", null],
    ]);

    const allDone = buildStudioSteps({
      approvedGates: ["gate_2", "gate_3", "gate_4", "gate_5"],
      nextGate: null,
    });
    expect(allDone.every((step) => step.state === "done")).toBe(true);
  });
});

describe("studio-model context capsules", () => {
  it("counts materials, knowledge, pending knowledge, open questions and stage docs", () => {
    const counts = buildStudioContextCapsules({
      materials: [
        { id: "M-001", name: "访谈", docId: "doc-m", docTitle: "访谈", found: true },
        { id: "M-002", name: "缺失", docId: null, docTitle: "", found: false },
      ],
      knowledge: [
        { id: "BR-001", title: "规则", status: "已确认", found: true, categoryKey: "br" },
        { id: "BR-002", title: "待确认规则", status: "待确认", found: true, categoryKey: "br" },
        { id: "BIZ-001", title: "流程", status: "待确认", found: true, categoryKey: "biz" },
        { id: "XX-1", title: "", status: "", found: false, categoryKey: null },
      ],
      openQuestions: [
        { id: "OQ-001", title: "支付？", status: "待确认", found: true, categoryKey: "oq" },
      ],
      stageDocs: [
        { docId: "doc-prd", title: "PRD", revision: 2, category: "PRD", matchedBy: "requirement" },
      ],
    });
    expect(counts).toEqual({
      materials: 2,
      materialFound: 1,
      materialMissing: 1,
      knowledge: 4,
      knowledgeConfirmed: 1,
      knowledgePending: 2,
      knowledgeMissing: 1,
      knowledgeDeprecated: 0,
      pendingKnowledge: 2,
      openQuestions: 1,
      stageDocs: 1,
    });
  });

  it("splits deprecated and missing knowledge and keeps OQ out of the knowledge count", () => {
    const counts = buildStudioContextCapsules({
      materials: [],
      knowledge: [
        { id: "BR-001", title: "规则", status: "已确认", found: true, categoryKey: "br" },
        { id: "BR-002", title: "废弃规则", status: "已废弃", found: true, categoryKey: "br" },
        { id: "XX-1", title: "", status: "", found: false, categoryKey: null },
        { id: "OQ-001", title: "支付？", status: "待确认", found: true, categoryKey: "oq" },
      ],
      openQuestions: [
        { id: "OQ-001", title: "支付？", status: "待确认", found: true, categoryKey: "oq" },
      ],
      stageDocs: [],
    });
    expect(counts).toEqual({
      materials: 0,
      materialFound: 0,
      materialMissing: 0,
      knowledge: 3,
      knowledgeConfirmed: 1,
      knowledgePending: 0,
      knowledgeMissing: 1,
      knowledgeDeprecated: 1,
      pendingKnowledge: 0,
      openQuestions: 1,
      stageDocs: 0,
    });
  });

  it("returns zeros for an empty package", () => {
    expect(
      buildStudioContextCapsules({ materials: [], knowledge: [], openQuestions: [], stageDocs: [] }),
    ).toEqual({
      materials: 0,
      materialFound: 0,
      materialMissing: 0,
      knowledge: 0,
      knowledgeConfirmed: 0,
      knowledgePending: 0,
      knowledgeMissing: 0,
      knowledgeDeprecated: 0,
      pendingKnowledge: 0,
      openQuestions: 0,
      stageDocs: 0,
    });
  });
});

describe("studio-model G3 risk signing", () => {
  it("formats the risk summary and reads it back from the persisted gate comment", () => {
    const note = formatG3RiskNote(
      [
        "待确认知识 BR-005「超期 30 天禁用」尚未确认（当前状态：待确认）",
        "未决问题 OQ-001「支付方式？」尚未有处理结论",
      ],
      "人工补充备注",
    );
    const comment = `/note\n<!-- pipeline:gate gate=gate_3 -->\n\n人工门禁「PRD 确认」已通过。\n\n${note}`;
    expect(readG3RiskRecord([{ content: comment }])).toEqual({
      count: 2,
      risks: [
        "待确认知识 BR-005「超期 30 天禁用」尚未确认（当前状态：待确认）",
        "未决问题 OQ-001「支付方式？」尚未有处理结论",
      ],
    });
  });

  it("reads no record when the gate passed without risks or failed", () => {
    expect(readG3RiskRecord([{ content: formatG3RiskNote([]) }])).toBeNull();
    expect(
      readG3RiskRecord([
        { content: "/note\n<!-- pipeline:gate gate=gate_2 -->\n\nPRD 确认风险签认（1 项）：\n- 其他门禁" },
      ]),
    ).toBeNull();
  });
});

describe("studio-model artifact list", () => {
  it("combines catalog docs matching the requirement with registered artifact markers", () => {
    const items = buildStudioArtifacts({
      catalog,
      requirementId: "REQ-0241",
      markers: [
        { step: "station_3", title: "REQ-0241 PRD", docId: "doc-prd", kind: "prd" },
        { step: "station_5", title: "REQ-0241 契约", docId: "doc-contract", kind: "contract" },
      ],
    });
    expect(items.map((item) => item.docId)).toEqual(["doc-prd", "doc-ued", "doc-contract"]);
    expect(items[0]).toMatchObject({
      title: "REQ-0241 PRD",
      category: "PRD",
      revision: 2,
      status: "AI 草稿 · v2",
      registered: true,
      kind: "prd",
    });
    expect(items[1]).toMatchObject({ docId: "doc-ued", registered: false, kind: "ued" });
    expect(items[2]).toMatchObject({
      docId: "doc-contract",
      title: "REQ-0241 契约",
      category: "契约与决策",
      revision: null,
      registered: true,
      kind: "contract",
    });
    expect(items.some((item) => item.docId === "doc-other")).toBe(false);
  });

  it("returns an empty list when the requirement has no artifacts", () => {
    expect(buildStudioArtifacts({ catalog: null, requirementId: "REQ-0241", markers: [] })).toEqual(
      [],
    );
  });
});
