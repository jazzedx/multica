// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { IssueProperty } from "@multica/core/types";
import {
  CONFIRMER_OPTION_IDS,
  CONFIRMER_PROPERTY_NAME,
  REQUIREMENT_SECTION_HEADINGS,
  REQUIREMENT_STATE_OPTION_IDS,
  REQUIREMENT_STATE_PROPERTY_NAME,
  REQUIREMENT_STATES,
  allowedTransitions,
  appendRecord,
  canTransition,
  confirmerOf,
  confirmerOptionId,
  requirementStateOptionId,
  filterRequirements,
  firstRequirementEvidence,
  formatRecordTime,
  formatRequirementDate,
  formatRequirementDateTime,
  groupByState,
  hasRequirementProperties,
  parseRequirementSections,
  requirementConfirmerDisplay,
  requirementCountSummary,
  requirementEvidenceDisplay,
  requirementEvidenceRefs,
  requirementFlowSteps,
  requirementStateCounts,
  requirementStateOf,
  requirementSummaryLine,
  requirementsLinkedToEntry,
  sectionEditPatch,
  transitionPatch,
  withRequirementSection,
  withRequirementSummary,
  type RequirementLike,
} from "./requirement-model";
import type { ProjectKnowledgeBase } from "./model";

const definitions: IssueProperty[] = [
  {
    id: "prop-state",
    workspace_id: "ws-1",
    name: REQUIREMENT_STATE_PROPERTY_NAME,
    type: "select",
    config: {
      options: REQUIREMENT_STATES.map((state) => ({
        id: REQUIREMENT_STATE_OPTION_IDS[state],
        name: state,
        color: "#000000",
      })),
    },
    position: 1,
    archived: false,
    created_at: "2026-12-25T00:00:00Z",
    updated_at: "2026-12-25T00:00:00Z",
  },
  {
    id: "prop-confirmer",
    workspace_id: "ws-1",
    name: CONFIRMER_PROPERTY_NAME,
    type: "select",
    config: {
      options: [
        { id: CONFIRMER_OPTION_IDS.客户, name: "客户", color: "#000000" },
        { id: CONFIRMER_OPTION_IDS.内部, name: "内部", color: "#000000" },
      ],
    },
    position: 2,
    archived: false,
    created_at: "2026-12-25T00:00:00Z",
    updated_at: "2026-12-25T00:00:00Z",
  },
];

function row(overrides: Partial<RequirementLike> = {}): RequirementLike {
  return {
    id: "MULT-101",
    title: "导出门店报表",
    description: "",
    priority: "期望",
    properties: {},
    updatedAt: "2026-12-25T00:00:00Z",
    ...overrides,
  };
}

function withState(state: keyof typeof REQUIREMENT_STATE_OPTION_IDS, confirmer?: "客户" | "内部") {
  const properties: Record<string, string> = {
    "prop-state": REQUIREMENT_STATE_OPTION_IDS[state],
  };
  if (confirmer) properties["prop-confirmer"] = CONFIRMER_OPTION_IDS[confirmer];
  return properties;
}

