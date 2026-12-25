/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchIssue } from "@multica/core/workbench";
import { TooltipProvider } from "@multica/ui/components/ui/tooltip";

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => unknown) => {
        const out = selector(en);
        if (typeof out !== "string") return "";
        return out.replace(/\{\{(\w+)\}\}/g, (_, key: string) => `[${key}]`);
      },
    }),
  };
});
vi.mock("../../navigation", () => ({
  AppLink: ({ href, children, ...rest }: { href: string; children?: ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("@multica/core/paths", () => ({
  issueRouteRef: (item: { id: string; identifier?: string }) => ({ id: item.id, identifier: item.identifier }),
  useWorkspacePaths: () => ({
    issueDetail: (ref: { id: string; identifier?: string }) => `/ws/issues/${ref.identifier ?? ref.id}`,
    projectDetail: (id: string) => `/ws/projects/${id}`,
  }),
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/workspace/hooks", () => ({
  useActorName: () => ({ getActorName: () => "Alice" }),
}));
vi.mock("../../issues/utils/status-label", () => ({ useStatusLabel: () => (status: string) => status }));
vi.mock("../board-issue-link", () => ({
  BoardIssueLink: ({ issue }: { issue: { identifier: string } }) => (
    <span data-slot="board-issue-link">{issue.identifier}</span>
  ),
  BoardStatusIcon: () => <span data-slot="board-status-icon" />,
}));

import { WorkbenchRows } from "./workbench-rows";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

function task(overrides: Partial<WorkbenchIssue> = {}): WorkbenchIssue {
  return {
    id: "issue-1",
    identifier: "MUL-7",
    title: "Review mentions in the personal workbench",
    status: "todo",
    assignee_type: null,
    assignee_id: null,
    project_id: null,
    due_date: null,
    parent_identifier: null,
    parent_title: "",
    reason: "none",
    mentioned: false,
    review: false,
    stale: false,
    overdue: false,
    due_soon: false,
    trouble: false,
    waiting_since: null,
    last_active: "2026-12-18T00:00:00Z",
    ...overrides,
  };
}

function renderRows(items: WorkbenchIssue[]) {
  return render(
    <TooltipProvider delay={0}>
      <WorkbenchRows items={items} projects={[]} now="2026-12-18T00:00:00Z" onOpen={() => {}} />
    </TooltipProvider>,
  );
}

const popup = () => document.querySelector("[data-slot='tooltip-content']") as HTMLElement | null;

describe("WorkbenchRows", () => {
  it("gives every row the same two-line task block, with the parent inside the metadata line", () => {
    const { container } = renderRows([
      task(),
      task({
        id: "issue-2",
        identifier: "MUL-8",
        parent_identifier: "MUL-1",
        parent_title: "A very long parent task title that should be truncated",
      }),
    ]);
    const rows = container.querySelectorAll("ul > li");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const block = row.firstElementChild as HTMLElement;
      // Title line + metadata line, no third parent line.
      expect(block.children.length).toBe(2);
    }
    const metadata = rows[1]!.firstElementChild!.children[1]!;
    const parent = metadata.querySelector("a[href='/ws/issues/MUL-1']")!;
    expect(parent).not.toBeNull();
    expect(parent.querySelector("span[title]")).toHaveAttribute("title", "Parent [id] · [title]");
    expect(parent.querySelector("span[title]")).toHaveClass("truncate");
  });

  it("shows the whole title in a tooltip on hover and on keyboard focus", async () => {
    const title = "A long task title that is truncated in the table cell";
    renderRows([task({ title })]);
    const button = screen.getByRole("button", { name: title });
    expect(button).not.toHaveAttribute("title");

    await act(async () => {
      fireEvent.pointerEnter(button, { pointerType: "mouse" });
      fireEvent.mouseEnter(button);
      fireEvent.pointerMove(button, { pointerType: "mouse" });
      fireEvent.mouseMove(button);
    });
    expect(popup()).toHaveTextContent(title);
  });

  it("opens the whole title tooltip on keyboard focus", async () => {
    const user = userEvent.setup();
    const title = "A long task title that is truncated in the table cell";
    renderRows([task({ title })]);
    await user.tab();
    expect(screen.getByRole("button", { name: title })).toHaveFocus();
    expect(popup()).toHaveTextContent(title);
  });

  it("widens the task column and eases row hover without transition-all", () => {
    const { container } = renderRows([task()]);
    const row = container.querySelector("ul > li")!;
    expect(row.className).toContain("minmax(0,2.5fr)");
    // Narrow screens stack into a single column; only @3xl switches to the grid.
    expect(row.className).toContain("grid-cols-1");
    expect(row.className).toContain("@3xl:grid-cols-[");
    expect(row.className).toContain("duration-150");
    expect(row.className).toContain("ease-ui-out");
    expect(row.className).not.toContain("transition-all");
  });
});
