/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setApiInstance, type ApiClient } from "@multica/core/api";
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

import { DeliveryDrilldown } from "./delivery-drilldown";

afterEach(() => {
  cleanup();
  listIssues.mockReset();
});

const project = { id: "p-1", title: "交付包" } as Project;

function issue(n: number): Issue {
  return { id: `i-${n}`, identifier: `MUL-${n}`, title: `task ${n}`, status: "todo" } as Issue;
}

function page(count: number, total: number, from = 0) {
  return { issues: Array.from({ length: count }, (_, i) => issue(from + i)), total };
}

function renderDrilldown() {
  setApiInstance({ listIssues } as unknown as ApiClient);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <DeliveryDrilldown project={project} index={null} onOpenIssue={() => {}} />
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
