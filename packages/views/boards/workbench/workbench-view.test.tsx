/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Issue } from "@multica/core/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  search: "?view=workbench&scope=review&owner=agent",
  replace: vi.fn(),
  push: vi.fn(),
  rowsProps: null as null | Record<string, unknown>,
  items: [] as unknown[],
  inboxItems: [] as unknown[],
  recent: [] as { id: string; visitedAt: number }[],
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
  AppLink: ({ href, children, ...rest }: { href: string; children?: ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
  useNavigation: () => ({
    searchParams: new URLSearchParams(mocks.search),
    replace: mocks.replace,
    push: mocks.push,
  }),
}));
vi.mock("@multica/core/paths", () => ({
  issueRouteRef: (item: { id: string; identifier?: string }) => ({ id: item.id, identifier: item.identifier }),
  useWorkspacePaths: () => ({
    boards: () => "/ws/boards",
    issueDetail: (ref: { id: string; identifier?: string }) => `/ws/issues/${ref.identifier ?? ref.id}`,
  }),
}));
vi.mock("@multica/core/inbox/queries", () => ({
  inboxListOptions: () => ({ queryKey: ["inbox"], queryFn: async () => mocks.inboxItems }),
}));
vi.mock("@multica/core/issues/queries", () => ({
  issueDetailOptions: (_wsId: string, id: string) => ({
    queryKey: ["issue", id],
    queryFn: async () => null,
  }),
}));
vi.mock("@multica/core/issues/stores", () => ({
  selectRecentIssues: (_wsId: string) => (state: { recent: typeof mocks.recent }) => state.recent,
  useRecentIssuesStore: <T,>(selector: (state: { recent: typeof mocks.recent }) => T) =>
    selector({ recent: mocks.recent }),
}));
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
        items: mocks.items,
        total: mocks.items.length,
        counts: {
          all: mocks.items.length,
          mine: mocks.items.length,
          review: 0,
          waiting: 0,
          stale: 0,
          unassigned: 0,
          risk: 0,
          overdue: 0,
          due_soon: 0,
          trouble: 0,
        },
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
vi.mock("./workbench-rows", () => ({
  WorkbenchRows: (props: Record<string, unknown>) => {
    mocks.rowsProps = props;
    return null;
  },
  formatWorkbenchAge: () => "",
}));

import { WorkbenchView } from "./workbench-view";

afterEach(() => {
  cleanup();
  mocks.replace.mockReset();
  mocks.push.mockReset();
  mocks.rowsProps = null;
  mocks.items = [];
  mocks.inboxItems = [];
  mocks.recent = [];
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

  it("opens a mention row at the comment that mentioned the viewer", async () => {
    mocks.items = [{
      id: "issue-1",
      identifier: "MUL-7",
      title: "Review mentions",
      status: "todo",
      assignee_type: null,
      assignee_id: null,
      project_id: null,
      due_date: null,
      parent_identifier: null,
      parent_title: "",
      reason: "none",
      mentioned: true,
      review: false,
      stale: false,
      overdue: false,
      due_soon: false,
      trouble: false,
      waiting_since: null,
      last_active: "2026-12-18T00:00:00Z",
    }];
    mocks.inboxItems = [{
      id: "n-1",
      workspace_id: "ws",
      recipient_type: "member",
      recipient_id: "u-1",
      type: "mentioned",
      issue_id: "issue-1",
      read: false,
      archived: false,
      created_at: "2026-12-18T00:00:00Z",
      details: { comment_id: "comment-1" },
    }];
    renderView();
    await waitFor(() => expect(mocks.rowsProps).not.toBeNull());
    const openMention = mocks.rowsProps!.onOpenMention as (item: unknown) => void;
    openMention(mocks.items[0]);
    expect(mocks.push).toHaveBeenCalledWith("/ws/issues/MUL-7#comment-comment-1");
  });

  it("shows recently viewed tasks as a quick way back after leaving a mention", async () => {
    const issue = {
      id: "issue-1",
      identifier: "MUL-7",
      title: "Review mentions",
    } as unknown as Issue;
    mocks.recent = [{ id: "issue-1", visitedAt: 1 }];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Resolve the recent issue through the detail query used by the strip.
    const { issueDetailOptions } = await import("@multica/core/issues/queries");
    client.setQueryData(issueDetailOptions("ws", "issue-1").queryKey, issue);
    render(
      <QueryClientProvider client={client}>
        <WorkbenchView onHeaderSync={() => {}} />
      </QueryClientProvider>,
    );
    expect(await screen.findByLabelText("Recently viewed")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /MUL-7/ })).toHaveAttribute("href", "/ws/issues/MUL-7");
  });
});
