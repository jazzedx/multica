// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  buildWorkshopBasisCounts,
  knowledgeStatusBucket,
  materialStatusBucket,
  summarizeAnalysisCounts,
  summarizeKnowledgeRefs,
  summarizeWorkshopMaterialSelection,
} from "./count-model";
import type { WorkshopContext, WorkshopMaterialOption } from "./workshop-model";

const knowledgeRefs = [
  { found: true, status: "已确认" },
  { found: true, status: "待核实" },
  { found: true, status: "待确认" },
  { found: true, status: "有冲突" },
  { found: true, status: "已废弃" },
  { found: false, status: "已确认" },
];

describe("count-model status buckets", () => {
  it("maps material 处理状态 to confirmed / pending (已处理 = 已确认)", () => {
    expect(materialStatusBucket("已处理")).toBe("confirmed");
    expect(materialStatusBucket(" 已处理 ")).toBe("confirmed");
    expect(materialStatusBucket("待处理")).toBe("pending");
    expect(materialStatusBucket(undefined)).toBe("pending");
  });

  it("maps knowledge status to confirmed / pending / deprecated / missing", () => {
    expect(knowledgeStatusBucket({ found: true, status: "已确认" })).toBe("confirmed");
    expect(knowledgeStatusBucket({ found: true, status: "待核实" })).toBe("pending");
    expect(knowledgeStatusBucket({ found: true, status: "待确认" })).toBe("pending");
    expect(knowledgeStatusBucket({ found: true, status: "有冲突" })).toBe("pending");
    expect(knowledgeStatusBucket({ found: true, status: "已废弃" })).toBe("deprecated");
    expect(knowledgeStatusBucket({ found: false, status: "已确认" })).toBe("missing");
  });

  it("summarizes knowledge refs into a complete breakdown", () => {
    expect(summarizeKnowledgeRefs(knowledgeRefs)).toEqual({
      total: 6,
      confirmed: 1,
      pending: 3,
      deprecated: 1,
      missing: 1,
    });
    expect(summarizeKnowledgeRefs([])).toEqual({
      total: 0,
      confirmed: 0,
      pending: 0,
      deprecated: 0,
      missing: 0,
    });
  });
});

describe("summarizeAnalysisCounts", () => {
  it("separates trace materials from addable extra materials and excludes OQ from knowledge", () => {
    const summary = summarizeAnalysisCounts({
      pkg: {
        materials: [
          { id: "MAT-001", name: "访谈", docId: "d1", docTitle: "访谈", found: true },
          { id: "MAT-404", name: "", docId: null, docTitle: "", found: false },
        ],
        knowledge: [
          { id: "BR-001", title: "规则", status: "已确认", found: true, categoryKey: "br" },
          { id: "BR-002", title: "待确认规则", status: "待确认", found: true, categoryKey: "br" },
          { id: "OQ-001", title: "支付？", status: "待确认", found: true, categoryKey: "oq" },
        ],
        openQuestions: [
          { id: "OQ-001", title: "支付？", status: "待确认", found: true, categoryKey: "oq" },
        ],
        stageDocs: [
          { docId: "doc-prd", title: "PRD", revision: 1, category: "PRD", matchedBy: "trace" },
        ],
      },
      extraSelectedIds: ["MAT-002"],
      extraOptions: [{ id: "MAT-002" }, { id: "MAT-003" }],
    });
    expect(summary).toEqual({
      materials: { traceTotal: 2, traceFound: 1, traceMissing: 1 },
      extra: { selected: 1, total: 2 },
      projectMaterialsTotal: 3,
      knowledge: { total: 2, confirmed: 1, pending: 1, deprecated: 0, missing: 0 },
      openQuestions: 1,
      stageDocs: 1,
    });
  });

  it("only counts selected extra materials that are still in the selectable options", () => {
    const summary = summarizeAnalysisCounts({
      pkg: {
        materials: [{ id: "MAT-001", name: "访谈", docId: "d1", docTitle: "访谈", found: true }],
        knowledge: [],
        openQuestions: [],
        stageDocs: [],
      },
      extraSelectedIds: ["MAT-002", "MAT-999"],
      extraOptions: [{ id: "mat-002" }],
    });
    expect(summary.extra).toEqual({ selected: 1, total: 1 });
    expect(summary.materials).toEqual({ traceTotal: 1, traceFound: 1, traceMissing: 0 });
    expect(summary.projectMaterialsTotal).toBe(2);
  });
});

