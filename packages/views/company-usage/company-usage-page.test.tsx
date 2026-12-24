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

const claudeModel = {
  provider: "claude", model: "claude-opus-5-5", input_tokens: 1_000_000, output_tokens: 200_000,
  cache_read_tokens: 500_000, cache_write_tokens: 100_000, cost_usd_ticks: 5_000_000_000,
  uncosted_input_tokens: 0, uncosted_output_tokens: 0,
  uncosted_cache_read_tokens: 0, uncosted_cache_write_tokens: 0,
};
const codexModel = {
  provider: "codex", model: "gpt-6.3-astra", input_tokens: 500_000, output_tokens: 100_000,
  cache_read_tokens: 0, cache_write_tokens: 0, cost_usd_ticks: 0,
  uncosted_input_tokens: 500_000, uncosted_output_tokens: 100_000,
  uncosted_cache_read_tokens: 0, uncosted_cache_write_tokens: 0,
};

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
      last_active_on: "2026-03-18", viewer_role: "owner", owner_email: "owner@poissonsoft.com",
      agents: { total: 10, runs: 70, runs_succeeded: 60, runs_failed: 5, runs_cancelled: 5 },
      tasks: { created: 14, done: 10, closed: 1, completed: 12 },
      models: [claudeModel],
      member_models: [
        { ...claudeModel, user_id: "u1", user_name: "Alice" },
        { ...claudeModel, user_id: "", user_name: "", input_tokens: 1000, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd_ticks: 0 },
      ],
      projects: { total: 3, active: 1, completed: 1, issues: 9, done_issues: 6 },
      code: { repositories: 6, commits: 25, additions: 3400, deletions: 700 },
    },
    {
      id: "ws-2", name: "Harness 研发", slug: "harness", members: 1, active_members: 1,
      chats_started: 1, messages_sent: 304, issues_created: 1, comments: 2,
      last_active_on: "2026-03-17", viewer_role: null, owner_email: "owner@hustcad.com",
      agents: { total: 2, runs: 30, runs_succeeded: 20, runs_failed: 5, runs_cancelled: 5 },
      tasks: { created: 6, done: 2, closed: 2, completed: 3 },
      models: [codexModel],
      member_models: [{ ...codexModel, user_id: "u2", user_name: "Bob" }],
      projects: { total: 1, active: 0, completed: 1, issues: 2, done_issues: 1 },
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
  models: [claudeModel, codexModel],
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
const section = (name: string) => document.querySelector<HTMLElement>(`[data-section="${name}"]`)!;
const table = (name: string) => within(document.querySelector<HTMLElement>(`[data-table="${name}"]`)!);
const workspaceRow = (slug: string) =>
  document.querySelector<HTMLElement>(`[data-table="detail"] tr[data-workspace="${slug}"]`)!;
const cell = (slug: string, col: string) =>
  workspaceRow(slug).querySelector<HTMLElement>(`[data-col="${col}"]`)!;

beforeEach(() => {
  request.mockReset();
});
afterEach(cleanup);

it("renders cards, a 2×2 visualization grid and one merged detail table", async () => {
  answer({ available: true });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith("/api/company/member-activity?days=30&tz=Asia%2FShanghai"),
  );
  expect(await screen.findByRole("heading", { level: 2, name: en.trend.title })).toBeInTheDocument();
  // The old top-left note and scope text are gone; the period control stays.
  expect(screen.queryByText(/Page views are not recorded/)).toBeNull();
  expect(screen.queryByText(/Covers all 2 workspaces/)).toBeNull();
  expect(screen.getByRole("button", { name: "30 days" })).toBeVisible();
  expect(screen.getByRole("button", { name: "7 days" })).toBeVisible();
  expect(screen.getByRole("button", { name: "90 days" })).toBeVisible();

  // Region 1: every statistic card sits together in the cards section.
  const cards = section("cards");
  expect(cards.querySelectorAll("[data-measure]")).toHaveLength(20);
  expect(tile("active_members").getByText("3")).toBeVisible();
  expect(tile("messages_sent").getByText("1,204")).toBeVisible();
  expect(tile("agents_total").getByText("12")).toBeVisible();
  expect(tile("agent_runs").getByText("100")).toBeVisible();
  expect(tile("agent_success_rate").getByText("89%")).toBeVisible();
  expect(tile("agent_failed").getByText("10")).toBeVisible();
  expect(tile("tasks_completed").getByText("15")).toBeVisible();
  expect(tile("task_completion_rate").getByText("60%")).toBeVisible();
  expect(tile("tasks_created").getByText("20")).toBeVisible();
  expect(tile("tasks_closed").getByText("3")).toBeVisible();
  expect(tile("models_count").getByText("2")).toBeVisible();
  expect(tile("models_providers").getByText("2")).toBeVisible();
  expect(tile("models_tokens").getByText("2.4M")).toBeVisible();
  expect(tile("models_cost").getByText(/^\$/)).toBeVisible();
  expect(tile("code_repositories").getByText("6")).toBeVisible();
  expect(tile("code_additions").getByText("3,400")).toBeVisible();
  expect(tile("code_deletions").getByText("700")).toBeVisible();
  expect(tile("code_commits").getByText("25")).toBeVisible();

  // Region 2: daily trend, agents, task completion and models cost in 2×2.
  const visuals = section("visuals");
  expect(visuals.className).toContain("lg:grid-cols-2");
  expect(within(visuals).getAllByRole("heading", { level: 2 })).toHaveLength(4);
  for (const title of [en.trend.title, en.agents.title, en.tasks.title, en.models.title]) {
    expect(within(visuals).getByRole("heading", { level: 2, name: title })).toBeVisible();
  }

  // Region 3: one merged table carries every workspace statistic.
  const details = section("details");
  expect(document.querySelectorAll("table")).toHaveLength(1);
  expect(details.querySelector('[data-table="detail"]')).not.toBeNull();

  const vertex = workspaceRow("vertex-ai");
  expect(within(vertex).getByText("900")).toBeVisible();
  expect(within(vertex).getByText("70")).toBeVisible();
  expect(within(vertex).getByText("92%")).toBeVisible();
  expect(within(vertex).getByText("14")).toBeVisible();
  expect(within(vertex).getByText("71%")).toBeVisible();
  expect(within(vertex).getByText("3,400")).toBeVisible();
  expect(cell("vertex-ai", "models_count").textContent).toBe("1");
  expect(cell("vertex-ai", "models_tokens").textContent).toBe("1.8M");
  expect(cell("vertex-ai", "models_cost").textContent).toBe("$0.50");

  expect(cell("harness", "models_count").textContent).toBe("1");
  expect(cell("harness", "models_tokens").textContent).toBe("600k");
  expect(cell("harness", "models_cost").textContent).toMatch(/^\$/);

  // The viewer's own workspace links into its usage page; the other does not.
  const own = table("detail").getByRole("link", { name: /Vertex-AI/ });
  expect(own.getAttribute("href")).toBe("/vertex-ai/usage");
  expect(table("detail").queryByRole("link", { name: /Harness 研发/ })).toBeNull();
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
  await screen.findByRole("heading", { level: 2, name: en.trend.title });
  expect(tile("active_members").getByText(en.unavailable)).toBeVisible();
  expect(tile("active_members").queryByText("0")).toBeNull();
  expect(tile("messages_sent").getByText("1,204")).toBeVisible();
  expect(within(workspaceRow("harness")).getAllByText(en.unavailable)).toHaveLength(2);
  expect(screen.getByText(en.partial_note)).toBeVisible();
});

