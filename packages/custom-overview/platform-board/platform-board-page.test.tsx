// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { TooltipProvider } from "@multica/ui/components/ui/tooltip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  request: vi.fn(),
  replace: vi.fn(),
  flags: {} as Record<string, boolean>,
  isPlatformAdmin: false,
}));

vi.mock("@multica/core/api", async () => {
  const actual = await vi.importActual<typeof import("@multica/core/api")>("@multica/core/api");
  return {
    ...actual,
    api: new Proxy({}, {
      get: (_, name) => {
        if (name === "request") return state.request;
        if (name === "getBaseUrl") return () => "https://example.test";
        return async () => [];
      },
    }),
  };
});
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/config", () => ({
  useConfigStore: (selector: (value: { featureFlags: Record<string, boolean> }) => unknown) =>
    selector({ featureFlags: state.flags }),
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});
vi.mock("@multica/views/navigation", () => ({
  useNavigation: () => ({
    replace: state.replace,
    push: vi.fn(),
    pathname: "/acme/boards",
    searchParams: new URLSearchParams(),
    hash: "",
  }),
}));
vi.mock("@multica/views/common/use-viewing-timezone", () => ({ useViewingTimezone: () => "UTC" }));
vi.mock("@multica/views/i18n", () => {
  function pathProxy(path: string): unknown {
    return new Proxy(() => path, {
      get: (_target, key) => {
        if (key === Symbol.toPrimitive || key === "toString") return () => path;
        return pathProxy(path ? `${path}.${String(key)}` : String(key));
      },
      apply: () => path,
    });
  }
  return {
    useLocale: () => "en",
    useT: () => ({
      t: (selector: (value: unknown) => unknown) => {
        const out = selector(pathProxy(""));
        return typeof out === "string" ? out : String(out);
      },
      i18n: {},
    }),
    invalidateTranslationNamespace: () => {},
  };
});

import { PlatformBoardPage } from "./platform-board-page";

const days = [
  "2026-12-18",
  "2026-12-19",
  "2026-12-20",
  "2026-12-21",
  "2026-12-22",
  "2026-12-23",
  "2026-12-24",
];

const model = (name: string, input: number, output = 0) => ({
  provider: "claude",
  model: name,
  input_tokens: input,
  output_tokens: output,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cost_usd_ticks: 1_000_000_000,
  uncosted_input_tokens: 0,
  uncosted_output_tokens: 0,
  uncosted_cache_read_tokens: 0,
  uncosted_cache_write_tokens: 0,
});

function workspace(index: number, overrides: Record<string, unknown> = {}) {
  const members = 20 - index;
  const ownerEmail =
    index === 12 ? "" : index % 2 === 0 ? `owner${index}@poissonsoft.com` : `owner${index}@hustcad.com`;
  const ownerName = index === 12 ? "" : `Owner ${String(index).padStart(2, "0")}`;
  return {
    id: `ws-${index}`,
    name: `Workspace ${String(index).padStart(2, "0")}`,
    slug: `ws-${index}`,
    members,
    active_members: members - 2,
    chats_started: 10 - index,
    messages_sent: 100 - index,
    issues_created: 5,
    comments: 3,
    last_active_on: "2026-12-24",
    viewer_role: index === 1 ? "owner" : null,
    owner_email: ownerEmail,
    owner_name: ownerName,
    agents: { total: 2, runs: 30 - index, runs_succeeded: 27 - index, runs_failed: 3, runs_cancelled: 1 },
    tasks: {
      created: 12 - index,
      done: 8 - Math.floor(index / 2),
      closed: 1,
      completed: 8,
      blocked: index === 1 ? 2 : 0,
      daily: days.map((date, i) => ({ date, created: i + 1, completed: i })),
    },
    models: [model("claude-opus-5-5", 1000 * (20 - index))],
    member_models: index === 1
      ? [
          { ...model("claude-opus-5-5", 600), user_id: "u-1", user_name: "Alice" },
          { ...model("glm-5.3-flash", 200), user_id: "u-1", user_name: "Alice" },
          { ...model("glm-5.3-flash", 200), user_id: "u-2", user_name: "Bob" },
          { ...model("qwen3-coder", 50), user_id: "", user_name: "" },
        ]
      : [],
    member_stats: index === 1
      ? [
          { user_id: "u-1", user_name: "Alice", issues_created: 3, issues_done: 2, issues_completed: 2, priority_score: 1, priority_score_completed: 1, comments: 1, runs: 12, runs_succeeded: 11, runs_failed: 1 },
          { user_id: "u-2", user_name: "Bob", issues_created: 1, issues_done: 1, issues_completed: 1, priority_score: 1, priority_score_completed: 1, comments: 0, runs: 5, runs_succeeded: 5, runs_failed: 0 },
          { user_id: "u-zed", user_name: "Zed", issues_created: 0, issues_done: 0, issues_completed: 0, priority_score: 0, priority_score_completed: 0, comments: 0, runs: 0, runs_succeeded: 0, runs_failed: 0 },
          { user_id: "u-svc", user_name: "test-bot", kind: "service", issues_created: 0, issues_done: 0, issues_completed: 0, priority_score: 0, priority_score_completed: 0, comments: 0, runs: 5, runs_succeeded: 5, runs_failed: 0 },
        ]
      : [],
    member_code: index === 1
      ? [
          { user_id: "u-1", commits: 12, additions: 300, deletions: 40, repositories: 2 },
          { user_id: "u-2", commits: 3, additions: 50, deletions: 10, repositories: 1 },
        ]
      : null,
    projects: { total: 1, active: 1, completed: 0, issues: 4, done_issues: 2 },
    code: { repositories: 2, commits: 20 - index, additions: 1000 - index, deletions: 200 - index },
    project_details: null,
    usage_daily: index === 1
      ? days.map((date, i) => ({ date, ...model("claude-opus-5-5", 1000 * (i + 1)) }))
      : null,
    usage_agents: index === 1
      ? [
          { ...model("claude-opus-5-5", 600), agent_id: "a-1", agent_name: "Builder" },
          { ...model("glm-5.3-flash", 100), agent_id: "", agent_name: "" },
        ]
      : null,
    usage_projects: index === 1
      ? [
          { ...model("claude-opus-5-5", 500), project_id: "p-1", project_title: "Platform" },
          { ...model("glm-5.3-flash", 50), project_id: "", project_title: "" },
        ]
      : null,
    origin: {
      total: 20,
      multica: 12,
      multica_inferred: 0,
      ai_outside: 2,
      other: 6,
      agent_share: 0.6,
    },
    ...overrides,
  };
}

function boardKpis() {
  return [
    {
      key: "agents",
      label: "智能体",
      value: "24",
      unit: "个",
      icon: "agents",
      tone: "blue",
      side: [{ label: "运行中", value: "5", tone: "green" }, { label: "空闲", value: "19" }],
    },
    {
      key: "active-members",
      label: "成员数",
      value: "198",
      unit: "人",
      icon: "users",
      tone: "cyan",
      side: [{ label: "活跃", value: "150 人" }],
    },
    {
      key: "today-output",
      label: "30天代码",
      value: "1.50",
      unit: "万行",
      icon: "code",
      tone: "green",
      side: [{ label: "提交", value: "240 次" }, { label: "完成", value: "72 个" }],
    },
    {
      key: "total-output",
      label: "累计代码",
      value: "2.00",
      unit: "万行",
      icon: "layers",
      tone: "amber",
      side: [{ label: "合并请求", value: "12 个" }, { label: "任务", value: "90 个" }],
    },
    {
      key: "today-merge",
      label: "30天合入",
      value: "12",
      unit: "个",
      icon: "merge",
      tone: "teal",
      side: [{ label: "近 30 日趋势", tone: "spark" }],
      spark: [1, 2, 3, 4, 5, 6, 7],
    },
    {
      key: "cost",
      label: "成本费用",
      value: "—",
      unit: "元",
      icon: "cost",
      tone: "red",
      side: [{ label: "30天", value: "—" }, { label: "单次合入", value: "—" }],
    },
    {
      key: "progress",
      label: "交付进度",
      value: "80",
      unit: "%",
      icon: "target",
      tone: "purple",
      ring: 80,
      side: [{ label: "已交付", value: "72 / 90 项" }],
    },
  ];
}

