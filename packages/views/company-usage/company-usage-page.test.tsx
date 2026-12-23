import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@multica/core/api";
import { NavigationProvider, type NavigationAdapter } from "../navigation";
import { renderWithI18n } from "../test/i18n";
import en from "./locales/en.json";

const request = vi.hoisted(() => vi.fn());

vi.mock("@multica/core/api", async () => {
  const actual = await vi.importActual<typeof import("@multica/core/api")>("@multica/core/api");
  return {
    ...actual,
    api: new Proxy({}, {
      get: (_, name) => {
        if (name === "request") return request;
        if (name === "getBaseUrl") return () => "https://example.test";
        return async () => [];
      },
    }),
  };
});
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "me", timezone: "Asia/Shanghai" } };
  return { useAuthStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) };
});

import { CompanyUsagePage } from "./company-usage-page";

const report = {
  days: 30,
  timezone: "Asia/Shanghai",
  from: "2026-02-17",
  to: "2026-03-18",
  generated_at: "2026-03-18T04:00:00Z",
  admin_workspace: { id: "ws-1", name: "Vertex-AI", slug: "vertex-ai" },
  totals: {
    workspaces: 2, members: 5, active_members: 3, chats_started: 4, messages_sent: 1204,
    issues_created: 2, comments: 7, group_channel_messages: 5,
  },
  daily: [
    { date: "2026-03-17", active_members: 1, chats_started: 0, messages_sent: 2, issues_created: 0, comments: 0 },
    { date: "2026-03-18", active_members: 3, chats_started: 4, messages_sent: 1202, issues_created: 2, comments: 7 },
  ],
  workspaces: [
    {
      id: "ws-1", name: "Vertex-AI", slug: "vertex-ai", members: 4, active_members: 2,
      chats_started: 3, messages_sent: 900, issues_created: 1, comments: 5,
      last_active_on: "2026-03-18", viewer_role: "owner",
      agents: { total: 10, runs: 70, runs_succeeded: 60, runs_failed: 5, runs_cancelled: 5 },
      tasks: { created: 14, done: 10, closed: 1, completed: 12 },
      code: { repositories: 6, commits: 25, additions: 3400, deletions: 700 },
    },
    {
      id: "ws-2", name: "Harness 研发", slug: "harness", members: 1, active_members: 1,
      chats_started: 1, messages_sent: 304, issues_created: 1, comments: 2,
      last_active_on: "2026-03-17", viewer_role: null,
      agents: { total: 2, runs: 30, runs_succeeded: 20, runs_failed: 5, runs_cancelled: 5 },
      tasks: { created: 6, done: 2, closed: 2, completed: 3 },
      code: { repositories: 0, commits: 0, additions: 0, deletions: 0 },
    },
  ],
  agents: {
    total: 12, runs: 100, runs_succeeded: 80, runs_failed: 10, runs_cancelled: 10,
    daily: [
      { date: "2026-03-17", runs: 40, runs_succeeded: 32, runs_failed: 5, runs_cancelled: 3 },
      { date: "2026-03-18", runs: 60, runs_succeeded: 48, runs_failed: 5, runs_cancelled: 7 },
    ],
  },
  tasks: {
    created: 20, done: 12, closed: 3, completed: 15,
    daily: [
      { date: "2026-03-17", created: 5, completed: 2 },
      { date: "2026-03-18", created: 15, completed: 13 },
    ],
  },
  models: [
    {
      provider: "claude", model: "claude-opus-5-5", input_tokens: 1_000_000, output_tokens: 200_000,
      cache_read_tokens: 500_000, cache_write_tokens: 100_000, cost_usd_ticks: 5_000_000_000,
      uncosted_input_tokens: 0, uncosted_output_tokens: 0,
      uncosted_cache_read_tokens: 0, uncosted_cache_write_tokens: 0,
    },
    {
      provider: "codex", model: "gpt-6.3-astra", input_tokens: 500_000, output_tokens: 100_000,
      cache_read_tokens: 0, cache_write_tokens: 0, cost_usd_ticks: 0,
      uncosted_input_tokens: 500_000, uncosted_output_tokens: 100_000,
      uncosted_cache_read_tokens: 0, uncosted_cache_write_tokens: 0,
    },
  ],
  code: { repositories: 6, commits: 25, additions: 3400, deletions: 700 },
};

