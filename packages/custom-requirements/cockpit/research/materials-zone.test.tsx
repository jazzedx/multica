// @vitest-environment jsdom

import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
  getDoc: vi.fn(),
  updateDoc: vi.fn(),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    getDoc: (id: string) => mocks.getDoc(id),
  },
}));

vi.mock("@multica/core/docs", () => ({
  useUpdateDoc: () => ({ mutateAsync: mocks.updateDoc }),
}));

import { RESEARCH_COPY } from "./copy";
import { parseKnowledgeBase, type DraftKnowledgeEntry, type DraftMaterialInput, type KnowledgeBaseMaterial } from "./model";
import { MaterialsZone } from "./materials-zone";
import { emptyExtractionStore } from "./extraction-model";

afterEach(() => {
  cleanup();
  mocks.getDoc.mockReset();
  mocks.updateDoc.mockReset();
});

function rawCatalog(options: { materials?: unknown[]; entries?: unknown[] } = {}) {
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
    project_name: "项目一",
    root_folder_title: "项目知识库",
    exists: true,
    tree: {
      root_folder: folder("f-root", "项目知识库"),
      project_folder: folder("f-project", "项目一 (p1)"),
      folders: {
        materials: folder("f-mat", "01 原始素材"),
        knowledge: folder("f-know", "02 业务知识"),
        stages: folder("f-stage", "03 阶段文档"),
        archive: folder("f-arch", "04 复盘归档"),
      },
      index_doc: { id: "doc-index", title: "00 项目知识索引", revision: 1 },
    },
    materials: options.materials ?? [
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
        searchable_text: "问：审批要多久？\n\n答：30 分钟内完成。",
        issues: [],
        extracted: false,
        extracted_entry_ids: [],
        parse_status: "已解析",
      },
      {
        doc_id: "doc-mat-2",
        doc_title: "MAT-002 财务访谈",
        revision: 1,
        material_id: "MAT-002",
        name: "财务访谈",
        material_type: "访谈纪要",
        source: "线上",
        collected_at: "2026-12-02",
        related_requirements: [],
        status: "已处理",
        searchable_text: "财务需要月结。",
        issues: [],
        extracted: true,
        extracted_entry_ids: ["BR-001"],
        parse_status: "解析失败",
        parse_error: "无法读取文本层",
      },
    ],
    knowledge: [
      category("business_process", "业务流程", "BP", []),
      category("business_rule", "业务规则", "BR", options.entries ?? [
        {
          id: "BR-001",
          title: "退款规则",
          content: "7 天内可退款",
          source: "MAT-002",
          related_requirements: [],
          status: "已确认",
          source_material_ids: ["MAT-002"],
          evidence_refs: ["MAT-002#p-01"],
          line: 3,
          issues: [],
        },
      ]),
      category("business_term", "业务术语", "TM", []),
      category("role_responsibility", "角色与职责", "RL", []),
      category("pain_goal", "业务痛点与目标", "PN", []),
      category("open_question", "待确认问题", "OQ", []),
    ],
    stage_docs: [],
    archive_docs: [],
    validation_issues: [],
  };
}

