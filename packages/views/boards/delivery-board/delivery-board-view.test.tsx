/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BoardHeaderSyncState } from "../board-header-sync";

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

const mocks = vi.hoisted(() => ({
  risks: { fail: false, calls: 0 },
  tableProps: [] as Array<Record<string, unknown>>,
  workloadRenders: 0,
  workloadFetches: { days: 0, range: 0 },
  noProjectTotal: 0,
  noProjects: false,
}));

// Each call builds a fresh options object, exactly like the real
// `deliveryRisksOptions`: the query key is a new array every time, so anything
// that depends on its identity changes on every render.
vi.mock("@multica/core/delivery", () => {
  const rows = {
    items: [
      {
        project: {
          id: "p-1",
          workspace_id: "ws",
          title: "交付包",
          visibility: "workspace",
          description: null,
          icon: null,
          status: "in_progress",
          priority: "none",
          lead_type: "member",
          lead_id: "u-1",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          start_date: "2026-12-01",
          due_date: "2026-12-20",
          issue_count: 1,
          done_count: 0,
          resource_count: 0,
          progress: {
            unit: "issues",
            scope: 1,
            completed: 0,
            started: 0,
            unstarted: 1,
            cancelled: 0,
            percent: 0,
          },
        },
        delivery: null,
        health: { failed_issues: 0, blocked_issues: 0 },
        can_edit: true,
      },
    ],
    total: 1,
  };
  const risks = { items: [], total: 0, today: "2026-12-18", due_soon_days: 3 };
  return {
    deliveryKeys: {
      all: (wsId: string) => ["project", wsId, "delivery"],
      list: (wsId: string) => ["project", wsId, "delivery", "list"],
      risks: (wsId: string, today: string) => ["project", wsId, "delivery", "risks", today],
    },
    deliveryRowsOptions: () => ({
      queryKey: ["project", "ws", "delivery", "list"],
      queryFn: async () => (mocks.noProjects ? { items: [], total: 0 } : rows),
    }),
    deliveryRisksOptions: () => ({
      queryKey: ["project", "ws", "delivery", "risks", "2026-12-18"],
      queryFn: async () => {
        mocks.risks.calls += 1;
        if (mocks.risks.fail) throw new Error("boom");
        return risks;
      },
    }),
    noProjectDeliveryProgressOptions: () => ({
      queryKey: ["project", "ws", "delivery", "issues", "__no_project__", "progress"],
      queryFn: async () => ({ total: mocks.noProjectTotal, progress: undefined }),
    }),
  };
});

vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@multica/core/paths", () => ({ useCurrentWorkspace: () => ({ name: "Vertex-AI" }) }));
vi.mock("@multica/core/permissions", () => ({ useCurrentMember: () => ({ role: "admin", userId: "u-1" }) }));
vi.mock("@multica/core/issues/queries", () => ({
  issueDetailOptions: () => ({ queryKey: ["issue", "none"], queryFn: async () => null, enabled: false }),
}));
vi.mock("@multica/core/issue-workflows/queries", () => ({
  issueWorkflowListOptions: () => ({ queryKey: ["workflows", "ws"], queryFn: async () => [], enabled: false }),
}));
vi.mock("@multica/core/collaboration", () => ({
  collaborationOptions: (wsId: string, hours: number) => ({
    queryKey: ["collaboration", wsId, hours],
    queryFn: async () => null,
    enabled: false,
  }),
}));
vi.mock("../use-board-day", () => {
  // Stable identities, like the real hook: it memoizes its calendar and its
  // refresh callback, so a rerender alone never rebuilds them.
  const calendar = { timeZone: "Asia/Shanghai" };
  const refresh = () => {};
  return {
    useBoardDay: () => ({ calendar, today: "2026-12-18", refresh }),
  };
});

// Only the header-sync contract is under test here: the table and the embedded
// workload board each own their own queries and render tests.
vi.mock("./delivery-table", () => ({
  DeliveryTable: (props: Record<string, unknown>) => {
    mocks.tableProps.push(props);
    return <div>table</div>;
  },
}));
vi.mock("./workload/workload-board", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  const scope = ["dashboard", "ws", "workload", "u-1", null, "Asia/Shanghai"];
  // The real board's two reads: the rolling window and the pinned range that
  // carries the repository sweep.
  function WorkloadReads() {
    useQuery({
      queryKey: [...scope, "days", 7, "2026-12-18"],
      queryFn: async () => ++mocks.workloadFetches.days,
    });
    useQuery({
      queryKey: [...scope, "range", "2026-12-12", "2026-12-18"],
      queryFn: async () => ++mocks.workloadFetches.range,
    });
    return null;
  }
  return {
    WorkloadBoard: ({ projectsSection }: { projectsSection?: React.ReactNode }) => {
      mocks.workloadRenders += 1;
      return (
        <div>
          <WorkloadReads />
          {projectsSection}
        </div>
      );
    },
  };
});
vi.mock("../task-board/task-detail-drawer", () => ({ TaskDetailDrawer: () => null }));

import { DeliveryBoardView } from "./delivery-board-view";

