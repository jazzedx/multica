/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeliveryRow, Project } from "@multica/core/types";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      // Interpolates like the real `t`, so an aria-label read from the bundle
      // carries the project's title rather than the raw placeholder.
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

vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({
    getActorName: (type: string, id: string) =>
      type === "member" && id === "u-lead" ? "Ada Lovelace" : "Unknown",
  }),
}));

// The editor and the drill-down each own queries and mutations; this test is
// about the total table's columns, dashes and locked state.
vi.mock("./delivery-inline-edit", () => ({ DeliveryInlineEdit: () => null }));
vi.mock("./delivery-drilldown", () => ({
  DeliveryDrilldown: ({ project }: { project?: { id?: string } }) => (
    <div data-testid="drilldown">{project?.id ?? "no-project"}</div>
  ),
}));

import { setApiInstance } from "@multica/core/api";
import type { ApiClient } from "@multica/core/api/client";
import { DeliveryTable } from "./delivery-table";

afterEach(cleanup);

const ctx = { today: "2026-12-15" };

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: "p-1",
    workspace_id: "ws",
    title: "交付包",
    visibility: "workspace",
    description: null,
    icon: null,
    status: "in_progress",
    priority: "none",
    lead_type: "member",
    lead_id: "u-lead",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    start_date: "2026-12-01",
    due_date: "2026-12-20",
    issue_count: 4,
    done_count: 1,
    resource_count: 0,
    progress: {
      unit: "issues",
      scope: 4,
      completed: 1,
      started: 1,
      unstarted: 2,
      cancelled: 0,
      percent: 25,
    },
    ...overrides,
  };
}

function row(overrides: Partial<DeliveryRow> = {}): DeliveryRow {
  return {
    project: project(),
    delivery: null,
    health: { failed_issues: 0, blocked_issues: 0 },
    can_edit: true,
    ...overrides,
  };
}

function renderTable(props: Partial<React.ComponentProps<typeof DeliveryTable>> = {}) {
  const onToggle = vi.fn();
  const onEdit = vi.fn();
  const onOpenIssue = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <DeliveryTable
        rows={[row()]}
        ctx={ctx}
        canEdit={() => true}
        expandedId={null}
        editingId={null}
        index={null}
        onToggle={onToggle}
        onEdit={onEdit}
        onCloseEdit={vi.fn()}
        onOpenIssue={onOpenIssue}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { onToggle, onEdit, onOpenIssue };
}