function report(overrides: Record<string, unknown> = {}) {
  const workspaces = Array.from({ length: 12 }, (_, i) => workspace(i + 1));
  return {
    days: 30,
    timezone: "UTC",
    from: "2026-11-25",
    to: "2026-12-24",
    generated_at: "2026-12-24T04:00:00Z",
    company: "all",
    scope: "all",
    admin_workspace: { id: "ws-1", name: "Workspace 01", slug: "ws-1" },
    totals: {
      workspaces: 12,
      members: 198,
      active_members: 150,
      chats_started: 120,
      messages_sent: 1200,
      issues_created: 60,
      comments: 36,
      group_channel_messages: 0,
    },
    daily: days.map((date, i) => ({
      date,
      active_members: 100 + i,
      chats_started: 10,
      messages_sent: 100,
      issues_created: 5,
      comments: 3,
      commits: 20 + i,
    })),
    workspaces,
    agents: {
      total: 24,
      runs: 200,
      runs_succeeded: 180,
      runs_failed: 15,
      runs_cancelled: 5,
      daily: days.map((date, i) => ({
        date,
        runs: 20 + i,
        runs_succeeded: 18 + i,
        runs_failed: 1,
        runs_cancelled: 1,
      })),
    },
    tasks: {
      created: 90,
      done: 72,
      closed: 6,
      completed: 72,
      blocked: 4,
      daily: days.map((date, i) => ({ date, created: 5 + i, completed: 4 + i })),
    },
    models: [
      model("claude-opus-5-5", 10_000),
      model("glm-5.3-flash", 4_000),
      model("qwen3-coder", 1_000),
      model("small-model", 200),
    ],
    code: { repositories: 24, commits: 240, additions: 12_000, deletions: 3_000 },
    comparison: {
      from: "2026-10-26",
      to: "2026-11-24",
      active_members: 140,
      tasks_created: 80,
      tasks_completed: 64,
      runs: 180,
      runs_succeeded: 160,
      cost_usd_ticks: 2_000_000_000,
      attention_projects: 2,
      blocked_tasks: 3,
      daily: days.map((_date, i) => ({
        date: `prev-${i}`,
        active_members: 90 + i,
        issues_created: 4,
        issues_completed: 3,
        commits: 15 + i,
      })),
    },
    project_rows: [
      { workspace_id: "ws-1", workspace_name: "Workspace 01", project_id: "p1", project_name: "Overdue project", owner_name: "Alice", status: "in_progress", due_date: "2026-12-20", issues_total: 10, issues_done: 4, risk: "overdue" },
      { workspace_id: "ws-2", workspace_name: "Workspace 02", project_id: "p2", project_name: "Blocked project", owner_name: "Bob", status: "in_progress", due_date: "2026-12-30", issues_total: 4, issues_done: 2, risk: "blocked_or_failed" },
      { workspace_id: "ws-3", workspace_name: "Workspace 03", project_id: "p3", project_name: "Started project", owner_name: "", status: "in_progress", due_date: null, issues_total: 0, issues_done: 0, risk: "started_without_task" },
      { workspace_id: "ws-4", workspace_name: "Workspace 04", project_id: "p4", project_name: "Healthy project", owner_name: "Carol", status: "completed", due_date: "2026-12-31", issues_total: 2, issues_done: 2, risk: "none" },
      { workspace_id: "ws-5", workspace_name: "Workspace 05", project_id: "p5", project_name: "Next project", owner_name: "Dan", status: "in_progress", due_date: "2027-01-10", issues_total: 8, issues_done: 1, risk: "none" },
      { workspace_id: "ws-6", workspace_name: "Workspace 06", project_id: "p6", project_name: "Other project", owner_name: "Eve", status: "in_progress", due_date: "2027-02-01", issues_total: 3, issues_done: 0, risk: "none" },
    ],
    kpis: boardKpis(),
    models_total: [model("claude-opus-5-5", 20_000)],
    today_merged: 12,
    ...overrides,
  };
}

function page(children: ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider delay={0}>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}

async function hover(element: HTMLElement) {
  await act(async () => {
    fireEvent.pointerEnter(element, { pointerType: "mouse" });
    fireEvent.mouseEnter(element);
    fireEvent.pointerMove(element, { pointerType: "mouse" });
    fireEvent.mouseMove(element);
  });
}

const tooltip = () => document.querySelector("[data-slot='tooltip-content']") as HTMLElement | null;

function answer(data: unknown = report()) {
  state.request.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/global-admins")) return { is_platform_admin: state.isPlatformAdmin };
    if (path.startsWith("/api/company/member-activity")) return data;
    return {};
  });
}

beforeEach(() => {
  state.request.mockReset();
  state.replace.mockReset();
  state.flags = {};
  // Most tests exercise the platform administrator view; the scoped
  // non-administrator cases set this to false explicitly.
  state.isPlatformAdmin = true;
});
afterEach(cleanup);

it("renders the KPI band, trend and activity ranking", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("kpi-band")).toBeTruthy());
  expect(screen.getByTestId("trend-chart")).toBeTruthy();
  expect(screen.getByTestId("activity-ranking")).toBeTruthy();
  expect(document.querySelectorAll("[data-kpi]")).toHaveLength(7);
  expect(screen.getByTestId("kpi-active-members").textContent).toContain("150");
  expect(screen.getByTestId("kpi-progress").textContent).toContain("80");
  const rows = within(screen.getByTestId("activity-ranking")).getAllByRole("listitem");
  expect(rows).toHaveLength(10);
  expect(screen.getByTestId("rank-rest")).toBeTruthy();
});

it("expands the rest of the ranking and collapses it again", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("rank-expand")).toBeTruthy());
  fireEvent.click(screen.getByTestId("rank-expand"));
  await waitFor(() => expect(within(screen.getByTestId("activity-ranking")).getAllByRole("listitem")).toHaveLength(12));
  expect(screen.queryByTestId("rank-rest")).toBeNull();
  fireEvent.click(screen.getByTestId("rank-collapse"));
  await waitFor(() => expect(within(screen.getByTestId("activity-ranking")).getAllByRole("listitem")).toHaveLength(10));
});

it("opens one ranking drill at a time", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("ws-row-ws-1")).toBeTruthy());
  fireEvent.click(screen.getByTestId("ws-row-ws-1"));
  await waitFor(() => expect(screen.getByTestId("ws-detail-ws-1")).toBeTruthy());
  fireEvent.click(screen.getByTestId("ws-row-ws-2"));
  await waitFor(() => expect(screen.getByTestId("ws-detail-ws-2")).toBeTruthy());
  expect(screen.queryByTestId("ws-detail-ws-1")).toBeNull();
});

