// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Project } from "@multica/core/types";

const mocks = vi.hoisted(() => {
  const m = {
    catalogRaw: null as unknown,
    docs: new Map<string, { id: string; title: string; content: string; revision: number }>(),
    docSeq: 0,
    assistantReplies: [] as Record<string, unknown>[],
    assistantRequests: [] as Record<string, unknown>[],
    knowledgeWrites: [] as Record<string, unknown>[],
    versions: [] as { number: number }[],
    request: vi.fn(),
    getDoc: vi.fn(),
    createDoc: vi.fn(),
    updateDoc: vi.fn(),
    listDocVersions: vi.fn(),
  };
  return m;
});

vi.mock("@multica/core/api", () => ({
  api: {
    request: (...args: unknown[]) => mocks.request(...args),
    getDoc: (id: string) => mocks.getDoc(id),
    createDoc: (payload: unknown) => mocks.createDoc(payload),
    updateDoc: (id: string, payload: unknown) => mocks.updateDoc(id, payload),
    listDocVersions: (id: string) => mocks.listDocVersions(id),
  },
}));

vi.mock("@multica/core/docs", () => ({
  useCreateDoc: () => ({ mutateAsync: mocks.createDoc }),
  useUpdateDoc: () => ({ mutateAsync: mocks.updateDoc }),
}));

import { RESEARCH_COPY } from "./copy";
import { parseKnowledgeBase } from "./model";
import { ResearchDeliverablePanel } from "./research-deliverable";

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

function catalogRaw(overrides: Record<string, unknown> = {}) {
  const folder = (id: string, title: string) => ({ id, title, exists: true });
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
    materials: [
      {
        doc_id: "doc-mat-1",
        doc_title: "MAT-001 门店访谈",
        revision: 2,
        material_id: "MAT-001",
        name: "门店访谈",
        material_type: "访谈纪要",
        source: "客户现场",
        collected_at: "2026-12-01",
        related_requirements: ["MULT-101"],
        status: "已处理",
        searchable_text: "门店希望支持超期退货特批，金额 5000 元以内由店长审批。",
        attachments: [],
        issues: [],
        extracted: true,
        extracted_entry_ids: ["BR-001"],
      },
    ],
    knowledge: [
      {
        key: "business_rule",
        title: "业务规则",
        prefix: "BR",
        documents: [{ id: "doc-br", title: "业务规则", revision: 2 }],
        entries: [
          {
            id: "BR-001",
            title: "超期退货特批限额",
            content: "超期 VIP 客户金额 ≤ 5000 元可特批",
            source: "MAT-001",
            related_requirements: ["MULT-101"],
            status: "已确认",
            source_doc_ids: ["doc-br"],
            source_material_ids: ["MAT-001"],
            line: 3,
            issues: [],
          },
        ],
      },
      {
        key: "open_question",
        title: "待确认问题",
        prefix: "OQ",
        documents: [{ id: "doc-oq", title: "待确认问题", revision: 1 }],
        entries: [
          {
            id: "OQ-001",
            title: "发票类型规则",
            content: "发票类型尚未确认",
            source: "MAT-001",
            related_requirements: [],
            status: "待确认",
            source_doc_ids: ["doc-oq"],
            source_material_ids: ["MAT-001"],
            line: 3,
            issues: [],
          },
        ],
      },
    ],
    stage_docs: [],
    archive_docs: [],
    validation_issues: [],
    ...overrides,
  };
}

