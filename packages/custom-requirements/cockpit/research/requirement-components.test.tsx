// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { IssueProperty } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";
import { RESEARCH_COPY } from "./copy";
import { RequirementBoard } from "./requirement-board";
import { RequirementDetailPanel } from "./requirement-detail";
import { RequirementSectionEditor } from "./requirement-section-editor";
import {
  CONFIRMER_OPTION_IDS,
  REQUIREMENT_SECTION_HEADINGS,
  REQUIREMENT_STATE_OPTION_IDS,
  REQUIREMENT_STATES,
} from "./requirement-model";
import { KnowledgePage } from "./knowledge-page";
import { buildPageCatalog } from "./knowledge-model";
import type { KnowledgeBaseCategory, KnowledgeBaseEntry, ProjectKnowledgeBase } from "./model";

afterEach(() => cleanup());

const definitions: IssueProperty[] = [
  {
    id: "prop-state",
    workspace_id: "ws-1",
    name: "需求状态",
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
    name: "确认人",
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

function requirement(overrides: Partial<WorkbenchRequirement> = {}): WorkbenchRequirement {
  return {
    id: "MULT-101",
    issueId: "issue-1",
    projectId: "p1",
    title: "导出门店报表",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "期望",
    specStatus: "clarifying",
    openQuestions: 0,
    slices: { done: 0, total: 2 },
    todos: [],
    requirementType: "标准",
    startPhase: "调研",
    lifecycle: "candidate",
    lifecycleLabel: "候选",
    workbenchSlices: ["research"],
    origin: "pool",
    description: "门店报表导出需求",
    properties: { "prop-state": REQUIREMENT_STATE_OPTION_IDS.候选 },
    ...overrides,
  } as WorkbenchRequirement;
}

function knowledgeEntry(overrides: Partial<KnowledgeBaseEntry> = {}): KnowledgeBaseEntry {
  return {
    id: "BR-001",
    title: "退款规则",
    content: "7 天内可退款",
    condition: "",
    action: "",
    exception: "",
    flowSteps: "",
    flowException: "",
    constraintCategory: "",
    constraintImpact: "",
    arbitration: "",
    arbitratedAt: "",
    confirmedBy: "",
    confirmedAt: "",
    confirmedRevision: 0,
    source: "MAT-001",
    relatedRequirements: [],
    status: "已确认",
    sourceDocIds: [],
    sourceMaterialIds: ["MAT-001"],
    line: 3,
    issues: [],
    secondaryType: "",
    flowStage: "",
    keyPoints: [],
    details: "",
    evidenceRefs: [],
    owner: "",
    updatedAt: "",
    changeLog: [],
    ...overrides,
  };
}

function catalog(entries: KnowledgeBaseEntry[] = [knowledgeEntry()]): ProjectKnowledgeBase {
  const category: KnowledgeBaseCategory = {
    key: "business_rule",
    title: "业务规则",
    prefix: "BR",
    documents: [],
    entries,
  };
  return {
    projectId: "p1",
    projectName: "项目一",
    rootFolderTitle: "项目知识库",
    exists: true,
    tree: {
      rootFolder: { id: null, title: "项目知识库", parentId: null, exists: true },
      projectFolder: { id: null, title: "项目一 (p1)", parentId: null, exists: true },
      folders: {},
      indexDoc: null,
    },
    materials: [
      {
        docId: "doc-mat-1",
        docTitle: "MAT-001 客户访谈",
        revision: 1,
        materialId: "MAT-001",
        name: "客户访谈",
        materialType: "访谈纪要",
        source: "客户现场",
        collectedAt: "2026-12-01",
        relatedRequirements: [],
        status: "已处理",
        sourceDocIds: [],
        searchableText: "第一段。\n\n客服在 30 分钟内完成审核。\n\n第三段。",
        attachments: [],
        issues: [],
        extracted: null,
        extractedEntryIds: [],
      },
    ],
    knowledge: [category],
    archiveDocs: [],
    stageDocs: [],
    validationIssues: [],
  } as unknown as ProjectKnowledgeBase;
}

describe("RequirementBoard", () => {
  const rows = [
    requirement({ id: "MULT-101", title: "候选需求", properties: { "prop-state": REQUIREMENT_STATE_OPTION_IDS.候选 } }),
    requirement({
      id: "MULT-102",
      title: "待确认需求",
      properties: { "prop-state": REQUIREMENT_STATE_OPTION_IDS.待确认 },
    }),
    requirement({
      id: "MULT-103",
      title: "已实现需求",
      properties: { "prop-state": REQUIREMENT_STATE_OPTION_IDS.已实现 },
    }),
  ];

  it("renders six columns with counts and cards grouped by state", () => {
    render(
      <RequirementBoard
        requirements={rows}
        definitions={definitions}
        catalog={catalog()}
        selectedId={null}
        onSelect={vi.fn()}
        onTransition={vi.fn()}
        onRequestConfirm={vi.fn()}
      />,
    );
    const board = document.querySelector("[data-requirement-board]") as HTMLElement;
    expect(board.querySelector(".overflow-x-auto")).toBeTruthy();
    expect(board.querySelector(".grid-flow-col")).toBeTruthy();
    const columns = document.querySelectorAll("[data-board-column]");
    expect(columns).toHaveLength(6);
    const candidateColumn = document.querySelector('[data-board-column="候选"]') as HTMLElement;
    expect(candidateColumn.getAttribute("aria-label")).toBe(
      RESEARCH_COPY.requirementBoardColumn("候选", 1),
    );
    expect(candidateColumn.textContent).toContain("候选");
    expect(candidateColumn.textContent).toContain("1");
    const implementedColumn = document.querySelector('[data-board-column="已实现"]') as HTMLElement;
    expect(implementedColumn.getAttribute("aria-label")).toBe(
      RESEARCH_COPY.requirementBoardColumn("已实现", 1),
    );
    const scheduledColumn = document.querySelector('[data-board-column="已排期"]') as HTMLElement;
    expect(within(scheduledColumn).getByText(RESEARCH_COPY.requirementBoardEmpty)).toBeTruthy();
    expect(document.querySelectorAll("[data-board-card]")).toHaveLength(3);
  });

  it("shows the card evidence anchor and friendly transition labels without confirmer meta", () => {
    const withEvidence = requirement({
      id: "MULT-104",
      title: "拣货波次",
      description: "拣货按 20～30 单一个波次批量处理\n\n## 来源追溯\n\n- 素材：MAT-001#p-03",
      properties: { "prop-state": REQUIREMENT_STATE_OPTION_IDS.待确认 },
    });
    render(
      <RequirementBoard
        requirements={[withEvidence]}
        definitions={definitions}
        catalog={catalog()}
        selectedId={null}
        onSelect={vi.fn()}
        onTransition={vi.fn()}
        onRequestConfirm={vi.fn()}
      />,
    );
    const card = document.querySelector('[data-board-card="MULT-104"]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.querySelector("[data-board-evidence-anchor]")?.getAttribute("data-board-evidence-anchor")).toBe(
      "p-03",
    );
    expect(within(card).getByText("p-03")).toBeTruthy();
    expect(
      within(card).getByRole("button", { name: RESEARCH_COPY.requirementTransitionTo("已确认") })
        .textContent,
    ).toBe("确认");
    expect(within(card).getByText(`${RESEARCH_COPY.requirementColPriority}：期望`)).toBeTruthy();
    expect(card.querySelector("[data-board-confirmer]")).toBeNull();
  });

  it("selects a card, runs direct transitions and routes 已确认 through the confirm form", () => {
    const onSelect = vi.fn();
    const onTransition = vi.fn();
    const onRequestConfirm = vi.fn();
    render(
      <RequirementBoard
        requirements={rows}
        definitions={definitions}
        catalog={catalog()}
        selectedId="MULT-101"
        onSelect={onSelect}
        onTransition={onTransition}
        onRequestConfirm={onRequestConfirm}
      />,
    );
    const candidateCard = document.querySelector('[data-board-card="MULT-101"]') as HTMLElement;
    expect(candidateCard.getAttribute("data-selected")).toBe("true");
    fireEvent.click(within(candidateCard).getByRole("button", { name: `${RESEARCH_COPY.requirementBoardOpen} MULT-101` }));
    expect(onSelect).toHaveBeenCalledWith("MULT-101");
    fireEvent.click(within(candidateCard).getByRole("button", { name: RESEARCH_COPY.requirementTransitionTo("待确认") }));
    expect(onTransition).toHaveBeenCalledWith(rows[0], "待确认");

    const pendingCard = document.querySelector('[data-board-card="MULT-102"]') as HTMLElement;
    fireEvent.click(within(pendingCard).getByRole("button", { name: RESEARCH_COPY.requirementTransitionTo("已确认") }));
    expect(onRequestConfirm).toHaveBeenCalledWith(rows[1]);
    expect(onTransition).toHaveBeenCalledTimes(1);

    const implementedCard = document.querySelector('[data-board-card="MULT-103"]') as HTMLElement;
    expect(within(implementedCard).queryAllByRole("button")).toHaveLength(1);
  });

  it("degrades to a single 未设置 column when the requirement properties are not seeded", () => {
    render(
      <RequirementBoard
        requirements={rows}
        definitions={[]}
        catalog={null}
        selectedId={null}
        onSelect={vi.fn()}
        onTransition={vi.fn()}
        onRequestConfirm={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-requirement-props-missing]")).toBeTruthy();
    expect(document.querySelector('[data-board-column="候选"]')).toBeNull();
    const columns = document.querySelectorAll("[data-board-column]");
    expect(columns).toHaveLength(1);
    const unsetColumn = document.querySelector('[data-board-column="未设置"]') as HTMLElement;
    expect(unsetColumn).toBeTruthy();
    expect(unsetColumn.getAttribute("aria-label")).toBe(
      RESEARCH_COPY.requirementBoardColumn(RESEARCH_COPY.requirementStateUnset, 3),
    );
    const card = unsetColumn.querySelector('[data-board-card="MULT-101"]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(within(card).getByText(RESEARCH_COPY.requirementStateUnset, { exact: false })).toBeTruthy();
    expect(within(card).queryAllByRole("button")).toHaveLength(1);
  });
});

describe("RequirementDetailPanel", () => {
  const description = [
    "门店报表导出需求",
    "",
    "## 来源追溯",
    "",
    "- 来源：客户",
    "- 素材：MAT-001#p-03、MAT-001",
    "- 知识条目：BR-001、BP-404",
    "",
    REQUIREMENT_SECTION_HEADINGS.asIs,
    "",
    "每月手工盘点",
    "",
    REQUIREMENT_SECTION_HEADINGS.toBe,
    "",
    "自动对账",
    "",
    REQUIREMENT_SECTION_HEADINGS.acceptance,
    "",
    "- 差异可追溯",
    "- 导出 Excel",
    "",
    REQUIREMENT_SECTION_HEADINGS.confirmations,
    "",
    "- 2026-12-25 10:05 · 客户 · 李四 · 口径已核对",
    "",
    REQUIREMENT_SECTION_HEADINGS.changes,
    "",
    "- 2026-12-25 09:30 · 张三 · 状态：候选 → 待确认",
  ].join("\n");

  function renderPanel(overrides: Partial<Parameters<typeof RequirementDetailPanel>[0]> = {}) {
    const handlers = {
      onConfirmingChange: vi.fn(),
      onTransition: vi.fn(),
      onSaveSection: vi.fn(),
      onOpenEvidence: vi.fn(),
      onOpenMaterial: vi.fn(),
      onOpenKnowledge: vi.fn(),
    };
    render(
      <RequirementDetailPanel
        requirement={requirement({
          description,
          properties: {
            "prop-state": REQUIREMENT_STATE_OPTION_IDS.待确认,
            "prop-confirmer": CONFIRMER_OPTION_IDS.客户,
          },
        })}
        definitions={definitions}
        catalog={catalog()}
        projectId="p1"
        confirming={false}
        {...handlers}
        {...overrides}
      />,
    );
    return handlers;
  }

  it("renders fields, evidence back links, linked knowledge and records", () => {
    const handlers = renderPanel();
    const panel = document.querySelector('[data-requirement-detail="MULT-101"]') as HTMLElement;
    expect(panel.textContent).toContain("门店报表导出需求");
    expect(panel.querySelector("[data-requirement-summary]")?.textContent).toBe("门店报表导出需求");
    expect(panel.textContent).toContain("每月手工盘点");
    expect(panel.textContent).toContain("自动对账");
    expect(panel.textContent).toContain("差异可追溯");
    expect(panel.textContent).toContain("2026-12-25 10:05");
    expect(panel.textContent).toContain("李四");
    expect(panel.textContent).toContain("候选 → 待确认");

    fireEvent.click(panel.querySelector('[data-evidence-ref="MAT-001#p-03"]') as HTMLElement);
    expect(handlers.onOpenEvidence).toHaveBeenCalledWith({ materialId: "MAT-001", anchor: "p-03" });

    const materialLink = within(panel).getByRole("button", { name: "MAT-001" });
    fireEvent.click(materialLink);
    expect(handlers.onOpenMaterial).toHaveBeenCalledWith("MAT-001");

    fireEvent.click(within(panel).getByRole("button", { name: /BR-001/ }));
    expect(handlers.onOpenKnowledge).toHaveBeenCalledWith("BR-001");
    expect(panel.textContent).toContain("BP-404");
    expect(panel.textContent).toContain(RESEARCH_COPY.requirementKnowledgeMissing);
  });

  it("offers the generate-spec and deliverables handoff entries", () => {
    const onGenerateSpec = vi.fn();
    const onViewDeliverables = vi.fn();
    renderPanel({ onGenerateSpec, onViewDeliverables });
    const panel = document.querySelector('[data-requirement-detail="MULT-101"]') as HTMLElement;
    fireEvent.click(
      within(panel).getByRole("button", { name: RESEARCH_COPY.requirementSpec.generate }),
    );
    expect(onGenerateSpec).toHaveBeenCalledWith("MULT-101");

    const handoff = panel.querySelector("[data-requirement-doc-handoff]") as HTMLElement;
    expect(handoff).toBeTruthy();
    expect(handoff.textContent).toContain(RESEARCH_COPY.requirementDocHandoff.hint);
    fireEvent.click(
      within(handoff).getByRole("button", {
        name: RESEARCH_COPY.requirementDocHandoff.viewDeliverables,
      }),
    );
    expect(onViewDeliverables).toHaveBeenCalledTimes(1);
  });

  it("shows the source summary line, acceptance checklist, confirmer and confirm method", () => {
    const createdAt = new Date(2026, 11, 20, 8, 0).toISOString();
    const updatedAt = new Date(2026, 11, 25, 10, 5).toISOString();
    renderPanel({
      requirement: requirement({
        description,
        createdAt,
        updatedAt,
        properties: {
          "prop-state": REQUIREMENT_STATE_OPTION_IDS.待确认,
          "prop-confirmer": CONFIRMER_OPTION_IDS.客户,
        },
      }),
    });
    const panel = document.querySelector('[data-requirement-detail="MULT-101"]') as HTMLElement;
    const sourceLine = panel.querySelector("[data-requirement-source-line]") as HTMLElement;
    expect(sourceLine.textContent).toBe(
      "来源 客户访谈 · 第 3 段 · 创建于 2026-12-20 · 最近更新 2026-12-25 10:05",
    );

    const flow = panel.querySelector("[data-requirement-flow]") as HTMLElement;
    expect(flow).toBeTruthy();
    const current = flow.querySelector('[aria-current="step"]') as HTMLElement;
    expect(current.getAttribute("data-flow-state")).toBe("待确认");
    expect(flow.querySelectorAll('[data-marker="done"]')).toHaveLength(1);
    expect(flow.querySelectorAll('[data-marker="todo"]')).toHaveLength(3);

    const acceptance = panel.querySelector("[data-requirement-acceptance-list]") as HTMLElement;
    expect(acceptance).toBeTruthy();
    const items = within(acceptance).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toBe(`✓差异可追溯`);
    expect(items[1]!.textContent).toBe(`✓导出 Excel`);

    expect(panel.querySelector('[data-requirement-confirmer-label="客户：李四"]')).toBeTruthy();
    expect(panel.textContent).toContain(RESEARCH_COPY.requirementDetailPriority);
    expect(panel.textContent).toContain(RESEARCH_COPY.requirementConfirmMethodLabel);
    expect(panel.textContent).toContain(RESEARCH_COPY.requirementConfirmMethodText);
  });

  it("offers only the allowed transitions and opens the confirm form for 已确认", () => {
    const handlers = renderPanel();
    const panel = document.querySelector('[data-requirement-detail="MULT-101"]') as HTMLElement;
    const group = within(panel).getByRole("group", { name: RESEARCH_COPY.requirementFlowLabel });
    const labels = within(group)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(labels).toEqual([
      RESEARCH_COPY.requirementTransitionLabel("待确认", "已确认"),
      RESEARCH_COPY.requirementTransitionLabel("待确认", "已拒绝"),
      RESEARCH_COPY.requirementTransitionLabel("待确认", "候选"),
    ]);
    expect(labels).toEqual(["确认", "拒绝", "退回候选"]);
    fireEvent.click(within(group).getByRole("button", { name: RESEARCH_COPY.requirementTransitionTo("已确认") }));
    expect(handlers.onConfirmingChange).toHaveBeenCalledWith(true);
    expect(handlers.onTransition).not.toHaveBeenCalled();
  });

  it("requires a confirmer name and submits the confirmation with the transition", () => {
    const handlers = renderPanel({ confirming: true });
    const form = screen.getByRole("form", { name: RESEARCH_COPY.requirementConfirmTitle });
    const submit = within(form).getByRole("button", { name: RESEARCH_COPY.requirementConfirmSubmit });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(within(form).getByText(RESEARCH_COPY.requirementConfirmNameRequired)).toBeTruthy();

    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.requirementConfirmName), {
      target: { value: "李四" },
    });
    fireEvent.change(within(form).getByLabelText(RESEARCH_COPY.requirementConfirmNote), {
      target: { value: "口径已核对" },
    });
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submit);
    expect(handlers.onTransition).toHaveBeenCalledWith("已确认", {
      note: undefined,
      confirmation: { role: "客户", name: "李四", note: "口径已核对" },
    });
  });

  it("edits the free description and reports the saved value", () => {
    const handlers = renderPanel();
    fireEvent.click(
      screen.getByRole("button", {
        name: RESEARCH_COPY.requirementEditLabel(RESEARCH_COPY.requirementDetailDescription),
      }),
    );
    const textarea = screen.getByLabelText(RESEARCH_COPY.requirementDetailDescription, {
      selector: "textarea",
    }) as HTMLTextAreaElement;
    expect(textarea.value).toBe("门店报表导出需求");
    fireEvent.change(textarea, { target: { value: "门店报表导出需求，含多门店汇总" } });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.requirementSaveSection }));
    expect(handlers.onSaveSection).toHaveBeenCalledWith(
      "summary",
      "门店报表导出需求，含多门店汇总",
    );
  });

  it("edits AS-IS in place and reports the saved value", () => {
    const handlers = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.requirementEditLabel("现状（AS-IS）") }));
    const textarea = screen.getByLabelText("现状（AS-IS）", { selector: "textarea" }) as HTMLTextAreaElement;
    expect(textarea.value).toBe("每月手工盘点");
    fireEvent.change(textarea, { target: { value: "每月人工盘点并核对" } });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.requirementSaveSection }));
    expect(handlers.onSaveSection).toHaveBeenCalledWith("asIs", "每月人工盘点并核对");
  });

  it("degrades when the requirement properties are not seeded", () => {
    renderPanel({ definitions: [], confirming: false });
    expect(document.querySelector("[data-requirement-props-missing]")).toBeTruthy();
    expect(screen.queryByRole("group", { name: RESEARCH_COPY.requirementFlowLabel })).toBeNull();
  });
});