afterEach(() => {
  cleanup();
  mocks.risks.fail = false;
  mocks.risks.calls = 0;
  mocks.tableProps.length = 0;
  mocks.workloadRenders = 0;
  mocks.workloadFetches.days = 0;
  mocks.workloadFetches.range = 0;
  mocks.noProjectTotal = 0;
  mocks.noProjects = false;
});

/**
 * The header contract BoardsPage owns: it stores whatever the board pushes and
 * re-renders the board when the pushed state changes. A board whose refresh
 * callback is rebuilt on every render therefore pushes a new header state on
 * every render — an infinite update loop (React #185) that blanks the page.
 */
function Harness({ onPush }: { onPush: () => void }) {
  const [, setHeader] = useState<BoardHeaderSyncState | null>(null);
  const onHeaderSync = useCallback(
    (next: BoardHeaderSyncState | null) => {
      onPush();
      setHeader((prev) => {
        if (prev === null && next === null) return prev;
        if (
          prev &&
          next &&
          prev.updatedAt === next.updatedAt &&
          prev.syncing === next.syncing &&
          prev.onRefresh === next.onRefresh &&
          (prev.autoRefresh ?? true) === (next.autoRefresh ?? true)
        ) {
          return prev;
        }
        return next;
      });
    },
    [onPush],
  );
  return <DeliveryBoardView onHeaderSync={onHeaderSync} />;
}

describe("DeliveryBoardView header sync", () => {
  it("pushes its sync state once per data change instead of looping on every render", async () => {
    const onPush = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <Harness onPush={onPush} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(onPush).toHaveBeenCalled());
    // The rows arrive after the first paint and legitimately push one more
    // header state; once the data has settled the sync state must stop moving.
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    const settled = onPush.mock.calls.length;
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(onPush.mock.calls.length).toBe(settled);
    expect(settled).toBeLessThanOrEqual(3);
  });

  it("refreshes the risk list with a single request", async () => {
    let header: BoardHeaderSyncState | null = null;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <DeliveryBoardView onHeaderSync={(next) => (header = next)} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(header).not.toBeNull());
    await waitFor(() => expect(mocks.risks.calls).toBe(1));
    await act(async () => {
      await header!.onRefresh();
    });
    expect(mocks.risks.calls).toBe(2);
  });

  it("refreshes the workload half of the page without re-running the pinned code range", async () => {
    let header: BoardHeaderSyncState | null = null;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <DeliveryBoardView onHeaderSync={(next) => (header = next)} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(header).not.toBeNull());
    await waitFor(() => expect(mocks.workloadFetches).toEqual({ days: 1, range: 1 }));
    await act(async () => {
      await header!.onRefresh();
    });
    expect(mocks.workloadFetches).toEqual({ days: 2, range: 1 });
  });

  it("tells the table when the risk list failed instead of passing no risks", async () => {
    mocks.risks.fail = true;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <DeliveryBoardView />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(mocks.tableProps.at(-1)?.riskState).toMatchObject({ isLoading: false, isError: true }),
    );
    const { onRetry } = mocks.tableProps.at(-1)!.riskState as { onRetry: () => void };
    mocks.risks.fail = false;
    await act(async () => onRetry());
    await waitFor(() =>
      expect(mocks.tableProps.at(-1)?.riskState).toMatchObject({ isLoading: false, isError: false }),
    );
  });

  it("re-renders only the delivery section, not the workload board, while searching", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <DeliveryBoardView />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(mocks.tableProps.length).toBeGreaterThan(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const workloadRenders = mocks.workloadRenders;
    const search = screen.getByRole("textbox", { name: "Search project, deliverable or next task" });
    fireEvent.change(search, { target: { value: "z" } });
    fireEvent.change(search, { target: { value: "zz" } });
    expect(screen.getByText(/No projects match/)).toBeInTheDocument();
    expect(mocks.workloadRenders).toBe(workloadRenders);
  });
});

describe("DeliveryBoardView 无项目 row", () => {
  function renderBoard() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <DeliveryBoardView />
      </QueryClientProvider>,
    );
  }

  it("follows the project filters: a search hides it like any project that does not match", async () => {
    mocks.noProjectTotal = 4;
    renderBoard();
    await waitFor(() => expect(mocks.tableProps.at(-1)?.noProject).toMatchObject({ total: 4 }));
    const search = screen.getByRole("textbox", { name: "Search project, deliverable or next task" });
    fireEvent.change(search, { target: { value: "交付" } });
    expect(mocks.tableProps.at(-1)?.noProject).toBeUndefined();
    fireEvent.change(search, { target: { value: "zz" } });
    expect(screen.getByText(/No projects match/)).toBeInTheDocument();
  });

  it("still lists tasks without a project when the workspace has no project", async () => {
    mocks.noProjectTotal = 2;
    mocks.noProjects = true;
    renderBoard();
    await waitFor(() => expect(mocks.tableProps.at(-1)?.noProject).toMatchObject({ total: 2 }));
    expect(mocks.tableProps.at(-1)?.rows).toEqual([]);
  });
});
