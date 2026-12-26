// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { RESEARCH_COPY } from "./copy";
import type {
  KnowledgeBaseCategory,
  KnowledgeBaseChanges,
  KnowledgeBaseEntry,
  ProjectKnowledgeBase,
} from "./model";
import { buildBacklinkIndex, buildPageCatalog, type PageRef } from "./knowledge-model";
import { KnowledgeDirectory } from "./knowledge-directory";
import { KnowledgeNav } from "./knowledge-nav";
import { KnowledgeIndex } from "./knowledge-index";
import { KnowledgeLint } from "./knowledge-lint";
import { KnowledgePage } from "./knowledge-page";

function entry(overrides: Partial<KnowledgeBaseEntry> = {}): KnowledgeBaseEntry {
  return {
    id: "BP-001",
    title: "订单审核",
    content: "客服在 30 分钟内完成审核。",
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
    status: "待确认",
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

function category(key: string, title: string, entries: KnowledgeBaseEntry[]): KnowledgeBaseCategory {
  return { key, title, prefix: "BP", documents: [], entries };
}

function catalog(knowledge: KnowledgeBaseCategory[]): ProjectKnowledgeBase {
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
    knowledge,
    archiveDocs: [],
    stageDocs: [],
    validationIssues: [],
  } as unknown as ProjectKnowledgeBase;
}

afterEach(() => cleanup());

const rule = entry({ id: "BR-001", title: "退款规则", content: "7 天内可退款", status: "已确认" });
const process = entry({
  id: "BP-001",
  title: "订单审核",
  content: "审核摘要",
  status: "待确认",
  secondaryType: "系统",
  flowStage: "AS-IS",
  keyPoints: ["要点一", "要点二"],
  details: "见 [[退款规则]] 与 [[缺失页]]",
  evidenceRefs: ["MAT-001#p-02"],
  owner: "王敏",
  updatedAt: "2026-12-20T00:00:00Z",
  changeLog: [{ at: "2026-12-20T00:00:00Z", actor: "xuhaibo", action: "修改", summary: "内容、要点" }],
});

describe("KnowledgePage", () => {
  it("renders frontmatter, body sections, evidence, links, backlinks and history", () => {
    const model = catalog([
      category("business_process", "业务流程", [process]),
      category("business_rule", "业务规则", [rule]),
    ]);
    const pages = buildPageCatalog(model);
    const backlinks = buildBacklinkIndex(pages);
    const page = pages.find((item) => item.id === "BP-001")!;
    const onSelectPage = vi.fn();
    const onOpenEvidence = vi.fn();
    const onCreateHint = vi.fn();

    render(
      <KnowledgePage
        catalog={model}
        page={page}
        pages={pages}
        backlinks={backlinks.get("BP-001") ?? []}
        change={null}
        aiSuggestions={[{ id: "BP-001", title: "订单审核", content: "AI 建议" }]}
        onSelectPage={onSelectPage}
        onCreateHint={onCreateHint}
        onOpenEvidence={onOpenEvidence}
        onConfirm={vi.fn()}
        onUnconfirm={vi.fn()}
        onDeprecate={vi.fn()}
        onEdit={vi.fn()}
      />,
    );

    const article = document.querySelector('[data-knowledge-page="BP-001"]') as HTMLElement;
    expect(article).toBeTruthy();
    expect(article.textContent).toContain("订单审核");
    expect(article.textContent).toContain("#BP-001");
    expect(article.querySelector('[data-page-state="待核实"]')).toBeTruthy();
    expect(article.querySelector('[data-secondary-type="系统"]')?.textContent).toBe("系统");
    expect(article.querySelector('[data-flow-stage="AS-IS"]')?.textContent).toContain("AS-IS");
    expect(article.textContent).toContain("王敏");
    expect(article.textContent).toContain("要点一");
    expect(article.textContent).toContain("2026-12-20T00:00:00Z · xuhaibo · 修改 · 内容、要点");

    // Evidence card resolves within the current project.
    const evidenceButton = article.querySelector('[data-evidence-ref="MAT-001#p-02"]') as HTMLElement;
    expect(evidenceButton).toBeTruthy();
    fireEvent.click(evidenceButton);
    expect(onOpenEvidence).toHaveBeenCalledWith({ materialId: "MAT-001", anchor: "p-02" });

    // Resolved wiki link jumps to the target page; unresolved shows「未创建」.
    fireEvent.click(article.querySelector('[data-wiki-link="BR-001"]') as HTMLElement);
    expect(onSelectPage).toHaveBeenCalledWith("BR-001");
    const unresolved = article.querySelector('[data-unresolved="true"]') as HTMLElement;
    expect(unresolved.textContent).toContain(RESEARCH_COPY.knowledge.linksUnresolved);
    fireEvent.click(unresolved);
    expect(onCreateHint).toHaveBeenCalledWith("缺失页");

    // AI suggestions stay read-only.
    expect(article.textContent).toContain(RESEARCH_COPY.knowledge.aiReadonly);
    expect(article.textContent).toContain("AI 建议");
  });

  it("shows the human-only confirm action and hides unconfirm until confirmed", () => {
    const model = catalog([category("business_process", "业务流程", [process])]);
    const pages = buildPageCatalog(model);
    const onConfirm = vi.fn();
    render(
      <KnowledgePage
        catalog={model}
        page={pages[0]!}
        pages={pages}
        backlinks={[]}
        onSelectPage={vi.fn()}
        onCreateHint={vi.fn()}
        onOpenEvidence={vi.fn()}
        onConfirm={onConfirm}
        onUnconfirm={vi.fn()}
        onDeprecate={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.knowledge.confirm }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: RESEARCH_COPY.knowledge.unconfirm })).toBeNull();
    expect(screen.getByText(RESEARCH_COPY.knowledge.confirmHint)).toBeTruthy();
  });

  it("offers conflict arbitration actions only while the page has a conflict", () => {
    const model = catalog([category("business_process", "业务流程", [process])]);
    const pages = buildPageCatalog(model);
    const onArbitrate = vi.fn();
    const conflictChange = {
      change: "conflict",
      docId: "d",
      revision: 1,
      versionNumber: 1,
      previousVersion: 0,
      changedFields: [],
      conflict: true,
    } as const;
    render(
      <KnowledgePage
        catalog={model}
        page={pages[0]!}
        pages={pages}
        backlinks={[]}
        change={conflictChange}
        onSelectPage={vi.fn()}
        onCreateHint={vi.fn()}
        onOpenEvidence={vi.fn()}
        onConfirm={vi.fn()}
        onUnconfirm={vi.fn()}
        onDeprecate={vi.fn()}
        onEdit={vi.fn()}
        onArbitrate={onArbitrate}
      />,
    );
    const group = document.querySelector("[data-arbitrate-group]") as HTMLElement;
    expect(group).toBeTruthy();
    fireEvent.click(within(group).getByRole("button", { name: RESEARCH_COPY.conflictAdoptNew }));
    expect(onArbitrate).toHaveBeenLastCalledWith(RESEARCH_COPY.conflictAdoptNew, "adopt_new");
    fireEvent.click(within(group).getByRole("button", { name: RESEARCH_COPY.conflictKeepExisting }));
    expect(onArbitrate).toHaveBeenLastCalledWith(RESEARCH_COPY.conflictKeepExisting, "keep_existing");
    fireEvent.click(within(group).getByRole("button", { name: RESEARCH_COPY.conflictMerge }));
    expect(onArbitrate).toHaveBeenLastCalledWith(RESEARCH_COPY.conflictMerge);
  });

  it("shows a conflict state from the change signal and empty-history copy for old entries", () => {
    const model = catalog([category("business_process", "业务流程", [entry({ id: "BP-002", title: "冲突页" })])]);
    const pages = buildPageCatalog(model);
    render(
      <KnowledgePage
        catalog={model}
        page={pages[0]!}
        pages={pages}
        backlinks={[]}
        change={{
          change: "conflict",
          docId: "d",
          revision: 1,
          versionNumber: 1,
          previousVersion: 0,
          changedFields: [],
          conflict: true,
        }}
        onSelectPage={vi.fn()}
        onCreateHint={vi.fn()}
        onOpenEvidence={vi.fn()}
        onConfirm={vi.fn()}
        onUnconfirm={vi.fn()}
        onDeprecate={vi.fn()}
        onEdit={vi.fn()}
      />,
    );
    expect(document.querySelector('[data-page-state="有冲突"]')).toBeTruthy();
    expect(screen.getByText(RESEARCH_COPY.knowledge.historyEmpty)).toBeTruthy();
    expect(screen.getByText(RESEARCH_COPY.knowledge.backlinksEmpty)).toBeTruthy();
  });
});