const adapter: NavigationAdapter = {
  push: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
  pathname: "/vertex-ai/company-usage",
  searchParams: new URLSearchParams(),
  hash: "",
  getShareableUrl: (path: string) => path,
};

function withQueries(children: React.ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NavigationProvider value={adapter}>{children}</NavigationProvider>
    </QueryClientProvider>
  );
}

function answer(access: { available: boolean } | Error, activity: unknown = report) {
  request.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/company/access")) {
      if (access instanceof Error) throw access;
      return access;
    }
    if (activity instanceof Error) throw activity;
    return activity;
  });
}

const tile = (measure: string) => within(document.querySelector<HTMLElement>(`[data-measure="${measure}"]`)!);
const table = (name: string) => within(document.querySelector<HTMLElement>(`[data-table="${name}"]`)!);
const workspaceRow = (name: string, slug: string) =>
  within(document.querySelector<HTMLElement>(`[data-table="${name}"] tr[data-workspace="${slug}"]`)!);

beforeEach(() => {
  request.mockReset();
});
afterEach(cleanup);

it("shows totals, trend, new stat panels and per-workspace rows, in the viewer's time zone", async () => {
  answer({ available: true });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith("/api/company/member-activity?days=30&tz=Asia%2FShanghai"),
  );
  expect(await screen.findByRole("heading", { level: 2, name: en.agents.title })).toBeInTheDocument();
  // The old top-left note and scope text are gone; the period control stays.
  expect(screen.queryByText(/Page views are not recorded/)).toBeNull();
  expect(screen.queryByText(/Covers all 2 workspaces/)).toBeNull();
  expect(screen.getByRole("button", { name: "30 days" })).toBeVisible();
  expect(screen.getByRole("button", { name: "7 days" })).toBeVisible();
  expect(screen.getByRole("button", { name: "90 days" })).toBeVisible();

  expect(await screen.findByText("1,204")).toBeVisible();
  expect(tile("messages_sent").getByText("1,204")).toBeVisible();
  expect(tile("active_members").getByText("3")).toBeVisible();

  // Agents: count, runs, success rate (completed / (completed + failed)).
  expect(tile("agents_total").getByText("12")).toBeVisible();
  expect(tile("agent_runs").getByText("100")).toBeVisible();
  expect(tile("agent_success_rate").getByText("89%")).toBeVisible();
  expect(tile("agent_failed").getByText("10")).toBeVisible();
  expect(workspaceRow("agents", "vertex-ai").getByText("10")).toBeVisible();
  expect(workspaceRow("agents", "vertex-ai").getByText("92%")).toBeVisible();

  // Tasks: completed by completion time and completion rate of created tasks.
  expect(tile("tasks_completed").getByText("15")).toBeVisible();
  expect(tile("task_completion_rate").getByText("60%")).toBeVisible();
  expect(tile("tasks_created").getByText("20")).toBeVisible();
  expect(tile("tasks_closed").getByText("3")).toBeVisible();
  expect(workspaceRow("tasks", "harness").getByText("33%")).toBeVisible();

  // Models: usage, token total and cost estimate.
  expect(tile("models_count").getByText("2")).toBeVisible();
  expect(tile("models_providers").getByText("2")).toBeVisible();
  expect(tile("models_tokens").getByText("2.4M")).toBeVisible();
  expect(tile("models_cost").getByText(/^\$/)).toBeVisible();
  expect(table("models").getByText("claude-opus-5-5")).toBeVisible();
  expect(table("models").getByText("gpt-6.3-astra")).toBeVisible();
  expect(table("models").getByText("1,800,000")).toBeVisible();

  // Code: repositories, commits and lines.
  expect(tile("code_repositories").getByText("6")).toBeVisible();
  expect(tile("code_additions").getByText("3,400")).toBeVisible();
  expect(tile("code_deletions").getByText("700")).toBeVisible();
  expect(tile("code_commits").getByText("25")).toBeVisible();
  expect(workspaceRow("code", "vertex-ai").getByText("6")).toBeVisible();

  // The viewer's own workspace links into its usage page; the other does not.
  const own = table("activity").getByRole("link", { name: /Vertex-AI/ });
  expect(own.getAttribute("href")).toBe("/vertex-ai/usage");
  expect(table("activity").queryByRole("link", { name: /Harness 研发/ })).toBeNull();
  expect(screen.getByText(en.table.admin_tag)).toBeVisible();
});