function resetFixtures(raw: Record<string, unknown> = catalogRaw()) {
  mocks.catalogRaw = raw;
  mocks.docs.clear();
  mocks.docs.set("doc-oq", { id: "doc-oq", title: "待确认问题", content: "", revision: 1 });
  mocks.docs.set("doc-br", { id: "doc-br", title: "业务规则", content: "", revision: 2 });
  mocks.docSeq = 0;
  mocks.assistantReplies = [];
  mocks.assistantRequests = [];
  mocks.knowledgeWrites = [];
  mocks.versions = [];

  mocks.request.mockReset();
  mocks.request.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    if (path === "/api/workbench/assistant") {
      const payload = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
      mocks.assistantRequests.push(payload);
      const next = mocks.assistantReplies.shift() ?? { available: true, reply: "# 大纲" };
      return next;
    }
    if (path.endsWith("/knowledge-base") && (init?.method ?? "GET") === "GET") {
      return mocks.catalogRaw;
    }
    if (path === "/api/workbench/knowledge-entries") {
      const payload = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
      mocks.knowledgeWrites.push(payload);
      return {};
    }
    throw new Error(`unexpected request ${path}`);
  });

  mocks.getDoc.mockReset();
  mocks.getDoc.mockImplementation(async (id: string) => {
    const doc = mocks.docs.get(id);
    if (!doc) throw new Error(`doc not found: ${id}`);
    return { ...doc };
  });

  mocks.createDoc.mockReset();
  mocks.createDoc.mockImplementation(async (payload: Record<string, unknown>) => {
    const id = `doc-created-${++mocks.docSeq}`;
    const doc = {
      id,
      title: String(payload.title ?? ""),
      content: String(payload.content ?? ""),
      revision: 1,
    };
    mocks.docs.set(id, doc);
    return { ...doc };
  });

  mocks.updateDoc.mockReset();
  mocks.updateDoc.mockImplementation(async (payload: Record<string, unknown>) => {
    const id = String(payload.id);
    const current = mocks.docs.get(id);
    if (!current) throw new Error(`doc not found: ${id}`);
    const next = {
      id,
      title: current.title,
      content: String(payload.content ?? current.content),
      revision: current.revision + 1,
    };
    mocks.docs.set(id, next);
    return { ...next };
  });

  mocks.listDocVersions.mockReset();
  mocks.listDocVersions.mockImplementation(async () => mocks.versions);
}

function renderPanel(catalog: Record<string, unknown> = catalogRaw()) {
  resetFixtures(catalog);
  // Parse via the real parser by using the same shape as the server response.
  const refresh = vi.fn();
  const view = render(
    <ResearchDeliverablePanel
      project={PROJECT}
      catalog={parseCatalog(catalog)}
      refreshKnowledgeBase={refresh}
    />,
  );
  return { ...view, refresh };
}

function parseCatalog(raw: Record<string, unknown>) {
  const catalog = parseKnowledgeBase(raw);
  if (!catalog) throw new Error("invalid catalog fixture");
  return catalog;
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  resetFixtures();
});

describe("MULT-141 deliverable params clarity", () => {
  it("keeps the primary CTA on top, collapses sources behind a summary and hides default-behavior gaps", () => {
    const raw = catalogRaw();
    mocks.catalogRaw = raw;
    resetFixtures(raw);
    render(
      <ResearchDeliverablePanel
        project={PROJECT}
        catalog={parseCatalog(raw)}
        refreshKnowledgeBase={vi.fn()}
      />,
    );

    const cta = screen.getByRole("button", { name: RESEARCH_COPY.deliverable.confirmParams });
    expect(cta.getAttribute("data-deliverable-confirm-params")).toBe("true");
    expect(screen.getByRole("tablist", { name: RESEARCH_COPY.deliverable.templateLabel })).toBeTruthy();
    expect(screen.getAllByText(RESEARCH_COPY.deliverable.existingTitle)).toHaveLength(1);
    expect(document.querySelector("[data-deliverable-existing-empty]")).toBeTruthy();

    expect(
      screen.getByText(RESEARCH_COPY.deliverable.sourcesSummary(1, 1, 1)),
    ).toBeTruthy();
    const toggle = screen.getByRole("button", { name: RESEARCH_COPY.deliverable.sourcesExpand });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector("[data-deliverable-sources-detail]")).toBeNull();
    expect(document.querySelector("[data-deliverable-gap]")).toBeNull();
    expect(screen.queryByText("未选定具体素材，默认引用项目全部原始素材")).toBeNull();

    fireEvent.click(toggle);
    expect(
      screen.getByRole("button", { name: RESEARCH_COPY.deliverable.sourcesCollapse }).getAttribute(
        "aria-expanded",
      ),
    ).toBe("true");
    expect(document.querySelector('[data-deliverable-source="MAT-001"]')).toBeTruthy();
    expect(document.querySelector('[data-deliverable-source="BR-001"]')).toBeTruthy();
    expect(document.querySelector('[data-deliverable-source="OQ-001"]')).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: RESEARCH_COPY.deliverable.sourcesCollapse }));
    expect(document.querySelector("[data-deliverable-sources-detail]")).toBeNull();
  });

  it("clears the template tab from the selected state and shows a clearer active treatment", () => {
    renderPanel();
    const researchTab = screen.getByRole("tab", { name: "调研成稿 / 调研报告" });
    const meetingTab = screen.getByRole("tab", { name: "会议纪要 / 会议总结" });
    expect(researchTab.getAttribute("aria-selected")).toBe("true");
    expect(researchTab.className).toContain("bg-primary/15");
    expect(meetingTab.getAttribute("aria-selected")).toBe("false");
    expect(meetingTab.className).toContain("text-muted-foreground");

    fireEvent.click(meetingTab);
    expect(meetingTab.getAttribute("aria-selected")).toBe("true");
    expect(meetingTab.className).toContain("bg-primary/15");
    expect(researchTab.getAttribute("aria-selected")).toBe("false");
    expect(researchTab.className).toContain("text-muted-foreground");
  });
});