it("names failed agent, task, model and code reads as unavailable", async () => {
  const nullAgents = { total: null, runs: null, runs_succeeded: null, runs_failed: null, runs_cancelled: null };
  const nullTasks = { created: null, done: null, closed: null, completed: null };
  const nullCode = { repositories: null, commits: null, additions: null, deletions: null };
  answer({ available: true }, {
    ...report,
    agents: {
      ...report.agents,
      ...nullAgents,
      daily: report.agents.daily.map((day) => ({
        ...day, runs: null, runs_succeeded: null, runs_failed: null, runs_cancelled: null,
      })),
    },
    tasks: {
      ...report.tasks,
      ...nullTasks,
      daily: report.tasks.daily.map((day) => ({ ...day, created: null, completed: null })),
    },
    models: null,
    code: nullCode,
    workspaces: report.workspaces.map((row) => ({
      ...row, agents: nullAgents, tasks: nullTasks, models: null, code: nullCode,
    })),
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
  expect(within(section("visuals")).getAllByText(en.unavailable).length).toBeGreaterThanOrEqual(3);
  expect(cell("vertex-ai", "models_tokens").textContent).toBe(en.unavailable);
  expect(cell("harness", "models_cost").textContent).toBe(en.unavailable);
  expect(screen.getByText(en.partial_note)).toBeVisible();
});

it("treats an older response without the new sections as unavailable, not zero", async () => {
  const { agents: _agents, tasks: _tasks, models: _models, code: _code, ...legacy } = report;
  answer({ available: true }, {
    ...legacy,
    workspaces: report.workspaces.map(({ agents: _wa, tasks: _wt, models: _wm, code: _wc, ...row }) => row),
  });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.agents.title });
  expect(tile("agents_total").getByText(en.unavailable)).toBeVisible();
  expect(tile("tasks_created").getByText(en.unavailable)).toBeVisible();
  expect(tile("models_count").getByText(en.unavailable)).toBeVisible();
  expect(tile("code_repositories").getByText(en.unavailable)).toBeVisible();
  expect(cell("vertex-ai", "models_tokens").textContent).toBe(en.unavailable);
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
  expect(await screen.findByRole("heading", { level: 2, name: en.trend.title })).toBeInTheDocument();
});

