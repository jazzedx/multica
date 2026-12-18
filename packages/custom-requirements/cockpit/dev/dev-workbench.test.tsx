// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Project } from "@multica/core/types";
import type { WorkbenchRequirement } from "../workbench-model";

vi.mock("@multica/core/issues", () => ({
  childIssuesOptions: () => ({
    queryKey: ["test-child-issues"],
    queryFn: async () => [],
  }),
  issueTimelineOptions: () => ({
    queryKey: ["test-timeline"],
    queryFn: async () => [],
  }),
  useUpdateIssue: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@multica/core/properties/queries", () => ({
  propertyListOptions: () => ({
    queryKey: ["test-properties"],
    queryFn: async () => [],
  }),
}));

vi.mock("@multica/custom-omac", () => ({
  OmacWorkspace: () => null,
}));

vi.mock("@multica/views/navigation", () => ({
  useOptionalNavigation: () => null,
}));

vi.mock("../research/use-knowledge-base", () => ({
  useProjectKnowledgeBase: () => ({
    catalog: null,
    isLoading: false,
    isError: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock("../../collab", () => ({
  RequirementWorkbench: ({ issueId }: { issueId: string }) => (
    <div data-testid="legacy-collab" data-issue={issueId} />
  ),
}));

import { DEV_COPY } from "./copy";
import { DevWorkbench, type DevWorkbenchProps } from "./dev-workbench";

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
  start_date: null,
  due_date: null,
  created_at: "2026-12-15T00:00:00Z",
  updated_at: "2026-12-15T00:00:00Z",
  issue_count: 0,
  done_count: 0,
  resource_count: 0,
};

function requirement(overrides: Partial<WorkbenchRequirement> = {}): WorkbenchRequirement {
  return {
    id: "REQ-0235",
    issueId: "issue-uuid-5",
    projectId: "p1",
    title: "消息已读同步",
    group: "ai",
    statusKey: "station_7",
    status: "开发",
    priority: "必达",
    specStatus: "finalized",
    openQuestions: 0,
    slices: { done: 0, total: 0 },
    todos: [],
    requirementType: "标准",
    startPhase: "调研",
    ...overrides,
  } as WorkbenchRequirement;
}

function renderWorkbench(overrides: Partial<DevWorkbenchProps> = {}) {
  const props: DevWorkbenchProps = {
    wsId: "ws-1",
    slug: "acme",
    project: PROJECT,
    requirements: [requirement()],
    selected: requirement(),
    contracts: [],
    prd: null,
    requirementContext: null,
    bridge: {} as DevWorkbenchProps["bridge"],
    omac: {
      state: { contracts: [] },
      setState: vi.fn(),
      connection: "connected",
      connectionError: null,
      reconnect: vi.fn(),
    } as unknown as DevWorkbenchProps["omac"],
    onSelectRequirement: vi.fn(),
    onChanged: vi.fn(),
    onOpenWorkbench: vi.fn(),
    ...overrides,
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <DevWorkbench {...props} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
});

describe("DevWorkbench collaboration workbench migration", () => {
  it("mounts the legacy collab workbench by default for the selected requirement", () => {
    renderWorkbench();
    const collab = screen.getByTestId("legacy-collab");
    expect(collab.getAttribute("data-issue")).toBe("issue-uuid-5");
    expect(
      screen.getByRole("tab", { name: DEV_COPY.zoneLabels.collab }).getAttribute("aria-selected"),
    ).toBe("true");
    const panel = screen.getByRole("tabpanel", { name: DEV_COPY.zoneLabels.collab });
    expect(within(panel).getByTestId("legacy-collab")).toBe(collab);
  });

  it("keeps the collab zone usable without a selected requirement", () => {
    renderWorkbench({ selected: null });
    expect(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.overview }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.collab }));
    const panel = screen.getByRole("tabpanel", { name: DEV_COPY.zoneLabels.collab });
    expect(within(panel).getByText(DEV_COPY.collabNoSelected)).toBeTruthy();
    expect(screen.queryByTestId("legacy-collab")).toBeNull();
  });

  it("switches to the embedded collab workbench from the delivery requirement view", () => {
    renderWorkbench();
    fireEvent.click(screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }));
    expect(screen.queryByTestId("legacy-collab")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: DEV_COPY.openDelivery }));
    expect(screen.getByTestId("legacy-collab").getAttribute("data-issue")).toBe("issue-uuid-5");
    expect(
      screen.getByRole("tab", { name: DEV_COPY.zoneLabels.collab }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("opens the delivery zone with the direct-input form when requested from the shell", () => {
    renderWorkbench({ requirements: [], selected: null, openDirectInput: true });
    expect(
      screen.getByRole("tab", { name: DEV_COPY.zoneLabels.delivery }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByRole("form", { name: DEV_COPY.directInputTitle })).toBeTruthy();
  });
});
