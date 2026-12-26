// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Project } from "@multica/core/types";

const mocks = vi.hoisted(() => {
  const m = {
    catalogRaw: null as unknown,
    docs: new Map<string, { id: string; title: string; content: string; revision: number }>(),
    getDoc: vi.fn(),
    createDoc: vi.fn(),
    updateDoc: vi.fn(),
  };
  return m;
});

vi.mock("@multica/core/api", () => ({
  api: {
    getDoc: (id: string) => mocks.getDoc(id),
  },
}));

vi.mock("@multica/core/docs", () => ({
  useCreateDoc: () => ({ mutateAsync: mocks.createDoc }),
  useUpdateDoc: () => ({ mutateAsync: mocks.updateDoc }),
}));

import { RESEARCH_COPY } from "./copy";
import { parseKnowledgeBase } from "./model";
import { GapPanel } from "./gap-panel";

const PROJECT: Project = {
  id: "p1",
  workspace_id: "ws-1",
  title: "项目一",
  visibility: "workspace",
  description: null,
  icon: null,
  status: "planned",
  priority: "none",
  lead_type: null,
  lead_id: null,
  workflow_id: "wf-1",
  start_date: null,
  due_date: null,
  created_at: "2026-12-15T00:00:00Z",
  updated_at: "2026-12-15T00:00:00Z",
  issue_count: 0,
  done_count: 0,
  resource_count: 0,
};

const CHANGES = {
  "BR-001": {
    change: "conflict" as const,
    docId: "doc-br",
    revision: 2,
    versionNumber: 2,
    previousVersion: 1,
    changedFields: [],
    conflict: true,
  },
};

function catalogRaw(overrides: Record<string, unknown> = {}) {
  const folder = (id: string, title: string) => ({ id, title, exists: true });
  const category = (key: string, title: string, prefix: string, entries: unknown[] = []) => ({
    key,
    title,
    prefix,
    documents: [{ id: `doc-${key}`, title, revision: 1 }],
    entries,
  });
  return {
    project_id: "p1",
    project_name: "华东仓储 WMS 升级",
    root_folder_title: "项目知识库",
    exists: true,
    tree: {
      root_folder: folder("f-root", "项目知识库"),
      project_folder: folder("f-project", "华东仓储 WMS 升级 (p1)"),
      folders: {
        materials: folder("f-mat", "01 原始素材"),
        knowledge: folder("f-know", "02 业务知识"),
        stages: folder("f-stage", "03 阶段文档"),
        archive: folder("f-arch", "04 复盘归档"),
      },
      index_doc: { id: "doc-index", title: "00 项目知识索引", revision: 1 },
    },
    materials: [
      {
        doc_id: "doc-mat-1",
        doc_title: "MAT-001 门店访谈",
        revision: 1,
        material_id: "MAT-001",
        name: "门店访谈",
        material_type: "访谈纪要",
        source: "客户现场",
        collected_at: "2026-12-01",
        related_requirements: [],
        status: "已处理",
        searchable_text: "门店访谈旧材料",
        issues: [],
        extracted: true,
        extracted_entry_ids: [],
      },
    ],
    knowledge: [
      category("business_process", "业务流程", "BP", []),
      category("business_rule", "业务规则", "BR", [
        {
          id: "BR-001",
          title: "先进先出口径",
          content: "两种说法不一致",
          source: "MAT-001",
          related_requirements: [],
          status: "待确认",
          conflict: "两种说法不一致",
          source_material_ids: ["MAT-001"],
          line: 3,
          issues: [],
        },
      ]),
      category("business_term", "业务术语", "TM", []),
      category("role_responsibility", "角色与职责", "RL", []),
      category("pain_goal", "业务痛点与目标", "PN", []),
      category("open_question", "待确认问题", "OQ", [
        {
          id: "OQ-001",
          title: "发票类型",
          content: "电子发票还是纸质发票？",
          source: "MAT-001",
          related_requirements: [],
          status: "待确认",
          line: 3,
          issues: [],
        },
        {
          id: "OQ-002",
          title: "待客户确认：超期特批",
          content: "待客户确认",
          status: "待确认",
          line: 5,
          issues: [],
        },
      ]),
    ],
    stage_docs: [],
    archive_docs: [],
    validation_issues: [],
    ...overrides,
  };
}

