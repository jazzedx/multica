// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { WorkbenchRequirement } from "../workbench-model";
import type { DocsCatalog } from "./model";

vi.mock("@multica/core/docs", () => ({
  docCommentsOptions: () => ({ queryKey: ["test-doc-comments"], queryFn: async () => [] }),
  docDetailOptions: () => ({ queryKey: ["test-doc-detail"], queryFn: async () => null }),
  docVersionsOptions: () => ({ queryKey: ["test-doc-versions"], queryFn: async () => [] }),
  docVersionOptions: () => ({ queryKey: ["test-doc-version"], queryFn: async () => null }),
  useUpdateDoc: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@multica/core/issues", () => ({
  issueTimelineOptions: (issueId: string) => ({
    queryKey: ["test-inline-timeline", issueId],
    queryFn: async () => [],
  }),
  useUpdateIssue: () => ({ mutateAsync: vi.fn() }),
}));

import { InlineArtifactStream } from "./inline-artifact";

afterEach(() => cleanup());

const REQUIREMENT: WorkbenchRequirement = {
  id: "REQ-1",
  title: "跨端消息已读同步",
  group: "human",
  statusKey: "station_1",
  status: "需求调研",
  priority: "必达",
  specStatus: "draft",
  openQuestions: 0,
  slices: { done: 0, total: 0 },
  todos: [],
  requirementType: "标准",
  projectId: "p1",
};

const CATALOG: DocsCatalog = {
  projectId: "p1",
  projectName: "项目一",
  rootFolderTitle: "项目知识库",
  exists: true,
  tree: {} as DocsCatalog["tree"],
  materials: [],
  knowledge: [],
  stageDocs: [],
  validationIssues: [],
};

function renderStream(onEnterFocusReview?: (requirementId: string) => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <InlineArtifactStream
        wsId="ws-1"
        projectId="p1"
        catalog={CATALOG}
        catalogLoading={false}
        catalogError={false}
        catalogErrorText=""
        onRetryCatalog={vi.fn()}
        requirements={[REQUIREMENT]}
        requirementId="REQ-1"
        intent="requirement"
        message="写一份 PRD"
        onChanged={vi.fn()}
        onEnterFocusReview={onEnterFocusReview}
      />
    </QueryClientProvider>,
  );
}

describe("MULT-263 inline requirement gate focus review entry", () => {
  it("renders the gate progress hint and enters focus review for the effective requirement", async () => {
    const onEnterFocusReview = vi.fn();
    const { container } = renderStream(onEnterFocusReview);
    await waitFor(() =>
      expect(container.querySelector("[data-inline-requirement-gate]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-inline-gate-progress]")).toBeTruthy();
    expect(container.querySelector("[data-inline-focus-review-hint]")?.textContent).toBe(
      "需要集中审阅门禁与产物？",
    );
    const enter = container.querySelector("[data-inline-focus-review-enter]") as HTMLElement;
    expect(enter.textContent).toBe("进入专注审阅");
    expect(enter.getAttribute("aria-label")).toContain("REQ-1");
    fireEvent.click(enter);
    expect(onEnterFocusReview).toHaveBeenCalledWith("REQ-1");
  });

  it("omits the focus review entry when no callback is provided", async () => {
    const { container } = renderStream();
    await waitFor(() =>
      expect(container.querySelector("[data-inline-requirement-gate]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-inline-focus-review-enter]")).toBeNull();
    expect(container.querySelector("[data-inline-focus-review-hint]")).toBeNull();
  });
});