function Harness({
  raw = rawCatalog(),
  initialSelected = null,
  onSelectMaterial = vi.fn(),
  onOpenKnowledgeEntry = vi.fn(),
  onOpenImport = vi.fn(),
  onOpenDeliver = vi.fn(),
  onExtractMaterial = vi.fn(),
  onCancelExtractMaterial = vi.fn(),
  refreshKnowledgeBase = vi.fn(),
}: {
  raw?: ReturnType<typeof rawCatalog>;
  initialSelected?: string | null;
  onSelectMaterial?: (material: KnowledgeBaseMaterial) => void;
  onOpenKnowledgeEntry?: (entryId: string) => void;
  onOpenImport?: () => void;
  onOpenDeliver?: (trigger?: HTMLElement | null) => void;
  onExtractMaterial?: (material: DraftMaterialInput) => void;
  onCancelExtractMaterial?: (materialId: string) => void;
  refreshKnowledgeBase?: () => void;
}) {
  const catalog = parseKnowledgeBase(raw)!;
  const [selectedId, setSelectedId] = useState<string | null>(initialSelected);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "failed" | "parsing" | "importing" | "ready">("all");
  const [aggregateMode, setAggregateMode] = useState<"material" | "topic" | "speaker">("material");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const pendingDrafts: DraftKnowledgeEntry[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <MaterialsZone
        wsId="ws-1"
        catalog={catalog}
        selectedMaterialId={selectedId}
        onSelectMaterial={(material) => {
          setSelectedId(material.materialId);
          onSelectMaterial(material);
        }}
        query={query}
        onQuery={setQuery}
        statusFilter={statusFilter}
        onStatusFilter={setStatusFilter}
        aggregateMode={aggregateMode}
        onAggregateMode={setAggregateMode}
        selectedMaterialIds={selectedIds}
        onToggleMaterialSelection={(materialId, selected) =>
          setSelectedIds((current) =>
            selected ? [...current, materialId] : current.filter((id) => id !== materialId),
          )
        }
        onSelectMaterials={(materialIds, selected) =>
          setSelectedIds((current) =>
            selected
              ? Array.from(new Set([...current, ...materialIds]))
              : current.filter((id) => !materialIds.includes(id)),
          )
        }
        pendingDrafts={pendingDrafts}
        extractingMaterialIds={[]}
        extractionStore={emptyExtractionStore()}
        onRetryExtraction={() => {}}
        onExtractMaterial={onExtractMaterial}
        onCancelExtractMaterial={onCancelExtractMaterial}
        refreshKnowledgeBase={refreshKnowledgeBase}
        onOpenKnowledgeEntry={onOpenKnowledgeEntry}
        onOpenImport={onOpenImport}
        onOpenDeliver={onOpenDeliver}
      />
    </QueryClientProvider>
  );
}

