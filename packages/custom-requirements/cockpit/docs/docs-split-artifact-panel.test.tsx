// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AnalysisAssistantSuggestion } from "./analysis-model";
import type { WorkbenchRequirement } from "../workbench-model";
import type { DocsCatalog } from "./model";

const mocks = vi.hoisted(() => ({
  timeline: [] as { type: string; content?: string; created_at?: string }[],
  createComment: vi.fn(),
  createSplitChildren: vi.fn(),
}));

vi.mock("@multica/core/issues", () => ({
  issueTimelineOptions: (issueId: string) => ({
    queryKey: ["timeline", issueId],
    queryFn: async () => mocks.timeline,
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
        requirement={REQUIREMENT}
        catalog={input.catalog === undefined ? CATALOG : input.catalog}
        suggestions={input.suggestion === undefined ? suggestions() : input.suggestion}
        onChanged={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.timeline = [];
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
      expect(container.querySelectorAll("[data-split-story]").length).toBe(2),
    );
    expect(container.querySelector("[data-split-decision]")).toBeNull();
    expect(container.querySelector('[data-split-story="S1"]')?.textContent).toContain("阶段进度入口");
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
    await waitFor(() => expect(mocks.createComment).toHaveBeenCalledTimes(1));
    const content = String(mocks.createComment.mock.calls[0]?.[0]?.content);
    expect(content).toContain("<!-- analysis:split requirement=REQ-0241 confirmed=true -->");
    expect(content).toContain("阶段进度入口");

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
});
