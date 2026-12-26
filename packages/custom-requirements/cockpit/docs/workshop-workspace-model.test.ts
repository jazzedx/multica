import { describe, expect, it } from "vitest";
import type { WorkbenchRequirement } from "../workbench-model";
import { parseDocsCatalog } from "./model";
import {
  assembleWorkshopContext,
  defaultWorkshopParams,
  parseWorkshopDocMeta,
} from "./workshop-model";
import {
  buildWorkshopBasisCounts,
  buildWorkshopCapsules,
  buildWorkshopCitations,
  buildWorkshopPreview,
  buildWorkshopSteps,
  workshopCitationsEmpty,
} from "./workshop-workspace-model";

function requirement(id: string, title: string): WorkbenchRequirement {
  return {
    id,
    title,
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "必达",
    specStatus: "draft",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    issueId: `issue-${id}`,
    requirementType: "标准",
    startPhase: "调研",
    projectId: "p1",
    href: "",
  };
}

function catalog() {
  return parseDocsCatalog({
    project_id: "p1",
    project_name: "项目一",
    root_folder_title: "项目知识库",
    exists: true,
    tree: {
      root_folder: { id: "folder-root", title: "项目知识库", exists: true },
      project_folder: { id: "folder-project", title: "项目一" },
      folders: {
        materials: { id: "folder-materials", title: "01 原始素材" },
        knowledge: { id: "folder-knowledge", title: "02 业务知识" },
        stages: { id: "folder-stages", title: "03 阶段文档" },
        archive: { id: "folder-archive", title: "04 复盘归档" },
      },
      index_doc: null,
    },
    materials: [
      { doc_id: "doc-mat", doc_title: "M-001 访谈", material_id: "M-001", name: "访谈纪要" },
    ],
    knowledge: [
      {
        key: "rule",
        title: "业务规则",
        prefix: "BR",
        documents: [{ id: "doc-br", title: "业务规则", revision: 2 }],
        entries: [
          {
            id: "BR-001",
            title: "补货上限",
            content: "单次补货不超过 100 件",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "已确认",
            source_material_ids: ["M-001"],
          },
          {
            id: "BR-002",
            title: "补货时段",
            content: "每日 9 点前可补货",
            source: "素材：M-001",
            related_requirements: ["REQ-0241"],
            status: "待确认",
            source_material_ids: ["M-001"],
          },
        ],
      },
      {
        key: "oq",
        title: "待确认问题",
        prefix: "OQ",
        documents: [{ id: "doc-oq", title: "待确认问题", revision: 1 }],
        entries: [
          {
            id: "OQ-001",
            title: "支付方式？",
            content: "待业务确认",
            source: "需求：REQ-0241",
            related_requirements: ["REQ-0241"],
            status: "待确认",
          },
        ],
      },
    ],
    stage_docs: [
      {
        doc_id: "doc-prd",
        doc_title: "PRD - REQ-0241 补货",
        revision: 2,
        category: "PRD",
        project: "项目一",
        related_requirements: ["REQ-0241"],
        version_note: "v2",
        source_knowledge_ids: ["BR-001"],
      },
    ],
    archive_docs: [
      {
        id: "doc-archive-biz",
        title: "复盘归档 - 补货",
        revision: 3,
        category: "复盘归档",
      },
    ],
    validation_issues: [],
  });
}

describe("buildWorkshopSteps", () => {
  it("maps the four conversation steps from params through review", () => {
    expect(buildWorkshopSteps({ step: "params" }).map((item) => item.state)).toEqual([
      "now",
      "pending",
      "pending",
      "pending",
    ]);
    expect(buildWorkshopSteps({ step: "outline" }).map((item) => item.state)).toEqual([
      "done",
      "now",
      "pending",
      "pending",
    ]);
    expect(buildWorkshopSteps({ step: "body" }).map((item) => item.state)).toEqual([
      "done",
      "done",
      "now",
      "pending",
    ]);
    expect(buildWorkshopSteps({ step: "review" }).map((item) => item.state)).toEqual([
      "done",
      "done",
      "done",
      "now",
    ]);
  });

  it("derives existing document progress from persisted status", () => {
    expect(buildWorkshopSteps({ step: "params", docStatus: "AI 草稿" }).map((item) => item.state)).toEqual([
      "done",
      "done",
      "done",
      "now",
    ]);
    expect(buildWorkshopSteps({ step: "params", docStatus: "待审" }).map((item) => item.state)).toEqual([
      "done",
      "done",
      "done",
      "now",
    ]);
    expect(buildWorkshopSteps({ step: "params", docStatus: "已定稿" }).map((item) => item.state)).toEqual([
      "done",
      "done",
      "done",
      "done",
    ]);
  });
});

