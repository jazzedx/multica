/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setApiInstance, type ApiClient } from "@multica/core/api";
import { renderWithI18n } from "../../test/i18n";
import type { Issue, Project } from "@multica/core/types";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => string, vars?: Record<string, string>) => {
        let out = selector(en);
        for (const [key, value] of Object.entries(vars ?? {})) {
          out = out.replaceAll(`{{${key}}}`, value);
        }
        return out;
      },
    }),
  };
});

vi.mock("@multica/core/appearance", () => ({ useReducedMotion: () => false }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: () => "Ada Lovelace" }),
}));
vi.mock("../../issues/utils/status-label", () => ({ useStatusLabel: () => (s: string) => s }));
vi.mock("../board-issue-link", () => ({ BoardStatusIcon: () => null }));

const listIssues = vi.fn();
const listIssueWorkflows = vi.fn();

import { DeliveryDrilldown } from "./delivery-drilldown";

afterEach(() => {
  cleanup();
  listIssues.mockReset();
  listIssueWorkflows.mockReset();
});

const project = { id: "p-1", title: "交付包" } as Project;

// The project's workflow, in the order its steps run: `done` is followed by a
// release step, which is what used to leave finished tasks short of 100%.
const workflow = {
  id: "wf-1",
  workspace_id: "ws-1",
  name: "Default",
  is_default: true,
  steps: [
    { status_key: "todo", name: "Todo", handler: { type: "none" } },
    { status_key: "in_progress", name: "In progress", handler: { type: "none" } },
    { status_key: "done", name: "Done", handler: { type: "none" } },
    { status_key: "release", name: "Release", handler: { type: "none" } },
  ],
};

function issue(n: number): Issue {
  return { id: `i-${n}`, identifier: `MUL-${n}`, title: `task ${n}`, status: "todo" } as Issue;
}

function page(count: number, total: number, from = 0) {
  return { issues: Array.from({ length: count }, (_, i) => issue(from + i)), total };
}

function renderDrilldown(props: Partial<React.ComponentProps<typeof DeliveryDrilldown>> = {}) {
  setApiInstance({ listIssues, listIssueWorkflows } as unknown as ApiClient);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderWithI18n(
    <QueryClientProvider client={queryClient}>
      <DeliveryDrilldown project={project} index={null} onOpenIssue={() => {}} {...props} />
    </QueryClientProvider>,
  );
}

describe("delivery drill-down task progress", () => {
  it("reads a finished task as 100% and leaves a cancelled one without progress", async () => {
    listIssueWorkflows.mockResolvedValue({ workflows: [workflow] });
    listIssues.mockResolvedValue({
      issues: [
        { id: "i-done", identifier: "MUL-1", title: "shipped", status: "done" },
        { id: "i-cancelled", identifier: "MUL-2", title: "dropped", status: "cancelled" },
      ],
      total: 2,
    });
    renderDrilldown();

    expect(await screen.findByText("100%")).toBeInTheDocument();
    const cancelled = screen.getByRole("button", { name: /dropped/ });
    expect(cancelled).toHaveTextContent("cancelled");
    expect(cancelled).not.toHaveTextContent("%");
  });
});

describe("delivery drill-down paging", () => {
  it("says how many tasks the project has and offers the rest when the first page is not all of them", async () => {
    listIssues.mockResolvedValue(page(50, 137));
    renderDrilldown();

    expect(await screen.findByText("Showing 50 of 137 tasks")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Load more" })).toBeEnabled();
  });

  it("loads the next page from where the loaded rows end", async () => {
    listIssues.mockResolvedValueOnce(page(50, 137)).mockResolvedValueOnce(page(50, 137, 50));
    renderDrilldown();

    await userEvent.click(await screen.findByRole("button", { name: "Load more" }));

    await waitFor(() => expect(listIssues).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 50 })));
    expect(await screen.findByText("Showing 100 of 137 tasks")).toBeInTheDocument();
  });

  it("keeps the total and hides the button once every task is on screen", async () => {
    listIssues.mockResolvedValue(page(4, 4));
    renderDrilldown();

    expect(await screen.findByText("task 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(screen.getByText("Showing 4 of 4 tasks")).toBeInTheDocument();
  });
});

describe("delivery drill-down without a project", () => {
  it("lists every task outside a project, not only the risky ones", async () => {
    listIssueWorkflows.mockResolvedValue({ workflows: [workflow] });
    listIssues.mockResolvedValue({
      issues: [
        { id: "i-1", identifier: "MUL-1", title: "ordinary task", status: "todo", project_id: null },
        { id: "i-2", identifier: "MUL-2", title: "stuck task", status: "blocked", project_id: null },
      ],
      total: 2,
    });
    renderDrilldown({ project: undefined });

    expect(await screen.findByText("ordinary task")).toBeInTheDocument();
    expect(screen.getByText("stuck task")).toBeInTheDocument();
    expect(listIssues).toHaveBeenCalledWith(expect.objectContaining({ include_no_project: true }));
  });

  it("marks risk labels inline on the task row", async () => {
    listIssueWorkflows.mockResolvedValue({ workflows: [workflow] });
    listIssues.mockResolvedValue({
      issues: [{ id: "i-2", identifier: "MUL-2", title: "stuck task", status: "blocked", project_id: null }],
      total: 1,
    });
    renderDrilldown({
      project: undefined,
      risks: [
        {
          id: "i-2",
          identifier: "MUL-2",
          title: "stuck task",
          status: "blocked",
          status_category: "started",
          priority: "high",
          priority_weight: 4,
          due_date: "2026-12-10",
          project_id: null,
          project_title: "",
          assignee_type: null,
          assignee_id: null,
          kinds: ["blocked", "overdue"],
          days_overdue: 5,
          days_left: 0,
        },
      ],
    });

    const row = await screen.findByRole("button", { name: /stuck task/ });
    expect(row).toHaveTextContent("Blocked");
    expect(row).toHaveTextContent("Overdue");
  });
});

describe("delivery drill-down project order", () => {
  it("marks the tasks pinned in the project and keeps the server order", async () => {
    listIssueWorkflows.mockResolvedValue({ workflows: [workflow] });
    listIssues.mockResolvedValue({
      issues: [
        { id: "i-pin", identifier: "MUL-2", title: "pinned task", status: "todo", pinned_rank: 1 },
        { id: "i-plain", identifier: "MUL-1", title: "plain task", status: "todo", pinned_rank: null },
      ],
      total: 2,
    });
    renderDrilldown();

    expect(await screen.findByRole("img", { name: "Pinned in project" })).toBeInTheDocument();
    expect(listIssues).toHaveBeenCalledWith(
      expect.objectContaining({ sort_by: "project_order", sort_direction: "asc" }),
    );
    const rows = screen.getAllByRole("button", { name: /MUL-/ });
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("pinned task"),
      expect.stringContaining("plain task"),
    ]);
  });
});