describe("DeliveryTable", () => {
  it("puts the project, its risks and its real task totals first", () => {
    renderTable();
    for (const label of ["Project", "Risks & blockers", "Tasks completed"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.queryByText("Owner / due date")).not.toBeInTheDocument();
    expect(screen.queryByText("Next step")).not.toBeInTheDocument();
    expect(screen.getByText("1/4 done")).toBeInTheDocument();
    expect(screen.queryByText("Deliverable")).not.toBeInTheDocument();
  });

  it("leaves the project lead and the next step out of the row", () => {
    renderTable({
      rows: [
        row({
          health: {
            blocked_issues: 0,
            failed_issues: 0,
            awaiting_me: 1,
            next: {
              id: "id-51",
              title: "Accept the result",
              kind: "mine",
              assignee_type: null,
              assignee_id: null,
            },
          },
        }),
      ],
    });
    expect(screen.queryByText("Ada Lovelace")).not.toBeInTheDocument();
    expect(screen.queryByText("Accept the result")).not.toBeInTheDocument();
    expect(screen.queryByText("2026-12-20")).not.toBeInTheDocument();
  });

  it("reveals the delivery fields on expansion", () => {
    renderTable({
      expandedId: "p-1",
      rows: [
        row({
          delivery: {
            category_id: "pipeline",
            delivery_artifact: "看板四页签",
            delivery_target: "产线 PM",
            position: 0,
            created_at: "",
            updated_at: "",
          },
        }),
      ],
    });
    expect(screen.getByText("看板四页签")).toBeInTheDocument();
    expect(screen.getByText("产线 PM")).toBeInTheDocument();
    expect(screen.getByText("Pipeline")).toBeInTheDocument();
  });

  it("plans from the project's own dates, not from a copy", () => {
    renderTable({ expandedId: "p-1" });
    expect(screen.getByText("12-01 → 12-20")).toBeInTheDocument();
  });

  it("reports the expanded state on the toggle and points it at the drill-down", () => {
    renderTable();
    const toggle = screen.getByRole("button", { name: "Tasks for 交付包" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    renderTable({ expandedId: "p-1" });
    const expanded = screen.getAllByRole("button", { name: "Tasks for 交付包" })[1];
    expect(expanded).toHaveAttribute("aria-expanded", "true");
  });

  it("locks the edit action for a row the caller may not write, and never fires it", async () => {
    const { onEdit } = renderTable({ expandedId: "p-1", canEdit: () => false });
    const locked = screen.getByRole("button", {
      name: "Only a workspace admin, the project's creator or its lead can edit these fields",
    });
    expect(locked).toBeDisabled();
    expect(locked).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(locked);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("lets an editable row open its editor", async () => {
    const { onEdit } = renderTable({ expandedId: "p-1" });
    await userEvent.click(screen.getByRole("button", { name: "Edit delivery fields of 交付包" }));
    expect(onEdit).toHaveBeenCalledWith("p-1");
  });

  it("shows the exact number of days late without a tooltip", () => {
    renderTable({
      rows: [row({ project: project({ due_date: "2026-12-10" }) })],
    });
    expect(screen.getByText("5 days late")).toBeInTheDocument();
  });

  it("does not flag a row that trips no rule", () => {
    renderTable();
    expect(screen.queryByText(/days late/)).not.toBeInTheDocument();
  });

  it("does not render the project's lead", () => {
    renderTable();
    expect(screen.queryByText("Ada Lovelace")).not.toBeInTheDocument();
  });

  it("toggles a row from its expand button", async () => {
    const { onToggle } = renderTable();
    await userEvent.click(screen.getByRole("button", { name: "Tasks for 交付包" }));
    expect(onToggle).toHaveBeenCalledWith("p-1");
  });

  it("renders the 无项目 group as a row in the same table and lists all its tasks on expansion", async () => {
    const risk = {
      id: "t-1",
      identifier: "MERO-135",
      title: "Watchdog collector failing",
      status: "blocked",
      status_category: "started",
      project_id: null,
      project_title: "",
      assignee_type: null,
      assignee_id: null,
      due_date: "2026-12-10",
      kinds: ["overdue", "blocked"] as ("overdue" | "blocked")[],
      days_overdue: 5,
      days_left: 0,
      priority: "none",
      priority_weight: 1,
    };
    const progress = {
      unit: "issues" as const,
      scope: 25,
      completed: 5,
      started: 3,
      unstarted: 17,
      cancelled: 0,
      percent: 20,
    };
    const { onToggle, onOpenIssue, onEdit } = renderTable({
      noProject: { total: 25, progress, risks: [risk], isLoading: false, isError: false },
    });
    // Same card as the projects, not a separate section.
    const table = screen.getByRole("region", { name: "Project delivery" });
    const toggle = screen.getByRole("button", { name: "No project" });
    expect(table).toContainElement(toggle);
    // The no-project group shows the same done/scope caption and progress bar
    // as a project row.
    expect(screen.getByText("5/25 done")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Project progress 20%" })).toBeInTheDocument();
    await userEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith("__no_project__");
    expect(onEdit).not.toHaveBeenCalled();
    expect(onOpenIssue).not.toHaveBeenCalled();
    expect(screen.queryByTestId("drilldown")).not.toBeInTheDocument();

    cleanup();
    renderTable({
      expandedId: "__no_project__",
      noProject: { total: 25, progress, risks: [risk], isLoading: false, isError: false },
    });
    expect(screen.getByTestId("drilldown")).toHaveTextContent("no-project");
  });

  it("lists blocked, overdue and due-soon task counts in the risk column and opens the risk drawer", async () => {
    const risks = [
      {
        id: "t-1",
        identifier: "MERO-135",
        title: "Watchdog collector failing",
        status: "blocked",
        status_category: "started",
        project_id: "p-1",
        project_title: "交付包",
        assignee_type: null,
        assignee_id: null,
        due_date: "2026-12-10",
        kinds: ["overdue", "blocked"] as ("overdue" | "blocked")[],
        days_overdue: 5,
        days_left: 0,
        priority: "high",
        priority_weight: 4,
      },
      {
        id: "t-2",
        identifier: "MERO-136",
        title: "Ship the fix",
        status: "in_progress",
        status_category: "started",
        project_id: "p-1",
        project_title: "交付包",
        assignee_type: null,
        assignee_id: null,
        due_date: "2026-12-17",
        kinds: ["due_soon"] as ("due_soon")[],
        days_overdue: 0,
        days_left: 2,
        priority: "medium",
        priority_weight: 3,
      },
    ];
    renderTable({ risksByProject: new Map([["p-1", risks]]) });
    const cell = screen.getByRole("button", { name: "View risks & blockers for 交付包 (2)" });
    expect(cell).toHaveTextContent("Blocked1");
    expect(cell).toHaveTextContent("Overdue1");
    expect(cell).toHaveTextContent("Due in 3 days1");
    await userEvent.click(cell);
    expect(screen.getAllByText("Risks & blockers").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("交付包 · 2 risk or blocker tasks")).toBeInTheDocument();
    expect(screen.getByText("Watchdog collector failing")).toBeInTheDocument();
  });

  it("uses the server's exact risk counts and flags a capped task list", async () => {
    const listed = {
      id: "t-1",
      identifier: "MERO-135",
      title: "Watchdog collector failing",
      status: "blocked",
      status_category: "started",
      project_id: "p-1",
      project_title: "交付包",
      assignee_type: null,
      assignee_id: null,
      due_date: null,
      kinds: ["blocked"] as "blocked"[],
      days_overdue: 0,
      days_left: 0,
      priority: "high",
      priority_weight: 4,
    };
    renderTable({
      risksByProject: new Map([["p-1", [listed]]]),
      riskCounts: new Map([
        ["p-1", { project_id: "p-1", blocked: 3, overdue: 2, due_soon: 0, total: 4 }],
      ]),
    });
    const cell = screen.getByRole("button", { name: "View risks & blockers for 交付包 (4)" });
    expect(cell).toHaveTextContent("Blocked3");
    expect(cell).toHaveTextContent("Overdue2");
    expect(cell).toHaveTextContent("Showing 1 of 4 tasks");
    await userEvent.click(cell);
    expect(screen.getByText("交付包 · 4 risk or blocker tasks")).toBeInTheDocument();
  });

  it("reads a capped project's own risk list instead of saying it has none", async () => {
    const listed = (id: string) => ({
      id,
      identifier: id.toUpperCase(),
      title: `Hidden behind the cap ${id}`,
      status: "blocked",
      status_category: "started",
      project_id: "p-1",
      project_title: "交付包",
      assignee_type: null,
      assignee_id: null,
      due_date: null,
      kinds: ["blocked"],
      days_overdue: 0,
      days_left: 0,
      priority: "high",
      priority_weight: 4,
    });
    const listDeliveryRisks = vi.fn(async () => ({
      items: [listed("t-1"), listed("t-2")],
      total: 2,
      truncated: false,
      today: "2026-12-15",
      due_soon_days: 3,
    }));
    setApiInstance({ listDeliveryRisks } as unknown as ApiClient);
    renderTable({
      riskScope: { wsId: "ws", today: "2026-12-15", timeZone: "UTC" },
      riskCounts: new Map([["p-1", { project_id: "p-1", blocked: 2, overdue: 0, due_soon: 0, total: 2 }]]),
    });
    await userEvent.click(screen.getByRole("button", { name: "View risks & blockers for 交付包 (2)" }));
    expect(screen.queryByText("No blocked, overdue or due-soon tasks")).not.toBeInTheDocument();
    expect(await screen.findByText("Hidden behind the cap t-2")).toBeInTheDocument();
    expect(listDeliveryRisks).toHaveBeenCalledWith("ws", expect.objectContaining({ project_id: "p-1" }));
    expect(screen.queryByText("No blocked, overdue or due-soon tasks")).not.toBeInTheDocument();
  });

  it("never calls a group with counted risks empty, even without its own list", async () => {
    renderTable({
      riskCounts: new Map([["p-1", { project_id: "p-1", blocked: 3, overdue: 0, due_soon: 0, total: 3 }]]),
    });
    await userEvent.click(screen.getByRole("button", { name: "View risks & blockers for 交付包 (3)" }));
    expect(screen.getAllByText("Showing 0 of 3 tasks").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("No blocked, overdue or due-soon tasks")).not.toBeInTheDocument();
  });

  it("shows a dash in the risk column when a project has no risks", () => {
    renderTable();
    for (const dash of screen.getAllByText("—")) expect(dash).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /View risks/ })).not.toBeInTheDocument();
  });

  it("says the risk list failed instead of showing no risks, and retries it", async () => {
    const onRetry = vi.fn();
    renderTable({ riskState: { isLoading: false, isError: true, onRetry } });
    expect(screen.getByRole("alert")).toHaveTextContent("Risk tasks failed to load");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows the risk list as loading until it arrives", () => {
    renderTable({ riskState: { isLoading: true, isError: false, onRetry: vi.fn() } });
    expect(screen.getByText("Loading risk tasks…")).toBeInTheDocument();
  });

  it("keeps a project with no lead readable without an owner cell", () => {
    renderTable({
      rows: [row({ project: project({ lead_type: null, lead_id: null }) })],
    });
    expect(screen.queryByText("Unassigned")).not.toBeInTheDocument();
    expect(screen.getByText("交付包")).toBeInTheDocument();
  });
});