describe("requirement state machine", () => {
  it("accepts exactly the eleven allowed transitions", () => {
    const allowed: [string, string][] = [
      ["候选", "待确认"],
      ["候选", "已拒绝"],
      ["待确认", "已确认"],
      ["待确认", "已拒绝"],
      ["待确认", "候选"],
      ["已确认", "已排期"],
      ["已确认", "已拒绝"],
      ["已确认", "待确认"],
      ["已排期", "已实现"],
      ["已排期", "已确认"],
      ["已拒绝", "候选"],
    ];
    let accepted = 0;
    for (const from of REQUIREMENT_STATES) {
      for (const to of REQUIREMENT_STATES) {
        const expected = allowed.some(([a, b]) => a === from && b === to);
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(expected);
        if (expected) accepted += 1;
      }
    }
    expect(accepted).toBe(11);
    expect(allowedTransitions("已实现")).toEqual([]);
  });

  it("rejects an illegal transition without writing anything", () => {
    const result = transitionPatch({
      description: "原文",
      from: "候选",
      to: "已实现",
      actor: "张三",
      at: new Date(2026, 11, 25, 9, 30),
    });
    expect(result).toEqual({ ok: false, reason: "不允许从 候选 流转到 已实现" });
  });

  it("requires a named confirmer before 待确认 → 已确认", () => {
    const missing = transitionPatch({
      description: "原文",
      from: "待确认",
      to: "已确认",
      actor: "张三",
      at: new Date(2026, 11, 25, 9, 30),
      confirmation: { role: "客户", name: "  " },
    });
    expect(missing.ok).toBe(false);
    expect(missing.ok === false && missing.reason).toContain("确认人姓名");
  });

  it("appends the state change row and returns the state option id", () => {
    const result = transitionPatch({
      description: "导出门店报表",
      from: "候选",
      to: "待确认",
      actor: "张三",
      at: new Date(2026, 11, 25, 9, 30),
      note: "补充验收标准",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stateOptionId).toBe(REQUIREMENT_STATE_OPTION_IDS.待确认);
    expect(result.confirmerOptionId).toBeUndefined();
    expect(result.description).toContain(REQUIREMENT_SECTION_HEADINGS.changes);
    expect(result.description).toContain("- 2026-12-25 09:30 · 张三 · 状态：候选 → 待确认 · 补充验收标准");
    expect(result.change).toMatchObject({
      at: "2026-12-25 09:30",
      actor: "张三",
      kind: "state",
      from: "候选",
      to: "待确认",
      note: "补充验收标准",
    });
  });

  it("writes the confirmation record and the confirmer option on 待确认 → 已确认", () => {
    const result = transitionPatch({
      description: "导出门店报表",
      from: "待确认",
      to: "已确认",
      actor: "张三",
      at: new Date(2026, 11, 25, 10, 5),
      confirmation: { role: "客户", name: "李四", note: "口径已核对" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stateOptionId).toBe(REQUIREMENT_STATE_OPTION_IDS.已确认);
    expect(result.confirmerOptionId).toBe(CONFIRMER_OPTION_IDS.客户);
    const sections = parseRequirementSections(result.description);
    expect(sections.confirmations).toEqual([
      { at: "2026-12-25 10:05", role: "客户", name: "李四", note: "口径已核对" },
    ]);
    expect(sections.changes.at(-1)).toMatchObject({ kind: "state", from: "待确认", to: "已确认" });
  });

  it("keeps the confirmation history when withdrawing 已确认 → 待确认", () => {
    const confirmed = transitionPatch({
      description: "导出门店报表",
      from: "待确认",
      to: "已确认",
      actor: "张三",
      at: new Date(2026, 11, 25, 10, 5),
      confirmation: { role: "内部", name: "王五" },
    });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    const withdrawn = transitionPatch({
      description: confirmed.description,
      from: "已确认",
      to: "待确认",
      actor: "张三",
      at: new Date(2026, 11, 25, 11, 0),
    });
    expect(withdrawn.ok).toBe(true);
    if (!withdrawn.ok) return;
    const sections = parseRequirementSections(withdrawn.description);
    expect(sections.confirmations).toHaveLength(1);
    expect(sections.changes.at(-1)).toMatchObject({
      kind: "state",
      from: "已确认",
      to: "待确认",
      note: "撤回确认",
    });
  });

  it("truncates the change log to the latest 50 rows", () => {
    let description = "导出门店报表";
    for (let index = 0; index < 55; index += 1) {
      description = appendRecord(
        description,
        REQUIREMENT_SECTION_HEADINGS.changes,
        `- 2026-12-25 09:${String(index).padStart(2, "0")} · 张三 · 修改了 验收标准`,
      );
    }
    const sections = parseRequirementSections(description);
    expect(sections.changes).toHaveLength(50);
    expect(sections.changes[0]!.at).toBe("2026-12-25 09:05");
  });
});

describe("requirement properties", () => {
  it("reads the state and confirmer off the seeded definitions", () => {
    expect(requirementStateOf({ properties: withState("已排期", "客户") }, definitions)).toBe("已排期");
    expect(confirmerOf({ properties: withState("已排期", "客户") }, definitions)).toBe("客户");
    expect(requirementStateOf({ properties: {} }, definitions)).toBe("候选");
    expect(confirmerOf({ properties: {} }, definitions)).toBeNull();
  });

  it("falls back to 候选 when the property is not seeded or holds an unknown value", () => {
    expect(requirementStateOf({ properties: withState("已实现") }, [])).toBe("候选");
    expect(
      requirementStateOf({ properties: { "prop-state": "unknown-option" } }, definitions),
    ).toBe("候选");
    expect(hasRequirementProperties(definitions)).toBe(true);
    expect(hasRequirementProperties([definitions[0]!])).toBe(false);
  });

  it("resolves the option id to write from the workspace definitions, else the fixed seed id", () => {
    expect(requirementStateOptionId(definitions, "已排期")).toBe(REQUIREMENT_STATE_OPTION_IDS.已排期);
    expect(confirmerOptionId(definitions, "内部")).toBe(CONFIRMER_OPTION_IDS.内部);
    expect(requirementStateOptionId([], "待确认")).toBe(REQUIREMENT_STATE_OPTION_IDS.待确认);
    expect(confirmerOptionId([], "客户")).toBe(CONFIRMER_OPTION_IDS.客户);
  });

  it("tolerates a workspace-rebuilt property whose option ids differ", () => {
    const rebuilt: IssueProperty[] = [
      {
        ...definitions[0]!,
        config: { options: [{ id: "new-opt", name: "待确认", color: "#000" }] },
      },
    ];
    expect(requirementStateOf({ properties: { "prop-state": "new-opt" } }, rebuilt)).toBe("待确认");
  });
});

describe("requirement description sections", () => {
  it("round-trips AS-IS / TO-BE / acceptance while keeping unknown sections", () => {
    const original = "背景说明\n\n## 来源追溯\n\n- 来源：客户\n- 素材：MAT-001#p-03\n\n## 其它备注\n\n保留我";
    let description = withRequirementSection(original, REQUIREMENT_SECTION_HEADINGS.asIs, "每月手工盘点");
    description = withRequirementSection(description, REQUIREMENT_SECTION_HEADINGS.toBe, "自动对账");
    description = withRequirementSection(description, REQUIREMENT_SECTION_HEADINGS.acceptance, "- 差异可追溯\n- 导出 Excel");

    const sections = parseRequirementSections(description);
    expect(sections.asIs).toBe("每月手工盘点");
    expect(sections.toBe).toBe("自动对账");
    expect(sections.acceptance).toEqual(["差异可追溯", "导出 Excel"]);
    expect(description).toContain("## 来源追溯");
    expect(description).toContain("- 素材：MAT-001#p-03");
    expect(description).toContain("## 其它备注");
    expect(description).toContain("保留我");
    expect(description).toContain("背景说明");
  });

  it("keeps blank-line runs in untouched sections verbatim", () => {
    const original = "第一段\n\n\n第二段\n\n## 现状（AS-IS）\n\n旧内容";
    const next = withRequirementSection(original, REQUIREMENT_SECTION_HEADINGS.asIs, "新内容");
    expect(next).toContain("第一段\n\n\n第二段");
    expect(next).toContain("## 现状（AS-IS）\n\n新内容");
    expect(next).not.toContain("旧内容");
  });

  it("reads empty sections from a legacy description", () => {
    const sections = parseRequirementSections("PRD：[x](mention://doc/1)");
    expect(sections.summary).toBe("PRD：[x](mention://doc/1)");
    expect(sections.asIs).toBe("");
    expect(sections.toBe).toBe("");
    expect(sections.acceptance).toEqual([]);
    expect(sections.confirmations).toEqual([]);
    expect(sections.changes).toEqual([]);
  });

  it("replaces an existing section in place without disturbing the next one", () => {
    const start = "开头\n\n## 现状（AS-IS）\n\n旧内容\n\n## 目标（TO-BE）\n\n目标内容";
    const next = withRequirementSection(start, REQUIREMENT_SECTION_HEADINGS.asIs, "新内容");
    expect(next).toContain("## 现状（AS-IS）\n\n新内容");
    expect(next).toContain("## 目标（TO-BE）\n\n目标内容");
    expect(next).not.toContain("旧内容");
  });

  it("replaces the free description while keeping fixed sections verbatim", () => {
    const original =
      "旧描述正文\n\n## 来源追溯\n\n- 来源：客户\n- 素材：MAT-001#p-01\n\n## 现状（AS-IS）\n\n每月手工盘点";
    const next = withRequirementSummary(original, "新描述正文");
    const sections = parseRequirementSections(next);
    expect(sections.summary).toBe("新描述正文");
    expect(sections.asIs).toBe("每月手工盘点");
    expect(next).toContain("## 来源追溯\n\n- 来源：客户\n- 素材：MAT-001#p-01");
    expect(next).not.toContain("旧描述正文");
  });

  it("records a description edit in the change log", () => {
    const result = sectionEditPatch({
      description: "旧描述\n\n## 目标（TO-BE）\n\n自动对账",
      field: "summary",
      value: "新描述",
      actor: "张三",
      at: new Date(2026, 11, 25, 8, 30),
    });
    expect(result.change).toEqual({
      at: "2026-12-25 08:30",
      actor: "张三",
      kind: "field",
      to: "描述",
    });
    const sections = parseRequirementSections(result.description);
    expect(sections.summary).toContain("新描述");
    expect(sections.toBe).toBe("自动对账");
    expect(sections.changes.at(-1)).toMatchObject({ kind: "field", to: "描述" });
  });

  it("records a field edit in the change log", () => {
    const result = sectionEditPatch({
      description: "导出门店报表",
      field: "toBe",
      value: "自动对账",
      actor: "张三",
      at: new Date(2026, 11, 25, 8, 0),
    });
    expect(result.change).toEqual({
      at: "2026-12-25 08:00",
      actor: "张三",
      kind: "field",
      to: "目标（TO-BE）",
    });
    const sections = parseRequirementSections(result.description);
    expect(sections.toBe).toBe("自动对账");
    expect(sections.changes.at(-1)).toMatchObject({ kind: "field", to: "目标（TO-BE）" });
  });

  it("formats record timestamps in local time", () => {
    expect(formatRecordTime(new Date(2026, 0, 2, 3, 4))).toBe("2026-01-02 03:04");
  });
});

describe("board grouping and filters", () => {
  const rows: RequirementLike[] = [
    row({ id: "A", priority: "期望", properties: withState("候选"), updatedAt: "2026-12-25T01:00:00Z" }),
    row({ id: "B", priority: "必达", properties: withState("候选", "客户"), updatedAt: "2026-12-24T01:00:00Z" }),
    row({ id: "C", priority: "可选", properties: withState("已确认", "内部"), updatedAt: "2026-12-25T02:00:00Z" }),
  ];

  it("buckets into six columns including empty ones, priority first", () => {
    const groups = groupByState(rows, definitions);
    expect(Object.keys(groups)).toEqual([...REQUIREMENT_STATES]);
    expect(groups["候选"].map((item) => item.id)).toEqual(["B", "A"]);
    expect(groups["已确认"].map((item) => item.id)).toEqual(["C"]);
    expect(groups["已实现"]).toEqual([]);
    expect(groups["已拒绝"]).toEqual([]);
  });

  it("filters by state, priority and confirmer", () => {
    expect(filterRequirements(rows, { state: "all", priority: "all", confirmer: "all" }, definitions)).toHaveLength(3);
    expect(
      filterRequirements(rows, { state: "候选", priority: "all", confirmer: "all" }, definitions).map((r) => r.id),
    ).toEqual(["A", "B"]);
    expect(
      filterRequirements(rows, { state: "all", priority: "必达", confirmer: "all" }, definitions).map((r) => r.id),
    ).toEqual(["B"]);
    expect(
      filterRequirements(rows, { state: "all", priority: "all", confirmer: "内部" }, definitions).map((r) => r.id),
    ).toEqual(["C"]);
    expect(
      filterRequirements(rows, { state: "候选", priority: "all", confirmer: "内部" }, definitions),
    ).toEqual([]);
  });
});

describe("evidence references and knowledge back-reference", () => {
  it("parses paragraph refs, whole materials and invalid entries", () => {
    const description = [
      "需求描述",
      "",
      "## 来源追溯",
      "",
      "- 来源：客户",
      "- 素材：MAT-001#p-03、MAT-002、MAT-1#x",
      "- 知识条目：BR-001、BP-002",
    ].join("\n");
    const result = requirementEvidenceRefs(description);
    expect(result.refs).toEqual([{ materialId: "MAT-001", anchor: "p-03" }]);
    expect(result.materials).toEqual(["MAT-002"]);
    expect(result.invalid).toEqual(["MAT-1#x"]);
  });

  it("finds the requirements that reference a knowledge entry", () => {
    const rows = [
      row({
        id: "A",
        description: "## 来源追溯\n\n- 来源：客户\n- 知识条目：BR-001、BP-002",
      }),
      row({ id: "B", description: "## 来源追溯\n\n- 来源：内部\n- 知识条目：BP-002" }),
      row({ id: "C", description: "" }),
    ];
    expect(requirementsLinkedToEntry(rows, "BR-001").map((r) => r.id)).toEqual(["A"]);
    expect(requirementsLinkedToEntry(rows, "BP-002").map((r) => r.id)).toEqual(["A", "B"]);
    expect(requirementsLinkedToEntry(rows, "")).toEqual([]);
  });
});

function evidenceCatalog(): ProjectKnowledgeBase {
  return {
    projectId: "p1",
    projectName: "项目一",
    rootFolderTitle: "项目知识库",
    exists: true,
    materials: [
      {
        materialId: "MAT-001",
        name: "客户访谈",
        docTitle: "MAT-001 客户访谈",
        searchableText: "第一段。\n\n客服在 30 分钟内完成审核。\n\n第三段。",
        speaker: "",
      },
    ],
  } as unknown as ProjectKnowledgeBase;
}

describe("requirement display helpers", () => {
  it("picks the first evidence ref before whole materials", () => {
    const withRef = row({
      description: "概述\n\n## 来源追溯\n\n- 素材：MAT-001#p-03、MAT-002",
    });
    expect(firstRequirementEvidence(withRef.description)).toEqual({
      kind: "ref",
      ref: { materialId: "MAT-001", anchor: "p-03" },
      materialId: "MAT-001",
      anchor: "p-03",
    });
    const materialOnly = row({ description: "## 来源追溯\n\n- 素材：MAT-002" });
    expect(firstRequirementEvidence(materialOnly.description)).toEqual({
      kind: "material",
      materialId: "MAT-002",
    });
    expect(firstRequirementEvidence("plain text")).toBeNull();
    expect(firstRequirementEvidence(null)).toBeNull();
  });

  it("resolves evidence labels against the catalog and falls back to stable ids", () => {
    const summary = firstRequirementEvidence("## 来源追溯\n\n- 素材：MAT-001#p-02");
    expect(requirementEvidenceDisplay(evidenceCatalog(), summary)).toEqual({
      label: "客户访谈 · 第 2 段",
      anchor: "p-02",
      evidence: summary,
    });
    expect(requirementEvidenceDisplay(null, summary)).toEqual({
      label: "MAT-001#p-02",
      anchor: "p-02",
      evidence: summary,
    });
    const material = firstRequirementEvidence("## 来源追溯\n\n- 素材：MAT-001");
    expect(requirementEvidenceDisplay(evidenceCatalog(), material)?.label).toBe("客户访谈");
    expect(requirementEvidenceDisplay(null, material)).toEqual({
      label: "MAT-001",
      anchor: "MAT-001",
      evidence: material,
    });
    expect(requirementEvidenceDisplay(evidenceCatalog(), null)).toBeNull();
  });

  it("builds a one-line summary from the first non-empty description line", () => {
    expect(requirementSummaryLine("\n\n  拣货按   20～30 单\n第二行\n\n## 来源追溯\n\n- 素材：MAT-001")).toBe(
      "拣货按 20～30 单",
    );
    expect(requirementSummaryLine("## 其它备注\n\n自动对账")).toBe("## 其它备注");
    expect(requirementSummaryLine("")).toBe("");
    expect(requirementSummaryLine("一二三四五六七八九十", 4)).toBe("一二三四…");
  });

  it("formats the confirmer as 角色：姓名 and falls back to 角色 or null", () => {
    const confirmed = row({
      description: "描述\n\n## 确认记录\n\n- 2026-12-25 10:05 · 内部 · 王五\n- 2026-12-25 11:00 · 客户 · 李四",
      properties: withState("已确认", "客户"),
    });
    expect(requirementConfirmerDisplay(confirmed, definitions)).toEqual({
      role: "客户",
      name: "李四",
      label: "客户：李四",
    });
    const noName = row({ properties: withState("已确认", "内部") });
    expect(requirementConfirmerDisplay(noName, definitions)).toEqual({
      role: "内部",
      name: "",
      label: "内部",
    });
    expect(requirementConfirmerDisplay(row({ properties: {} }), definitions)).toBeNull();
  });

  it("counts states and summarizes only non-zero states in prototype order", () => {
    const rows: RequirementLike[] = [
      row({ id: "A", properties: withState("已确认") }),
      row({ id: "B", properties: withState("待确认") }),
      row({ id: "C", properties: withState("候选") }),
      row({ id: "D", properties: withState("候选") }),
      row({ id: "E", properties: withState("已排期") }),
    ];
    expect(requirementStateCounts(rows, definitions)).toEqual({
      候选: 2,
      待确认: 1,
      已确认: 1,
      已排期: 1,
      已实现: 0,
      已拒绝: 0,
    });
    expect(requirementCountSummary(rows, definitions)).toBe(
      "5 条 · 已确认 1 · 待确认 1 · 候选 2 · 已排期 1",
    );
    expect(requirementCountSummary([], definitions)).toBe("0 条");
  });

  it("marks main-line flow steps around the current state and keeps 已拒绝 off the main line", () => {
    expect(requirementFlowSteps("已确认")).toEqual([
      { state: "候选", marker: "done" },
      { state: "待确认", marker: "done" },
      { state: "已确认", marker: "now" },
      { state: "已排期", marker: "todo" },
      { state: "已实现", marker: "todo" },
    ]);
    expect(requirementFlowSteps("已拒绝").every((step) => step.marker === "todo")).toBe(true);
  });

  it("formats creation and update timestamps in local time", () => {
    const at = new Date(2026, 11, 25, 9, 30).toISOString();
    expect(formatRequirementDate(at)).toBe("2026-12-25");
    expect(formatRequirementDateTime(at)).toBe("2026-12-25 09:30");
    expect(formatRequirementDate(null)).toBeNull();
    expect(formatRequirementDateTime("not-a-date")).toBeNull();
  });
});