describe("RequirementSectionEditor", () => {
  it("edits acceptance criteria one per line and trims blanks", () => {
    const onSave = vi.fn();
    render(
      <RequirementSectionEditor
        field="acceptance"
        value={["差异可追溯"]}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    const textarea = screen.getByLabelText(RESEARCH_COPY.requirementDetailAcceptance) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: " 差异可追溯 \n\n 导出 Excel " } });
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.requirementSaveSection }));
    expect(onSave).toHaveBeenCalledWith(["差异可追溯", "导出 Excel"]);
  });

  it("cancels without saving", () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(
      <RequirementSectionEditor field="toBe" value="自动对账" onSave={onSave} onCancel={onCancel} />,
    );
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.requirementCancel }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("KnowledgePage linked requirements", () => {
  it("lists the linked requirements and opens one on click", () => {
    const model = catalog([knowledgeEntry()]);
    const pages = buildPageCatalog(model);
    const onOpenRequirement = vi.fn();
    render(
      <KnowledgePage
        catalog={model}
        page={pages[0]!}
        pages={pages}
        backlinks={[]}
        onSelectPage={vi.fn()}
        onCreateHint={vi.fn()}
        onOpenEvidence={vi.fn()}
        onConfirm={vi.fn()}
        onUnconfirm={vi.fn()}
        onDeprecate={vi.fn()}
        onEdit={vi.fn()}
        linkedRequirements={[{ id: "MULT-101", title: "导出门店报表", state: "候选" }]}
        onOpenRequirement={onOpenRequirement}
      />,
    );
    const section = screen.getByRole("region", { name: RESEARCH_COPY.requirementLinkedTitle });
    expect(section.textContent).toContain("MULT-101");
    expect(section.textContent).toContain("导出门店报表");
    expect(section.textContent).toContain("候选");
    fireEvent.click(within(section).getByRole("button", { name: RESEARCH_COPY.requirementLinkedOpen("MULT-101") }));
    expect(onOpenRequirement).toHaveBeenCalledWith("MULT-101");
  });
});
