/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { DashboardWorkload, DashboardWorkloadPerson } from "@multica/core/types";

const { getDashboardWorkload, request } = vi.hoisted(() => ({ getDashboardWorkload: vi.fn(), request: vi.fn() }));

vi.mock("@multica/core/api", () => ({ api: { getDashboardWorkload, request } }));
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
vi.mock("../../i18n", async () => {
  const boards = (await import("../../locales/en.json")).default;
  return { useBoardsT: () => ({ t: (selector: (dict: typeof boards) => string) => selector(boards) }) };
});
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

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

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

const volume = { user_id: "u1", commits: 4, code_merges: 1, code_additions: 30, code_deletions: 2, code_repos: 1 };

function codeAnswer(to: string, over: Record<string, unknown> = {}) {
  return { from, to, code_status: "ok", code_repos_connected: 1, code_repos_read: 1, code: [{ ...volume, ...over }] };
}

const cutoffOf = (path: string) => new URL(path, "https://example.test").searchParams.get("to");

function renderBoard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorkloadBoard wsId="ws" workspaceName="Vertex AI" />
    </QueryClientProvider>,
  );
  return client;
}

const commits = () => screen.queryByRole("button", { name: "Commits" });
const exportButton = () => screen.getByRole("button", { name: "Export data" });

it("keeps the code columns and the export through an automatic refresh", async () => {
  let finishSecondCode: (data: unknown) => void = () => {};
  getDashboardWorkload
    .mockResolvedValueOnce(report(first))
    .mockResolvedValueOnce(report(second, { people: [person({ issues_created: 7 })] }));
  request.mockImplementation((path: string) =>
    cutoffOf(path) === first
      ? Promise.resolve(codeAnswer(first))
      : new Promise((resolve) => { finishSecondCode = resolve; }));
  const client = renderBoard();
  await waitFor(() => expect(commits()).toBeInTheDocument());
  expect(exportButton()).toBeEnabled();

  await act(() => client.refetchQueries(workloadRefreshFilter("ws")));
  await waitFor(() => expect(request.mock.calls.map(([path]) => cutoffOf(path))).toEqual([first, second]));
  // The code half of the refresh is still loading; the roster is already new.
  expect(commits()).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "4" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "7" })).toBeInTheDocument();
  expect(exportButton()).toBeEnabled();
  // The cutoff belongs to the roster on screen.
  expect(screen.getByText(/^Cutoff /).textContent).toContain("10:01");

  await act(async () => finishSecondCode(codeAnswer(second, { commits: 9 })));
  await waitFor(() => expect(screen.getByRole("cell", { name: "9" })).toBeInTheDocument());
  // One roster read per refresh; the code read never repeats it.
  expect(getDashboardWorkload).toHaveBeenCalledTimes(2);
  client.clear();
});

it("keeps the roster and unlocks the export when the code figures cannot be read", async () => {
  getDashboardWorkload.mockResolvedValueOnce(report(first));
  request.mockRejectedValueOnce(new Error("bad gateway"));
  const client = renderBoard();
  await waitFor(() => expect(exportButton()).toBeEnabled());
  expect(screen.getByText("Ada")).toBeInTheDocument();
  expect(commits()).not.toBeInTheDocument();
  client.clear();
});