function extraMaterial(overrides: Record<string, unknown> = {}) {
  return {
    doc_id: "doc-mat-2",
    doc_title: "MAT-004 补充访谈",
    revision: 1,
    material_id: "MAT-004",
    name: "补充访谈",
    material_type: "访谈纪要",
    source: "客户现场",
    collected_at: "2026-12-26",
    related_requirements: [],
    status: "已处理",
    searchable_text: "补充访谈：先进先出口径以入库批次为准。",
    parse_status: "已解析",
    issues: [],
    extracted: true,
    extracted_entry_ids: [],
    ...overrides,
  };
}

function existingFollowUpStageDoc() {
  return {
    doc_id: "doc-followup-existing",
    doc_title: "追问清单 - 华东仓储 WMS 升级",
    revision: 3,
    category: "追问清单",
    project: "华东仓储 WMS 升级",
    related_requirements: ["MULT-101"],
    version_note: "v1 · 未回答 1 / 已回答 0",
    source_knowledge_ids: ["BR-001"],
    issues: [],
  };
}

function existingFollowUpContent(overrides: { itemLine?: string; closureLine?: string } = {}) {
  return [
    "- 项目：华东仓储 WMS 升级",
    "- 关联需求：MULT-101",
    "- 文档类型：追问清单",
    "- 清单版本：v2",
    "- 状态/版本说明：v2 · 未回答 1 / 已回答 0",
    "- 来源知识条目：BR-001",
    "- 生成日期：2026-12-25",
    "- 生成时素材：MAT-001",
    "",
    "## 正文",
    "",
    "## 追问清单",
    "",
    overrides.itemLine ??
      "- [ ] P-01 · 冲突项 · 关于「先进先出口径」：实际以哪个为准？（来源：BR-001）",
    "",
    "## 闭环记录",
    "",
    overrides.closureLine ?? "- 暂无闭环记录",
    "",
  ].join("\n");
}

function resetFixtures(raw: Record<string, unknown> = catalogRaw()) {
  mocks.catalogRaw = raw;
  mocks.docs.clear();
  mocks.getDoc.mockReset();
  mocks.createDoc.mockReset();
  mocks.updateDoc.mockReset();
  mocks.getDoc.mockImplementation(async (id: string) => {
    const doc = mocks.docs.get(id);
    if (!doc) throw new Error(`doc not found: ${id}`);
    return { ...doc };
  });
  mocks.createDoc.mockImplementation(async (payload: Record<string, unknown>) => {
    const doc = {
      id: "doc-followup-1",
      title: String(payload.title ?? ""),
      content: String(payload.content ?? ""),
      revision: 1,
    };
    mocks.docs.set(doc.id, doc);
    return { ...doc };
  });
  mocks.updateDoc.mockImplementation(async (payload: Record<string, unknown>) => {
    const id = String(payload.id ?? "");
    const current = mocks.docs.get(id) ?? {
      id,
      title: "",
      content: "",
      revision: 0,
    };
    const next = {
      ...current,
      content: String(payload.content ?? current.content),
      revision: current.revision + 1,
    };
    mocks.docs.set(id, next);
    return { ...next };
  });
}

function panelProps(overrides: Partial<React.ComponentProps<typeof GapPanel>> = {}) {
  const refreshKnowledgeBase = overrides.refreshKnowledgeBase ?? vi.fn();
  const onOpenEntry = overrides.onOpenEntry ?? vi.fn();
  const onOpenMaterial = overrides.onOpenMaterial ?? vi.fn();
  const onOpenRequirement = overrides.onOpenRequirement ?? vi.fn();
  return {
    project: PROJECT,
    catalog: parseKnowledgeBase(mocks.catalogRaw),
    changes: CHANGES,
    confirmedRequirements: ["MULT-101"],
    actor: "张敏",
    ...overrides,
    refreshKnowledgeBase,
    onOpenEntry,
    onOpenMaterial,
    onOpenRequirement,
  };
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof GapPanel>> = {}) {
  const props = panelProps(overrides);
  const view = render(<GapPanel {...props} />);
  return {
    ...view,
    refreshKnowledgeBase: props.refreshKnowledgeBase,
    onOpenEntry: props.onOpenEntry,
    onOpenMaterial: props.onOpenMaterial,
    onOpenRequirement: props.onOpenRequirement,
  };
}

