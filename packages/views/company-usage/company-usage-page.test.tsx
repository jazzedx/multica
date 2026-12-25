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
      tasks: {
        created: 14, done: 10, closed: 1, completed: 12,
        daily: [
          { date: "2026-03-17", created: 5, completed: 2 },
          { date: "2026-03-18", created: 9, completed: 10 },
        ],
      },
      models: [claudeModel],
      member_models: [
        { ...claudeModel, user_id: "u1", user_name: "Alice" },
        { ...claudeModel, user_id: "", user_name: "", input_tokens: 1000, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd_ticks: 0 },
      ],
      member_stats: [
        {
          user_id: "u1", user_name: "Alice", issues_created: 14, issues_done: 10, issues_completed: 12,
          priority_score: 42, priority_score_completed: 36, comments: 7, runs: 60, runs_succeeded: 55, runs_failed: 5,
        },
      ],
      member_code: [
        { user_id: "u1", commits: 25, additions: 3400, deletions: 700, repositories: 6 },
      ],
      projects: { total: 3, active: 1, completed: 1, issues: 9, done_issues: 6 },
      code: { repositories: 6, commits: 25, additions: 3400, deletions: 700 },
      project_details: [
        {
          id: "p1", title: "Delivery", status: "in_progress", lead_name: "Alice",
          due_date: "2026-03-20", issues: 7, done_issues: 5, blocked_issues: 1, overdue_issues: 2,
        },
        {
          id: "p2", title: "Harness", status: "completed", lead_name: "",
          due_date: null, issues: 2, done_issues: 1, blocked_issues: 0, overdue_issues: 0,
        },
      ],
      usage_daily: [
        { ...claudeModel, date: "2026-03-17", input_tokens: 400_000, output_tokens: 100_000, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd_ticks: 0, uncosted_input_tokens: 400_000, uncosted_output_tokens: 100_000 },
        { ...claudeModel, date: "2026-03-18" },
      ],
      usage_agents: [
        { ...claudeModel, agent_id: "a1", agent_name: "Engineer" },
        { ...claudeModel, agent_id: "a2", agent_name: "", input_tokens: 100_000, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd_ticks: 0 },
      ],
      usage_projects: [
        { ...claudeModel, project_id: "p1", project_title: "Delivery" },
        { ...claudeModel, project_id: "", project_title: "", input_tokens: 200_000, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd_ticks: 0 },
      ],
    },
    {
      id: "ws-2", name: "Harness 研发", slug: "harness", members: 1, active_members: 1,
      chats_started: 1, messages_sent: 304, issues_created: 1, comments: 2,
      last_active_on: "2026-03-17", viewer_role: null, owner_email: "owner@hustcad.com",
      agents: { total: 2, runs: 30, runs_succeeded: 20, runs_failed: 5, runs_cancelled: 5 },
      tasks: {
        created: 6, done: 2, closed: 2, completed: 3,
        daily: [
          { date: "2026-03-17", created: 6, completed: 3 },
          { date: "2026-03-18", created: 0, completed: 0 },
        ],
      },
      models: [codexModel],
      member_models: [{ ...codexModel, user_id: "u2", user_name: "Bob" }],
      member_stats: [
        {
          user_id: "u2", user_name: "Bob", issues_created: 6, issues_done: 2, issues_completed: 3,
          priority_score: 15, priority_score_completed: 9, comments: 2, runs: 30, runs_succeeded: 20, runs_failed: 5,
        },
      ],
      member_code: [],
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
    expect(request).toHaveBeenCalledWith("/api/company/member-activity?days=30&tz=Asia%2FShanghai&company=all&scope=all"),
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
  expect(cards.querySelectorAll("[data-measure]")).toHaveLength(14);
  expect(tile("members_total").getByText("5")).toBeVisible();
  expect(tile("active_members").getByText("3")).toBeVisible();
  expect(tile("agents_total").getByText("12")).toBeVisible();
  expect(tile("agent_runs").getByText("100")).toBeVisible();
  expect(tile("agent_success_rate").getByText("89%")).toBeVisible();
  expect(tile("tasks_completed").getByText("15")).toBeVisible();
  expect(tile("task_completion_rate").getByText("60%")).toBeVisible();
  expect(tile("tasks_created").getByText("20")).toBeVisible();
  expect(tile("models_tokens").getByText("2.4M")).toBeVisible();
  expect(tile("models_cost").getByText(/^\$/)).toBeVisible();
  expect(tile("code_repositories").getByText("6")).toBeVisible();
  expect(tile("code_additions").getByText("3,400")).toBeVisible();
  expect(tile("code_deletions").getByText("700")).toBeVisible();
  expect(tile("code_commits").getByText("25")).toBeVisible();
  // The metrics removed from the dashboard are gone.
  for (const removed of ["chats_started", "messages_sent", "issues_created", "comments", "agent_failed", "tasks_closed", "models_count", "models_providers"]) {
    expect(cards.querySelector(`[data-measure="${removed}"]`)).toBeNull();
  }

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

  // Workspace names open the in-page detail instead of linking to the workspace.
  expect(table("detail").queryByRole("link")).toBeNull();
  expect(table("detail").getByRole("button", { name: /Vertex-AI/ })).toBeVisible();
  expect(table("detail").getByRole("button", { name: /Harness 研发/ })).toBeVisible();
  expect(screen.getByText(en.table.admin_tag)).toBeVisible();
});