it("keeps one accordion open at a time", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-activity")).toBeTruthy());
  expect(screen.getByTestId("section-activity").getAttribute("data-open")).toBe("true");
  expect(screen.getByTestId("section-agents").getAttribute("data-open")).toBe("false");
  fireEvent.click(screen.getByTestId("section-toggle-agents"));
  await waitFor(() => expect(screen.getByTestId("section-agents").getAttribute("data-open")).toBe("true"));
  expect(screen.getByTestId("section-activity").getAttribute("data-open")).toBe("false");
  fireEvent.click(screen.getByTestId("section-toggle-tasks"));
  await waitFor(() => expect(screen.getByTestId("section-tasks").getAttribute("data-open")).toBe("true"));
  expect(screen.getByTestId("section-agents").getAttribute("data-open")).toBe("false");
});

it("fills the right canvas and keeps a stable page scrollbar gutter", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("activity-ranking")).toBeTruthy());
  const content = screen.getByTestId("board-content");
  expect(content.className).toContain("w-full");
  expect(content.className).toContain("p-5");
  expect(content.className).not.toContain("max-w-400");
  expect(content.className).not.toContain("max-w-[1240px]");
  const scroll = screen.getByTestId("board-scroll");
  expect(scroll.className).toContain("[scrollbar-gutter:stable]");
  const rankList = screen.getByTestId("activity-ranking").querySelector('[role="list"]');
  expect(rankList?.className).toContain("flex-col");
  expect(rankList?.className).not.toContain("max-h-[520px]");
  expect(rankList?.className).not.toContain("overflow-y-auto");
});

it("hides the header summary for KPI-panel accordions once open", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-agents")).toBeTruthy());
  // The activity section has no KPI panel, so its summary stays while open.
  expect(screen.getByTestId("section-activity").getAttribute("data-open")).toBe("true");
  expect(screen.getByTestId("section-toggle-activity").textContent).toContain("activity.highlight");
  expect(screen.getByTestId("section-toggle-agents").textContent).toContain("agents.highlight");

  for (const id of ["agents", "tasks", "projects", "models", "code"] as const) {
    expect(screen.getByTestId(`section-toggle-${id}`).textContent).toContain(`${id}.highlight`);
    fireEvent.click(screen.getByTestId(`section-toggle-${id}`));
    await waitFor(() => expect(screen.getByTestId(`section-${id}`).getAttribute("data-open")).toBe("true"));
    expect(screen.getByTestId(`section-toggle-${id}`).textContent).not.toContain(`${id}.highlight`);
    expect(screen.getByTestId(`section-toggle-${id}`).textContent).toContain(`${id}.title`);
  }

  fireEvent.click(screen.getByTestId("section-toggle-code"));
  await waitFor(() => expect(screen.getByTestId("section-code").getAttribute("data-open")).toBe("false"));
  expect(screen.getByTestId("section-toggle-code").textContent).toContain("code.highlight");
});

it("keeps the toggled accordion header anchored when another section collapses", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-toggle-agents")).toBeTruthy());
  const scroll = screen.getByTestId("board-scroll");
  scroll.scrollTop = 500;
  let calls = 0;
  const rect = (top: number) =>
    ({ top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute("data-testid") === "section-toggle-agents") {
      calls += 1;
      return rect(calls === 1 ? 400 : 200);
    }
    return rect(0);
  });
  try {
    fireEvent.click(screen.getByTestId("section-toggle-agents"));
    await waitFor(() => expect(screen.getByTestId("section-agents").getAttribute("data-open")).toBe("true"));
    expect(scroll.scrollTop).toBe(300);
  } finally {
    spy.mockRestore();
  }
});

it("hides the trend card for the today period (VTX-601)", async () => {
  answer(report({ days: 1, daily: [{ date: "2026-12-24", active_members: 100, chats_started: 10, messages_sent: 100, issues_created: 5, comments: 3, commits: 20 }] }));
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("kpi-band")).toBeTruthy());
  expect(screen.queryByTestId("trend-card")).toBeNull();
  expect(screen.queryByTestId("trend-chart")).toBeNull();
});

it("switches the trend between multi-line and single-line states from the legend", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("trend-chart")).toBeTruthy());
  expect(screen.getByTestId("trend-chart").getAttribute("data-state")).toBe("multi");
  fireEvent.click(screen.getByTestId("trend-legend-members"));
  await waitFor(() => expect(screen.getByTestId("trend-chart").getAttribute("data-state")).toBe("solo"));
  expect(screen.getByTestId("trend-axis")).toBeTruthy();
  expect(screen.getByTestId("trend-previous")).toBeTruthy();
  expect(screen.getByTestId("trend-end-current")).toBeTruthy();
  fireEvent.click(screen.getByTestId("trend-legend-members"));
  await waitFor(() => expect(screen.getByTestId("trend-chart").getAttribute("data-state")).toBe("multi"));
});

it("renders the company and scope filters as accessible select comboboxes", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("company-select")).toBeTruthy());
  const company = screen.getByTestId("company-select");
  const scope = screen.getByTestId("scope-select");
  expect(company.tagName).toBe("BUTTON");
  expect(scope.tagName).toBe("BUTTON");
  expect(company.getAttribute("role")).toBe("combobox");
  expect(scope.getAttribute("role")).toBe("combobox");
  expect(company.getAttribute("aria-label")).toBe("controls.company_label");
  expect(company.textContent).toContain("companies.all");
  expect(scope.textContent).toContain("controls.scope_all");
  expect(document.querySelector("select")).toBeNull();

  fireEvent.mouseDown(company);
  await screen.findByRole("listbox");
  expect(screen.getAllByRole("option")).toHaveLength(4);
  fireEvent.keyDown(company, { key: "Escape" });
});

it("sends company, scope and period as request parameters", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("company-select")).toBeTruthy());
  const initial = state.request.mock.calls.map(([path]) => String(path)).find((path) => path.includes("member-activity"));
  expect(initial).toContain("days=1");
  expect(initial).toContain("company=all");
  expect(initial).toContain("scope=all");

  fireEvent.mouseDown(screen.getByTestId("company-select"));
  const hustcad = await screen.findByRole("option", { name: "companies.hustcad" });
  fireEvent.mouseMove(hustcad);
  fireEvent.click(hustcad);
  await waitFor(() => {
    const paths = state.request.mock.calls.map(([path]) => String(path));
    expect(paths.some((path) => path.includes("company=hustcad"))).toBe(true);
  });
  expect(screen.getByTestId("company-select").textContent).toContain("companies.hustcad");

  fireEvent.mouseDown(screen.getByTestId("scope-select"));
  const workspace03 = await screen.findByRole("option", { name: /Workspace 03/ });
  fireEvent.mouseMove(workspace03);
  fireEvent.click(workspace03);
  await waitFor(() => {
    const paths = state.request.mock.calls.map(([path]) => String(path));
    expect(paths.some((path) => path.includes("scope=ws-3"))).toBe(true);
  });

  fireEvent.click(screen.getByTestId("period-7"));
  await waitFor(() => {
    const paths = state.request.mock.calls.map(([path]) => String(path));
    expect(paths.some((path) => path.includes("days=7") && path.includes("company=hustcad"))).toBe(true);
  });
});

it("opens the company filter from the keyboard", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("company-select")).toBeTruthy());
  const trigger = screen.getByTestId("company-select");
  expect(trigger.tabIndex).toBe(0);
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  await screen.findByRole("listbox");
  expect(screen.getAllByRole("option")).toHaveLength(4);
  fireEvent.keyDown(trigger, { key: "Escape" });
});

