// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { splitSuggestionsComment, type AnalysisAssistantSuggestion } from "./analysis-model";
import type { WorkbenchRequirement } from "../workbench-model";
import type { DocsCatalog } from "./model";

const mocks = vi.hoisted(() => ({
  timeline: [] as { type: string; content?: string; created_at?: string }[],
  description: "",
  createComment: vi.fn(),
  createSplitChildren: vi.fn(),
}));

vi.mock("@multica/core/issues", () => ({
  issueTimelineOptions: (issueId: string) => ({
    queryKey: ["timeline", issueId],
    queryFn: async () => mocks.timeline,
  }),
  issueDetailOptions: (wsId: string, issueId: string) => ({
    queryKey: ["detail", wsId, issueId],
    queryFn: async () => ({ description: mocks.description }),
  }),
  useCreateComment: () => ({ mutateAsync: mocks.createComment }),
}));

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  createSplitChildren: (...args: unknown[]) => mocks.createSplitChildren(...args),
}));

import { DocsSplitArtifactPanel } from "./docs-split-artifact-panel";

const REQUIREMENT: WorkbenchRequirement = {
  id: "REQ-0241",
  issueId: "issue-REQ-0241",
  title: "智能体任务工作区可视化",
  status: "in_progress",
  statusKey: "in_progress",
  stage: "docs",
} as unknown as WorkbenchRequirement;

const CATALOG = {
  projectId: "p1",
  projectName: "项目",
  rootFolderTitle: "文档",
  exists: true,
  tree: { id: "root", title: "文档", children: [] },
  materials: [
    { docId: "doc-m1", docTitle: "调研纪要", materialId: "M-001", name: "调研纪要", status: "已处理" },
  ],
  knowledge: [],
  stageDocs: [],
  validationIssues: [],
} as unknown as DocsCatalog;

function suggestions(overrides: Partial<AnalysisAssistantSuggestion> = {}): AnalysisAssistantSuggestion {
  return {
    scopeDraft: [],
    exclusionDraft: [],
    oqSuggestions: [],
    knowledgeSuggestions: [],
    splitSuggestions: [
      {
        title: "阶段进度入口",
        level: "L1",
        feature: "工作过程可视化",
        scope: "任务阶段进度入口，默认收起可展开",
        exclusions: [],
        independentAcceptance: true,
        independentDelivery: true,
        affectedQualityAttributes: [],
        sources: ["M-001"],
      },
      {
        title: "日志按需展开",
        level: "L1",
        feature: "工作过程可视化",
        scope: "任务阶段进度日志按需展开，默认收起可展开",
        exclusions: [],
        independentAcceptance: false,
        independentDelivery: false,
        affectedQualityAttributes: [],
        sources: ["M-001"],
      },
      {
        title: "待介入标签",
        level: "L1",
        feature: "人工介入高亮",
        scope: "文字加图标表达",
        exclusions: [],
        independentAcceptance: false,
        independentDelivery: false,
        affectedQualityAttributes: [],
        sources: [],
      },
    ],
    ...overrides,
  };
}

