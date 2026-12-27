// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  availableMaterialById,
  citationExcerpt,
  materialConfirmationLabel,
  materialStatusConfirmed,
  materialStatusLabel,
  parseDocumentCitations,
  parseMaterialUsage,
} from "./material-model";
import { parseDocsCatalog } from "./model";
import {
  buildAnalysisMaterialOptions,
  parseAnalysisAssistantReply,
} from "./analysis-model";
import {
  assembleWorkshopContext,
  buildWorkshopAssistantMessage,
  defaultWorkshopParams,
  resolveWorkshopMaterialSelection,
} from "./workshop-model";

function rawCatalog() {
  return {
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
      {
        doc_id: "doc-mat-1",
        doc_title: "MAT-001 访谈",
        material_id: "MAT-001",
        name: "访谈纪要",
        status: "已处理",
        searchable_text: "客户希望微信渠道也能查询订单。",
        related_requirements: ["REQ-0241"],
      },
      {
        doc_id: "doc-mat-2",
        doc_title: "MAT-002 计划",
        material_id: "MAT-002",
        name: "迁移计划",
        status: "待处理",
        searchable_text: "旧系统迁移计划尚未确认。",
      },
    ],
    knowledge: [],
    stage_docs: [],
    archive_docs: [],
    validation_issues: [],
  };
}

describe("MULT-162 material model", () => {
  it("classifies material statuses and confirmation labels", () => {
    expect(materialStatusConfirmed("已处理")).toBe(true);
    expect(materialStatusConfirmed("待处理")).toBe(false);
    expect(materialStatusConfirmed(undefined)).toBe(false);
    expect(materialStatusLabel("")).toBe("待处理");
    expect(materialStatusLabel("处理中")).toBe("处理中");
    expect(materialConfirmationLabel(true)).toBe("已处理");
    expect(materialConfirmationLabel(false)).toBe("待确认");
  });

  it("parses validated citations defensively and keeps quote offsets", () => {
    const citations = parseDocumentCitations([
      { type: "material", id: "MAT-001", title: "访谈", quote: "客户希望微信渠道也能查询订单。", start: 0, end: 14 },
      { type: "material", id: "mat-001", title: "duplicate" },
      { type: "knowledge", id: "BR-001", title: "规则" },
      { type: "unknown", id: "OQ-001", title: "" },
      { id: "MAT-404" },
      { id: "  " },
      null,
    ]);
    expect(citations).toEqual([
      { type: "material", id: "MAT-001", title: "访谈", quote: "客户希望微信渠道也能查询订单。", start: 0, end: 14 },
      { type: "knowledge", id: "BR-001", title: "规则" },
      { type: "open_question", id: "OQ-001", title: "OQ-001" },
      { type: "material", id: "MAT-404", title: "MAT-404" },
    ]);
  });

  it("parses material usage, dedupes ids and falls back to server excerpts", () => {
    const usage = parseMaterialUsage({
      available: [
        { id: "MAT-001", title: "访谈", status: "已处理", confirmed: true, source: "trace", excerpt: "客户希望微信渠道也能查询订单。" },
        { id: "MAT-002", title: "迁移计划", status: "待处理", confirmed: false, source: "selected" },
        { id: "" },
      ],
      used: ["MAT-001", "mat-001", " "],
      unused: ["MAT-002", "MAT-002"],
      truncated: true,
      truncationNotes: ["索引已截断", "  ", "索引已截断"],
    });
    expect(usage).toEqual({
      available: [
        { id: "MAT-001", title: "访谈", status: "已处理", confirmed: true, source: "trace", excerpt: "客户希望微信渠道也能查询订单。" },
        { id: "MAT-002", title: "迁移计划", status: "待处理", confirmed: false, source: "selected" },
      ],
      used: ["MAT-001"],
      unused: ["MAT-002"],
      truncated: true,
      truncationNotes: ["索引已截断"],
    });
    expect(parseMaterialUsage(null)).toBeNull();
    expect(availableMaterialById(usage, "mat-002")?.confirmed).toBe(false);
    expect(availableMaterialById(usage, "MAT-999")).toBeNull();
    expect(
      citationExcerpt(
        { type: "material", id: "MAT-001", title: "访谈" },
        usage,
      ),
    ).toBe("客户希望微信渠道也能查询订单。");
    expect(
      citationExcerpt(
        { type: "material", id: "MAT-002", title: "迁移计划", quote: "模型摘录" },
        usage,
      ),
    ).toBe("模型摘录");
  });

  it("resolves workshop material selection and marks pending materials 待确认", () => {
    const catalog = parseDocsCatalog(rawCatalog())!;
    const all = resolveWorkshopMaterialSelection(catalog, []);
    expect(all.explicit).toBe(false);
    expect(all.mode).toBe("default_all");
    expect(all.selectedIds).toEqual(["MAT-001", "MAT-002"]);
    expect(all.options.map((option) => option.confirmed)).toEqual([true, false]);

    const subset = resolveWorkshopMaterialSelection(catalog, ["mat-002", "MAT-999"]);
    expect(subset.explicit).toBe(true);
    expect(subset.mode).toBe("manual");
    expect(subset.selectedIds).toEqual(["MAT-002"]);

    const undefinedIds = resolveWorkshopMaterialSelection(catalog, undefined);
    expect(undefinedIds.mode).toBe("default_all");
    expect(undefinedIds.explicit).toBe(false);

    const params = defaultWorkshopParams("progress_report", { materialIds: ["MAT-002"] });
    const context = assembleWorkshopContext({
      projectName: "项目一",
      catalog,
      requirements: [],
      templateKey: "progress_report",
      params,
    });
    expect(context.materials.map((source) => source.id)).toEqual(["MAT-002"]);
    expect(context.materials[0]?.confirmed).toBe(false);
    expect(context.materials[0]?.materialStatus).toBe("待处理");
    const message = buildWorkshopAssistantMessage({ mode: "body", context });
    expect(message).toContain("MAT-002");
    expect(message).toContain("待处理");
    expect(message).toContain("待确认素材");
  });

  it("builds analysis material options and parses citations/materialUsage", () => {
    const catalog = parseDocsCatalog(rawCatalog())!;
    expect(buildAnalysisMaterialOptions(catalog)).toEqual([
      {
        id: "MAT-001",
        name: "访谈纪要",
        docId: "doc-mat-1",
        docTitle: "MAT-001 访谈",
        status: "已处理",
        confirmed: true,
        relatedRequirements: ["REQ-0241"],
      },
      {
        id: "MAT-002",
        name: "迁移计划",
        docId: "doc-mat-2",
        docTitle: "MAT-002 计划",
        status: "待处理",
        confirmed: false,
        relatedRequirements: [],
      },
    ]);

    const parsed = parseAnalysisAssistantReply({
      available: true,
      reply: "折扣审批需要财务复核（MAT-002）。",
      citations: [{ type: "material", id: "MAT-002", quote: "折扣审批需要财务复核。" }],
      materialUsage: {
        available: [
          { id: "MAT-002", title: "折扣访谈", status: "已处理", confirmed: true, source: "selected", excerpt: "折扣审批需要财务复核。" },
        ],
        used: ["MAT-002"],
        unused: [],
        truncated: false,
        truncationNotes: [],
      },
    });
    if (!parsed.available) throw new Error("expected available reply");
    expect(parsed.citations?.[0]?.id).toBe("MAT-002");
    expect(parsed.materialUsage?.used).toEqual(["MAT-002"]);
  });
});