it("shows the board live-sync control in the header and drops the refresh icon button", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("scope-line")).toBeTruthy());

  const header = document.querySelector('[data-mc="page-header"]') as HTMLElement;
  const sync = within(header).getByRole("button");
  expect(sync.getAttribute("title")).toBe("platform.sync_auto_hint");
  expect(sync.getAttribute("aria-live")).toBe("polite");
  expect(sync.querySelector("svg")).not.toBeNull();
  expect(sync.querySelector("span")).not.toBeNull();

  const controls = screen.getByTestId("board-controls");
  expect(within(controls).queryByRole("button", { name: /refresh/i })).toBeNull();
  expect(within(controls).getAllByRole("button")).toHaveLength(4);

  const before = state.request.mock.calls.length;
  fireEvent.click(sync);
  await waitFor(() => expect(state.request.mock.calls.length).toBeGreaterThan(before));
});

it("uses the prototype's categorical colors for the four trend dimensions", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("trend-line-members")).toBeTruthy());
  expect(screen.getByTestId("trend-line-members").getAttribute("stroke")).toBe("var(--chart-cat-1)");
  expect(screen.getByTestId("trend-line-created").getAttribute("stroke")).toBe("var(--chart-cat-3)");
  expect(screen.getByTestId("trend-line-completed").getAttribute("stroke")).toBe("var(--chart-cat-6)");
  expect(screen.getByTestId("trend-line-commits").getAttribute("stroke")).toBe("var(--chart-cat-2)");

  const swatch = (key: string) =>
    screen.getByTestId(`trend-legend-${key}`).querySelector("span")?.getAttribute("style") ?? "";
  expect(swatch("members")).toContain("var(--chart-cat-1)");
  expect(swatch("created")).toContain("var(--chart-cat-3)");
  expect(swatch("completed")).toContain("var(--chart-cat-6)");
  expect(swatch("commits")).toContain("var(--chart-cat-2)");

  fireEvent.click(screen.getByTestId("trend-legend-completed"));
  await waitFor(() => expect(screen.getByTestId("trend-current").getAttribute("stroke")).toBe("var(--chart-cat-6)"));
});

it("shows the workspace owner in the ranking row tooltip instead of a chip", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("ws-row-ws-1")).toBeTruthy());

  const owned = screen.getByTestId("ws-row-ws-1");
  expect(owned.querySelector("[data-testid='owner-tag']")).toBeNull();
  const name = within(owned).getByText("Workspace 01");
  expect(name.getAttribute("title")).toBeNull();
  await hover(name);
  const content = tooltip();
  expect(content).not.toBeNull();
  expect(content!.textContent).toContain("Owner 01");
  expect(content!.textContent).toContain("Workspace 01");
  expect(content!.classList.contains("dark")).toBe(true);
  // The viewer's own membership tag is independent of who owns the workspace.
  expect(within(owned).getByText("you_are_in")).toBeTruthy();

  const other = screen.getByTestId("ws-row-ws-2");
  expect(within(other).queryByText("you_are_in")).toBeNull();
  await hover(within(other).getByText("Workspace 02"));
  expect(tooltip()!.textContent).toContain("Owner 02");
});

it("falls back to the owner email prefix when the owner has no name", async () => {
  const data = report();
  data.workspaces[0] = { ...data.workspaces[0]!, owner_name: "" };
  answer(data);
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("ws-row-ws-1")).toBeTruthy());
  const row = screen.getByTestId("ws-row-ws-1");
  expect(row.querySelector("[data-testid='owner-tag']")).toBeNull();
  await hover(within(row).getByText("Workspace 01"));
  expect(tooltip()!.textContent).toContain("owner1");
});

it("stacks the ranking row below the container breakpoint so tags stay in their column", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("ws-row-ws-1")).toBeTruthy());

  expect(screen.getByTestId("activity-ranking").className).toContain("@container");
  const row = screen.getByTestId("ws-row-ws-1");
  expect(row.className).toContain("grid-cols-[20px_minmax(0,1fr)_auto_16px]");
  expect(row.className).toContain("@xl:grid-cols-[20px_minmax(0,1fr)_minmax(0,2fr)_auto_16px]");
  expect(row.className).toContain("@xl:grid-rows-[auto]");
  expect(row.querySelector("[data-testid='rank-bar']")?.className).toContain("@xl:col-start-3");
});

it("renders the company as muted text on one line and truncates long workspace names", async () => {
  const longName = `A-very-long-workspace-name-${"x".repeat(120)}`;
  const data = report();
  data.workspaces[0] = { ...data.workspaces[0]!, name: longName };
  answer(data);
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("ws-row-ws-1")).toBeTruthy());

  const row = screen.getByTestId("ws-row-ws-1");
  const company = row.querySelector("[data-company]");
  expect(company).not.toBeNull();
  expect(company!.textContent).toBe("companies.hustcad");
  expect(company!.classList.contains("whitespace-nowrap")).toBe(true);
  expect(company!.classList.contains("shrink-0")).toBe(true);
  expect(company!.classList.contains("rounded-sm")).toBe(false);
  expect(company!.classList.contains("bg-info/10")).toBe(false);
  expect(row.className).not.toContain("minmax(120px,180px)");

  const name = within(row).getByText(longName);
  expect(name.classList.contains("min-w-0")).toBe(true);
  expect(name.classList.contains("flex-1")).toBe(true);
  expect(name.classList.contains("truncate")).toBe(true);
  expect(name.getAttribute("title")).toBeNull();

  fireEvent.click(screen.getByTestId("section-toggle-agents"));
  await waitFor(() => expect(screen.getByTestId("section-agents").getAttribute("data-open")).toBe("true"));
  const cellName = within(screen.getByTestId("section-agents")).getByText(longName);
  expect(cellName.classList.contains("min-w-0")).toBe(true);
  expect(cellName.classList.contains("flex-1")).toBe(true);
  expect(cellName.classList.contains("truncate")).toBe(true);
  expect(cellName.getAttribute("title")).toBeNull();
});

it("drops the company segment when the company filter names one company", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("company-select")).toBeTruthy());
  fireEvent.mouseDown(screen.getByTestId("company-select"));
  const poisson = await screen.findByRole("option", { name: "companies.poisson" });
  fireEvent.mouseMove(poisson);
  fireEvent.click(poisson);
  await waitFor(() => expect(screen.getByTestId("company-select").textContent).toContain("companies.poisson"));

  expect(screen.getByTestId("activity-ranking").querySelectorAll("[data-company]")).toHaveLength(0);
  for (const id of ["agents", "tasks", "projects", "models", "code", "members"] as const) {
    fireEvent.click(screen.getByTestId(`section-toggle-${id}`));
    await waitFor(() => expect(screen.getByTestId(`section-${id}`).getAttribute("data-open")).toBe("true"));
    const section = screen.getByTestId(`section-${id}`);
    expect(section.querySelectorAll("[data-company]")).toHaveLength(0);
    expect(within(section).queryByText("you_are_in")).toBeNull();
  }
});

it("keeps the company text in all-companies mode and the viewer tag only in the ranking", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("ws-row-ws-1")).toBeTruthy());
  expect(within(screen.getByTestId("activity-ranking")).getByText("you_are_in")).toBeTruthy();
  expect(screen.getByTestId("activity-ranking").querySelectorAll("[data-company]").length).toBeGreaterThan(0);

  for (const id of ["agents", "tasks", "projects", "models", "code", "members"] as const) {
    fireEvent.click(screen.getByTestId(`section-toggle-${id}`));
    await waitFor(() => expect(screen.getByTestId(`section-${id}`).getAttribute("data-open")).toBe("true"));
    const section = screen.getByTestId(`section-${id}`);
    expect(section.querySelectorAll("[data-company]").length).toBeGreaterThan(0);
    expect(within(section).queryByText("you_are_in")).toBeNull();
  }
});

