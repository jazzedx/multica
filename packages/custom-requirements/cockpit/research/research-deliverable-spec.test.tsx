// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { IssueProperty } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";

const mocks = vi.hoisted(() => ({
  timelines: new Map<string, unknown[]>(),
  docs: new Map<string, unknown>(),
}));

vi.mock("@multica/core/issues", () => ({
  issueTimelineOptions: (issueId: string) => ({
    queryKey: ["test-timeline", issueId],
    queryFn: async () => mocks.timelines.get(issueId) ?? [],
  }),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    getDoc: async (id: string) => {
      const doc = mocks.docs.get(id);
      if (!doc) throw new Error(`missing doc ${id}`);
      return doc;
    },
  },
}));

import { RESEARCH_COPY } from "./copy";
import { parseKnowledgeBase } from "./model";
import { RequirementSpecPanel } from "./research-deliverable-spec";

const STATE_PROPERTY: IssueProperty = {
  id: "prop-state",
  workspace_id: "ws-1",
  name: "需求状态",
  type: "select",
  config: {
    options: [
      { id: "opt-confirmed", name: "已确认", color: "" },
      { id: "opt-pending", name: "待确认", color: "" },
      { id: "opt-scheduled", name: "已排期", color: "" },
      { id: "opt-candidate", name: "候选", color: "" },
    ],
  },
  position: 1,
  archived: false,
  created_at: "",
  updated_at: "",
};
const CONFIRMER_PROPERTY: IssueProperty = {
  id: "prop-confirmer",
  workspace_id: "ws-1",
  name: "确认人",
  type: "select",
  config: { options: [{ id: "opt-customer", name: "客户", color: "" }] },
  position: 2,
  archived: false,
  created_at: "",
  updated_at: "",
};

function requirement(
  overrides: Partial<WorkbenchRequirement> & { properties?: Record<string, string> } = {},
): WorkbenchRequirement {
  return {
    id: "MULT-101",
    issueId: "issue-1",
    projectId: "p1",
    title: "支持门店退换货",
    group: "human",
    statusKey: "station_1",
    status: "需求调研",
    priority: "期望",
    specStatus: "clarifying",
    openQuestions: 0,
    slices: { done: 0, total: 1 },
    todos: [],
    updatedAt: "2026-12-20T00:00:00Z",
    ...overrides,
  } as WorkbenchRequirement;
}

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
    materials: [],
    knowledge: [
      category("business_rule", "业务规则", "BR", [
        {
          id: "BR-001",
          title: "退换货规则",
          content: "7 天内可退",
          source: "MAT-001",
          related_requirements: [],
          status: "已确认",
          source_material_ids: ["MAT-001"],
          line: 3,
          issues: [],
        },
      ]),
      category("business_process", "业务流程", "BP", []),
      category("business_term", "业务术语", "TM", []),
      category("role_responsibility", "角色与职责", "RL", []),
      category("pain_goal", "业务痛点与目标", "PN", []),
      category("open_question", "待确认问题", "OQ", []),
    ],
    stage_docs: [
      {
        doc_id: "doc-prd-1",
        doc_title: "PRD - 支持门店退换货",
        revision: 4,
        category: "PRD",
        project: "项目一",
        related_requirements: ["MULT-101"],
        version_note: "待审 · v4",
        source_knowledge_ids: ["BR-001"],
        issues: [],
      },
      {
        doc_id: "doc-prd-2",
        doc_title: "PRD - 门店调拨",
        revision: 2,
        category: "PRD",
        project: "项目一",
        related_requirements: ["MULT-102"],
        version_note: "待审 · v2",
        source_knowledge_ids: [],
        issues: [],
      },
      {
        doc_id: "doc-report-1",
        doc_title: "调研成稿 - 项目一",
        revision: 1,
        category: "调研成稿",
        project: "项目一",
        related_requirements: [],
        version_note: "AI 草稿 · v1",
        source_knowledge_ids: [],
        issues: [],
      },
    ],
    archive_docs: [],
    validation_issues: [],
    ...overrides,
  };
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof RequirementSpecPanel>> = {}) {
  const onRequestGenerate = vi.fn();
  const onOpenRequirementDoc = vi.fn();
  const onGoRequirements = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const catalog = parseKnowledgeBase(catalogRaw());
  const view = render(
    <QueryClientProvider client={client}>
      <RequirementSpecPanel
        projectName="项目一"
        requirements={[
          requirement({
            id: "MULT-101",
            issueId: "issue-1",
            properties: { "prop-state": "opt-confirmed", "prop-confirmer": "opt-customer" },
          }),
          requirement({
            id: "MULT-102",
            issueId: "issue-2",
            title: "门店调拨",
            properties: { "prop-state": "opt-pending" },
          }),
        ]}
        definitions={[STATE_PROPERTY, CONFIRMER_PROPERTY]}
        catalog={catalog}
        onRequestGenerate={onRequestGenerate}
        onOpenRequirementDoc={onOpenRequirementDoc}
        onGoRequirements={onGoRequirements}
        {...overrides}
      />
    </QueryClientProvider>,
  );
  return { ...view, onRequestGenerate, onOpenRequirementDoc, onGoRequirements };
}