function renderPanel(input: {
  suggestion?: AnalysisAssistantSuggestion | null;
  catalog?: DocsCatalog | null;
} = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <DocsSplitArtifactPanel
        wsId="ws-1"
        requirement={REQUIREMENT}
        catalog={input.catalog === undefined ? CATALOG : input.catalog}
        suggestions={input.suggestion === undefined ? suggestions() : input.suggestion}
        onChanged={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

const CATALOG_WITH_KNOWLEDGE = {
  ...CATALOG,
  knowledge: [
    {
      key: "biz",
      title: "业务知识",
      prefix: "BIZ",
      entries: [
        { id: "BIZ-001", title: "进度展示规则", content: "入口默认收起", status: "已确认", source: "", relatedRequirements: ["REQ-0241"] },
      ],
    },
  ],
} as unknown as DocsCatalog;

beforeEach(() => {
  mocks.timeline = [];
  mocks.description = "";
  mocks.createComment.mockReset();
  mocks.createComment.mockResolvedValue({});
  mocks.createSplitChildren.mockReset();
  mocks.createSplitChildren.mockResolvedValue({
    issueId: "issue-REQ-0241",
    created: [{ id: "c1", title: "阶段进度入口", status: "todo" }],
  });
});

afterEach(() => cleanup());

describe("VTX-341 split suggestion artifact panel", () => {
  it("renders the Feature → Story tree from AI suggestions and locates a missing source", async () => {
    const { container } = renderPanel();
    await waitFor(() =>
      expect(container.querySelectorAll("[data-split-story]").length).toBe(3),
    );
    expect(container.querySelector("[data-split-artifact-title]")?.textContent).toContain(
      "拆分建议 · 智能体任务工作区可视化",
    );
    expect(container.querySelector("[data-split-artifact-summary]")?.textContent).toContain(
      "2 个 Feature · 3 个 Story",
    );
    expect(
      container.querySelector('[data-split-feature-toggle="F1"]')?.getAttribute("aria-expanded"),
    ).toBe("true");
    fireEvent.click(container.querySelector('[data-split-feature-toggle="F1"]') as HTMLElement);
    expect(container.querySelector('[data-split-feature="F1"]')?.getAttribute("data-split-feature-collapsed")).toBe("true");

    // S3 has no source: the precheck points at it and 补齐来源 selects it.
    const fix = container.querySelector('[data-split-precheck-fix="S3"]') as HTMLElement;
    expect(fix.textContent).toContain("补齐来源");
    expect(container.querySelector('[data-split-precheck-item="S3:missing"]')?.textContent).toContain(
      "S3 缺少可追溯来源",
    );
    fireEvent.click(fix);
    expect(container.querySelector("[data-split-story-detail]")?.getAttribute("data-split-story-detail")).toBe("S3");
    expect(container.querySelector('[data-split-story-detail="S3"] [data-split-story-scope]')?.textContent).toContain(
      "文字加图标表达",
    );
  });

  it("surfaces the overlapping pair as a pending decision and merges on choose", async () => {
    const { container } = renderPanel();
    const decision = await waitFor(() => {
      const found = container.querySelector("[data-split-decision]") as HTMLElement | null;
      if (!found) throw new Error("decision missing");
      return found;
    });
    expect(decision.textContent).toContain("日志按需展开");
    expect(decision.textContent).toContain("并入");
    const acceptBefore = container.querySelector("[data-split-accept]") as HTMLButtonElement;
    expect(acceptBefore.disabled).toBe(true);

    fireEvent.click(container.querySelector("[data-split-decision-merge]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector('[data-split-story="S2"] [data-split-story-status="merged"]')).toBeTruthy(),
    );
    // The merged source stays as a read-only placeholder row.
    expect(container.querySelectorAll("[data-split-story]").length).toBe(3);
    expect(container.querySelector("[data-split-decision]")).toBeNull();
    expect(container.querySelector('[data-split-story="S1"]')?.textContent).toContain("阶段进度入口");
    expect(container.querySelector('[data-split-story="S2"]')?.textContent).toContain("日志按需展开");
    expect(container.querySelector("[data-split-artifact-summary]")?.textContent).toContain(
      "2 个 Feature · 2 个 Story",
    );
    fireEvent.click(container.querySelector('[data-split-story-select="S2"]') as HTMLElement);
    const detail = container.querySelector('[data-split-story-detail="S2"]') as HTMLElement;
    expect(detail.querySelector("[data-split-story-detail-status]")?.textContent).toBe("已并入");
    expect(detail.querySelector("[data-split-story-merged]")?.textContent).toContain("已并入 S1");
    expect(detail.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("accepts only after precheck and decisions, writes the confirmation record, then creates L1 children", async () => {
    const { container } = renderPanel();
    await waitFor(() => expect(container.querySelectorAll("[data-split-story]").length).toBe(3));
    // Settle the decision (keep independent) and fix S3's missing source.
    fireEvent.click(container.querySelector("[data-split-decision-keep]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-split-decision]")).toBeNull());
    fireEvent.click(container.querySelector('[data-split-precheck-fix="S3"]') as HTMLElement);
    fireEvent.click(
      container.querySelector('[data-split-story-detail="S3"] input[type="checkbox"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector("[data-split-precheck-state]")?.getAttribute("data-split-precheck-state")).toBe("passed"),
    );
    const accept = container.querySelector("[data-split-accept]") as HTMLButtonElement;
    expect(accept.disabled).toBe(false);
    expect((container.querySelector("[data-split-create-children]") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(accept);
    await waitFor(() => expect(mocks.createComment).toHaveBeenCalledTimes(2));
    const content = String(mocks.createComment.mock.calls[0]?.[0]?.content);
    expect(content).toContain("<!-- analysis:split requirement=REQ-0241 confirmed=true -->");
    expect(content).toContain("阶段进度入口");
    expect(content).toContain("分组：工作过程可视化");
    const snapshot = String(mocks.createComment.mock.calls[1]?.[0]?.content);
    expect(snapshot).toContain("<!-- analysis:split-draft requirement=REQ-0241 state=confirmed -->");
    expect(snapshot).toContain('"feature":"工作过程可视化"');
  });

  it("creates L1 children once the split is confirmed on the timeline", async () => {
    mocks.timeline = [
      {
        type: "comment",
        content:
          "/note\n<!-- analysis:split requirement=REQ-0241 confirmed=true -->\nL0→L1 拆分清单已由人工确认：",
        created_at: "2026-12-24T13:00:00Z",
      },
    ];
    const { container } = renderPanel();
    const create = await waitFor(() => {
      const found = container.querySelector("[data-split-create-children]") as HTMLButtonElement | null;
      if (!found || found.disabled) throw new Error("create not ready");
      return found;
    });
    expect(container.querySelector("[data-split-artifact-status]")?.textContent).toContain("已确认");
    fireEvent.click(create);
    await waitFor(() => expect(mocks.createSplitChildren).toHaveBeenCalledTimes(1));
    expect(mocks.createSplitChildren.mock.calls[0]?.[0]).toMatchObject({
      issueId: "issue-REQ-0241",
      children: expect.arrayContaining([
        expect.objectContaining({ title: "阶段进度入口", sources: ["M-001"] }),
      ]),
    });
    await waitFor(() =>
      expect(container.querySelector("[data-split-notice]")?.textContent).toContain(
        "已创建 1 个 L1 子 Issue",
      ),
    );
  });

  it("keeps the manual path working without AI suggestions", async () => {
    const { container } = renderPanel({ suggestion: null });
    await waitFor(() =>
      expect(container.querySelector("[data-split-artifact-empty]")).toBeTruthy(),
    );
    fireEvent.click(container.querySelector("[data-split-add]") as HTMLElement);
    fireEvent.click(container.querySelector("[data-split-add-submit]") as HTMLElement);
    expect(container.querySelector("[data-split-add-error]")?.textContent).toContain(
      "请填写拆分项标题",
    );
    fireEvent.change(container.querySelector("[data-split-add-title]") as HTMLElement, {
      target: { value: "手动拆分项" },
    });
    fireEvent.change(container.querySelector("[data-split-add-feature]") as HTMLElement, {
      target: { value: "人工介入高亮" },
    });
    fireEvent.click(container.querySelector("[data-split-add-submit]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelectorAll("[data-split-story]").length).toBe(1),
    );
    expect(container.querySelector("[data-split-feature]")?.textContent).toContain("人工介入高亮");
    // Manual items still need a source before the split can be accepted.
    expect((container.querySelector("[data-split-accept]") as HTMLButtonElement).disabled).toBe(true);
  });

  it("counts knowledge-entry sources as valid and offers them in the source picker", async () => {
    mocks.description = [
      "支持导出列表。",
      "",
      "## 来源追溯",
      "",
      "- 来源：内部",
      "- 素材：M-001",
      "- 知识条目：BIZ-001",
    ].join("\n");
    const mixed = suggestions();
    const base = mixed.splitSuggestions?.[0];
    if (!base) throw new Error("missing split suggestion fixture");
    mixed.splitSuggestions = [
      {
        ...base,
        title: "知识来源拆分项",
        scope: "仅依赖知识条目的说明",
        sources: ["BIZ-001"],
      },
      {
        ...base,
        title: "混合来源拆分项",
        feature: "混合来源",
        scope: "素材与知识条目同时引用",
        sources: ["M-001", "BIZ-001"],
      },
    ];
    const { container } = renderPanel({
      suggestion: mixed,
      catalog: CATALOG_WITH_KNOWLEDGE,
    });
    await waitFor(() =>
      expect(container.querySelectorAll("[data-split-story]").length).toBe(2),
    );
    expect(
      container.querySelector("[data-split-precheck-state]")?.getAttribute("data-split-precheck-state"),
    ).toBe("passed");
    expect(container.querySelector("[data-split-precheck-item]")).toBeNull();
    fireEvent.click(container.querySelector('[data-split-story-select="S1"]') as HTMLElement);
    const picker = container.querySelector('[data-split-story-detail="S1"]') as HTMLElement;
    expect(picker.textContent).toContain("BIZ-001");
    expect(picker.textContent).toContain("进度展示规则");
  });

  it("keeps Feature → Story grouping after saving a draft and reopening", async () => {
    const first = renderPanel();
    await waitFor(() =>
      expect(first.container.querySelectorAll("[data-split-story]").length).toBe(3),
    );
    fireEvent.click(first.container.querySelector("[data-split-save-draft]") as HTMLElement);
    await waitFor(() => expect(mocks.createComment).toHaveBeenCalledTimes(1));
    const saved = String(mocks.createComment.mock.calls[0]?.[0]?.content);
    expect(saved).toContain('"feature":"工作过程可视化"');
    first.unmount();

    mocks.createComment.mockReset();
    mocks.timeline = [{ type: "comment", content: saved, created_at: "2026-12-24T13:00:00Z" }];
    const { container } = renderPanel({ suggestion: null, catalog: CATALOG });
    await waitFor(() =>
      expect(container.querySelectorAll("[data-split-feature]").length).toBe(2),
    );
    expect(container.querySelector('[data-split-feature="F1"]')?.textContent).toContain(
      "工作过程可视化",
    );
    expect(container.querySelector('[data-split-feature="F2"]')?.textContent).toContain(
      "人工介入高亮",
    );
    expect(container.querySelectorAll("[data-split-story]").length).toBe(3);
  });

  it("restores the confirmed list from saved comments and keeps the count in step", async () => {
    const first = renderPanel();
    await waitFor(() =>
      expect(first.container.querySelectorAll("[data-split-story]").length).toBe(3),
    );
    fireEvent.click(first.container.querySelector("[data-split-decision-keep]") as HTMLElement);
    await waitFor(() => expect(first.container.querySelector("[data-split-decision]")).toBeNull());
    fireEvent.click(first.container.querySelector('[data-split-precheck-fix="S3"]') as HTMLElement);
    fireEvent.click(
      first.container.querySelector('[data-split-story-detail="S3"] input[type="checkbox"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(
        first.container.querySelector("[data-split-precheck-state]")?.getAttribute("data-split-precheck-state"),
      ).toBe("passed"),
    );
    fireEvent.click(first.container.querySelector("[data-split-accept]") as HTMLElement);
    await waitFor(() => expect(mocks.createComment).toHaveBeenCalledTimes(2));
    const saved = mocks.createComment.mock.calls.map((call) => String(call[0]?.content));
    first.unmount();

    mocks.createComment.mockReset();
    mocks.timeline = saved.map((content, index) => ({
      type: "comment",
      content,
      created_at: `2026-12-24T13:0${index}:00Z`,
    }));
    const { container } = renderPanel({ suggestion: null, catalog: CATALOG });
    await waitFor(() =>
      expect(container.querySelectorAll("[data-split-story]").length).toBe(3),
    );
    expect(container.querySelector("[data-split-artifact-status]")?.textContent).toContain("已确认");
    expect(container.querySelector("[data-split-feature]")?.textContent).toContain("工作过程可视化");
    const create = container.querySelector("[data-split-create-children]") as HTMLButtonElement;
    expect(create.textContent).toContain("创建 3 个 L1 子 Issue");
    expect(create.disabled).toBe(false);
  });

  it("recovers stories from a confirmed split record written without a snapshot", async () => {
    const content = [
      "/note",
      "<!-- analysis:split requirement=REQ-0241 confirmed=true -->",
      "",
      "L0→L1 拆分清单已由人工确认：",
      "",
      "- 范围：待补充",
      "- 排除项：无",
      "- L1 子项：",
      "  - 阶段进度入口（分组：工作过程可视化；范围：任务阶段进度入口；受影响质量属性：功能性；来源：M-001、BIZ-001）",
      "  - 日志按需展开（分组：工作过程可视化；范围：日志按需展开；来源：M-001）",
    ].join("\n");
    mocks.timeline = [{ type: "comment", content, created_at: "2026-12-24T13:00:00Z" }];
    const { container } = renderPanel({ suggestion: null, catalog: CATALOG_WITH_KNOWLEDGE });
    await waitFor(() =>
      expect(container.querySelectorAll("[data-split-story]").length).toBe(2),
    );
    expect(container.querySelector("[data-split-feature]")?.textContent).toContain("工作过程可视化");
    expect(container.querySelector("[data-split-artifact-summary]")?.textContent).toContain(
      "2 个 Story",
    );
    expect(container.querySelector("[data-split-precheck-state]")?.getAttribute("data-split-precheck-state")).toBe("passed");
  });

  it("disables creating children when the confirmed list is empty", async () => {
    mocks.timeline = [
      {
        type: "comment",
        content:
          "/note\n<!-- analysis:split requirement=REQ-0241 confirmed=true -->\nL0→L1 拆分清单已由人工确认：",
        created_at: "2026-12-24T13:00:00Z",
      },
    ];
    const { container } = renderPanel({ suggestion: null });
    await waitFor(() =>
      expect(container.querySelector("[data-split-artifact-status]")?.textContent).toContain("已确认"),
    );
    const create = container.querySelector("[data-split-create-children]") as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(create.textContent).toContain("创建 0 个 L1 子 Issue");
  });

  it("recovers title, group, scope and sources when a confirmed record contains full-width parentheses and semicolons", async () => {
    const content = [
      "/note",
      "<!-- analysis:split requirement=REQ-0241 confirmed=true -->",
      "",
      "L0→L1 拆分清单已由人工确认：",
      "",
      "- 范围：待补充",
      "- 排除项：无",
      "- L1 子项：",
      "  - 阶段进度入口（分组：工作过程可视化；范围：导出列表（含筛选）；仅当前项目；来源：M-001、BIZ-001）",
    ].join("\n");
    mocks.timeline = [{ type: "comment", content, created_at: "2026-12-24T13:00:00Z" }];
    const { container } = renderPanel({ suggestion: null, catalog: CATALOG_WITH_KNOWLEDGE });
    await waitFor(() =>
      expect(container.querySelectorAll("[data-split-story]").length).toBe(1),
    );
    expect(container.querySelector('[data-split-story="S1"]')?.textContent).toContain("阶段进度入口");
    expect(container.querySelector("[data-split-feature]")?.textContent).toContain("工作过程可视化");
    expect(container.querySelector("[data-split-precheck-state]")?.getAttribute("data-split-precheck-state")).toBe("passed");
    fireEvent.click(container.querySelector('[data-split-story-select="S1"]') as HTMLElement);
    const detail = container.querySelector('[data-split-story-detail="S1"]') as HTMLElement;
    expect(detail.querySelector("[data-split-story-scope]")?.textContent).toContain(
      "导出列表（含筛选）；仅当前项目",
    );
    expect(detail.querySelector("[data-split-story-sources]")?.textContent).toContain("BIZ-001");
  });

  it("renders real Story acceptance, status badges and the decisions hint without a hardcoded version", async () => {
    const { container } = renderPanel();
    await waitFor(() => expect(container.querySelectorAll("[data-split-story]").length).toBe(3));
    // No real split record yet: neither version nor PRD source is rendered.
    expect(container.querySelector("[data-split-artifact-version]")).toBeNull();
    expect(container.querySelector("[data-split-artifact-source]")).toBeNull();
    expect(container.textContent).not.toContain("v1");

    const firstRow = container.querySelector('[data-split-story="S1"]') as HTMLElement;
    expect(firstRow.querySelector("[data-split-story-acceptance]")?.textContent).toBe(
      "验收：可独立验收、可独立交付",
    );
    expect(firstRow.querySelector("[data-split-story-status]")?.getAttribute("data-split-story-status-value")).toBe(
      "pending",
    );
    const thirdRow = container.querySelector('[data-split-story="S3"]') as HTMLElement;
    expect(thirdRow.querySelector("[data-split-story-acceptance]")?.textContent).toBe(
      "验收：待补充验收口径",
    );
    expect(thirdRow.querySelector("[data-split-story-status]")?.getAttribute("data-split-story-status-value")).toBe(
      "accepted",
    );
    fireEvent.click(container.querySelector('[data-split-story-select="S3"]') as HTMLElement);
    expect(
      container.querySelector('[data-split-story-detail="S3"] [data-split-story-detail-status]')?.textContent,
    ).toBe("已接受");

    expect(container.querySelector("[data-split-decisions-hint]")?.textContent).toContain(
      "不会写入待我拍板",
    );
    expect(container.querySelector("[data-split-decisions-hint]")?.textContent).toContain(
      "AI 不会越过确认自动定稿",
    );
  });

  it("shows the PRD source revision when the requirement has a PRD stage doc", async () => {
    const catalog = {
      ...CATALOG,
      stageDocs: [
        {
          docId: "doc-prd",
          docTitle: "PRD · 智能体任务工作区可视化",
          revision: 3,
          category: "PRD",
          project: "项目",
          relatedRequirements: ["REQ-0241"],
          versionNote: "",
          sourceKnowledgeIds: [],
          issues: [],
        },
      ],
    } as unknown as DocsCatalog;
    const { container } = renderPanel({ catalog });
    await waitFor(() => expect(container.querySelectorAll("[data-split-story]").length).toBe(3));
    expect(container.querySelector("[data-split-artifact-source]")?.textContent).toBe("来源：PRD v3");
  });

  it("shows the real split version from saved drafts and accepted records", async () => {
    mocks.createComment.mockImplementation(async (input: { content: string }) => {
      mocks.timeline = [
        ...mocks.timeline,
        {
          type: "comment",
          content: input.content,
          created_at: `2026-12-24T13:${String(mocks.timeline.length).padStart(2, "0")}:00Z`,
        },
      ];
      return {};
    });
    const { container } = renderPanel();
    await waitFor(() => expect(container.querySelectorAll("[data-split-story]").length).toBe(3));
    expect(container.querySelector("[data-split-artifact-version]")).toBeNull();
    fireEvent.click(container.querySelector("[data-split-save-draft]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-split-artifact-version]")?.textContent).toBe("v1"),
    );

    fireEvent.click(container.querySelector("[data-split-decision-keep]") as HTMLElement);
    await waitFor(() => expect(container.querySelector("[data-split-decision]")).toBeNull());
    fireEvent.click(container.querySelector('[data-split-precheck-fix="S3"]') as HTMLElement);
    fireEvent.click(
      container.querySelector('[data-split-story-detail="S3"] input[type="checkbox"]') as HTMLElement,
    );
    await waitFor(() =>
      expect(container.querySelector("[data-split-precheck-state]")?.getAttribute("data-split-precheck-state")).toBe("passed"),
    );
    fireEvent.click(container.querySelector("[data-split-accept]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-split-artifact-status]")?.textContent).toContain("已确认"),
    );
    expect(container.querySelector("[data-split-artifact-version]")?.textContent).toBe("v1");

    fireEvent.click(container.querySelector("[data-split-save-draft]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector("[data-split-artifact-version]")?.textContent).toBe("v2"),
    );
  });

  it("shows splitProblems and a rejected empty state instead of silent empty suggestions", async () => {
    const { container } = renderPanel({
      suggestion: {
        scopeDraft: [],
        exclusionDraft: [],
        oqSuggestions: [],
        knowledgeSuggestions: [],
        splitProblems: [
          "拆分建议：L1「审核入口」的受影响质量属性「可维护性」不在 L0 NFR 六项内",
        ],
      },
    });
    await waitFor(() => expect(container.querySelector("[data-split-problems]")).toBeTruthy());
    expect(container.querySelector("[data-split-problems]")?.textContent).toContain(
      "AI 拆分建议未通过校验（1 条）",
    );
    expect(
      container.querySelector('[data-split-problem-index="0"]')?.textContent,
    ).toContain("可维护性");
    const empty = await waitFor(() => {
      const found = container.querySelector("[data-split-artifact-empty]");
      if (!found) throw new Error("rejected empty state missing");
      return found;
    });
    expect(empty.textContent).toContain("AI 返回的拆分建议均被校验拒绝");
    expect(empty.textContent).not.toContain("暂无 AI 拆分建议");
  });

  it("does not report a zero-story precheck as passed", async () => {
    const { container } = renderPanel({ suggestion: null });
    await waitFor(() => expect(container.querySelector("[data-split-artifact-empty]")).toBeTruthy());
    await waitFor(() =>
      expect(
        container.querySelector("[data-split-precheck-state]")?.getAttribute("data-split-precheck-state"),
      ).toBe("empty"),
    );
    const badge = container.querySelector("[data-split-precheck-state]");
    expect(badge?.textContent).toBe("待生成拆分项");
    expect(container.querySelector("[data-split-precheck]")?.textContent).not.toContain("已通过");
  });

  it("restores the latest AI split suggestions and problems from the timeline", async () => {
    mocks.timeline = [
      {
        type: "comment",
        created_at: "2026-12-28T11:00:00Z",
        content: splitSuggestionsComment("REQ-0241", "task-1", {
          splitSuggestions: [
            {
              title: "恢复的拆分项",
              level: "L1",
              feature: "工作过程可视化",
              scope: "重新进入后恢复的说明",
              exclusions: [],
              independentAcceptance: true,
              independentDelivery: true,
              affectedQualityAttributes: ["功能性"],
              sources: ["M-001"],
            },
          ],
          splitProblems: ["拆分建议：L1「被拒项」缺少可追溯来源"],
        }),
      },
    ];
    const { container } = renderPanel({ suggestion: null });
    await waitFor(() =>
      expect(container.querySelectorAll("[data-split-story]").length).toBe(1),
    );
    expect(container.querySelector("[data-split-story]")?.textContent).toContain("恢复的拆分项");
    expect(container.querySelector("[data-split-problems]")?.textContent).toContain("被拒项");
  });
});