it("falls back to the unnamed workspace label when name and slug are empty", async () => {
  const data = report();
  data.workspaces[0] = { ...data.workspaces[0]!, name: "", slug: "" };
  answer(data);
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("ws-row-ws-1")).toBeTruthy());
  const row = screen.getByTestId("ws-row-ws-1");
  expect(row.textContent).toContain("unnamed_workspace");
  await hover(within(row).getByText("unnamed_workspace"));
  expect(tooltip()!.textContent).toContain("Owner 01");
});

it("shows the project progress accordion with risk-sorted rows", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-projects")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-projects"));
  await waitFor(() => expect(screen.getByTestId("section-projects").getAttribute("data-open")).toBe("true"));
  const section = screen.getByTestId("section-projects");
  expect(within(section).getByText("Overdue project")).toBeTruthy();
  expect(within(section).getByText("Blocked project")).toBeTruthy();
  expect(within(section).getAllByText("projects.risk.overdue").length).toBeGreaterThan(0);
});

it("merges workspace and per-person tables into the models usage tabs", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-models")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-models"));
  await waitFor(() => expect(screen.getByTestId("model-ws-ws-1")).toBeTruthy());
  expect(screen.getByTestId("model-ws-ws-1").getAttribute("data-selected")).toBe("true");
  // The four usage views share one tab panel; only the active tab renders its table.
  expect(screen.getByTestId("usage-mode-workspace").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("usage-mode-person")).toBeTruthy();
  expect(screen.getByTestId("usage-mode-agent")).toBeTruthy();
  expect(screen.getByTestId("usage-mode-project")).toBeTruthy();
  expect(screen.queryByText("Alice")).toBeNull();

  fireEvent.click(screen.getByTestId("usage-mode-person"));
  await waitFor(() => expect(screen.getByTestId("person-row-u-1")).toBeTruthy());
  expect(screen.getByTestId("person-row-u-1").textContent).toContain("Alice");
  expect(screen.getByTestId("person-row-u-2").textContent).toContain("Bob");
  expect(screen.getByTestId("person-row-__unattributed__").textContent).toContain("models.person.unattributed");

  fireEvent.click(screen.getByTestId("usage-mode-workspace"));
  await waitFor(() => expect(screen.getByTestId("model-ws-ws-2")).toBeTruthy());
  fireEvent.click(screen.getByTestId("model-ws-ws-2"));
  await waitFor(() => expect(screen.getByTestId("model-ws-ws-2").getAttribute("data-selected")).toBe("true"));
});

it("shows each person's model usage shares in the per-person tab", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-models")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-models"));
  fireEvent.click(screen.getByTestId("usage-mode-person"));
  await waitFor(() => expect(screen.getByTestId("person-row-u-1")).toBeTruthy());
  const row = screen.getByTestId("person-row-u-1");
  const mix = within(row).getByTestId("person-model-distribution");
  const opus = within(mix).getByTestId("person-model-claude\u0000claude-opus-5-5");
  const glm = within(mix).getByTestId("person-model-claude\u0000glm-5.3-flash");
  expect(opus.textContent).toContain("claude-opus-5-5");
  expect(opus.textContent).toContain("600");
  expect(opus.getAttribute("data-share")).toBe("75");
  expect(glm.getAttribute("data-share")).toBe("25");
  const bar = opus.querySelector("[aria-hidden='true'] > span") as HTMLElement;
  expect(bar.style.width).toBe("75%");
  const glmBar = glm.querySelector("[aria-hidden='true'] > span") as HTMLElement;
  expect(glmBar.style.width).toBe("25%");
});

it("shows the code accordion with agent commit share rows", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-code")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-code"));
  await waitFor(() => expect(screen.getByTestId("code-row-ws-1")).toBeTruthy());
  expect(screen.getByTestId("code-row-ws-1").textContent).toContain("60%");
});

it("shows unavailable instead of zero when a measure could not be read", async () => {
  answer(
    report({
      models: null,
      models_total: null,
      kpis: boardKpis().map((kpi) =>
        kpi.key === "agents"
          ? { ...kpi, value: "—", side: [{ label: "运行中", value: "—" }, { label: "空闲", value: "—" }] }
          : kpi,
      ),
      agents: { total: null, runs: null, runs_succeeded: null, runs_failed: null, runs_cancelled: null, daily: [] },
    }),
  );
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("kpi-band")).toBeTruthy());
  expect(screen.getByTestId("kpi-cost").textContent).toContain("—");
  expect(screen.getByTestId("kpi-agents").textContent).toContain("—");
});

it("shows the empty state when no workspace matches", async () => {
  answer(report({ workspaces: [], totals: { workspaces: 0, members: 0, active_members: 0, chats_started: 0, messages_sent: 0, issues_created: 0, comments: 0, group_channel_messages: 0 } }));
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("board-empty")).toBeTruthy());
  expect(screen.queryByTestId("kpi-band")).toBeNull();
});

it("shows an error state and retries", async () => {
  state.request.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/global-admins")) return { is_platform_admin: true };
    throw new Error("boom");
  });
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("board-error")).toBeTruthy());
  const before = state.request.mock.calls.length;
  fireEvent.click(screen.getByTestId("board-retry"));
  await waitFor(() => expect(state.request.mock.calls.length).toBeGreaterThan(before));
});

it("keeps a non-administrator on the board, scoped to their own workspace", async () => {
  state.flags = { platform_admin_gate: true };
  state.isPlatformAdmin = false;
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("kpi-band")).toBeTruthy());
  expect(state.replace).not.toHaveBeenCalled();
  expect(screen.queryByTestId("company-select")).toBeNull();
  expect(screen.queryByTestId("scope-select")).toBeNull();
  expect(screen.getByTestId("period-1")).toBeTruthy();
  const request = state.request.mock.calls.map(([path]) => String(path)).find((path) => path.includes("member-activity"));
  expect(request).toContain("scope=ws-1");
  expect(request).toContain("company=all");
  expect(screen.getByTestId("scope-line").textContent).toContain("scope_line_workspace");
});

it("lets a platform administrator see every workspace when the gate is on", async () => {
  state.flags = { platform_admin_gate: true };
  state.isPlatformAdmin = true;
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("kpi-band")).toBeTruthy());
  expect(state.replace).not.toHaveBeenCalled();
  expect(screen.getByTestId("company-select")).toBeTruthy();
  expect(screen.getByTestId("scope-select")).toBeTruthy();
});

it("offers the 90-day period the retired overview offered", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("period-90")).toBeTruthy());
  fireEvent.click(screen.getByTestId("period-90"));
  await waitFor(() => {
    const paths = state.request.mock.calls.map(([path]) => String(path));
    expect(paths.some((path) => path.includes("days=90"))).toBe(true);
  });
});

it("shows the agents accordion with the daily runs chart and per-workspace agent counts", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-agents")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-agents"));
  await waitFor(() => expect(screen.getByTestId("section-agents").getAttribute("data-open")).toBe("true"));
  const section = screen.getByTestId("section-agents");
  expect(within(section).getByTestId("agent-runs-chart")).toBeTruthy();
  const row = within(section).getByText("Workspace 01").closest("tr")!;
  expect(row.querySelectorAll("td")).toHaveLength(5);
  expect(row.textContent).toContain("90%");
});