describe("KnowledgeDirectory", () => {
  it("lists six categories, groups business processes by flow stage and filters", () => {
    const model = catalog([
      category("business_process", "业务流程", [
        process,
        entry({ id: "BP-002", title: "退款流程", flowStage: "TO-BE" }),
      ]),
      category("business_rule", "业务规则", [rule]),
      category("business_term", "业务术语", []),
      category("role_responsibility", "角色与职责", []),
      category("pain_goal", "业务痛点与目标", []),
      category("open_question", "待确认问题", []),
    ]);
    const pages = buildPageCatalog(model);
    const onSelectPage = vi.fn();
    render(
      <KnowledgeDirectory
        catalog={model}
        pages={pages}
        changes={{}}
        selectedEntryId="BP-001"
        onSelectPage={onSelectPage}
      />,
    );
    const nav = screen.getByRole("navigation", { name: RESEARCH_COPY.knowledge.directoryLabel });
    expect(nav.querySelectorAll("[data-directory-category]")).toHaveLength(6);
    expect(within(nav).getByText(RESEARCH_COPY.knowledge.flowStage["AS-IS"])).toBeTruthy();
    expect(within(nav).getByText(RESEARCH_COPY.knowledge.flowStage["TO-BE"])).toBeTruthy();
    expect(nav.querySelector('[data-directory-page="BP-001"]')?.getAttribute("aria-current")).toBe("true");
    fireEvent.click(nav.querySelector('[data-directory-page="BR-001"]') as HTMLElement);
    expect(onSelectPage).toHaveBeenCalledWith("BR-001");

    // Two-line directory rows keep the secondary type badge and state badge together.
    const bpRow = nav.querySelector('[data-directory-page="BP-001"]') as HTMLElement;
    expect(bpRow.className).toContain("flex-col");
    expect(bpRow.querySelector("[data-directory-secondary]")).toBeTruthy();
    expect(bpRow.querySelector("[data-page-state]")).toBeTruthy();

    // Filter by search.
    fireEvent.change(nav.querySelector('input[type="search"]') as HTMLElement, {
      target: { value: "退款流程" },
    });
    expect(nav.querySelector('[data-directory-page="BP-002"]')).toBeTruthy();
    expect(nav.querySelector('[data-directory-page="BP-001"]')).toBeNull();

    // Filter with no match shows the empty filter copy; clearing restores.
    fireEvent.change(nav.querySelector('input[type="search"]') as HTMLElement, {
      target: { value: "不存在" },
    });
    expect(within(nav).getByText(RESEARCH_COPY.knowledge.filterEmpty)).toBeTruthy();
    fireEvent.click(within(nav).getByRole("button", { name: RESEARCH_COPY.knowledge.filterClear }));
    expect(nav.querySelector('[data-directory-page="BP-001"]')).toBeTruthy();
  });
});

