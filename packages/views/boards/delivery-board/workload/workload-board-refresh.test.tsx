/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { DashboardWorkload, DashboardWorkloadPerson } from "@multica/core/types";

const { getDashboardWorkload } = vi.hoisted(() => ({ getDashboardWorkload: vi.fn() }));

vi.mock("@multica/core/api", () => ({ api: { getDashboardWorkload } }));
vi.mock("./workload-plot", () => ({ WorkloadPlot: () => <div data-testid="plot" /> }));
vi.mock("./workload-trend", () => ({ WorkloadTrendPanel: () => null }));
vi.mock("./workload-compare-view", () => ({ WorkloadCompareView: () => null }));
vi.mock("../../../common/board-select", () => ({ BoardSelect: () => null }));
vi.mock("../../use-board-day", () => ({
  useBoardDay: () => ({ calendar: { timeZone: "UTC" }, today: "2026-12-18", refresh: () => {} }),
}));
vi.mock("../../../navigation", () => ({ AppLink: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ issueDetail: () => "#" }),
  issueRouteRef: () => ({}),
}));
vi.mock("@multica/core/auth", () => ({
  useAuthStore: (selector: (state: { user: { id: string } }) => unknown) => selector({ user: { id: "u1" } }),
}));
vi.mock("@multica/core/appearance", () => ({ useReducedMotion: () => true }));
vi.mock("@multica/core/projects/queries", () => ({
  projectListOptions: () => ({ queryKey: ["projects"], queryFn: async () => [] }),
}));
vi.mock("../../../i18n", async () => {
  const en = (await import("../../../locales/en/overview.json")).default;
  const translate = (selector: (dict: Record<string, string>) => string, vars?: Record<string, string>) => {
    let out = selector(en as Record<string, string>) ?? "";
    for (const [key, value] of Object.entries(vars ?? {})) out = out.replaceAll(`{{${key}}}`, value);
    return out;
  };
  return { useT: () => ({ t: translate }), useLocale: () => "en" };
});

import { workloadRefreshFilter } from "./queries";
import { WorkloadBoard } from "./workload-board";

afterEach(cleanup);

const from = "2026-12-12T00:00:00Z";
const first = "2026-12-18T10:00:00Z";
const second = "2026-12-18T10:01:00Z";

function person(over: Partial<DashboardWorkloadPerson> = {}): DashboardWorkloadPerson {
  return {
    member_id: "m1", user_id: "u1", name: "Ada", avatar_url: null, role: "member", agents: 0,
    issues_created: 1, issues_done: 1, issues_active: 0, issues_assigned: 0, comments: 0,
    runs: 0, runs_failed: 0, run_seconds: 0, tokens: 0, cost_usd_ticks: 0,
    prs_merged: 0, additions: 0, deletions: 0, ...over,
  };
}

function report(to: string, over: Partial<DashboardWorkload> = {}): DashboardWorkload {
  return { from, to, days: 7, people: [person()], code_status: "pending", ...over };
}

const code = { commits: 4, code_merges: 1, code_additions: 30, code_deletions: 2, code_repos: 1 };

it("keeps the code columns and the export through an automatic refresh", async () => {
  let finishSecondCode: (data: DashboardWorkload) => void = () => {};
  let rosterReads = 0;
  getDashboardWorkload.mockImplementation((params: { to?: string }) => {
    if (!params.to) return Promise.resolve(report(++rosterReads === 1 ? first : second));
    if (params.to === first) return Promise.resolve(report(first, { people: [person(code)], code_status: "ok" }));
    return new Promise((resolve) => { finishSecondCode = resolve; });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorkloadBoard wsId="ws" workspaceName="Vertex AI" />
    </QueryClientProvider>,
  );
  const commits = () => screen.queryByRole("button", { name: "Commits" });
  const exportButton = () => screen.getByRole("button", { name: "Export data" });
  await waitFor(() => expect(commits()).toBeInTheDocument());
  expect(exportButton()).toBeEnabled();

  await act(() => client.refetchQueries(workloadRefreshFilter("ws")));
  await waitFor(() => expect(getDashboardWorkload).toHaveBeenCalledWith(expect.objectContaining({ to: second })));
  // The second half of the refresh is still loading.
  expect(commits()).toBeInTheDocument();
  expect(exportButton()).toBeEnabled();
  // The cutoff belongs to the roster on screen, not to the answer in flight.
  expect(screen.getByText(/^Cutoff /).textContent).toContain("10:00");

  await act(async () => finishSecondCode(report(second, { people: [person({ ...code, commits: 9 })], code_status: "ok" })));
  await waitFor(() => expect(screen.getByRole("cell", { name: "9" })).toBeInTheDocument());
  expect(screen.getByText(/^Cutoff /).textContent).toContain("10:01");
  client.clear();
});