describe("MaterialsZone", () => {
  it("renders the evidence primary view with header controls, list and empty detail placeholder", () => {
    mocks.getDoc.mockResolvedValue({ id: "doc-mat-1", content: "", revision: 1 });
    render(<Harness />);
    const zone = document.querySelector("[data-materials-zone]") as HTMLElement;
    expect(zone).toBeTruthy();
    expect(document.querySelector("[data-material-count]")?.textContent).toContain("证据层 · 2 份材料");
    expect(screen.getByRole("navigation", { name: RESEARCH_COPY.evidence.materialListTitle })).toBeTruthy();
    expect(document.querySelector('[data-material="MAT-001"]')).toBeTruthy();
    expect(document.querySelector('[data-material="MAT-002"]')).toBeTruthy();
    expect(screen.getByText(RESEARCH_COPY.evidence.materialDetailEmpty)).toBeTruthy();
    expect(document.querySelector('[data-parse-status="解析失败"]')).toBeTruthy();

    // Header carries aggregation and the four-state parse filter.
    expect(document.querySelectorAll("[data-aggregate]")).toHaveLength(3);
    expect(document.querySelector("[data-material-status-filter]")).toBeTruthy();
  });

  it("filters by query, status and aggregate mode with a clear-filters empty state", () => {
    render(<Harness />);

    const search = screen.getByRole("searchbox", { name: RESEARCH_COPY.navSearch });
    fireEvent.change(search, { target: { value: "不存在" } });
    expect(screen.getByText(RESEARCH_COPY.searchEmpty("不存在"))).toBeTruthy();
    const clear = document.querySelector("[data-clear-material-filters]") as HTMLElement;
    expect(clear).toBeTruthy();
    fireEvent.click(clear);
    expect(document.querySelector('[data-material="MAT-001"]')).toBeTruthy();

    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.evidence.statusFilterLabel), {
      target: { value: "failed" },
    });
    expect(document.querySelector('[data-material="MAT-002"]')).toBeTruthy();
    expect(document.querySelector('[data-material="MAT-001"]')).toBeNull();

    // A parse state without matches shows the empty state with a clear button.
    fireEvent.change(screen.getByLabelText(RESEARCH_COPY.evidence.statusFilterLabel), {
      target: { value: "importing" },
    });
    expect(document.querySelector("[data-materials-empty]")).toBeTruthy();
    fireEvent.click(document.querySelector("[data-clear-material-filters]") as HTMLElement);
    expect(document.querySelector('[data-material="MAT-001"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.evidence.aggregateModes.topic }));
    expect(document.querySelector("[data-material-grouped]")).toBeTruthy();
    expect(document.querySelector('[data-material-group="未归类"]')).toBeTruthy();
  });

  it("selects a material, renders its anchored original text and opens linked knowledge", async () => {
    mocks.getDoc.mockImplementation(async (id: string) => ({
      id,
      title: "MAT-002 财务访谈",
      content: "## 附件\n",
      revision: 1,
    }));
    const onSelectMaterial = vi.fn();
    const onOpenKnowledgeEntry = vi.fn();
    render(
      <Harness
        onSelectMaterial={onSelectMaterial}
        onOpenKnowledgeEntry={onOpenKnowledgeEntry}
      />,
    );
    fireEvent.click(document.querySelector('[data-material="MAT-002"]') as HTMLElement);
    expect(onSelectMaterial).toHaveBeenCalledWith(
      expect.objectContaining({ materialId: "MAT-002" }),
    );
    await waitFor(() => expect(document.querySelector('[data-material-detail="MAT-002"]')).toBeTruthy());
    expect(document.querySelector("[data-material-detail='MAT-002'] [data-anchor='p-01']")).toBeTruthy();
    expect(
      document.querySelector(
        "[data-material-detail='MAT-002'] [data-readonly-blocked]",
      )?.textContent,
    ).toBe(RESEARCH_COPY.evidence.readonlyBlocked);
    expect(screen.getByText(RESEARCH_COPY.materialLinkedKnowledgeTitle)).toBeTruthy();
    const linked = document.querySelector('[data-linked-entry="BR-001"]') as HTMLElement;
    expect(linked).toBeTruthy();
    fireEvent.click(linked);
    expect(onOpenKnowledgeEntry).toHaveBeenCalledWith("BR-001");

    const checkboxes = screen.getAllByRole("checkbox");
    fireEvent.click(checkboxes[0]!);
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.materialSelectAllUnextracted }));
    expect(document.querySelector("[data-selection-count]")?.textContent).toContain("2");
  });

  it("shows header metadata, readonly status line and paragraph four elements", async () => {
    mocks.getDoc.mockResolvedValue({
      id: "doc-mat-1",
      title: "MAT-001 门店访谈",
      revision: 1,
      content:
        "- 素材类型：访谈纪要\n- 来源：客户现场\n- 采集时间：2026-12-01\n- 关联需求：无\n- 处理状态：待处理\n- 原文只读：是\n\n## 可检索文本\n\n张明（采购主管）：审批要多久？\n\n访谈人：30 分钟内完成。\n",
    });
    const raw = rawCatalog({
      entries: [
        {
          id: "BR-001",
          title: "审批时限",
          content: "30 分钟内完成",
          source: "口头经验",
          related_requirements: [],
          status: "待确认",
          source_material_ids: [],
          evidence_refs: ["MAT-001#p-01"],
          line: 3,
          issues: [],
        },
      ],
    });
    (raw.materials as Array<Record<string, unknown>>)[0]!.searchable_text =
      "张明（采购主管）：审批要多久？\n\n访谈人：30 分钟内完成。";
    render(<Harness initialSelected="MAT-001" raw={raw} />);
    await waitFor(() =>
      expect(document.querySelector('[data-material-detail="MAT-001"]')).toBeTruthy(),
    );
    const detail = document.querySelector('[data-material-detail="MAT-001"]') as HTMLElement;
    expect(detail.querySelector("[data-material-meta]")).toBeTruthy();
    expect(detail.querySelector("[data-material-original]")).toBeTruthy();
    expect(detail.querySelector("[data-material-extract]")?.textContent).toBe(
      RESEARCH_COPY.materialReextract,
    );
    expect(detail.querySelector("[data-material-rename]")).toBeTruthy();
    expect(detail.querySelector("[data-material-parse-status]")?.textContent).toBe("已解析");
    expect(detail.querySelector("[data-material-parse-status]")?.getAttribute("data-parse-status-tone")).toBe("success");
    expect(detail.querySelector("[data-readonly-notice]")?.textContent).toBe(
      RESEARCH_COPY.evidence.readonlyNotice(2, 1),
    );
    expect(detail.querySelector("[data-readonly-notice]")?.textContent).toContain("被 1 个知识页引用");
    expect(detail.querySelector("[data-anchor-hint]")?.textContent).toBe(
      RESEARCH_COPY.evidence.anchorHint,
    );
    expect(detail.querySelector('[data-material-body] [data-anchor="p-01"] [data-paragraph-speaker]')?.textContent).toBe(
      "张明（采购主管）：",
    );
    expect(detail.querySelector('[data-anchor="p-01"] [data-paragraph-source]')?.textContent).toBe(
      "来源：客户现场",
    );
    expect(detail.querySelector('[data-anchor="p-01"] [data-paragraph-time]')?.textContent).toBe(
      "时间：2026-12-01",
    );
    expect(detail.querySelector('[data-anchor="p-01"] [data-paragraph-position]')?.textContent).toBe(
      "位置：第 1 段",
    );
    expect(detail.querySelector('[data-anchor="p-02"] [data-paragraph-speaker]')?.textContent).toBe(
      "访谈人：",
    );
    // The original body is display-only: no editors inside the body section.
    expect(
      detail.querySelector(
        "[data-material-body] textarea, [data-material-body] input, [data-material-body] [contenteditable='true']",
      ),
    ).toBeNull();
  });

  it("marks a supplemented material with 解析方式：补录 and keeps original actions", async () => {
    const supplemented = rawCatalog({
      materials: [
        {
          doc_id: "doc-mat-2",
          doc_title: "MAT-002 补录材料",
          revision: 1,
          material_id: "MAT-002",
          name: "补录材料",
          material_type: "客户文档",
          source: "线上",
          collected_at: "2026-12-02",
          related_requirements: [],
          status: "已处理",
          searchable_text: "张明：补录正文。",
          issues: [],
          extracted: false,
          extracted_entry_ids: [],
          parse_status: "已解析",
          parse_method: "补录",
          speaker: "张明",
        },
      ],
      entries: [],
    });
    mocks.getDoc.mockResolvedValue({
      id: "doc-mat-2",
      title: "MAT-002 补录材料",
      revision: 1,
      content:
        "- 素材类型：客户文档\n- 来源：线上\n- 采集时间：2026-12-02\n- 关联需求：无\n- 处理状态：已处理\n- 原文只读：是\n- 解析方式：补录\n\n## 可检索文本\n\n张明：补录正文。\n",
    });
    render(<Harness initialSelected="MAT-002" raw={supplemented} />);
    await waitFor(() =>
      expect(document.querySelector('[data-material-detail="MAT-002"]')).toBeTruthy(),
    );
    const detail = document.querySelector('[data-material-detail="MAT-002"]') as HTMLElement;
    expect(detail.querySelector("[data-parse-method]")?.textContent).toBe("解析方式：补录");
    expect(detail.querySelector("[data-material-original]")).toBeTruthy();
    expect(detail.querySelector("[data-readonly-notice]")?.textContent).toBe(
      RESEARCH_COPY.evidence.readonlyNotice(1, 0),
    );
    expect(detail.textContent).toContain("发言人");
    expect(detail.textContent).toContain("张明");
  });

  it("shows the cold-start card with all four entries when the project has no materials", () => {
    const onOpenImport = vi.fn();
    const onOpenDeliver = vi.fn();
    render(
      <Harness
        raw={rawCatalog({ materials: [] })}
        onOpenImport={onOpenImport}
        onOpenDeliver={onOpenDeliver}
      />,
    );
    const coldstart = document.querySelector("[data-coldstart]") as HTMLElement;
    expect(coldstart).toBeTruthy();
    expect(Array.from(coldstart.querySelectorAll("[data-coldstart-entry]")).map((node) => node.getAttribute("data-coldstart-entry"))).toEqual([
      "upload",
      "paste",
      "import",
      "resource-import",
    ]);
    fireEvent.click(coldstart.querySelector('[data-coldstart-entry="resource-import"]') as HTMLElement);
    expect(onOpenImport).toHaveBeenCalledTimes(1);
    fireEvent.click(coldstart.querySelector("[data-primary-deliver]") as HTMLElement);
    expect(onOpenDeliver).toHaveBeenCalledTimes(1);
  });
});