describe("buildWorkshopBasisCounts", () => {
  it("counts confirmed/pending knowledge, OQ, docs and context materials from the assembled context", () => {
    const parsedCatalog = catalog();
    const params = defaultWorkshopParams("requirement_confirmation", {
      relatedRequirements: ["REQ-0241"],
    });
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog: parsedCatalog,
      requirements: [requirement("REQ-0241", "补货")],
      templateKey: "requirement_confirmation",
      params,
    });
    const counts = buildWorkshopBasisCounts(context);
    expect(counts.knowledge).toEqual({
      total: 2,
      confirmed: 1,
      pending: 1,
      deprecated: 0,
      missing: 0,
    });
    expect(counts.openQuestions).toBe(1);
    expect(counts.stageDocs).toBe(1);
    expect(counts.archiveDocs).toBe(0);
    expect(counts.materials).toBe(1);
    expect(counts.materialsConfirmed).toBe(0);
    expect(counts.materialsPending).toBe(1);
  });

  it("reports material counts only from context.materials (already capped by assembly)", () => {
    const counts = buildWorkshopBasisCounts({
      knowledge: [],
      openQuestions: [],
      stageDocs: [],
      archiveDocs: [],
      materials: Array.from({ length: 6 }, (_, index) => ({
        kind: "material" as const,
        id: `MAT-00${index + 1}`,
        title: `素材 ${index + 1}`,
        status: "原始素材",
        confirmed: index === 0,
        materialStatus: index === 0 ? "已处理" : "待处理",
        ref: `MAT-00${index + 1}`,
      })),
    });
    expect(counts.materials).toBe(6);
    expect(counts.materialsConfirmed).toBe(1);
    expect(counts.materialsPending).toBe(5);
  });
});

describe("buildWorkshopCapsules", () => {
  it("reads params, context counts and external redaction state", () => {
    const parsedCatalog = catalog();
    const requirementRows = [requirement("REQ-0241", "跨端消息已读同步")];
    const params = defaultWorkshopParams("requirement_confirmation", {
      relatedRequirements: ["REQ-0241"],
    });
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog: parsedCatalog,
      requirements: requirementRows,
      templateKey: "requirement_confirmation",
      params,
    });
    const capsules = buildWorkshopCapsules({ params, context });
    expect(capsules.audience).toBe("业务方 / 客户");
    expect(capsules.purpose).toBe("确认需求范围与排除项");
    expect(capsules.scope).toBe("对外");
    expect(capsules.redaction).toBe("external_unconfirmed");
    expect(capsules.relatedCount).toBe(1);
    expect(capsules.stageDocCount).toBe(1);
    expect(capsules.archiveDocCount).toBe(0);

    const internal = buildWorkshopCapsules({
      params: defaultWorkshopParams("progress_report"),
    });
    expect(internal.redaction).toBe("internal");
    expect(internal.relatedCount).toBe(0);
    expect(internal.stageDocCount).toBe(0);
    expect(internal.archiveDocCount).toBe(0);
  });

  it("prefers persisted document metadata when an existing document is open", () => {
    const meta = parseWorkshopDocMeta(
      [
        "- 文档模板：需求确认单 / 范围与排除确认",
        "- 受众：业务方 / 客户",
        "- 用途：确认需求范围与排除项",
        "- 可见范围：对外",
        "- 关联需求：REQ-0241、REQ-0239",
        "- 依据阶段文档：doc-prd@2、doc-ued@1",
        "- 依据归档：doc-archive-biz@3",
        "- 来源知识条目：BR-001",
        "- 文档状态：待审",
        "",
        "## 正文",
        "",
        "正文",
      ].join("\n"),
    );
    expect(meta.redactionAck).toBeFalsy();
    const capsules = buildWorkshopCapsules({ meta, params: defaultWorkshopParams("progress_report") });
    expect(capsules.relatedCount).toBe(2);
    expect(capsules.stageDocCount).toBe(2);
    expect(capsules.archiveDocCount).toBe(1);
    expect(capsules.redaction).toBe("external_unconfirmed");

    const acked = parseWorkshopDocMeta(
      [
        "- 可见范围：对外",
        "- 脱敏确认：已确认",
        "- 文档状态：已定稿",
        "",
        "## 正文",
        "",
        "正文",
      ].join("\n"),
    );
    expect(buildWorkshopCapsules({ meta: acked }).redaction).toBe("external_confirmed");
  });
});