const materialOptions: WorkshopMaterialOption[] = [
  {
    id: "MAT-001",
    title: "访谈",
    status: "已处理",
    confirmed: true,
    docId: "d1",
    materialType: "",
    source: "",
    relatedRequirements: [],
  },
  {
    id: "MAT-002",
    title: "迁移计划",
    status: "待处理",
    confirmed: false,
    docId: "d2",
    materialType: "",
    source: "",
    relatedRequirements: [],
  },
];

describe("summarizeWorkshopMaterialSelection", () => {
  it("summarizes default_all selection with confirmed/pending and breakdown", () => {
    expect(
      summarizeWorkshopMaterialSelection({
        options: materialOptions,
        selectedIds: ["MAT-001", "MAT-002"],
        mode: "default_all",
      }),
    ).toEqual({
      mode: "default_all",
      selected: 2,
      total: 2,
      confirmed: 1,
      pending: 1,
      selectedIds: ["MAT-001", "MAT-002"],
      selectedOptions: materialOptions,
      breakdown: "MAT-001 已处理、MAT-002 待确认",
    });
  });

  it("summarizes manual selection and truncates long breakdowns with a total", () => {
    const options: WorkshopMaterialOption[] = Array.from({ length: 10 }, (_, index) => ({
      ...materialOptions[0]!,
      id: `MAT-${String(index + 1).padStart(3, "0")}`,
      confirmed: index % 2 === 0,
    }));
    const summary = summarizeWorkshopMaterialSelection({
      options,
      selectedIds: options.map((option) => option.id),
      mode: "manual",
    });
    expect(summary.mode).toBe("manual");
    expect(summary.selected).toBe(10);
    expect(summary.total).toBe(10);
    expect(summary.confirmed).toBe(5);
    expect(summary.pending).toBe(5);
    expect(summary.breakdown).toBe(
      "MAT-001 已处理、MAT-002 待确认、MAT-003 已处理、MAT-004 待确认、MAT-005 已处理、MAT-006 待确认、MAT-007 已处理、MAT-008 待确认 等 10 份",
    );
  });

  it("returns empty breakdown text when nothing is selected", () => {
    expect(
      summarizeWorkshopMaterialSelection({
        options: materialOptions,
        selectedIds: [],
        mode: "manual",
      }).breakdown,
    ).toBe("无");
  });
});

describe("buildWorkshopBasisCounts", () => {
  it("counts confirmed/pending knowledge, OQ, docs and context materials", () => {
    const context: Pick<
      WorkshopContext,
      "knowledge" | "openQuestions" | "stageDocs" | "archiveDocs" | "materials"
    > = {
      knowledge: [
        { kind: "knowledge", id: "BR-001", title: "规则", status: "已确认", confirmed: true, ref: "BR-001" },
        { kind: "knowledge", id: "BR-002", title: "待确认规则", status: "待核实", confirmed: false, ref: "BR-002" },
      ],
      openQuestions: [
        { kind: "open_question", id: "OQ-001", title: "支付？", status: "待确认", confirmed: false, ref: "OQ-001" },
      ],
      stageDocs: [
        { kind: "stage_doc", id: "d1", title: "PRD", status: "PRD", confirmed: true, ref: "d1@1" },
      ],
      archiveDocs: [],
      materials: [
        {
          kind: "material",
          id: "MAT-001",
          title: "访谈",
          status: "原始素材",
          confirmed: true,
          materialStatus: "已处理",
          ref: "MAT-001",
        },
        {
          kind: "material",
          id: "MAT-002",
          title: "迁移计划",
          status: "原始素材",
          confirmed: false,
          materialStatus: "待处理",
          ref: "MAT-002",
        },
      ],
    };
    expect(buildWorkshopBasisCounts(context)).toEqual({
      knowledge: { total: 2, confirmed: 1, pending: 1, deprecated: 0, missing: 0 },
      openQuestions: 1,
      stageDocs: 1,
      archiveDocs: 0,
      materials: 2,
      materialsConfirmed: 1,
      materialsPending: 1,
    });
  });
});
