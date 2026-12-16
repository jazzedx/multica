/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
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
vi.mock("@multica/core/issue-workflows/queries", () => ({
  issueWorkflowListOptions: () => ({ queryKey: ["workflows", "ws-1"], queryFn: async () => [] }),
  issueStatusWorkflow: () => null,
  workflowStep: () => null,
}));

// The list is the unit under test's only data source. Fake the options object
// so `useInfiniteQuery` runs for real and the test sees actual paging.
const listIssues = vi.fn();
vi.mock("@multica/core/delivery/queries", () => ({
  projectDeliveryIssuesOptions: () => ({
    queryKey: ["delivery", "ws-1", "issues", "p-1"],
    queryFn: ({ pageParam }: { pageParam: number }) => listIssues(pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage: { issues: Issue[]; total: number }, allPages: { issues: Issue[] }[]) => {
      const loaded = allPages.reduce((count, page) => count + page.issues.length, 0);
      if (lastPage.issues.length === 0 || loaded >= lastPage.total) return undefined;
      return loaded;
    },
  }),
}));

import { DeliveryDrilldown } from "./delivery-drilldown";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const project = { id: "p-1", title: "交付包" } as Project;

function issue(n: number): Issue {
  return { id: `i-${n}`, identifier: `MUL-${n}`, title: `task ${n}`, status: "todo" } as Issue;
}

function page(count: number, total: number, from = 0) {
  return { issues: Array.from({ length: count }, (_, i) => issue(from + i)), total };
}

function renderDrilldown() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <table>
        <tbody>
          <tr>
            <td>
              <DeliveryDrilldown
                project={project}
                index={null}
                nowIso="2026-12-15T00:00:00Z"
                onOpenIssue={() => {}}
              />
            </td>
          </tr>
        </tbody>
      </table>
    </QueryClientProvider>,
  );
}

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

    await waitFor(() => expect(listIssues).toHaveBeenLastCalledWith(50));
    expect(await screen.findByText("Showing 100 of 137 tasks")).toBeInTheDocument();
  });

  it("drops the total and the button once every task is on screen", async () => {
    listIssues.mockResolvedValue(page(4, 4));
    renderDrilldown();

    expect(await screen.findByText("task 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Showing \d+ of \d+ tasks/)).not.toBeInTheDocument();
  });
});