beforeEach(() => {
  resetFixtures();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("GapPanel", () => {
  it("lists the three gap sections with coverage, basis and source", () => {
    renderPanel();

    expect(document.querySelector("[data-gap-panel]")).toBeTruthy();
    const coverage = document.querySelector("[data-gap-coverage]") as HTMLElement;
    expect(coverage.textContent).toContain(RESEARCH_COPY.gap.coverageTitle);
    expect(coverage.textContent).toContain("/ 21");
    const header = document.querySelector("[data-gap-header-count]") as HTMLElement;
    expect(header.textContent).toBe("21 项 · 已选 0");
    expect(document.body.textContent).toContain(RESEARCH_COPY.gap.headerHint);

    const missing = document.querySelector('[data-gap-section="missing"]') as HTMLElement;
    expect(missing.querySelector("h3")?.textContent).toBe("① 缺失项（提纲未覆盖）");
    expect(missing.querySelectorAll("[data-gap-item]").length).toBeGreaterThan(10);
    const conflict = document.querySelector('[data-gap-section="conflict"]') as HTMLElement;
    expect(conflict.querySelector("h3")?.textContent).toBe("② 冲突项（知识页有冲突）");
    expect(conflict.querySelector("[data-gap-item]")?.textContent).toContain("先进先出口径");
    expect(conflict.textContent).toContain(RESEARCH_COPY.gap.basisLabel);
    expect(conflict.textContent).toContain(RESEARCH_COPY.gap.sourceLabel);

    const customer = document.querySelector('[data-gap-section="customer"]') as HTMLElement;
    expect(customer.querySelector("h3")?.textContent).toBe("③ 待客户确认项（开放问题）");
    expect(customer.querySelector('[data-gap-item="GAP-Q-OQ-001"]')?.textContent).toContain(
      "发票类型",
    );
    // The conflict-deferred OQ is not listed as a second gap.
    expect(customer.querySelector('[data-gap-item="GAP-Q-OQ-002"]')).toBeNull();
  });

  it("selects gaps, generates follow-up items, saves as a new doc and exports through the dialog", async () => {
    renderPanel();

    fireEvent.click(document.querySelector('[data-gap-check="GAP-C-BR-001"]') as HTMLElement);
    await waitFor(() =>
      expect(
        (document.querySelector("[data-gap-generate]") as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(document.querySelector("[data-gap-header-count]")?.textContent).toBe(
      "21 项 · 已选 1",
    );
    fireEvent.click(document.querySelector("[data-gap-generate]") as HTMLElement);

    const dialog = (await waitFor(() =>
      document.querySelector("[data-follow-up-export-dialog]"),
    )) as HTMLElement;
    expect(dialog.textContent).toContain("下一轮访谈追问清单（1 条）");
    expect(dialog.textContent).toContain("P-01 · 冲突项");
    expect(dialog.textContent).toContain(RESEARCH_COPY.gap.exportDialogHint);
    expect(dialog.querySelector("[data-export-unsaved]")?.textContent).toBe(
      RESEARCH_COPY.gap.exportUnsaved,
    );
    fireEvent.click(dialog.querySelector("[data-export-cancel]") as HTMLElement);
    await waitFor(() =>
      expect(document.querySelector("[data-follow-up-export-dialog]")).toBeNull(),
    );

    await waitFor(() => expect(document.querySelector('[data-follow-up-item="P-01"]')).toBeTruthy());
    const card = document.querySelector('[data-follow-up-item="P-01"]') as HTMLElement;
    expect(card.textContent).toContain("冲突项");
    expect(card.querySelector('[data-follow-up-corresponding="P-01"]')?.textContent).toContain(
      "对应 规则：先进先出口径",
    );
    (fireEvent.click as unknown as (element: HTMLElement) => void)(
      document.querySelector('[data-gap-check="GAP-C-BR-001"]') as HTMLElement,
    );
    const textarea = card.querySelector("[data-follow-up-question]") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "修改后的追问？" } });
    expect(document.querySelector("[data-gap-selected-summary]")?.textContent).toBe(
      "已选 0 项 · 生成追问 1 条",
    );

    fireEvent.click(document.querySelector("[data-gap-save]") as HTMLElement);
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const payload = mocks.createDoc.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.title).toBe("追问清单 - 华东仓储 WMS 升级");
    expect(payload.folderId).toBe("f-stage");
    expect(String(payload.content)).toContain("- 文档类型：追问清单");
    expect(String(payload.content)).toContain("- 清单版本：v2");
    expect(String(payload.content)).toContain("- 关联需求：MULT-101");
    expect(String(payload.content)).toContain("- [ ] P-01 · 冲突项 · 修改后的追问？（来源：BR-001");

    // Saving again updates the existing document with its latest revision.
    fireEvent.click(document.querySelector("[data-gap-save]") as HTMLElement);
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const updatePayload = mocks.updateDoc.mock.calls[0]![0] as Record<string, unknown>;
    expect(updatePayload.id).toBe("doc-followup-1");
    expect(updatePayload.baseRevision).toBe(1);
    expect(String(updatePayload.content)).toContain("文档类型：追问清单");

    fireEvent.click(document.querySelector("[data-gap-export]") as HTMLElement);
    const exportDialog = (await waitFor(() =>
      document.querySelector("[data-follow-up-export-dialog]"),
    )) as HTMLElement;
    expect(exportDialog.textContent).toContain("修改后的追问？");
    expect(exportDialog.querySelector("[data-export-unsaved]")).toBeNull();

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const createObjectURL = vi.fn(() => "blob:followup");
    const revokeObjectURL = vi.fn();
    (URL as unknown as { createObjectURL: typeof createObjectURL }).createObjectURL =
      createObjectURL;
    (URL as unknown as { revokeObjectURL: typeof revokeObjectURL }).revokeObjectURL =
      revokeObjectURL;
    fireEvent.click(exportDialog.querySelector("[data-export-download]") as HTMLElement);
    expect(clickSpy).toHaveBeenCalled();
    const link = clickSpy.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(link.download).toMatch(/^追问清单-华东仓储-WMS-升级-\d{8}\.md$/);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:followup");
    await waitFor(() =>
      expect(document.querySelector("[data-follow-up-export-dialog]")).toBeNull(),
    );
  });

  it("shows the outline view with 7 groups / 21 items, coverage evidence and shared selection", async () => {
    const { onOpenEntry } = renderPanel();

    fireEvent.click(document.querySelector("[data-gap-toggle-view]") as HTMLElement);
    expect(document.querySelectorAll("[data-outline-group]")).toHaveLength(7);
    expect(document.querySelectorAll("[data-outline-item]")).toHaveLength(21);
    expect(document.querySelector("[data-gap-outline]")).toBeTruthy();
    expect(document.querySelectorAll("[data-gap-section]")).toHaveLength(3);

    const rulesGroup = document.querySelector('[data-outline-group="rules"]') as HTMLElement;
    expect(rulesGroup.textContent).toContain("已覆盖 2 / 3（67%）");
    const coveredItem = rulesGroup.querySelector(
      '[data-outline-item="rules.key_rules"]',
    ) as HTMLElement;
    expect(coveredItem.textContent).toContain("已覆盖");
    expect(coveredItem.textContent).toContain("先进先出口径");
    fireEvent.click(coveredItem.querySelector('[data-outline-entry="BR-001"]') as HTMLElement);
    expect(onOpenEntry).toHaveBeenCalledWith("BR-001");

    const missingItem = document.querySelector(
      '[data-outline-item="process_asis.core_flow"]',
    ) as HTMLElement;
    expect(missingItem.textContent).toContain("未覆盖");
    expect(missingItem.textContent).toContain("无材料涉及");
    fireEvent.click(
      missingItem.querySelector('[data-outline-check="process_asis.core_flow"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(document.querySelector("[data-gap-header-count]")?.textContent).toBe(
        "21 项 · 已选 1",
      ),
    );
    expect(document.querySelector("[data-gap-toggle-view]")?.textContent).toContain(
      RESEARCH_COPY.gap.collapseOutline,
    );

    fireEvent.click(document.querySelector("[data-gap-toggle-view]") as HTMLElement);
    expect(document.querySelector("[data-gap-outline]")).toBeNull();
    expect(document.querySelector('[data-gap-section="missing"]')).toBeTruthy();
    expect(
      document
        .querySelector('[data-gap-check="GAP-M-process_asis.core_flow"]')
        ?.getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.click(document.querySelector("[data-gap-generate]") as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-follow-up-item="P-01"]')).toBeTruthy());
    expect(document.querySelector('[data-follow-up-item="P-01"]')?.textContent).toContain(
      "缺失项",
    );
    expect(
      document.querySelector('[data-follow-up-corresponding="P-01"]')?.textContent,
    ).toContain("对应 提纲：业务流程（AS-IS） · 核心业务流程");
  });

  it("renders prototype gap reasons and related links for conflict and customer items", () => {
    const raw = catalogRaw();
    const openQuestions = (raw.knowledge as Array<{ key: string; entries: unknown[] }>).find(
      (category) => category.key === "open_question",
    )!;
    (openQuestions.entries[0] as Record<string, unknown>).related_requirements = ["REQ-001"];
    resetFixtures(raw);
    const onOpenEntry = vi.fn();
    const onOpenRequirement = vi.fn();
    renderPanel({ onOpenEntry, onOpenRequirement });

    const firstMissing = document.querySelector(
      '[data-gap-item="GAP-M-role_org.responsibility"]',
    ) as HTMLElement;
    expect(firstMissing.textContent).toContain(
      "没有任何材料涉及「岗位与职责」；提纲「角色与组织 · 岗位与职责」未覆盖。",
    );
    expect(firstMissing.textContent).toContain("依据：提纲覆盖度 0%");
    expect(firstMissing.querySelector('[data-gap-related="outline"]')?.textContent).toBe(
      "提纲：角色与组织 · 岗位与职责",
    );

    const conflict = document.querySelector('[data-gap-item="GAP-C-BR-001"]') as HTMLElement;
    expect(conflict.textContent).toContain("依据：知识页「BR-001」有显式冲突信号");
    const conflictRelated = conflict.querySelector('[data-gap-related="entry"]') as HTMLElement;
    expect(conflictRelated.textContent).toBe("规则：先进先出口径");
    fireEvent.click(conflictRelated);
    expect(onOpenEntry).toHaveBeenCalledWith("BR-001");

    const customer = document.querySelector('[data-gap-item="GAP-Q-OQ-001"]') as HTMLElement;
    expect(customer.querySelector('[data-gap-related="entry"]')?.textContent).toBe(
      "待确认：发票类型",
    );
    const requirement = customer.querySelector('[data-gap-related="requirement"]') as HTMLElement;
    expect(requirement.textContent).toBe("需求 REQ-001");
    fireEvent.click(requirement);
    expect(onOpenRequirement).toHaveBeenCalledWith("REQ-001");
  });

  it("selects and clears one section without touching other sections", async () => {
    renderPanel();
    fireEvent.click(
      document.querySelector('[data-gap-select-section="conflict"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(
        document
          .querySelector('[data-gap-check="GAP-C-BR-001"]')
          ?.getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(
      document
        .querySelector('[data-gap-check="GAP-Q-OQ-001"]')
        ?.getAttribute("aria-checked"),
    ).toBe("false");
    expect(document.querySelector("[data-gap-header-count]")?.textContent).toBe(
      "21 项 · 已选 1",
    );
    expect(
      document.querySelector('[data-gap-select-section="conflict"]')?.textContent,
    ).toContain(RESEARCH_COPY.gap.clearSection);
    fireEvent.click(
      document.querySelector('[data-gap-select-section="conflict"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(
        document
          .querySelector('[data-gap-check="GAP-C-BR-001"]')
          ?.getAttribute("aria-checked"),
      ).toBe("false"),
    );
  });

  it("copies the export Markdown and keeps the dialog open when clipboard fails", async () => {
    renderPanel();
    fireEvent.click(document.querySelector('[data-gap-check="GAP-C-BR-001"]') as HTMLElement);
    fireEvent.click(document.querySelector("[data-gap-generate]") as HTMLElement);
    const dialog = (await waitFor(() =>
      document.querySelector("[data-follow-up-export-dialog]"),
    )) as HTMLElement;

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    fireEvent.click(dialog.querySelector("[data-export-copy]") as HTMLElement);
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const exported = writeText.mock.calls[0]![0] as string;
    expect(exported).toContain("# 追问清单 - 华东仓储 WMS 升级");
    expect(exported).toContain("P-01 · 冲突项");
    await waitFor(() =>
      expect(dialog.querySelector("[data-export-feedback]")?.textContent).toContain(
        RESEARCH_COPY.gap.copied,
      ),
    );

    writeText.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(dialog.querySelector("[data-export-copy]") as HTMLElement);
    await waitFor(() =>
      expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
        RESEARCH_COPY.gap.copyFailed,
      ),
    );
    expect(document.querySelector("[data-follow-up-export-dialog]")).toBeTruthy();
  });

  it("opens a knowledge page from the source ref", () => {
    const onOpenEntry = vi.fn();
    renderPanel({ onOpenEntry });
    const conflict = document.querySelector('[data-gap-section="conflict"]') as HTMLElement;
    fireEvent.click(conflict.querySelector('[data-gap-ref="BR-001"]') as HTMLElement);
    expect(onOpenEntry).toHaveBeenCalledWith("BR-001");
  });

  it("auto-marks a newly parsed material answer, persists v2 fields and reverts on demand", async () => {
    const raw = catalogRaw({
      materials: [...(catalogRaw().materials as unknown[]), extraMaterial()],
      stage_docs: [existingFollowUpStageDoc()],
    });
    resetFixtures(raw);
    mocks.docs.set("doc-followup-existing", {
      id: "doc-followup-existing",
      title: "追问清单 - 华东仓储 WMS 升级",
      content: existingFollowUpContent(),
      revision: 3,
    });
    const refresh = vi.fn();
    renderPanel({ refreshKnowledgeBase: refresh });

    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const payload = mocks.updateDoc.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.id).toBe("doc-followup-existing");
    expect(payload.baseRevision).toBe(3);
    expect(String(payload.content)).toContain("- [x] P-01 · 冲突项");
    expect(String(payload.content)).toContain("（已回答：MAT-004#p-01 ·");
    expect(String(payload.content)).toContain("· 自动）");
    expect(String(payload.content)).toContain("已在《补充访谈》中找到回答");
    expect(String(payload.content)).toContain("MAT-004#p-01 · 自动匹配");

    await waitFor(() =>
      expect(document.querySelector('[data-follow-up-answered="P-01"]')).toBeTruthy(),
    );
    const answered = document.querySelector(
      '[data-follow-up-answered="P-01"]',
    ) as HTMLElement;
    expect(answered.textContent).toContain("已回答（《补充访谈》· p-01 ·");
    expect(answered.getAttribute("data-follow-up-answer-source")).toBe("auto");
    expect(document.querySelector("[data-gap-notice]")?.textContent).toContain(
      RESEARCH_COPY.gap.autoMatched(1),
    );
    expect(refresh).toHaveBeenCalled();

    fireEvent.click(document.querySelector('[data-follow-up-revert="P-01"]') as HTMLElement);
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(2));
    const revertPayload = mocks.updateDoc.mock.calls[1]![0] as Record<string, unknown>;
    expect(revertPayload.baseRevision).toBe(4);
    expect(String(revertPayload.content)).toContain("- [ ] P-01 · 冲突项");
    expect(String(revertPayload.content)).toContain("已撤销《补充访谈》的回答");
    expect(String(revertPayload.content)).toContain("撤销回答");
    await waitFor(() =>
      expect(
        document.querySelector('[data-follow-up-item="P-01"]')?.getAttribute(
          "data-follow-up-status",
        ),
      ).toBe("open"),
    );
    expect(document.querySelector('[data-follow-up-answered="P-01"]')).toBeNull();
  });

  it("does not auto-match unparsed materials", async () => {
    const raw = catalogRaw({
      materials: [
        ...(catalogRaw().materials as unknown[]),
        extraMaterial({ parse_status: "解析中" }),
      ],
      stage_docs: [existingFollowUpStageDoc()],
    });
    resetFixtures(raw);
    mocks.docs.set("doc-followup-existing", {
      id: "doc-followup-existing",
      title: "追问清单 - 华东仓储 WMS 升级",
      content: existingFollowUpContent(),
      revision: 3,
    });
    renderPanel();
    await waitFor(() => expect(document.querySelector('[data-follow-up-item="P-01"]')).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.updateDoc).not.toHaveBeenCalled();
    expect(
      document.querySelector('[data-follow-up-item="P-01"]')?.getAttribute(
        "data-follow-up-status",
      ),
    ).toBe("open");
  });

  it("retries auto-match after a revision conflict when the catalog refreshes", async () => {
    const raw = catalogRaw({
      materials: [...(catalogRaw().materials as unknown[]), extraMaterial()],
      stage_docs: [existingFollowUpStageDoc()],
    });
    resetFixtures(raw);
    mocks.docs.set("doc-followup-existing", {
      id: "doc-followup-existing",
      title: "追问清单 - 华东仓储 WMS 升级",
      content: existingFollowUpContent(),
      revision: 3,
    });
    mocks.updateDoc.mockImplementationOnce(async () => {
      throw new Error("版本冲突 409");
    });
    const refresh = vi.fn();
    const props = panelProps({ refreshKnowledgeBase: refresh });
    const view = render(<GapPanel {...props} />);

    await waitFor(() =>
      expect(document.querySelector("[data-gap-error]")?.textContent).toContain(
        RESEARCH_COPY.gap.conflictHint,
      ),
    );
    expect(refresh).toHaveBeenCalled();
    expect(mocks.updateDoc).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector('[data-follow-up-item="P-01"]')?.getAttribute(
        "data-follow-up-status",
      ),
    ).toBe("open");

    view.rerender(<GapPanel {...props} catalog={parseKnowledgeBase(mocks.catalogRaw)} />);
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        document.querySelector('[data-follow-up-item="P-01"]')?.getAttribute(
          "data-follow-up-status",
        ),
      ).toBe("answered"),
    );
    expect(document.querySelector("[data-gap-error]")).toBeNull();
  });

  it("supports manual answer marking and reverting an open item", async () => {
    const raw = catalogRaw({
      stage_docs: [existingFollowUpStageDoc()],
    });
    resetFixtures(raw);
    mocks.docs.set("doc-followup-existing", {
      id: "doc-followup-existing",
      title: "追问清单 - 华东仓储 WMS 升级",
      content: existingFollowUpContent(),
      revision: 3,
    });
    renderPanel();
    await waitFor(() =>
      expect(
        document.querySelector('[data-follow-up-mark-answered="P-01"]'),
      ).toBeTruthy(),
    );
    fireEvent.click(
      document.querySelector('[data-follow-up-mark-answered="P-01"]') as HTMLElement,
    );
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const markPayload = mocks.updateDoc.mock.calls[0]![0] as Record<string, unknown>;
    expect(String(markPayload.content)).toContain("- [x] P-01 · 冲突项");
    expect(String(markPayload.content)).toContain("已标为已回答");
    await waitFor(() =>
      expect(document.querySelector('[data-follow-up-answered="P-01"]')).toBeTruthy(),
    );
    const answered = document.querySelector(
      '[data-follow-up-answered="P-01"]',
    ) as HTMLElement;
    expect(answered.getAttribute("data-follow-up-answer-source")).toBe("manual");

    fireEvent.click(document.querySelector('[data-follow-up-revert="P-01"]') as HTMLElement);
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(2));
    const revertPayload = mocks.updateDoc.mock.calls[1]![0] as Record<string, unknown>;
    expect(String(revertPayload.content)).toContain("- [ ] P-01 · 冲突项");
    expect(String(revertPayload.content)).toContain("已撤销回答");
    await waitFor(() =>
      expect(
        document.querySelector('[data-follow-up-item="P-01"]')?.getAttribute(
          "data-follow-up-status",
        ),
      ).toBe("open"),
    );
  });

  it("summarises closure per material and opens the material at the clicked anchor", async () => {
    const raw = catalogRaw({
      materials: [...(catalogRaw().materials as unknown[]), extraMaterial()],
      stage_docs: [existingFollowUpStageDoc()],
    });
    resetFixtures(raw);
    const content = existingFollowUpContent({
      itemLine:
        [
          "- [x] P-01 · 冲突项 · 先进先出按什么口径？（来源：BR-001）（已回答：MAT-004#p-01 · 2026-12-27 · 自动）",
          "- [x] P-02 · 待客户确认项 · 发票类型？（来源：OQ-001）（已回答：MAT-004#p-02 · 2026-12-27 · 自动）",
        ].join("\n"),
      closureLine: [
        "- 2026-12-27 · P-01 · 已在《补充访谈》中找到回答 · MAT-004#p-01 · 自动匹配",
        "- 2026-12-27 · P-02 · 已在《补充访谈》中找到回答 · MAT-004#p-02 · 自动匹配",
      ].join("\n"),
    }).replace("- 状态/版本说明：v2 · 未回答 1 / 已回答 0", "- 状态/版本说明：v2 · 未回答 0 / 已回答 2");
    mocks.docs.set("doc-followup-existing", {
      id: "doc-followup-existing",
      title: "追问清单 - 华东仓储 WMS 升级",
      content,
      revision: 3,
    });
    const onOpenMaterial = vi.fn();
    renderPanel({ onOpenMaterial });

    await waitFor(() =>
      expect(document.querySelector('[data-closure-summary="MAT-004"]')).toBeTruthy(),
    );
    const summary = document.querySelector('[data-closure-summary="MAT-004"]') as HTMLElement;
    expect(summary.textContent).toBe(
      "上一轮追问 2 条 → 已在《补充访谈》中回答 2 条（p-01、p-02）",
    );
    fireEvent.click(
      summary.querySelector('[data-closure-anchor="P-01:p-01"]') as HTMLElement,
    );
    expect(onOpenMaterial).toHaveBeenCalledWith("MAT-004", "p-01");
  });

  it("reports the missing stages folder when saving", async () => {
    const raw = catalogRaw({
      tree: {
        ...(catalogRaw().tree as Record<string, unknown>),
        folders: {
          materials: { id: "f-mat", title: "01 原始素材", exists: true },
          knowledge: { id: "f-know", title: "02 业务知识", exists: true },
          stages: { id: null, title: "03 阶段文档", exists: false },
          archive: { id: "f-arch", title: "04 复盘归档", exists: true },
        },
      },
    });
    resetFixtures(raw);
    renderPanel();
    const customer = document.querySelector('[data-gap-section="customer"]') as HTMLElement;
    fireEvent.click(customer.querySelector('[data-gap-check="GAP-Q-OQ-001"]') as HTMLElement);
    fireEvent.click(document.querySelector("[data-gap-generate]") as HTMLElement);
    const dialog = (await waitFor(() =>
      document.querySelector("[data-follow-up-export-dialog]"),
    )) as HTMLElement;
    fireEvent.click(dialog.querySelector("[data-export-cancel]") as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-follow-up-item="P-01"]')).toBeTruthy());
    fireEvent.click(document.querySelector("[data-gap-save]") as HTMLElement);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        RESEARCH_COPY.gap.noStagesFolder,
      ),
    );
  });

  it("does not degrade the coverage badge when every material is extracted", () => {
    renderPanel();
    expect(document.querySelector("[data-gap-coverage-pending]")).toBeNull();
    expect(document.querySelector("[data-gap-coverage-degraded]")).toBeNull();
  });

  it("degrades coverage and shows the unrefined-material notice when materials are pending extraction", () => {
    const raw = catalogRaw({
      materials: [
        {
          doc_id: "doc-mat-1",
          doc_title: "MAT-001 门店访谈",
          revision: 1,
          material_id: "MAT-001",
          name: "门店访谈",
          material_type: "访谈纪要",
          source: "客户现场",
          collected_at: "2026-12-01",
          related_requirements: [],
          status: "待处理",
          searchable_text: "门店访谈正文",
          parse_status: "已解析",
          extracted: false,
          extracted_entry_ids: [],
          issues: [],
        },
      ],
    });
    resetFixtures(raw);
    renderPanel();

    const degraded = document.querySelector(
      '[data-gap-coverage] [data-gap-coverage-degraded="true"]',
    ) as HTMLElement;
    expect(degraded).toBeTruthy();
    expect(degraded.className).toContain("text-muted-foreground");
    const pending = document.querySelector("[data-gap-coverage-pending]") as HTMLElement;
    expect(pending).toBeTruthy();
    expect(pending.textContent).toBe(RESEARCH_COPY.gap.coveragePendingNotice(1, "待提炼 1"));
  });

  it("accepts a MULT-251 refinement summary for the pending notice", () => {
    renderPanel({ refinement: { extractingCount: 2, failedRetryableCount: 1 } });
    const pending = document.querySelector("[data-gap-coverage-pending]") as HTMLElement;
    expect(pending).toBeTruthy();
    expect(pending.textContent).toBe(
      RESEARCH_COPY.gap.coveragePendingNotice(3, "提炼中 2 · 提炼失败 1"),
    );
    expect(
      document.querySelector('[data-gap-coverage] [data-gap-coverage-degraded="true"]'),
    ).toBeTruthy();
  });
});