it("shows the models accordion with token composition, model detail and usage tabs", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-models")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-models"));
  await waitFor(() => expect(screen.getByTestId("model-detail-claude\u0000claude-opus-5-5")).toBeTruthy());
  expect(screen.getByText("models.composition_title")).toBeTruthy();
  expect(screen.getByTestId("usage-trend-chart")).toBeTruthy();
  fireEvent.click(screen.getByTestId("usage-mode-agent"));
  await waitFor(() => expect(screen.getByTestId("usage-row-a-1").textContent).toContain("Builder"));
  expect(screen.getByTestId("usage-row-other").textContent).toContain("models.usage.unnamed_agent");
  fireEvent.click(screen.getByTestId("usage-mode-project"));
  await waitFor(() => expect(screen.getByTestId("usage-row-p-1").textContent).toContain("Platform"));
  expect(screen.getByTestId("usage-row-other").textContent).toContain("models.usage.no_project");
});

it("shows the member detail accordion for the selected workspace", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-members")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-members"));
  await waitFor(() => expect(screen.getByTestId("section-members").getAttribute("data-open")).toBe("true"));
  const section = screen.getByTestId("section-members");
  expect(screen.getByTestId("member-ws-ws-1").getAttribute("data-selected")).toBe("true");
  expect(screen.getByTestId("member-row-u-1").textContent).toContain("Alice");
  expect(screen.getByTestId("member-row-u-1").textContent).toContain("12");
  expect(screen.getByTestId("member-row-u-2").textContent).toContain("Bob");
  fireEvent.click(screen.getByTestId("member-ws-ws-2"));
  await waitFor(() => expect(screen.getByTestId("member-ws-ws-2").getAttribute("data-selected")).toBe("true"));
  expect(within(section).getByText("members.empty")).toBeTruthy();
});

async function openMembers() {
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-toggle-members")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-members"));
  await waitFor(() => expect(screen.getByTestId("section-members").getAttribute("data-open")).toBe("true"));
  return screen.getByTestId("section-members");
}

it("shows only active members by default with an 8-column main table", async () => {
  answer();
  const section = await openMembers();
  expect(screen.getByTestId("members-scope-label").textContent).toContain("members.only_active");
  expect(screen.getByTestId("members-scope-label").textContent).toContain("members.active_summary");
  expect(within(section).getAllByTestId(/^member-row-/)).toHaveLength(3);
  expect(within(section).queryByText("Zed")).toBeNull();
  expect(within(section).queryByText("test-bot")).toBeNull();
  expect(within(screen.getByTestId("member-detail-table")).getAllByRole("columnheader")).toHaveLength(8);
});

it("expands a member row into the secondary metrics strip", async () => {
  answer();
  await openMembers();
  const button = screen.getByTestId("member-expand-u-1");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByTestId("member-detail-u-1")).toBeTruthy());
  const detail = screen.getByTestId("member-detail-u-1");
  expect(detail.textContent).toContain("members.table.priority_score");
  expect(detail.textContent).toContain("members.table.priority_score_completed");
  expect(detail.textContent).toContain("members.table.comments");
  expect(detail.textContent).toContain("members.table.repositories");
  expect(detail.textContent).toContain("members.line_delta");
  // The line-count caveat moved from inline text into the dark help tooltip.
  expect(detail.textContent).not.toContain("members.line_delta_note");
  expect(detail.querySelector('[data-testid="line-delta-tooltip"]')).not.toBeNull();
  expect(detail.textContent).toContain("members.table.models");
  expect(detail.textContent).toContain("claude-opus-5-5");
  expect(detail.textContent).toContain("glm-5.3-flash");
  expect(detail.textContent).toContain("+300");
  expect(detail.textContent).toContain("−40");
  fireEvent.click(screen.getByTestId("member-expand-u-1"));
  await waitFor(() => expect(screen.queryByTestId("member-detail-u-1")).toBeNull());
});

it("truncates the model list in the expanded strip and shows the full list in a tooltip", async () => {
  const data = report();
  const first = data.workspaces[0]!;
  data.workspaces[0] = {
    ...first,
    member_models: [
      ...(first.member_models ?? []),
      { ...model("model-d", 10), user_id: "u-1", user_name: "Alice" },
      { ...model("model-e", 10), user_id: "u-1", user_name: "Alice" },
    ],
  };
  answer(data);
  await openMembers();
  fireEvent.click(screen.getByTestId("member-expand-u-1"));
  await waitFor(() => expect(screen.getByTestId("member-detail-u-1")).toBeTruthy());
  const detail = screen.getByTestId("member-detail-u-1");
  expect(detail.textContent).toContain("members.models_more");
  // No native title: the full model list lives in the design-system tooltip.
  expect(detail.querySelector('[title*="model-e"]')).toBeNull();
  const trigger = detail.querySelector('[data-testid="models-tooltip"]');
  expect(trigger).not.toBeNull();
  // Same hover sequence as board-help-tooltip.test.tsx: Base UI opens on
  // pointer enter + move, inside one act.
  await act(async () => {
    fireEvent.pointerEnter(trigger!, { pointerType: "mouse" });
    fireEvent.mouseEnter(trigger!);
    fireEvent.pointerMove(trigger!, { pointerType: "mouse" });
    fireEvent.mouseMove(trigger!);
  });
  // Base UI tooltip popup uses data-slot, not role="tooltip" (same as board-help-tooltip.test.tsx).
  await waitFor(() => {
    const content = document.querySelector("[data-slot='tooltip-content']");
    expect(content).not.toBeNull();
    expect(content!.textContent).toContain("model-d");
  });
});

it("shows a dash for repositories and line delta when a member has no code record", async () => {
  answer();
  await openMembers();
  fireEvent.click(screen.getByTestId("member-expand-unattributed"));
  await waitFor(() => expect(screen.getByTestId("member-detail-unattributed")).toBeTruthy());
  const detail = screen.getByTestId("member-detail-unattributed");
  expect(detail.textContent).toContain("members.table.repositories —");
  expect(detail.textContent).toContain("members.line_delta —");
  expect(detail.textContent).not.toContain("+0");
  expect(detail.textContent).not.toContain("−0");
});

it("folds zero-activity and service accounts into an expandable rest row", async () => {
  answer();
  await openMembers();
  const toggle = screen.getByTestId("member-rest-toggle");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByTestId("member-rest-row").textContent).toContain("members.folded_rest");
  fireEvent.click(toggle);
  await waitFor(() => expect(screen.getByTestId("member-rest-toggle").getAttribute("aria-expanded")).toBe("true"));
  expect(screen.getByTestId("member-row-u-zed")).toBeTruthy();
  expect(screen.getByTestId("member-row-u-svc")).toBeTruthy();
  fireEvent.click(screen.getByTestId("member-rest-toggle"));
  await waitFor(() => expect(screen.queryByTestId("member-row-u-zed")).toBeNull());
  expect(screen.queryByTestId("member-row-u-svc")).toBeNull();
});

async function openCode() {
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-toggle-code")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-code"));
  await waitFor(() => expect(screen.getByTestId("section-code").getAttribute("data-open")).toBe("true"));
  return screen.getByTestId("section-code");
}

