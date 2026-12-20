/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  search: "?view=workbench&scope=review&owner=agent",
  replace: vi.fn(),
}));

vi.mock("../i18n", async () => {
  const en = (await import("../locales/en.json")).default;
  return {
    useBoardsT: () => ({
      t: (selector: (dict: typeof en) => unknown) => {
        const out = selector(en);
        return typeof out === "string" ? out : "";
      },
    }),
  };
});
vi.mock("../../navigation", () => ({
  useNavigation: () => ({
    searchParams: new URLSearchParams(mocks.search),
    replace: mocks.replace,
  }),
}));
vi.mock("@multica/core/paths", () => ({ useWorkspacePaths: () => ({ boards: () => "/ws/boards" }) }));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => ({ userId: "u-1" }) }));
vi.mock("@multica/core/projects/queries", () => ({
  projectListOptions: () => ({ queryKey: ["projects"], queryFn: async () => [] }),
}));
vi.mock("@multica/core/collaboration", () => ({
  collaborationOptions: () => ({ queryKey: ["collaboration"], queryFn: async () => null }),
}));
vi.mock("@multica/core/issue-workflows/queries", () => ({
  issueWorkflowListOptions: () => ({ queryKey: ["workflows"], queryFn: async () => [] }),
}));
vi.mock("@multica/core/workbench", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/workbench")>();
  return {
    ...actual,
    workbenchOptions: () => ({
      queryKey: ["workbench"],
      queryFn: async () => ({
        items: [],
        total: 0,
        counts: { all: 0, mine: 0, review: 0, waiting: 0, stale: 0, unassigned: 0, risk: 0, overdue: 0, due_soon: 0, trouble: 0 },
        generated_at: "2026-12-18T00:00:00Z",
        oldest_wait: null,
      }),
    }),
  };
});
vi.mock("../use-board-day", () => {
  const refresh = () => {};
  return { useBoardDay: () => ({ today: "2026-12-18", refresh }) };
});
vi.mock("../task-board/task-detail-drawer", () => ({ TaskDetailDrawer: () => null }));
vi.mock("./workbench-rows", () => ({ WorkbenchRows: () => null, formatWorkbenchAge: () => "" }));

import { WorkbenchView } from "./workbench-view";

afterEach(() => {
  cleanup();
  mocks.replace.mockReset();
});

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorkbenchView onHeaderSync={() => {}} />
    </QueryClientProvider>,
  );
}

describe("WorkbenchView filters", () => {
  it("clears the owner and search but stays on the current tab", () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    const target = mocks.replace.mock.calls.at(-1)?.[0] as string;
    const params = new URLSearchParams(target.slice(target.indexOf("?")));
    expect(params.get("scope")).toBe("review");
    expect(params.get("owner")).toBeNull();
  });

  it("moves to every open task only from the empty state's own button", async () => {
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: "View all open tasks" }));
    const target = mocks.replace.mock.calls.at(-1)?.[0] as string;
    const params = new URLSearchParams(target.slice(target.indexOf("?")));
    expect(params.get("scope")).toBe("all");
  });
});