it("groups the dashboard detail table's rows by owner email domain", async () => {
  answer({ available: true });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.trend.title });
  const groups = [...section("details").querySelectorAll("[data-company-group]")].map(
    (row) => row.getAttribute("data-company-group"),
  );
  expect(groups).toEqual(["hustcad.com", "poissonsoft.com"]);
  expect(within(section("details")).getByText(en.companies.hustcad)).toBeVisible();
  expect(within(section("details")).getByText(en.companies.poissonsoft)).toBeVisible();
});

it("offers four sidebar modules and expands projects, models and code", async () => {
  answer({ available: true });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.trend.title });

  // The sidebar names the four modules; the page header names the active one.
  for (const label of Object.values(en.modules)) {
    expect(screen.getByRole("button", { name: label })).toBeVisible();
  }
  expect(screen.getByRole("heading", { level: 1, name: en.modules.dashboard })).toBeVisible();
  expect(screen.getByRole("button", { name: en.modules.dashboard })).toHaveAttribute("aria-current", "page");

  // Project management: per company, each workspace's members, task
  // completion, agent use and project progress.
  await userEvent.click(screen.getByRole("button", { name: en.modules.projects }));
  const projects = section("projects");
  expect(within(projects).getByRole("heading", { level: 2, name: en.companies.hustcad })).toBeVisible();
  expect(within(projects).getByRole("heading", { level: 2, name: en.companies.poissonsoft })).toBeVisible();
  const vertex = projects.querySelector<HTMLElement>('[data-workspace="vertex-ai"]')!;
  expect(within(vertex).getByText(en.projects_module.members)).toBeVisible();
  expect(within(vertex).getByText("3")).toBeVisible();
  expect(within(vertex).getByText(/71%/)).toBeVisible();
  // Project progress: 3 projects, 1 active, 1 completed, 6 of 9 tasks done.
  expect(within(vertex).getByText(en.projects_module.projects)).toBeVisible();
  expect(vertex.textContent).toContain("6 / 9");
  expect(within(vertex).getByText(/67%/)).toBeVisible();

  // Model usage & cost: per workspace, then per member.
  await userEvent.click(screen.getByRole("button", { name: en.modules.models }));
  const models = section("models");
  expect(models.querySelector('[data-table="workspace-models"]')).not.toBeNull();
  expect(models.querySelector('[data-table="member-models"]')).not.toBeNull();
  expect(within(models).getByText("Alice")).toBeVisible();
  expect(within(models).getByText(en.models_module.unattributed)).toBeVisible();

  // Code activity: per workspace code volume.
  await userEvent.click(screen.getByRole("button", { name: en.modules.code }));
  const code = section("code");
  expect(code.querySelector('[data-table="code-activity"]')).not.toBeNull();
  const harness = code.querySelector<HTMLElement>('[data-workspace="harness"]')!;
  expect(within(harness).getAllByText("0")).toHaveLength(4);
  const vertexRow = code.querySelector<HTMLElement>('[data-workspace="vertex-ai"]')!;
  expect(within(vertexRow).getByText("3,400")).toBeVisible();
  expect(within(vertexRow).getByText("25")).toBeVisible();
});