describe("KnowledgeIndex", () => {
  it("shows all six categories, marks empty ones and selects pages", () => {
    const model = catalog([
      category("business_process", "业务流程", [process]),
      category("business_rule", "业务规则", []),
      category("business_term", "业务术语", []),
      category("role_responsibility", "角色与职责", []),
      category("pain_goal", "业务痛点与目标", []),
      category("open_question", "待确认问题", []),
    ]);
    const onSelectPage = vi.fn();
    render(<KnowledgeIndex catalog={model} changes={{}} onSelectPage={onSelectPage} />);
    const section = screen.getByRole("region", { name: RESEARCH_COPY.knowledge.indexTitle });
    expect(section.querySelectorAll("[data-index-category]")).toHaveLength(6);
    expect(within(section).getAllByText(RESEARCH_COPY.knowledge.indexEmptyCategory)).toHaveLength(5);
    expect(section.textContent).toContain(RESEARCH_COPY.knowledge.indexHasEvidence);
    fireEvent.click(within(section).getByRole("button", { name: "订单审核" }));
    expect(onSelectPage).toHaveBeenCalledWith("BP-001");
  });
});

describe("KnowledgeLint", () => {
  it("renders the four rule groups with counts and click behavior", () => {
    const now = new Date("2026-12-24T00:00:00Z");
    const model = catalog([
      category("business_process", "业务流程", [
        entry({ id: "BP-001", title: "无证据页", source: "", updatedAt: "2026-12-01T00:00:00Z" }),
      ]),
    ]);
    const onSelectPage = vi.fn();
    const onFocusEvidence = vi.fn();
    render(
      <KnowledgeLint
        catalog={model}
        changes={null}
        now={now}
        onSelectPage={onSelectPage}
        onFocusEvidence={onFocusEvidence}
      />,
    );
    const noEvidence = document.querySelector('[data-lint-group="noEvidence"]') as HTMLElement;
    expect(noEvidence.textContent).toContain("1");
    fireEvent.click(noEvidence.querySelector("button") as HTMLElement);
    expect(onSelectPage).toHaveBeenCalledWith("BP-001");
    expect(onFocusEvidence).toHaveBeenCalledWith("BP-001");
    const stale = document.querySelector('[data-lint-group="stale"]') as HTMLElement;
    expect(stale).toBeTruthy();
  });

  it("asks the caller to focus the arbitration entry for a conflict lint item", () => {
    const model = catalog([category("business_rule", "业务规则", [rule])]);
    const changes: KnowledgeBaseChanges = {
      projectId: "p1",
      entries: {
        "BR-001": {
          change: "conflict",
          docId: "doc-br",
          revision: 2,
          versionNumber: 2,
          previousVersion: 1,
          changedFields: ["content"],
        },
      },
    };
    const onSelectPage = vi.fn();
    const onFocusConflict = vi.fn();
    render(
      <KnowledgeLint
        catalog={model}
        changes={changes}
        now={new Date("2026-12-24T00:00:00Z")}
        onSelectPage={onSelectPage}
        onFocusConflict={onFocusConflict}
      />,
    );
    const conflict = document.querySelector('[data-lint-group="conflict"]') as HTMLElement;
    expect(conflict.textContent).toContain("1");
    fireEvent.click(conflict.querySelector("button") as HTMLElement);
    expect(onSelectPage).toHaveBeenCalledWith("BR-001");
    expect(onFocusConflict).toHaveBeenCalledWith("BR-001");
  });

  it("shows the empty quality copy when nothing is flagged", () => {
    const now = new Date("2026-12-24T00:00:00Z");
    const model = catalog([
      category("business_process", "业务流程", [
        entry({
          id: "BP-001",
          status: "已确认",
          evidenceRefs: ["MAT-001#p-02"],
          updatedAt: "2026-12-23T00:00:00Z",
          details: "见 [[订单审核]]",
        }),
      ]),
    ]);
    render(<KnowledgeLint catalog={model} changes={null} now={now} onSelectPage={vi.fn()} />);
    expect(screen.getByText(RESEARCH_COPY.knowledge.lintEmpty)).toBeTruthy();
  });
});