it("asks for nothing and explains when the viewer is not a company admin", async () => {
  answer({ available: false });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  expect(await screen.findByText(en.forbidden_title)).toBeInTheDocument();
  expect(request).not.toHaveBeenCalledWith(expect.stringContaining("member-activity"));
});

it("explains a 403 from the report the same way", async () => {
  answer({ available: true }, new ApiError("forbidden", 403, "Forbidden", ""));
  renderWithI18n(withQueries(<CompanyUsagePage />));
  expect(await screen.findByText(en.forbidden_title)).toBeInTheDocument();
});

it("names a measure the server could not read as unavailable, never as zero", async () => {
  answer({ available: true }, {
    ...report,
    totals: { ...report.totals, active_members: null, comments: null },
    daily: report.daily.map((day) => ({ ...day, active_members: null })),
    workspaces: report.workspaces.map((row) => ({ ...row, active_members: null, comments: null })),
  });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByText(en.trend.title);
  expect(tile("active_members").getByText(en.unavailable)).toBeVisible();
  expect(tile("active_members").queryByText("0")).toBeNull();
  expect(tile("messages_sent").getByText("1,204")).toBeVisible();
  const row = document.querySelector<HTMLElement>('[data-table="activity"] tr[data-workspace="harness"]')!;
  expect(within(row).getAllByText(en.unavailable)).toHaveLength(2);
  expect(screen.getByText(en.partial_note)).toBeVisible();
});

it("names failed agent, task, model and code reads as unavailable", async () => {
  answer({ available: true }, {
    ...report,
    agents: {
      ...report.agents,
      total: null, runs: null, runs_succeeded: null, runs_failed: null, runs_cancelled: null,
      daily: report.agents.daily.map((day) => ({
        ...day, runs: null, runs_succeeded: null, runs_failed: null, runs_cancelled: null,
      })),
    },
    tasks: {
      ...report.tasks,
      created: null, done: null, closed: null, completed: null,
      daily: report.tasks.daily.map((day) => ({ ...day, created: null, completed: null })),
    },
    models: null,
    code: { repositories: null, commits: null, additions: null, deletions: null },
  });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.agents.title });
  expect(tile("agents_total").getByText(en.unavailable)).toBeVisible();
  expect(tile("agent_runs").getByText(en.unavailable)).toBeVisible();
  expect(tile("agent_success_rate").getByText(en.unavailable)).toBeVisible();
  expect(tile("tasks_completed").getByText(en.unavailable)).toBeVisible();
  expect(tile("task_completion_rate").getByText(en.unavailable)).toBeVisible();
  expect(tile("models_tokens").getByText(en.unavailable)).toBeVisible();
  expect(tile("code_additions").getByText(en.unavailable)).toBeVisible();
  expect(screen.getAllByText(en.models.unavailable).length).toBeGreaterThan(0);
  expect(screen.getByText(en.partial_note)).toBeVisible();
});

it("treats an older response without the new sections as unavailable, not zero", async () => {
  const { agents: _agents, tasks: _tasks, models: _models, code: _code, ...legacy } = report;
  answer({ available: true }, {
    ...legacy,
    workspaces: report.workspaces.map(({ agents: _wa, tasks: _wt, code: _wc, ...row }) => row),
  });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.agents.title });
  expect(tile("agents_total").getByText(en.unavailable)).toBeVisible();
  expect(tile("tasks_created").getByText(en.unavailable)).toBeVisible();
  expect(tile("models_count").getByText(en.unavailable)).toBeVisible();
  expect(tile("code_repositories").getByText(en.unavailable)).toBeVisible();
});

it("says so when the instance has no workspaces", async () => {
  answer({ available: true }, { ...report, totals: { ...report.totals, workspaces: 0, members: 0 }, workspaces: [] });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  expect(await screen.findByText(en.empty_title)).toBeInTheDocument();
});

it("changes the period", async () => {
  answer({ available: true });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await userEvent.click(await screen.findByRole("button", { name: "90 days" }));
  await waitFor(() => expect(request).toHaveBeenLastCalledWith("/api/company/member-activity?days=90&tz=Asia%2FShanghai"));
});

it("offers a retry when the report cannot be loaded", async () => {
  answer({ available: true }, new Error("down"));
  renderWithI18n(withQueries(<CompanyUsagePage />));
  const retry = await screen.findByRole("button", { name: en.retry });
  answer({ available: true });
  await userEvent.click(retry);
  expect(await screen.findByText(en.trend.title)).toBeInTheDocument();
});