it("keeps a flat single-row header and only the requested detail columns", async () => {
  answer({ available: true });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.trend.title });

  const detailTable = document.querySelector<HTMLElement>('[data-table="detail"]')!;
  const headerRows = detailTable.querySelectorAll("thead tr");
  expect(headerRows).toHaveLength(1);
  const headers = [...headerRows[0]!.querySelectorAll("th")].map((th) => th.textContent ?? "");
  const labels = [
    en.table.workspace,
    en.table.members,
    en.table.active_members,
    en.agents.table.agents,
    en.agents.table.runs,
    en.agents.table.success_rate,
    en.tasks.table.created,
    en.tasks.table.done,
    en.tasks.table.completion_rate,
    en.models.table.count,
    en.models.table.tokens,
    en.models.table.cost,
    en.code.table.repositories,
    en.code.table.additions,
    en.code.table.deletions,
  ];
  expect(headers).toHaveLength(labels.length);
  labels.forEach((label, index) => expect(headers[index]).toContain(label));
  // No group header row remains.
  expect(detailTable.querySelector("th[colspan]")).toBeNull();
  // Dropped columns are gone from the rows.
  for (const removed of ["chats_started", "messages_sent", "issues_created", "comments", "last_active_on", "agents_failed", "tasks_closed", "code_commits"]) {
    expect(detailTable.querySelector(`[data-col="${removed}"]`)).toBeNull();
  }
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
  expect(tile("members_total").getByText("5")).toBeVisible();
  expect(within(workspaceRow("harness")).getAllByText(en.unavailable)).toHaveLength(1);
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
  expect(tile("models_tokens").getByText(en.unavailable)).toBeVisible();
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
  await waitFor(() => expect(request).toHaveBeenLastCalledWith("/api/company/member-activity?days=90&tz=Asia%2FShanghai&company=all&scope=all"));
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

it("has no left navigation and rolls up each company group with collapsible detail", async () => {
  const twin = {
    ...report.workspaces[0]!,
    id: "ws-4",
    name: "Vertex-B",
    slug: "vertex-b",
    members: 6,
    active_members: 5,
    member_models: [],
  };
  answer({ available: true }, { ...report, workspaces: [...report.workspaces, twin] });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.trend.title });

  // The overview has no left navigation of its own.
  expect(document.querySelector('[data-slot="company-usage-sidebar"]')).toBeNull();
  expect(document.querySelector("[data-workspace-detail]")).toBeNull();

  const group = document.querySelector<HTMLElement>('[data-table="detail"] tr[data-company-group="poissonsoft.com"]')!;
  expect(group).not.toBeNull();
  expect(group).toHaveAttribute("data-expanded", "true");
  // Poissonsoft rollup sums its two workspaces (members 4+6, active 2+5,
  // tasks created 14+14, done 10+10; code 3,400+3,400) and counts its one
  // shared model once.
  const summaryCell = (col: string) => group.querySelector<HTMLElement>(`[data-summary-col="${col}"]`)!.textContent;
  expect(summaryCell("members")).toBe("10");
  expect(summaryCell("active_members")).toBe("7");
  expect(summaryCell("tasks_created")).toBe("28");
  expect(summaryCell("tasks_done")).toBe("20");
  expect(summaryCell("tasks_completion_rate")).toBe("71%");
  expect(summaryCell("models_count")).toBe("1");
  expect(summaryCell("code_additions")).toBe("6,800");
  expect(summaryCell("code_deletions")).toBe("1,400");
  // Both workspaces stay visible while expanded.
  expect(document.querySelectorAll('[data-table="detail"] tr[data-workspace]')).toHaveLength(3);

  // Collapsing the group hides its workspace rows but keeps the summary row.
  const toggle = within(group).getByRole("button", { name: /Poisson Software/ });
  await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(document.querySelectorAll('[data-table="detail"] tr[data-workspace]')).toHaveLength(1);
  expect(document.querySelector('[data-table="detail"] tr[data-company-group="poissonsoft.com"]')).not.toBeNull();
  await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(document.querySelectorAll('[data-table="detail"] tr[data-workspace]')).toHaveLength(3);
});