describe("GapPanel outline view and section focus", () => {
  it("renders the standard outline view with 7 groups / 21 items and a back action", () => {
    const onChangeView = vi.fn();
    renderPanel({ view: "outline", onChangeView });

    const outline = document.querySelector("[data-gap-outline]") as HTMLElement;
    expect(outline).toBeTruthy();
    expect(outline.querySelector("[data-gap-outline-total]")?.textContent).toMatch(/\d+ \/ 21（\d+%）/);
    expect(outline.querySelectorAll("[data-gap-outline-group]")).toHaveLength(7);
    expect(outline.querySelectorAll("[data-gap-outline-item]")).toHaveLength(21);
    expect(outline.querySelector('[data-gap-outline-item][data-covered="true"]')).toBeTruthy();
    const missing = outline.querySelector(
      '[data-gap-outline-item][data-covered="false"]',
    ) as HTMLElement;
    expect(missing).toBeTruthy();
    expect(missing.textContent).toContain(RESEARCH_COPY.gap.outlineMissingBadge);
    expect(missing.querySelector("[data-gap-outline-question]")?.textContent).toContain("关于「");

    // The existing gap lists stay available below the outline view.
    expect(document.querySelectorAll("[data-gap-section]")).toHaveLength(3);
    expect(document.querySelectorAll("[data-gap-item]").length).toBeGreaterThan(10);

    fireEvent.click(document.querySelector("[data-gap-outline-back]") as HTMLElement);
    expect(onChangeView).toHaveBeenCalledWith("list");
  });

  it("does not render the outline view in the default list view", () => {
    renderPanel();
    expect(document.querySelector("[data-gap-outline]")).toBeNull();
  });

  it("focuses the requested gap section", async () => {
    renderPanel({ focusSection: "customer" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector('[data-gap-section="customer"] h3'),
      ),
    );
  });
});
