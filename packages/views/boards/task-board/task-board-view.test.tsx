/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Collaboration } from "@multica/core/collaboration";
import { TooltipProvider } from "@multica/ui/components/ui/tooltip";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => string, values: Record<string, unknown> = {}) =>
        selector(en).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name])),
    }),
  };
});

vi.mock("../use-board-clock", () => ({
  useBoardClock: () => ({
    timeZone: "UTC",
    format: (at: number | string) => String(at).slice(5, 10),
    long: (at: number | string) => String(at),
  }),
}));

vi.mock("../../issues/utils/status-label", () => ({
  useStatusLabel: () => (key: string) => key,
}));

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/issue-statuses/hooks", () => ({
  useIssueStatuses: () => ({ categoryOf: () => "started" }),
}));
vi.mock("@multica/core/issue-workflows/queries", () => ({
  issueWorkflowListOptions: () => ({ queryKey: ["workflows", "ws"], queryFn: async () => [], enabled: false }),
}));
vi.mock("@multica/core/projects/queries", () => ({
  projectListOptions: () => ({ queryKey: ["projects", "ws"], queryFn: async () => [], enabled: false }),
}));
vi.mock("../../common/board-select", () => ({ BoardSelect: () => <div /> }));
vi.mock("../../common/segmented-toggle", () => ({ SegmentedToggle: () => <div /> }));
vi.mock("./task-detail-drawer", () => ({ TaskDetailDrawer: () => null }));

import { indexCollaboration } from "../boards-model";
import { TaskBoardView } from "./task-board-view";

afterEach(cleanup);

const now = "2026-12-15T12:00:00Z";

type Issue = Collaboration["issues"][number];
type Stage = NonNullable<Collaboration["issue_stages"]>[string][number];

const issue = (id: string, title: string, description: string): Issue => ({
  id,
  identifier: id.toUpperCase(),
  title,
  description,
  status: "dev",
  status_category: "started",
  assignee_type: "agent",
  assignee_id: "bot",
  parent_issue_id: null,
  project_id: null,
  root_issue_id: id,
  creator_type: "member",
  creator_id: "u1",
  requester_id: "u1",
  blocked_by: [],
  blocked_count: 0,
  created_at: "2026-12-14T00:00:00Z",
  updated_at: "2026-12-15T10:00:00Z",
});

const stage = (statusKey: string, start: string, end: string): Stage => ({
  status_key: statusKey,
  entered_at: start,
  left_at: end,
  duration_ms: Date.parse(end) - Date.parse(start),
  agent_ms: 0,
  human_ms: 0,
  runtime_ms: 0,
  queue_ms: 0,
  visits: 1,
  in_progress: false,
  spans: [
    {
      started_at: start,
      ended_at: end,
      duration_ms: Date.parse(end) - Date.parse(start),
      in_progress: false,
    },
  ],
});

function renderBoard() {
  const index = indexCollaboration({
    window_hours: 168,
    generated_at: now,
    truncated: false,
    unattached: [],
    issue_durations: {},
    issues: [issue("a", "Alpha task", "交付正文 needle"), issue("b", "Beta task", "unrelated body")],
    runs: [],
    issue_stages: {
      a: [stage("dev", "2026-12-14T00:00:00Z", "2026-12-14T10:00:00Z")],
      b: [stage("dev", "2026-12-14T00:00:00Z", "2026-12-14T04:00:00Z")],
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider delay={0}>
        <TaskBoardView
          index={index}
          nowIso={now}
          queryError={false}
          onRetry={vi.fn()}
          isPlaceholder={false}
          workflowScope={{ kind: "all" }}
          onWorkflowScopeChange={vi.fn()}
          windowHours={168}
          onWindowHoursChange={vi.fn()}
          detailEntry={null}
          onDetailEntry={vi.fn()}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe("TaskBoardView search", () => {
  it("filters tasks by content and title and restores them when cleared", () => {
    renderBoard();
    expect(screen.getByText("Alpha task")).toBeInTheDocument();
    expect(screen.getByText("Beta task")).toBeInTheDocument();

    const box = screen.getByRole("searchbox", { name: "Search task title or content" });
    fireEvent.change(box, { target: { value: "needle" } });
    expect(screen.getByText("Alpha task")).toBeInTheDocument();
    expect(screen.queryByText("Beta task")).toBeNull();

    fireEvent.change(box, { target: { value: "BETA" } });
    expect(screen.queryByText("Alpha task")).toBeNull();
    expect(screen.getByText("Beta task")).toBeInTheDocument();

    fireEvent.change(box, { target: { value: "no-such-task" } });
    expect(screen.getByText("No tasks match the current filters.")).toBeInTheDocument();

    fireEvent.change(box, { target: { value: "" } });
    expect(screen.getByText("Alpha task")).toBeInTheDocument();
    expect(screen.getByText("Beta task")).toBeInTheDocument();
  });
});