it("shows a four-cell code KPI band with line warnings and a 5-column table header", async () => {
  answer(
    report({
      code: { repositories: 87, commits: 4_171, additions: 25_910_000, deletions: 1_610_000 },
      workspaces: Array.from({ length: 12 }, (_, i) =>
        workspace(i + 1, {
          code: {
            repositories: i < 5 ? 2 : 0,
            commits: i < 5 ? 100 - i : 0,
            additions: i === 0 ? 23_880_000 : i < 5 ? 1_000 : 0,
            deletions: i === 0 ? 1_350_000 : 0,
          },
        }),
      ),
    }),
  );
  const section = await openCode();
  const kpis = section.querySelectorAll("dl")[0] as HTMLElement;
  expect(kpis.querySelectorAll("dt")).toHaveLength(4);
  const dts = Array.from(kpis.querySelectorAll("dt")).map((dt) => dt.textContent);
  expect(dts).toEqual([
    "code.kpi.commits",
    "code.kpi.share",
    "code.kpi.active",
    "code.kpi.lines",
  ]);
  const dds = kpis.querySelectorAll("dd");
  expect(dds[0]?.textContent).toContain("4,171");
  expect(dds[2]?.textContent).toContain("5 / 12");
  expect(dds[3]?.textContent).toMatch(/^\+[0-9,.]+(万|亿)( \/ −[0-9,.]+(万|亿))?$/);
  expect(dds[3]?.textContent).toContain("2,591万");
  expect(kpis.textContent).toContain("code.kpi.commits_sub");
  expect(kpis.textContent).toContain("code.kpi.active_sub");
  expect(kpis.textContent).toContain("code.kpi.lines_sub");
  const thead = screen.getByTestId("code-thead");
  expect(thead.querySelectorAll("th")).toHaveLength(5);
  expect(thead.textContent).toContain("code.table.workspace");
  expect(thead.textContent).toContain("code.table.share");
  expect(thead.textContent).toContain("code.table.commits");
  expect(thead.textContent).toContain("code.table.repos");
  expect(thead.textContent).toContain("code.table.lines");
});

it("sorts by commits and shows three states for Geoshape, zero and unreadable rows", async () => {
  const base = workspace(1, {
    code: { repositories: 9, commits: 2_261, additions: 23_880_000, deletions: 1_350_000 },
  });
  const origin = {
    total: 20,
    multica: 12,
    multica_inferred: 0,
    ai_outside: 2,
    other: 6,
    agent_share: 0.6,
  };
  const geoshape = workspace(2, {
    id: "ws-geoshape",
    name: "Geoshape",
    slug: "geoshape",
    origin: null,
    code: { repositories: 1, commits: 327, additions: 12_000, deletions: 400 },
  });
  const zero = workspace(3, {
    id: "ws-zero",
    name: "烟机协同",
    slug: "yanji",
    origin,
    code: { repositories: 6, commits: 0, additions: 0, deletions: 0 },
  });
  const unreadable = workspace(4, {
    id: "ws-unreadable",
    name: "PLM-AI",
    slug: "plm-ai",
    origin: null,
    code: { repositories: null, commits: null, additions: null, deletions: null },
  });
  answer(report({ workspaces: [base, geoshape, zero, unreadable] }));
  await openCode();

  const geoshapeRow = screen.getByTestId("code-row-ws-geoshape");
  const geoshapeCells = geoshapeRow.querySelectorAll("td");
  expect(geoshapeCells).toHaveLength(5);
  expect(geoshapeCells[1]?.textContent).toContain("no_rate");
  expect(geoshapeCells[1]?.textContent).not.toContain("unavailable");
  // help-tip is a Tooltip trigger button: the copy lives in aria-label, not title.
  expect(geoshapeCells[1]?.querySelector("[data-testid='help-tip']")?.getAttribute("aria-label")).toBe(
    "code.unclassified_help",
  );
  expect(geoshapeCells[2]?.textContent).toContain("code.commits_count");

  const zeroRow = screen.getByTestId("code-row-ws-zero");
  expect(zeroRow.querySelectorAll("td")[2]?.textContent).toContain("code.commits_count");
  expect(zeroRow.querySelectorAll("td")[1]?.textContent).toContain("no_rate");

  const unreadableRow = screen.getByTestId("code-row-ws-unreadable");
  expect(unreadableRow.querySelectorAll("td")[1]?.textContent).toContain("unavailable");
  expect(unreadableRow.querySelectorAll("td")[2]?.textContent).toContain("unavailable");
  expect(unreadableRow.querySelectorAll("td")[4]?.textContent).toContain("—");
  expect(unreadableRow.textContent).not.toContain("+0");
  expect(unreadableRow.textContent).not.toContain("−0");

  const visibleIds = Array.from(
    screen.getByTestId("code-table").querySelectorAll("tbody tr[data-testid^='code-row-']"),
  ).map((row) => row.getAttribute("data-testid"));
  expect(visibleIds).toContain("code-row-ws-geoshape");
  expect(visibleIds.indexOf("code-row-ws-geoshape")).toBeLessThan(
    visibleIds.indexOf("code-row-ws-zero"),
  );
});

it("expands the aggregated code workspaces row and collapses it again", async () => {
  answer();
  await openCode();
  const toggle = screen.getByTestId("code-rest-toggle");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.textContent).toContain("code.other");
  const initialRows = screen.getAllByTestId(/^code-row-/);
  expect(initialRows).toHaveLength(5);
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(screen.getByTestId("code-rest-toggle").getAttribute("aria-expanded")).toBe("true"),
  );
  expect(screen.getAllByTestId(/^code-row-/)).toHaveLength(12);
  expect(screen.getAllByTestId(/^code-row-/).length).toBe(12);
  fireEvent.click(screen.getByTestId("code-rest-toggle"));
  await waitFor(() =>
    expect(screen.getByTestId("code-rest-toggle").getAttribute("aria-expanded")).toBe("false"),
  );
  expect(screen.getAllByTestId(/^code-row-/)).toHaveLength(5);
});

it("shows the code accordion with the repository count", async () => {
  answer();
  await openCode();
  expect(screen.getByTestId("section-code").textContent).toContain("code.kpi.commits_sub");
  expect(screen.getByTestId("code-row-ws-1").textContent).toContain("code.repo_count");
});

it("uses categorical colors and percentages in the token composition (VTX-481)", async () => {
  answer(
    report({
      models: [
        { ...model("claude-opus-5-5", 1_000, 100), cache_read_tokens: 900, cache_write_tokens: 50 },
      ],
    }),
  );
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-models")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-models"));
  await waitFor(() => expect(screen.getByTestId("stack-bar")).toBeTruthy());

  const allowed = new Set([
    "var(--chart-cat-1)",
    "var(--chart-cat-2)",
    "var(--chart-cat-3)",
    "var(--chart-cat-4)",
  ]);
  const segments = Array.from(screen.getByTestId("stack-bar").children) as HTMLElement[];
  expect(segments.length).toBeGreaterThan(0);
  for (const segment of segments) {
    expect(allowed.has(segment.style.background)).toBe(true);
  }

  const section = screen.getByTestId("section-models");
  const legend = Array.from(section.querySelectorAll("span")).filter((node) =>
    /\([0-9]+\.[0-9]%\)/.test(node.textContent ?? ""),
  ) as HTMLElement[];
  expect(legend.length).toBeGreaterThanOrEqual(4);
  const swatches = legend
    .map((node) => node.querySelector("span[aria-hidden='true']") as HTMLElement | null)
    .filter((node): node is HTMLElement => node !== null);
  expect(swatches.length).toBeGreaterThanOrEqual(4);
  for (const swatch of swatches) {
    expect(allowed.has(swatch.style.background)).toBe(true);
  }
  const legendText = legend.map((node) => node.textContent ?? "").join(" | ");
  expect(legendText).toMatch(/models\.composition\.input\s+\S+\s+\([0-9]+\.[0-9]%\)/);
});

