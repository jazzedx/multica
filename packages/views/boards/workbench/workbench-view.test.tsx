/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import type { Issue } from "@multica/core/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  search: "?view=workbench&scope=review&owner=agent",
  replace: vi.fn(),
  replaceSearch: vi.fn() as undefined | ReturnType<typeof vi.fn>,
  setSearch: null as null | ((search: string) => void),
  push: vi.fn(),
  rowsProps: null as null | Record<string, unknown>,
  items: [] as unknown[],
  inboxItems: [] as unknown[],
  recent: [] as { id: string; visitedAt: number }[],
  projects: [] as { id: string; title: string }[],
  filters: null as null | { owner: string; offset: number; limit: number },
  total: null as null | number,
  requestCount: 0,
  holdNextRequest: false,
  release: null as null | (() => void),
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
  useNavigation: () => {
    const [search, setSearch] = useState(mocks.search);
    mocks.setSearch = (next: string) => {
      mocks.search = next;
      setSearch(next);
    };
    return {
      searchParams: new URLSearchParams(search),
      replace: mocks.replace,
      replaceSearch: mocks.replaceSearch,
      push: mocks.push,
    };
  },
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
  projectKeys: { all: (wsId: string) => ["projects", wsId] },
  projectListOptions: () => ({ queryKey: ["projects"], queryFn: async () => mocks.projects }),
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
    workbenchOptions: (wsId: string, userId: string, filter: { owner: string; offset: number; limit: number }) => {
      mocks.filters = { owner: filter.owner, offset: filter.offset, limit: filter.limit };
      const real = actual.workbenchOptions(wsId, userId, filter as never);
      return {
        queryKey: real.queryKey,
        placeholderData: real.placeholderData,
        queryFn: async () => {
          const request = ++mocks.requestCount;
          if (mocks.holdNextRequest && request > 1) {
            await new Promise<void>((resolve) => {
              mocks.release = resolve;
            });
          }
          return {
            items: mocks.items,
            total: mocks.total ?? mocks.items.length,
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
          };
        },
      };
    },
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
  mocks.release?.();
  cleanup();
  mocks.replace.mockReset();
  mocks.replaceSearch?.mockReset();
  mocks.replaceSearch = vi.fn((params: URLSearchParams) => {
    mocks.setSearch?.("?" + params.toString());
  });
  mocks.push.mockReset();
  mocks.setSearch = null;
  mocks.search = "?view=workbench&scope=review&owner=agent";
  mocks.rowsProps = null;
  mocks.items = [];
  mocks.inboxItems = [];
  mocks.recent = [];
  mocks.projects = [];
  mocks.filters = null;
  mocks.total = null;
  mocks.requestCount = 0;
  mocks.holdNextRequest = false;
  mocks.release = null;
});

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <WorkbenchView onHeaderSync={() => {}} />
    </QueryClientProvider>,
  );
}

function lastSearchParams() {
  const params = mocks.replaceSearch?.mock.calls.at(-1)?.[0] as URLSearchParams | undefined;
  if (params) return params;
  const target = mocks.replace.mock.calls.at(-1)?.[0] as string;
  return new URLSearchParams(target.slice(target.indexOf("?")));
}

function task(id: string, identifier: string, title: string) {
  return {
    id,
    identifier,
    title,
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
  };
}

describe("WorkbenchView filters", () => {
  it("clears the owner and search but stays on the current tab", () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    const params = lastSearchParams();
    expect(params.get("scope")).toBe("review");
    expect(params.get("owner")).toBeNull();
  });

  it("moves to every open task only from the empty state's own button", async () => {
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: "View all open tasks" }));
    const params = lastSearchParams();
    expect(params.get("scope")).toBe("all");
  });

  it("switches the owner filter in place through replaceSearch", () => {
    renderView();
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    expect(mocks.replace).not.toHaveBeenCalled();
    const params = mocks.replaceSearch!.mock.calls.at(-1)?.[0] as URLSearchParams;
    expect(params.get("owner")).toBe("member");
    expect(params.get("scope")).toBe("review");
    expect(mocks.filters?.owner).toBe("member");
  });

  it("falls back to a path replace when the platform has no replaceSearch", () => {
    mocks.replaceSearch = undefined;
    renderView();
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    const target = mocks.replace.mock.calls.at(-1)?.[0] as string;
    expect(target.startsWith("/ws/boards?")).toBe(true);
    expect(new URLSearchParams(target.slice(target.indexOf("?"))).get("owner")).toBe("member");
  });

  it("keeps the previous rows up while the new filter loads, with no skeleton and no dashes", async () => {
    mocks.items = [task("issue-1", "MUL-7", "Review mentions")];
    mocks.holdNextRequest = true;
    const { container } = renderView();
    await waitFor(() => expect(mocks.rowsProps).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    await waitFor(() => expect(mocks.requestCount).toBe(2));
    const rows = mocks.rowsProps!.items as unknown[];
    expect(rows).toHaveLength(1);
    expect(container.querySelector("[data-slot='skeleton']")).toBeNull();
    expect(screen.queryByLabelText(/—/)).toBeNull();
    expect(screen.getByRole("button", { name: "People" })).toHaveAttribute("aria-pressed", "true");
  });

  it("returns to the first page when the filter changes", async () => {
    mocks.items = [task("issue-1", "MUL-7", "Review mentions")];
    mocks.total = 45;
    renderView();
    await screen.findByRole("button", { name: "Next page" });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(mocks.filters?.offset).toBe(20));
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    await waitFor(() => expect(mocks.filters?.owner).toBe("member"));
    expect(mocks.filters?.offset).toBe(0);
  });

  it("lists long project names whole in the dropdown, with the full name as a title", async () => {
    mocks.projects = [{ id: "p-1", title: "Multica 快速修复" }];
    renderView();
    fireEvent.click(screen.getByRole("combobox", { name: "All projects" }));
    const option = await screen.findByRole("option", { name: "Multica 快速修复" });
    const label = option.querySelector("[title='Multica 快速修复']");
    expect(label).not.toBeNull();
    expect(label).toHaveClass("truncate");
    const content = document.querySelector("[data-slot='select-content']");
    expect(content).toHaveClass("w-auto");
    // Narrow screens pin the list to the trigger and keep it inside the viewport.
    expect(content).toHaveClass("max-sm:w-(--anchor-width)");
    expect(content).toHaveClass("max-w-[min(24rem,calc(var(--available-width)-1rem))]");
  });

  it("stacks the filter bar on narrow containers and stretches each control", () => {
    renderView();
    const combobox = screen.getByRole("combobox", { name: "All projects" });
    expect(combobox).toHaveClass("w-full", "@xl:w-44");
    expect(combobox.className).not.toContain("@sm:w-44");
    const bar = combobox.closest("div.flex")!;
    expect(bar.className).toContain("flex-col");
    expect(bar.className).toContain("@xl:flex-row");
    const ownerTrack = document.querySelector("[aria-label='Owner type']")!;
    expect(ownerTrack.parentElement!.className).toContain("w-full");
    expect(ownerTrack.parentElement!.className).toContain("@xl:w-auto");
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