it("sorts the detail table by members descending by default and supports sorting and filtering", async () => {
  const extra = {
    id: "ws-3", name: "Factory", slug: "factory", members: 7, active_members: 1,
    owner_email: "owner@hustcad.com", viewer_role: null,
  };
  answer({ available: true }, { ...report, workspaces: [...report.workspaces, extra] });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.trend.title });

  const rowSlugs = () =>
    [...document.querySelectorAll<HTMLElement>('[data-table="detail"] tr[data-workspace]')].map(
      (row) => row.getAttribute("data-workspace"),
    );
  // Company groups stay in order; within each, most members first.
  expect(rowSlugs()).toEqual(["factory", "harness", "vertex-ai"]);
  const membersButton = screen.getByRole("button", { name: en.table.sort_column.replace("{{column}}", en.table.members) });
  expect(membersButton.closest("th")).toHaveAttribute("aria-sort", "descending");

  // Clicking the same header reverses the order inside each company.
  await userEvent.click(membersButton);
  expect(rowSlugs()).toEqual(["harness", "factory", "vertex-ai"]);
  expect(membersButton.closest("th")).toHaveAttribute("aria-sort", "ascending");

  // The workspace header opens a filter popover; filtering narrows the rows and
  // drops empty company groups, and an active filter shows as a chip above the table.
  const filterLabel = en.table.filter_column.replace("{{column}}", en.table.workspace);
  await userEvent.click(screen.getByRole("button", { name: filterLabel }));
  await userEvent.type(screen.getByRole("textbox", { name: filterLabel }), "Harness");
  expect(rowSlugs()).toEqual(["harness"]);
  expect(document.querySelector('[data-filter-chip="workspace"]')?.textContent).toContain("Harness");
  // Removing the chip clears that column's filter.
  await userEvent.click(
    screen.getByRole("button", { name: en.table.remove_filter.replace("{{column}}", en.table.workspace) }),
  );
  expect(rowSlugs()).toEqual(["harness", "factory", "vertex-ai"]);
  // The clear-all control follows the same path.
  await userEvent.click(screen.getByRole("button", { name: filterLabel }));
  await userEvent.type(screen.getByRole("textbox", { name: filterLabel }), "Harness");
  expect(rowSlugs()).toEqual(["harness"]);
  await userEvent.click(screen.getByRole("button", { name: en.table.clear_filters }));
  expect(rowSlugs()).toEqual(["harness", "factory", "vertex-ai"]);
});

it("fits the detail table to the viewport and freezes its header while scrolling", async () => {
  answer({ available: true });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.trend.title });

  const detailTable = document.querySelector<HTMLElement>('[data-table="detail"]')!;
  // Width follows the container instead of the widest content.
  expect(detailTable.className).toContain("w-full");
  expect(detailTable.className).toContain("table-fixed");
  expect(detailTable.className).not.toContain("min-w-max");
  expect(detailTable.querySelector("colgroup col")).not.toBeNull();

  const scroller = detailTable.closest<HTMLElement>("[data-table-scroll]")!;
  expect(scroller).not.toBeNull();
  expect(scroller.className).toContain("overflow-auto");
  expect(scroller.className).toContain("max-h-");

  // Every header cell sticks to the top of the scrolling table body.
  const headers = [...detailTable.querySelectorAll<HTMLElement>("thead th")];
  expect(headers).toHaveLength(15);
  for (const th of headers) {
    expect(th.className).toContain("sticky");
    expect(th.className).toContain("top-0");
  }
  expect(headers[0]!.className).toContain("left-0");
});