it("shows cache hit rate, non-cached tokens, estimated cost and unit cost KPIs (VTX-481)", async () => {
  answer(
    report({
      models: [
        { ...model("claude-opus-5-5", 1_000, 100), cache_read_tokens: 900, cache_write_tokens: 50 },
      ],
    }),
  );
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-models")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-models"));
  await waitFor(() => expect(screen.getByTestId("stack-bar")).toBeTruthy());

  const kpiValue = (labelKey: string): string => {
    const label = screen.getByText(labelKey);
    const cell = label.closest("dt")?.parentElement;
    const value = cell?.querySelector("dd");
    return value?.textContent ?? "";
  };
  expect(kpiValue("models.kpi.cache_hit_rate")).toMatch(/^[0-9.]+%$/);
  expect(kpiValue("models.kpi.cache_hit_rate")).toBe("43.9%");
  expect(kpiValue("models.kpi.tokens")).toBe("1.1k");
  expect(kpiValue("models.kpi.tokens")).not.toContain("2.1k");
  expect(kpiValue("models.kpi.unit_cost")).toMatch(/^\$[0-9.,]+\s*\/\s*M$/);
  expect(screen.queryByLabelText("models.kpi.cost_coverage")).toBeNull();
  expect(screen.queryByLabelText("models.kpi.uncosted")).toBeNull();
  expect(screen.getByLabelText("models.kpi.tokens_help")).toBeTruthy();
});

it("shows the estimated cost as the page-level headline with unit cost as the sub-line", async () => {
  answer(
    report({
      models: [
        {
          ...model("claude-opus-5-5", 1_000, 0),
          uncosted_input_tokens: 999,
        },
      ],
    }),
  );
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("kpi-cost")).toBeTruthy());
  const cell = screen.getByTestId("kpi-cost");
  expect(cell.textContent).toContain("成本费用");
  const headline = cell.querySelector("dd")?.textContent ?? "";
  expect(headline).toMatch(/^\$[0-9.,]+/);
  expect(cell.textContent).toContain("累计费用");
  expect(cell.textContent).toContain("单次合入");
});

it("opens the reference rate table from the estimated cost help bubble", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("kpi-cost")).toBeTruthy());
  const help = within(screen.getByTestId("kpi-cost")).getByTestId("cost-help-tip");
  fireEvent.mouseEnter(help);
  fireEvent.focus(help);
  const open = await screen.findByTestId("open-reference-rates");
  fireEvent.click(open);
  const table = await screen.findByTestId("reference-rate-table");
  expect(within(table).getByText("claude-opus-5-5")).toBeTruthy();
  expect(within(table).getByText("deepseek-v4.1-flash")).toBeTruthy();
  expect(screen.getByTestId("reference-rate-search")).toBeTruthy();
});

it("merges routed model families, collapses the detail table to seven columns and expands rows (VTX-481)", async () => {
  answer(
    report({
      models: [
        { ...model("claude-opus-5-5", 390), cost_usd_ticks: 35_019 * 10_000_000_000 },
        { ...model("wei-s/claude-opus-5-5", 190), cost_usd_ticks: 0 },
      ],
    }),
  );
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-models")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-models"));
  await waitFor(() => expect(screen.getByTestId("model-detail-claude\u0000claude-opus-5-5")).toBeTruthy());

  const section = screen.getByTestId("section-models");
  const table = section.querySelector("table") as HTMLTableElement;
  expect(table.querySelectorAll("thead th")).toHaveLength(7);
  expect(within(table).getAllByTestId(/^model-detail-/)).toHaveLength(1);

  const feeCells = Array.from(table.querySelectorAll('tbody tr[data-testid^="model-detail-"]')).map(
    (row) => row.querySelectorAll("td")[row.querySelectorAll("td").length - 1]?.textContent ?? "",
  );
  for (const fee of feeCells) {
    expect(fee).toMatch(/^\$[0-9,]+(\.[0-9]+)?$/);
  }
  expect(feeCells[0]).toBe("$35,019");

  const expand = screen.getByTestId("model-expand-claude\u0000claude-opus-5-5");
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(expand);
  await waitFor(() => expect(expand.getAttribute("aria-expanded")).toBe("true"));
  const expanded = document.getElementById("model-detail-extra-claude\u0000claude-opus-5-5");
  expect(expanded).toBeTruthy();
  expect(expanded!.textContent).toContain("models.detail.input");
  expect(expanded!.textContent).toContain("models.detail.output");
  expect(expanded!.textContent).toContain("models.detail.cache_read");
  expect(expanded!.textContent).toContain("models.detail.cache_write");
});

it("orders the seven sections from activity to members (VTX-482)", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-activity")).toBeTruthy());
  const order = Array.from(document.querySelectorAll('[data-testid^="section-"]'))
    .map((node) => node.getAttribute("data-testid") ?? "")
    .filter((id) => !id.startsWith("section-toggle-"))
    .map((id) => id.replace(/^section-/, ""));
  expect(order).toEqual(["activity", "agents", "tasks", "projects", "models", "code", "members"]);
});

it("renders the shared seven-cell KPI band from the server (VTX-601)", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("kpi-band")).toBeTruthy());
  const keys = Array.from(document.querySelectorAll("[data-kpi]")).map((node) => node.getAttribute("data-kpi"));
  expect(keys).toEqual([
    "agents",
    "active-members",
    "today-output",
    "total-output",
    "today-merge",
    "cost",
    "progress",
  ]);
  const active = screen.getByTestId("kpi-active-members");
  expect(active.textContent).toContain("成员数");
  expect(active.textContent).toContain("198");
  expect(active.textContent).toContain("活跃");
  expect(active.textContent).toContain("150");
});

it("expands and collapses the remaining workspaces in tasks, models and members (VTX-482)", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-activity")).toBeTruthy());
  for (const key of ["tasks", "models", "members"] as const) {
    fireEvent.click(screen.getByTestId(`section-toggle-${key}`));
    await waitFor(() => expect(screen.getByTestId(`section-${key}`).getAttribute("data-open")).toBe("true"));
    const toggle = screen.getByTestId(`${key}-rest-toggle`);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.getByTestId(`${key}-rest-toggle`).getAttribute("aria-expanded")).toBe("true"),
    );
    expect(within(screen.getByTestId(`section-${key}`)).getAllByTestId(/rest-row-/)).toHaveLength(7);
    fireEvent.click(screen.getByTestId(`${key}-rest-toggle`));
    await waitFor(() =>
      expect(screen.getByTestId(`${key}-rest-toggle`).getAttribute("aria-expanded")).toBe("false"),
    );
    expect(within(screen.getByTestId(`section-${key}`)).queryAllByTestId(/rest-row-/)).toHaveLength(0);
  }
});

it("shows the moved members subtitle (VTX-482)", async () => {
  answer();
  render(page(<PlatformBoardPage />) as never);
  await waitFor(() => expect(screen.getByTestId("section-members")).toBeTruthy());
  fireEvent.click(screen.getByTestId("section-toggle-members"));
  await waitFor(() => expect(screen.getByTestId("section-members").getAttribute("data-open")).toBe("true"));
  expect(screen.getByTestId("section-members").textContent).toContain("members.by_workspace");
});