describe("buildWorkshopPreview", () => {
  it("builds structured sections from markdown body and outline", () => {
    const body = buildWorkshopPreview({
      title: "需求确认单 - 项目一",
      body: "## 一、确认范围\n- 范围：跨端同步\n## 二、排除项\n- 排除：报表",
    });
    expect(body?.source).toBe("body");
    expect(body?.sections.map((section) => section.heading)).toEqual(["一、确认范围", "二、排除项"]);
    expect(body?.sections[0]?.lines).toEqual(["- 范围：跨端同步"]);

    const outline = buildWorkshopPreview({
      title: "需求确认单 - 项目一",
      outline: "1. 一、确认范围\n2. 二、排除项",
    });
    expect(outline?.source).toBe("outline");
    expect(outline?.sections.map((section) => section.heading)).toEqual([
      "1. 一、确认范围",
      "2. 二、排除项",
    ]);
  });

  it("uses the document body of saved workshop content and returns null when empty", () => {
    const content = [
      "- 文档模板：需求确认单 / 范围与排除确认",
      "- 文档状态：AI 草稿",
      "",
      "## 正文",
      "",
      "## 一、确认范围",
      "- 范围：跨端同步",
    ].join("\n");
    const preview = buildWorkshopPreview({ title: "需求确认单", content });
    expect(preview?.plainText).not.toContain("文档模板");
    expect(preview?.sections[0]?.heading).toBe("一、确认范围");
    expect(buildWorkshopPreview({ title: "空", body: "", outline: "" })).toBeNull();
  });
});

describe("buildWorkshopCitations", () => {
  it("separates stage docs and confirmed knowledge from materials and unconfirmed items", () => {
    const parsedCatalog = catalog();
    const params = defaultWorkshopParams("requirement_confirmation", {
      relatedRequirements: ["REQ-0241"],
    });
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog: parsedCatalog,
      requirements: [requirement("REQ-0241", "跨端消息已读同步")],
      templateKey: "requirement_confirmation",
      params,
    });
    const citations = buildWorkshopCitations({ context, catalog: parsedCatalog });
    expect(workshopCitationsEmpty(citations)).toBe(false);
    expect(citations.stageDocs).toEqual([
      expect.objectContaining({
        docId: "doc-prd",
        title: "PRD - REQ-0241 补货",
        ref: "doc-prd@2",
      }),
    ]);
    expect(citations.confirmedKnowledge.map((item) => item.id)).toEqual(["BR-001"]);
    expect(citations.confirmedKnowledge[0]?.categoryKey).toBe("rule");
    expect(citations.excludedMaterials.map((item) => item.id)).toEqual(["M-001"]);
    expect(citations.unconfirmed.map((item) => item.id)).toEqual(["BR-002", "OQ-001"]);
    expect(citations.unconfirmed.every((item) => item.status === "待确认")).toBe(true);
  });

  it("reads persisted metadata for existing documents and reports empty basis", () => {
    const parsedCatalog = catalog();
    const meta = parseWorkshopDocMeta(
      [
        "- 关联需求：REQ-0241",
        "- 来源知识条目：BR-001、BR-002",
        "- 依据阶段文档：doc-prd@2",
        "- 依据素材：M-001",
        "- 依据归档：doc-archive-biz@3",
        "- 文档状态：AI 草稿",
        "",
        "## 正文",
        "",
        "正文",
      ].join("\n"),
    );
    const citations = buildWorkshopCitations({ meta, catalog: parsedCatalog });
    expect(citations.stageDocs[0]).toEqual(
      expect.objectContaining({ docId: "doc-prd", title: "PRD - REQ-0241 补货", ref: "doc-prd@2" }),
    );
    expect(citations.archiveDocs[0]).toEqual(
      expect.objectContaining({
        docId: "doc-archive-biz",
        title: "复盘归档 - 补货",
        ref: "doc-archive-biz@3",
      }),
    );
    expect(citations.excludedMaterials[0]?.title).toBe("访谈纪要");
    expect(citations.confirmedKnowledge.map((item) => item.id)).toEqual(["BR-001"]);
    expect(citations.unconfirmed.map((item) => item.id)).toEqual(["BR-002"]);

    const emptyMeta = parseWorkshopDocMeta(
      ["- 文档状态：AI 草稿", "", "## 正文", "", "正文"].join("\n"),
    );
    const empty = buildWorkshopCitations({ meta: emptyMeta, catalog: null });
    expect(workshopCitationsEmpty(empty)).toBe(true);
    expect(buildWorkshopCitations({})).toEqual({
      stageDocs: [],
      archiveDocs: [],
      confirmedKnowledge: [],
      excludedMaterials: [],
      unconfirmed: [],
    });
  });
});