it("shows ten workspaces per company group until the user loads more", async () => {
  const many = Array.from({ length: 25 }, (_, index) => ({
    ...report.workspaces[1]!,
    id: `ws-hc-${index}`,
    name: `Hust ${String(index).padStart(2, "0")}`,
    slug: `hust-${index}`,
    members: 100 - index,
    owner_email: "owner@hustcad.com",
    viewer_role: null,
  }));
  answer({ available: true }, { ...report, workspaces: [report.workspaces[0]!, ...many] });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.trend.title });

  const visibleSlugs = () =>
    [...document.querySelectorAll<HTMLElement>('[data-table="detail"] tr[data-workspace]')].map(
      (row) => row.getAttribute("data-workspace"),
    );

  // 天喻软件 has 25 workspaces, but starts with its first ten (members desc).
  expect(visibleSlugs()).toEqual([
    "hust-0", "hust-1", "hust-2", "hust-3", "hust-4",
    "hust-5", "hust-6", "hust-7", "hust-8", "hust-9",
    "vertex-ai",
  ]);
  const loadMore = () => document.querySelector<HTMLElement>('[data-load-more="hustcad.com"]');
  expect(loadMore()).not.toBeNull();
  expect(loadMore()!.textContent).toBe(en.table.load_more);
  // 泊松软件 has a single workspace, so it carries no load-more control.
  expect(document.querySelector('[data-load-more="poissonsoft.com"]')).toBeNull();

  await userEvent.click(loadMore()!);
  expect(visibleSlugs()).toHaveLength(21);
  expect(visibleSlugs().at(-1)).toBe("vertex-ai");
  expect(document.querySelector('[data-load-more-row="hustcad.com"]')?.textContent).toContain("20 of 25");

  await userEvent.click(loadMore()!);
  expect(visibleSlugs()).toHaveLength(26);
  expect(loadMore()).toBeNull();

  // Collapsing and expanding the group resets it to the default ten rows.
  const group = document.querySelector<HTMLElement>('[data-company-group="hustcad.com"]')!;
  const toggle = within(group).getByRole("button", { name: /Tianyu Software/ });
  await userEvent.click(toggle);
  expect(visibleSlugs()).toEqual(["vertex-ai"]);
  await userEvent.click(toggle);
  expect(visibleSlugs()).toHaveLength(11);
  expect(loadMore()).not.toBeNull();
});

