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
    },
    {
      id: "ws-2", name: "Harness 研发", slug: "harness", members: 1, active_members: 1,
      chats_started: 1, messages_sent: 304, issues_created: 1, comments: 2,
      last_active_on: "2026-03-17", viewer_role: null,
    },
  ],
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

beforeEach(() => {
  request.mockReset();
});
afterEach(cleanup);

it("shows totals, trend and per-workspace rows, in the viewer's time zone", async () => {
  answer({ available: true });
  renderWithI18n(withQueries(<CompanyUsagePage />));
  expect(await screen.findByText(en.note)).toBeInTheDocument();
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith("/api/company/member-activity?days=30&tz=Asia%2FShanghai"),
  );
  expect(await screen.findByText("1,204")).toBeVisible();
  expect(tile("messages_sent").getByText("1,204")).toBeVisible();
  expect(tile("active_members").getByText("3")).toBeVisible();
  expect(screen.getByText("Covers all 2 workspaces (every project, counts only).")).toBeVisible();

  // The viewer's own workspace links into its usage page; the other does not.
  const own = screen.getByRole("link", { name: /Vertex-AI/ });
  expect(own.getAttribute("href")).toBe("/vertex-ai/usage");
  expect(screen.queryByRole("link", { name: /Harness 研发/ })).toBeNull();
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
  const row = screen.getByText("Harness 研发").closest("tr")!;
  expect(within(row).getAllByText(en.unavailable)).toHaveLength(2);
  expect(screen.getByText(en.partial_note)).toBeVisible();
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