describe("MULT-108 research deliverable panel", () => {
  it("generates a meeting summary, saves a draft, keeps revisions/status and writes back only after human confirm", async () => {
    const raw = catalogRaw();
    mocks.catalogRaw = raw;
    const catalog = parseCatalog(raw);
    const { refresh } = (() => {
      resetFixtures(raw);
      const refreshMock = vi.fn();
      render(
        <ResearchDeliverablePanel
          project={PROJECT}
          catalog={catalog}
          refreshKnowledgeBase={refreshMock}
        />,
      );
      return { refresh: refreshMock };
    })();

    fireEvent.click(screen.getByRole("tab", { name: "会议纪要 / 会议总结" }));
    fireEvent.click(screen.getByLabelText(/MAT-001/));
    mocks.assistantReplies.push({
      available: true,
      reply: "# 会议大纲\n1. 一、会议/访谈基本信息\n2. 二、议题与讨论要点",
    });
    mocks.assistantReplies.push({
      available: true,
      reply: [
        "## 一、会议/访谈基本信息",
        "- 门店访谈（来源：MAT-001@2）",
        "## 五、待确认问题",
        "- 发票类型是否可电子化（待确认，来源：MAT-001@2）",
        "- 建议补充业务规则：超期退货需区域经理二次审批（来源：MAT-001@2）",
        "- 建议补充业务规则：超期退货特批限额（来源：MAT-001@2）",
      ].join("\n"),
    });

    fireEvent.click(screen.getByRole("button", { name: "确认参数，生成大纲" }));
    const outline = (await screen.findByLabelText("大纲")) as HTMLTextAreaElement;
    await waitFor(() => expect(outline.value).toContain("会议大纲"));
    const firstReq = mocks.assistantRequests[0] as {
      projectId: string;
      stageId: string;
      context?: { scope?: string; materialIds?: string[] };
    };
    expect(firstReq.projectId).toBe("p1");
    expect(firstReq.stageId).toBe("research.meeting");
    expect(firstReq.context?.scope).toBe("selection");
    expect(firstReq.context?.materialIds).toEqual(["MAT-001"]);

    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));
    const bodyInput = (await screen.findByLabelText("正文")) as HTMLTextAreaElement;
    await waitFor(() => expect(bodyInput.value).toContain("发票类型是否可电子化"));

    fireEvent.click(screen.getByRole("button", { name: "保存为 AI 草稿" }));
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const createdPayload = mocks.createDoc.mock.calls[0]?.[0] as {
      title: string;
      content: string;
      folderId: string;
      message: string;
    };
    expect(createdPayload.title).toBe("会议纪要 - 项目一");
    expect(createdPayload.folderId).toBe("f-stage");
    expect(createdPayload.content).toContain("- 文档类型：会议纪要");
    expect(createdPayload.content).toContain("- 关联素材：MAT-001");
    expect(createdPayload.content).toContain("- 素材来源版本：MAT-001@2");
    expect(createdPayload.content).toContain("- 关联需求：MULT-101");
    expect(createdPayload.content).toContain("- 状态/版本说明：AI 草稿 · v1");
    expect(createdPayload.content).toContain("- 文档状态：AI 草稿");
    expect(createdPayload.content).toContain("- 生成方式：AI 对话生成");
    expect(refresh).toHaveBeenCalled();

    const editor = (await screen.findByLabelText("成稿正文编辑")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain("发票类型是否可电子化"));
    expect(screen.getByText("AI 草稿")).toBeTruthy();

    // Human edit creates a new revision and preserves the metadata header.
    mocks.versions = [{ number: 1 }, { number: 2 }];
    fireEvent.change(editor, {
      target: { value: `${editor.value}\n- 人工补充：待办请区域负责人在周五前确认（来源：MAT-001@2）` },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存修订" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(1));
    const saved = mocks.updateDoc.mock.calls[0]?.[0] as { baseRevision: number; content: string };
    expect(saved.baseRevision).toBe(1);
    expect(saved.content).toContain("- 文档类型：会议纪要");
    expect(saved.content).toContain("人工补充：待办请区域负责人在周五前确认");
    await waitFor(() => expect(screen.getByText("版本历史（2 个版本）")).toBeTruthy());
    expect(screen.getByText("v2")).toBeTruthy();

    // Human-only status transitions: AI 草稿 → 待审 → 已定稿.
    fireEvent.click(screen.getByRole("button", { name: "标记待审" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(2));
    const reviewSave = mocks.updateDoc.mock.calls[1]?.[0] as { content: string };
    expect(reviewSave.content).toContain("- 文档状态：待审");
    expect(reviewSave.content).toContain("人工补充：待办请区域负责人在周五前确认");
    fireEvent.click(screen.getByRole("button", { name: "定稿" }));
    await waitFor(() => expect(mocks.updateDoc).toHaveBeenCalledTimes(3));
    const finalSave = mocks.updateDoc.mock.calls[2]?.[0] as { content: string };
    expect(finalSave.content).toContain("- 文档状态：已定稿");
    expect(finalSave.content).toContain("人工补充：待办请区域负责人在周五前确认");
    expect(screen.getByText("已定稿文档不可覆盖状态；如需修改请保存修订。")).toBeTruthy();

    // Writeback suggestions require explicit human confirm and never write 已确认.
    const oqSuggestion = screen.getByText("发票类型是否可电子化");
    const oqCard = oqSuggestion.closest("[data-deliverable-suggestion]") as HTMLElement;
    expect(oqCard.getAttribute("data-suggestion-kind")).toBe("oq");
    fireEvent.click(within(oqCard).getByRole("button", { name: "确认写回" }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(1));
    const oqWrite = mocks.knowledgeWrites[0] as {
      projectId: string;
      categoryKey: string;
      action: string;
      entry: { id: string; title: string; status: string; source: string };
    };
    expect(oqWrite.projectId).toBe("p1");
    expect(oqWrite.categoryKey).toBe("open_question");
    expect(oqWrite.action).toBe("upsert");
    expect(oqWrite.entry.id).toBe("OQ-002");
    expect(oqWrite.entry.status).toBe("待确认");
    expect(oqWrite.entry.source).toContain("MAT-001");
    expect(oqWrite.entry.source).toContain("doc-created-1@4");

    const ruleCard = screen
      .getByText("超期退货需区域经理二次审批")
      .closest("[data-deliverable-suggestion]") as HTMLElement;
    fireEvent.click(within(ruleCard).getByRole("button", { name: "确认写回" }));
    await waitFor(() => expect(mocks.knowledgeWrites).toHaveLength(2));
    const ruleWrite = mocks.knowledgeWrites[1] as {
      categoryKey: string;
      entry: { id: string; status: string; relatedRequirements: string[] };
    };
    expect(ruleWrite.categoryKey).toBe("business_rule");
    expect(ruleWrite.entry.id).toBe("BR-002");
    expect(ruleWrite.entry.status).toBe("待确认");
    expect(ruleWrite.entry.relatedRequirements).toEqual(["MULT-101"]);

    // A suggestion colliding with an already-confirmed entry is blocked.
    const conflictCard = screen
      .getByText("超期退货特批限额")
      .closest("[data-deliverable-suggestion]") as HTMLElement;
    expect(conflictCard.textContent).toContain("BR-001");
    expect(
      (within(conflictCard).getByRole("button", { name: "确认写回" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(mocks.knowledgeWrites).toHaveLength(2);
  });

  it("shows an explicit unavailable notice and falls back to a local grounded outline/body", async () => {
    renderPanel();
    mocks.assistantReplies.push({ available: false, reason: "服务端未配置模型，助手不可用" });
    mocks.assistantReplies.push({ available: false, reason: "服务端未配置模型，助手不可用" });
    fireEvent.click(screen.getByRole("tab", { name: "会议纪要 / 会议总结" }));
    fireEvent.click(screen.getByLabelText(/MAT-001/));
    fireEvent.click(screen.getByRole("button", { name: "确认参数，生成大纲" }));
    await waitFor(() => expect((screen.getByLabelText("大纲") as HTMLTextAreaElement).value).toContain("会议纪要 / 会议总结"));
    expect(screen.getByText(/助手暂时不可用：服务端未配置模型，助手不可用/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认大纲，生成正文" }));
    await waitFor(() => expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toContain("待补充"));
    const body = (screen.getByLabelText("正文") as HTMLTextAreaElement).value;
    expect(body).toContain("（来源：MAT-001@2）");
    expect(body).toContain("待确认");
    expect(body).toContain("待补充");
    fireEvent.click(screen.getByRole("button", { name: "保存为 AI 草稿" }));
    await waitFor(() => expect(mocks.createDoc).toHaveBeenCalledTimes(1));
    const createdPayload = mocks.createDoc.mock.calls[0]?.[0] as { content: string };
    expect(createdPayload.content).toContain("- 生成方式：本地离线草稿");
  });

  it("restores an existing deliverable doc with status and version history after refresh", async () => {
    const raw = catalogRaw({
      materials: [
        ...(catalogRaw().materials as Record<string, unknown>[]),
        {
          doc_id: "doc-mat-2",
          doc_title: "MAT-002 财务会议",
          revision: 1,
          material_id: "MAT-002",
          name: "财务会议",
          material_type: "其他",
          source: "内部会议",
          collected_at: "2026-12-02",
          related_requirements: [],
          status: "待处理",
          searchable_text: "讨论了开票流程，发票类型尚未确认。",
          attachments: [],
          issues: [],
          extracted: false,
          extracted_entry_ids: [],
        },
      ],
      stage_docs: [
        {
          doc_id: "doc-report",
          doc_title: "调研成稿 - 项目一",
          revision: 3,
          category: "调研成稿",
          project: "项目一",
          related_requirements: ["MULT-101"],
          version_note: "待审 · v1",
          source_knowledge_ids: ["BR-001"],
          issues: [],
        },
      ],
    });
    mocks.catalogRaw = raw;
    resetFixtures(raw);
    const existingContent = [
      "- 项目：项目一",
      "- 关联需求：MULT-101",
      "- 文档类型：调研成稿",
      "- 状态/版本说明：待审 · v1",
      "- 来源知识条目：BR-001",
      "- 关联素材：MAT-001",
      "- 素材来源版本：MAT-001@2",
      "- 文档模板：调研成稿 / 调研报告",
      "- 受众：财务部",
      "- 用途：季度经营复盘",
      "- 可见范围：对外",
      "- 文档状态：待审",
      "- 生成方式：AI 对话生成",
      "",
      "## 正文",
      "",
      "## 三、关键发现",
      "- 门店可申请超期特批（来源：BR-001，已确认）",
      "",
    ].join("\n");
    mocks.docs.set("doc-report", {
      id: "doc-report",
      title: "调研成稿 - 项目一",
      content: existingContent,
      revision: 3,
    });
    mocks.versions = [{ number: 1 }, { number: 2 }, { number: 3 }];
    render(
      <ResearchDeliverablePanel
        project={PROJECT}
        catalog={parseCatalog(raw)}
        refreshKnowledgeBase={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText("调研成稿 - 项目一"));
    const editor = (await screen.findByLabelText("成稿正文编辑")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toContain("门店可申请超期特批"));
    expect(screen.getByText("待审")).toBeTruthy();
    expect(screen.getByText("版本历史（3 个版本）")).toBeTruthy();
    expect(screen.getByText("v3")).toBeTruthy();
    expect(screen.getByText("revision 3")).toBeTruthy();
    expect(screen.getByText("关联素材：MAT-001")).toBeTruthy();
    expect(mocks.listDocVersions).toHaveBeenCalledWith("doc-report");

    // Revising an existing draft restores its parameters/material scope from the doc metadata.
    mocks.assistantReplies.push({ available: true, reply: "## 三、关键发现\n- 修订稿（来源：MAT-001@2）" });
    fireEvent.change(screen.getByLabelText("AI 按意见修订正文"), { target: { value: "补充风险" } });
    fireEvent.click(screen.getByRole("button", { name: "生成修订建议" }));
    await waitFor(() => expect(mocks.assistantRequests).toHaveLength(1));
    const reviseRequest = mocks.assistantRequests[0] as {
      message: string;
      context?: { materialIds?: string[] };
    };
    expect(reviseRequest.message).toContain("受众：财务部；用途：季度经营复盘；可见范围：对外");
    expect(reviseRequest.context?.materialIds).toEqual(["MAT-001"]);
  });
});