it("opens an in-page workspace detail from the table and returns with the back button", async () => {
  answer({ available: true });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  await screen.findByRole("heading", { level: 2, name: en.trend.title });

  await userEvent.click(table("detail").getByRole("button", { name: /Vertex-AI/ }));

  const detail = document.querySelector<HTMLElement>('[data-workspace-detail="vertex-ai"]')!;
  expect(detail).not.toBeNull();
  // Still on the overview: no sidebar, and the workspace detail sits in the page.
  expect(document.querySelector('[data-slot="company-usage-sidebar"]')).toBeNull();
  for (const title of [
    en.workspace_detail.overview,
    en.workspace_detail.projects_detail,
    en.workspace_detail.trend,
    en.workspace_detail.usage,
    en.workspace_detail.members,
  ]) {
    expect(within(detail).getByRole("heading", { level: 2, name: title })).toBeVisible();
  }
  // Project overview: 3 projects, 6 of 9 project tasks done (67%), 4 members.
  expect(detail.textContent).toContain("6 / 9");
  expect(within(detail).getByText(/67%/)).toBeVisible();
  // Project and task details: lead, due date, progress and risk counts.
  const projectTable = detail.querySelector<HTMLElement>('[data-table="project-detail"]')!;
  expect(projectTable).not.toBeNull();
  const projectHeaders = [...projectTable.querySelectorAll("thead th")].map((th) => th.textContent);
  expect(projectHeaders).toEqual([
    en.project_detail.project,
    en.project_detail.status,
    en.project_detail.lead,
    en.project_detail.due_date,
    en.project_detail.progress,
    en.project_detail.blocked,
    en.project_detail.overdue,
  ]);
  const deliveryRow = projectTable.querySelector<HTMLElement>('tr[data-project="p1"]')!;
  expect(within(deliveryRow).getByText("Delivery")).toBeVisible();
  expect(within(deliveryRow).getByText(en.project_detail.statuses.in_progress)).toBeVisible();
  expect(within(deliveryRow).getByText("Alice")).toBeVisible();
  expect(within(deliveryRow).getByText("2026-03-20")).toBeVisible();
  expect(within(deliveryRow).getByText("5/7 done")).toBeVisible();
  const deliveryCells = [...deliveryRow.querySelectorAll("td")].map((td) => td.textContent);
  expect(deliveryCells[5]).toBe("1");
  expect(deliveryCells[6]).toBe("2");
  // A project without a lead or due date shows a dash, not an empty cell.
  const harnessProjectRow = projectTable.querySelector<HTMLElement>('tr[data-project="p2"]')!;
  expect(within(harnessProjectRow).getByText(en.project_detail.statuses.completed)).toBeVisible();
  const harnessProjectCells = [...harnessProjectRow.querySelectorAll("td")].map((td) => td.textContent);
  expect(harnessProjectCells[2]).toBe(en.no_rate);
  expect(harnessProjectCells[3]).toBe(en.no_rate);

  // Usage and cost details: composition, per-model table and consumption by
  // agent / project.
  const compositionInput = detail.querySelector<HTMLElement>('[data-measure="workspace_usage_input"]')!;
  expect(compositionInput.textContent).toContain("1M");
  expect(compositionInput.textContent).toContain("56%");
  const modelTable = detail.querySelector<HTMLElement>('[data-table="usage-models"]')!;
  const modelRow = modelTable.querySelector<HTMLElement>('tr[data-model="claude-opus-5-5"]')!;
  expect([...modelRow.querySelectorAll("td")].map((td) => td.textContent)).toEqual([
    "claude-opus-5-5", "claude", "1,000,000", "200,000", "500,000", "100,000", "1.8M", "100%", "$0.50",
  ]);
  const detailTable = detail.querySelector<HTMLElement>('[data-table="usage-detail"]')!;
  expect(detailTable.querySelector<HTMLElement>('tr[data-usage-owner="a1"]')?.textContent).toContain("Engineer");
  expect(detailTable.querySelector<HTMLElement>('tr[data-usage-owner="a2"]')?.textContent).toContain(
    en.usage_detail.unnamed_agent,
  );
  await userEvent.click(within(detail).getByRole("button", { name: en.usage_detail.by_project }));
  const projectDetail = () => detail.querySelector<HTMLElement>('[data-table="usage-detail"]')!;
  expect(projectDetail().querySelector<HTMLElement>('tr[data-usage-owner="p1"]')?.textContent).toContain("Delivery");
  expect(projectDetail().querySelector<HTMLElement>('tr[data-usage-owner="other"]')?.textContent).toContain(
    en.usage_detail.no_project,
  );
  // Member detail lists the accountable member and the unattributed runs,
  // with the board's task, contribution, run, token and code columns.
  const memberTable = detail.querySelector<HTMLElement>('[data-table="member-detail"]')!;
  expect(memberTable).not.toBeNull();
  const memberHeaders = [...memberTable.querySelectorAll("thead th")].map((th) => th.textContent);
  expect(memberHeaders).toEqual([
    en.models_module.member,
    en.member_detail.created,
    en.member_detail.completed,
    en.member_detail.done,
    en.member_detail.priority_score,
    en.member_detail.priority_score_completed,
    en.member_detail.completion,
    en.member_detail.comments,
    en.member_detail.runs,
    en.member_detail.tokens,
    en.member_detail.cost,
    en.member_detail.commits,
    en.member_detail.code,
    en.member_detail.code_repos,
    en.models_module.used_models,
  ]);
  const aliceRow = memberTable.querySelector<HTMLElement>('tr[data-member="u1"]')!;
  expect(within(aliceRow).getByText("Alice")).toBeVisible();
  const aliceCells = [...aliceRow.querySelectorAll("td")].map((td) => td.textContent);
  // created 14, completed 12, done 10, contribution 42, completed 36, rate 71%,
  // comments 7, runs 60 · 92%, tokens, cost, commits 25, +3,400 −700, repos 6, models.
  expect(aliceCells[1]).toBe("14");
  expect(aliceCells[2]).toBe("12");
  expect(aliceCells[3]).toBe("10");
  expect(aliceCells[4]).toBe("42");
  expect(aliceCells[5]).toBe("36");
  expect(aliceCells[6]).toContain("71%");
  expect(aliceCells[7]).toBe("7");
  expect(aliceCells[8]).toContain("60");
  expect(aliceCells[8]).toContain("92%");
  expect(aliceCells[10]).toMatch(/^\$/);
  expect(aliceCells[11]).toBe("25");
  expect(aliceCells[12]).toContain("+3,400");
  expect(aliceCells[12]).toContain("−700");
  expect(aliceCells[13]).toBe("6");
  expect(within(aliceRow).getByText("claude-opus-5-5")).toBeVisible();
  const unattributedRow = memberTable.querySelector<HTMLElement>('tr[data-member="unattributed"]')!;
  expect(within(unattributedRow).getByText(en.models_module.unattributed)).toBeVisible();

  // There is no breadcrumb; the back button left of the title returns to the dashboard.
  expect(detail.querySelector("[data-breadcrumb]")).toBeNull();
  const back = within(detail).getByRole("button", { name: en.back });
  expect(back).toBeVisible();
  await userEvent.click(back);
  expect(document.querySelector("[data-workspace-detail]")).toBeNull();
  expect(await screen.findByRole("heading", { level: 2, name: en.trend.title })).toBeInTheDocument();
});