afterEach(() => {
  cleanup();
  mocks.timelines.clear();
  mocks.docs.clear();
});

describe("RequirementSpecPanel", () => {
  it("summarises the deliverable header and summary card", async () => {
    mocks.docs.set("doc-prd-1", {
      id: "doc-prd-1",
      title: "PRD - 支持门店退换货",
      revision: 4,
      updatedAt: "2026-12-20T10:05:00Z",
      content: "- 负责人：张敏\n\n## 正文\n",
    });
    const onRequestGenerate = vi.fn();
    renderPanel({ onRequestGenerate });
    const root = document.querySelector("[data-research-deliverable-spec]") as HTMLElement;
    expect(root).toBeTruthy();
    expect(root.textContent).toContain("交付物");
    expect(root.textContent).toContain("2 份");
    expect(root.textContent).toContain(RESEARCH_COPY.requirementSpec.hint);
    expect(document.querySelector("[data-spec-confirmed-count]")?.textContent).toContain(
      "已确认 1 条 / 项目需求 2 条",
    );
    expect(root.textContent).toContain("待确认 1 条");
    expect(root.textContent).toContain("知识条目 1（已确认 1）");
    expect(document.querySelector('[data-spec-confirmed-item="MULT-101"]')?.textContent).toContain(
      "支持门店退换货",
    );
    expect(document.querySelector('[data-spec-confirmed-item="MULT-102"]')).toBeNull();

    const card = document.querySelector("[data-spec-card]") as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.getAttribute("data-spec-card-doc")).toBe("doc-prd-1");
    expect(card.getAttribute("data-spec-card-signing")).toBe("unknown");
    expect(card.textContent).toContain("需求规格说明书（项目一）");
    expect(card.textContent).toContain(RESEARCH_COPY.requirementSpec.cardPendingSign);
    await waitFor(() =>
      expect(card.querySelector("[data-spec-card-meta]")?.textContent).toContain("负责人 张敏"),
    );
    expect(card.querySelector("[data-spec-card-meta]")?.textContent).toContain(
      "v4 · 覆盖需求 1 条（已确认 1）",
    );
    expect(card.querySelector("[data-spec-card-meta]")?.textContent).toContain("最近更新");
    expect(card.querySelector("[data-spec-card-source]")?.textContent).toBe(
      "来源：MULT-101 · 证据回链 1 条",
    );

    // Only PRD docs are listed, newest revision first.
    const docs = Array.from(document.querySelectorAll("[data-spec-doc]"));
    expect(docs.map((node) => node.getAttribute("data-spec-doc"))).toEqual([
      "doc-prd-1",
      "doc-prd-2",
    ]);
    expect(docs[0]?.textContent).toContain("PRD - 支持门店退换货");
    expect(docs[0]?.textContent).toContain("v4");
    expect(docs[0]?.querySelector("[data-spec-doc-related]")?.textContent).toContain("MULT-101");

    fireEvent.click(document.querySelector("[data-spec-generate]") as HTMLElement);
    expect(onRequestGenerate).toHaveBeenCalledTimes(1);
  });

  it("opens the generate dialog and runs card actions", async () => {
    const onRequestGenerate = vi.fn();
    const onOpenRequirementDoc = vi.fn();
    renderPanel({ onRequestGenerate, onOpenRequirementDoc });

    fireEvent.click(document.querySelector("[data-spec-generate]") as HTMLElement);
    expect(onRequestGenerate).toHaveBeenCalledTimes(1);

    fireEvent.click(document.querySelector("[data-spec-update-doc]") as HTMLElement);
    expect(onRequestGenerate).toHaveBeenLastCalledWith(["MULT-101"]);

    fireEvent.click(document.querySelector("[data-spec-card-open-doc]") as HTMLElement);
    expect(onOpenRequirementDoc).toHaveBeenLastCalledWith("MULT-101", "standard");

    fireEvent.click(document.querySelector('[data-spec-open-doc="doc-prd-1"]') as HTMLElement);
    expect(onOpenRequirementDoc).toHaveBeenLastCalledWith("MULT-101", "standard");
  });

  it("shows the empty state without fabricating version or signing data", () => {
    const onRequestGenerate = vi.fn();
    renderPanel({
      catalog: parseKnowledgeBase(catalogRaw({ stage_docs: [] })),
      onRequestGenerate,
    });
    expect(document.querySelector("[data-spec-card]")).toBeNull();
    const empty = document.querySelector("[data-spec-card-empty]") as HTMLElement;
    expect(empty).toBeTruthy();
    expect(empty.textContent).toContain(RESEARCH_COPY.requirementSpec.docsEmpty);
    fireEvent.click(document.querySelector("[data-spec-empty-generate]") as HTMLElement);
    expect(onRequestGenerate).toHaveBeenCalledTimes(1);
  });

  it("keeps generation enabled when only pending-confirmation requirements exist", () => {
    const onRequestGenerate = vi.fn();
    renderPanel({
      requirements: [requirement({ properties: { "prop-state": "opt-pending" } })],
      onRequestGenerate,
    });
    const button = document.querySelector("[data-spec-generate]") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onRequestGenerate).toHaveBeenCalledTimes(1);
  });

  it("disables generation when no requirement is selectable", () => {
    const onRequestGenerate = vi.fn();
    renderPanel({
      requirements: [requirement({ properties: { "prop-state": "opt-candidate" } })],
      onRequestGenerate,
    });
    const button = document.querySelector("[data-spec-generate]") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(document.querySelector("[data-spec-confirmed]")?.textContent).toContain(
      RESEARCH_COPY.requirementSpec.confirmedEmpty,
    );
    fireEvent.click(button);
    expect(onRequestGenerate).not.toHaveBeenCalled();
  });

  it("degrades when the requirement state property is not initialised", () => {
    renderPanel({ definitions: [] });
    const root = document.querySelector("[data-research-deliverable-spec]") as HTMLElement;
    expect(root.textContent).toContain(RESEARCH_COPY.requirementSpec.propertiesNotReady);
    expect((document.querySelector("[data-spec-generate]") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows signed, pending and unknown signing states from the gate_3 timeline", async () => {
    mocks.timelines.set("issue-1", [
      {
        type: "comment",
        content: "/note\n<!-- pipeline:gate gate=gate_3 -->\n\n人工门禁已通过。",
        created_at: "2026-12-24T08:00:00Z",
        actor_type: "member",
        actor_id: "u1",
        actor_name: "张敏",
      },
    ]);
    mocks.timelines.set("issue-2", [
      {
        type: "comment",
        content: "/note\n<!-- pipeline:gate gate=gate_2 -->",
        created_at: "2026-12-23T08:00:00Z",
        actor_type: "member",
        actor_id: "u2",
      },
    ]);
    renderPanel({
      requirements: [
        requirement({
          id: "MULT-101",
          issueId: "issue-1",
          properties: { "prop-state": "opt-confirmed" },
        }),
        requirement({
          id: "MULT-102",
          issueId: "issue-2",
          title: "门店调拨",
          properties: { "prop-state": "opt-scheduled" },
        }),
      ],
    });

    await waitFor(() =>
      expect(
        document.querySelector('[data-spec-doc="doc-prd-1"]')?.getAttribute("data-spec-doc-signed"),
      ).toBe("true"),
    );
    const signed = document.querySelector('[data-spec-doc="doc-prd-1"]') as HTMLElement;
    expect(signed.textContent).toContain(RESEARCH_COPY.requirementSpec.signed);
    expect(signed.textContent).toContain("张敏");

    await waitFor(() =>
      expect(
        document.querySelector("[data-spec-card]")?.getAttribute("data-spec-card-signing"),
      ).toBe("true"),
    );
    expect(document.querySelector("[data-spec-card]")?.textContent).toContain(
      RESEARCH_COPY.requirementSpec.cardSigned,
    );

    await waitFor(() =>
      expect(
        document.querySelector('[data-spec-doc="doc-prd-2"]')?.getAttribute("data-spec-doc-signed"),
      ).toBe("false"),
    );
    expect(document.querySelector('[data-spec-doc="doc-prd-2"]')?.textContent).toContain(
      RESEARCH_COPY.requirementSpec.pendingSign,
    );
  });

  it("shows unknown signing when a PRD has no related requirement", async () => {
    renderPanel({
      catalog: parseKnowledgeBase(
        catalogRaw({
          stage_docs: [
            {
              doc_id: "doc-prd-3",
              doc_title: "PRD - 无关联",
              revision: 1,
              category: "PRD",
              project: "项目一",
              related_requirements: [],
              version_note: "待审 · v1",
              source_knowledge_ids: [],
              issues: [],
            },
          ],
        }),
      ),
    });
    await waitFor(() =>
      expect(
        document.querySelector('[data-spec-doc="doc-prd-3"]')?.getAttribute("data-spec-doc-signed"),
      ).toBe("unknown"),
    );
    expect(document.querySelector('[data-spec-doc="doc-prd-3"]')?.textContent).toContain(
      RESEARCH_COPY.requirementSpec.unknownSign,
    );
    expect(document.querySelector("[data-spec-card]")?.getAttribute("data-spec-card-signing")).toBe(
      "unknown",
    );
  });
});