describe("knowledge page catalog with backlinks", () => {
  it("links a source page to its target page", () => {
    const model = catalog([
      category("business_process", "业务流程", [process]),
      category("business_rule", "业务规则", [rule]),
    ]);
    const pages: PageRef[] = buildPageCatalog(model);
    const backlinks = buildBacklinkIndex(pages);
    expect((backlinks.get("BR-001") ?? []).map((item) => item.sourceId)).toEqual(["BP-001"]);
    const changes: KnowledgeBaseChanges = { projectId: "p1", entries: {} };
    expect(changes.entries).toEqual({});
  });
});

describe("KnowledgeNav refinement notice slot", () => {
  const filterCounts = {
    all: 0,
    pending: 0,
    added: 0,
    revised: 0,
    conflict: 0,
    locked: 0,
    deprecated: 0,
  };

  function renderNav(refinementNotice?: ReactNode) {
    return render(
      <KnowledgeNav
        view="pages"
        onSwitchView={vi.fn()}
        pendingCount={0}
        conflictCount={0}
        domainTitle="调研全局"
        focusMaterial={null}
        focusLinkedCount={0}
        canvasView="cards"
        onCanvasView={vi.fn()}
        topActions={null}
        showCanvasChrome={false}
        filter="all"
        filterCounts={filterCounts}
        onFilter={vi.fn()}
        diffEnabled={false}
        changedCount={0}
        hasMaterials
        directory={<div data-testid="directory" />}
        isWide
        dirOpen={false}
        onDirOpenChange={vi.fn()}
        refinementNotice={refinementNotice}
      >
        <div data-testid="content" />
      </KnowledgeNav>,
    );
  }

  it("renders the optional notice between the toolbar header and the directory/content grid", () => {
    renderNav(<div data-knowledge-refinement-notice>资料区有 2 份已解析素材尚未提炼</div>);
    const nav = document.querySelector("[data-knowledge-nav]") as HTMLElement;
    const header = nav.querySelector("header[data-knowledge-toolbar]") as HTMLElement;
    const notice = nav.querySelector("[data-knowledge-refinement-notice]") as HTMLElement;
    expect(notice).toBeTruthy();
    expect(header.nextElementSibling).toBe(notice);
    expect(notice.textContent).toContain("资料区有 2 份已解析素材尚未提炼");
    expect(screen.getByTestId("directory")).toBeTruthy();
    expect(screen.getByTestId("content")).toBeTruthy();
  });

  it("renders nothing extra when the slot is omitted", () => {
    renderNav();
    expect(document.querySelector("[data-knowledge-refinement-notice]")).toBeNull();
    const nav = document.querySelector("[data-knowledge-nav]") as HTMLElement;
    const header = nav.querySelector("header[data-knowledge-toolbar]") as HTMLElement;
    const grid = header.nextElementSibling as HTMLElement | null;
    expect(grid?.querySelector("[data-knowledge-content]")).toBeTruthy();
  });
});