it("names unread project and usage details as unavailable, never zero", async () => {
  const original = adapter.searchParams;
  adapter.searchParams = new URLSearchParams("workspace=vertex-ai");
  try {
    answer({ available: true }, {
      ...report,
      workspaces: report.workspaces.map((row) =>
        row.slug === "vertex-ai"
          ? {
              ...row,
              project_details: null,
              usage_daily: null,
              usage_agents: null,
              usage_projects: null,
            }
          : row,
      ),
    });
    renderWithI18n(withQueries(<CompanyUsagePage />));
    await screen.findByRole("heading", { level: 2, name: en.workspace_detail.projects_detail });
    const detail = document.querySelector<HTMLElement>('[data-workspace-detail="vertex-ai"]')!;
    expect(detail.querySelector('[data-table="project-detail"]')).toBeNull();
    expect(detail.querySelector('[data-table="usage-detail"]')).toBeNull();
    const projectsSection = within(detail).getByRole("heading", { level: 2, name: en.workspace_detail.projects_detail }).closest("section")!;
    expect(within(projectsSection).getByText(en.unavailable)).toBeVisible();
    // The model table still reads from models; the composition and model rows stay.
    expect(detail.querySelector('[data-table="usage-models"]')).not.toBeNull();
  } finally {
    adapter.searchParams = original;
  }
});

it("names unread member stats and code as unavailable, never zero", async () => {
  const original = adapter.searchParams;
  adapter.searchParams = new URLSearchParams("workspace=vertex-ai");
  try {
    answer({ available: true }, {
      ...report,
      workspaces: report.workspaces.map((row) =>
        row.slug === "vertex-ai" ? { ...row, member_stats: null, member_code: null } : row,
      ),
    });
    renderWithI18n(withQueries(<CompanyUsagePage />));
    await screen.findByRole("heading", { level: 2, name: en.workspace_detail.overview });
    const memberTable = document.querySelector<HTMLElement>('[data-table="member-detail"]')!;
    const aliceRow = memberTable.querySelector<HTMLElement>('tr[data-member="u1"]')!;
    const aliceCells = [...aliceRow.querySelectorAll("td")].map((td) => td.textContent);
    expect(aliceCells[1]).toBe(en.unavailable);
    expect(aliceCells[6]).toBe(en.unavailable);
    expect(aliceCells[8]).toBe(en.unavailable);
    expect(aliceCells[11]).toBe(en.unavailable);
    expect(aliceCells[12]).toBe(en.unavailable);
  } finally {
    adapter.searchParams = original;
  }
});

it("shows a workspace detail when the URL names one", async () => {
  const original = adapter.searchParams;
  adapter.searchParams = new URLSearchParams("workspace=harness");
  try {
    answer({ available: true });
    renderWithI18n(withQueries(<CompanyUsagePage />));
    expect(await screen.findByRole("heading", { level: 2, name: en.workspace_detail.overview })).toBeVisible();
    expect(document.querySelector('[data-workspace-detail="harness"]')).not.toBeNull();
  } finally {
    adapter.searchParams = original;
  }
});
