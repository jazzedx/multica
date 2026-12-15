/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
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
vi.mock("./delivery-drilldown", () => ({ DeliveryDrilldown: () => null }));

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
  render(
    <DeliveryTable
      rows={[row()]}
      ctx={ctx}
      canEdit={() => true}
      expandedIds={new Set()}
      editingId={null}
      index={null}
      nowIso="2026-12-15T00:00:00Z"
      onToggle={onToggle}
      onEdit={onEdit}
      onCloseEdit={vi.fn()}
      onOpenIssue={onOpenIssue}
      {...props}
    />,
  );
  return { onToggle, onEdit, onOpenIssue };
}

describe("DeliveryTable", () => {
  it("heads nine columns in the prototype's order", () => {
    renderTable();
    const headers = screen.getAllByRole("columnheader");
    expect(headers).toHaveLength(9);
    expect(headers.map((h) => h.textContent)).toEqual([
      // The first column is the expand gutter; its label is on the button.
      "",
      "Project",
      "Owner",
      "Planned dates",
      "Deliverable",
      "Delivered to",
      "Group",
      "Progress",
      "Actions",
    ]);
  });

  it("still draws a row for a project with no delivery fields, with dashes", () => {
    renderTable();
    const cells = screen.getAllByRole("cell");
    expect(screen.getByText("交付包")).toBeInTheDocument();
    // Deliverable, delivered-to and group are the three the extension owns.
    expect(cells.filter((cell) => cell.textContent === "—")).toHaveLength(3);
  });

  it("shows the filled fields instead of dashes once they exist", () => {
    renderTable({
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
    renderTable();
    expect(screen.getByText("12-01 → 12-20")).toBeInTheDocument();
  });

  it("reports the expanded state on the toggle and points it at the drill-down", () => {
    renderTable();
    const toggle = screen.getByRole("button", { name: "Expand tasks" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "delivery-drill-p-1");

    renderTable({ expandedIds: new Set(["p-1"]) });
    const expanded = screen.getAllByRole("button", { name: "Expand tasks" })[1];
    expect(expanded).toHaveAttribute("aria-expanded", "true");
  });

  it("locks the edit action for a row the caller may not write, and never fires it", async () => {
    const { onEdit } = renderTable({ canEdit: () => false });
    const locked = screen.getByRole("button", { name: "Only a workspace admin or the project's owner can edit these fields" });
    expect(locked).toBeDisabled();
    expect(locked).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(locked);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("lets an editable row open its editor", async () => {
    const { onEdit } = renderTable();
    await userEvent.click(screen.getByRole("button", { name: "Edit delivery fields of 交付包" }));
    expect(onEdit).toHaveBeenCalledWith("p-1");
  });

  it("flags a risky row and explains why in the tooltip", () => {
    renderTable({
      rows: [row({ project: project({ due_date: "2026-12-10" }) })],
    });
    const chip = screen.getByText("Needs attention");
    expect(chip).toHaveAttribute("title", "Past its due date and unfinished");
  });

  it("does not flag a row that trips no rule", () => {
    renderTable();
    expect(screen.queryByText("Needs attention")).not.toBeInTheDocument();
  });

  it("renders the owner from the project's lead", () => {
    renderTable();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
  });

  it("toggles a row from its expand button", async () => {
    const { onToggle } = renderTable();
    await userEvent.click(screen.getByRole("button", { name: "Expand tasks" }));
    expect(onToggle).toHaveBeenCalledWith("p-1");
  });

  it("keeps a project with no lead readable", () => {
    renderTable({
      rows: [row({ project: project({ lead_type: null, lead_id: null }) })],
    });
    const table = screen.getByRole("table");
    expect(within(table).getAllByText("—").length).toBeGreaterThanOrEqual(4);
  });
});
