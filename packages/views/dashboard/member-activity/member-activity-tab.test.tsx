import { useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";
import en from "./locales/en.json";

const request = vi.hoisted(() => vi.fn());
const role = vi.hoisted(() => ({ current: "owner" }));

// Everything else the page reads answers with an empty list.
vi.mock("@multica/core/api", () => ({
  api: new Proxy({}, {
    get: (_, name) => {
      if (name === "request") return request;
      if (name === "getBaseUrl") return () => "https://example.test";
      if (name === "listMembers") return async () => [{ user_id: "me", role: role.current }];
      return async () => [];
    },
  }),
}));
vi.mock("@multica/core/hooks", () => ({ useWorkspaceId: () => "ws-1" }));
vi.mock("@multica/core/config", () => ({ useFeatureEnabled: () => false }));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ agentDetail: (id: string) => `/acme/agents/${id}`, settings: () => "/acme/settings" }),
}));
vi.mock("@multica/core/auth", () => {
  const state = { user: { id: "me", timezone: "Asia/Shanghai" } };
  return { useAuthStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) };
});

import { DashboardPage } from "../components/dashboard-page";
import { MemberActivityTab } from "./member-activity-tab";

const report = {
  totals: {
    members: 2, active_members: 1, chats_started: 3, messages_sent: 1204,
    issues_created: 0, comments: 7, group_channel_messages: 5,
  },
  daily: [{ date: "2026-03-17", active_members: 0 }, { date: "2026-03-18", active_members: 1 }],
  members: [
    { user_id: "u1", name: "Ana", avatar_url: null, last_active_on: null, chats_started: 0, messages_sent: 0, issues_created: 0, comments: 0 },
    { user_id: "u2", name: "Bea", avatar_url: null, last_active_on: "2026-03-18", chats_started: 3, messages_sent: 1204, issues_created: 0, comments: 7 },
  ],
};

function withQueries(children: React.ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
    </QueryClientProvider>
  );
}

function Page({ initialSearch }: { initialSearch: string }) {
  const [search, setSearch] = useState(initialSearch);
  const adapter = useMemo<NavigationAdapter>(() => ({
    push: vi.fn(), back: vi.fn(),
    replace: (path) => setSearch(path.split("?")[1] ?? ""),
    pathname: "/acme/usage", searchParams: new URLSearchParams(search), hash: "",
    getShareableUrl: (path) => path,
  }), [search]);
  return <NavigationProvider value={adapter}><DashboardPage /></NavigationProvider>;
}

const tile = (measure: string) => within(document.querySelector<HTMLElement>(`[data-measure="${measure}"]`)!);

beforeEach(() => {
  role.current = "owner";
  request.mockReset().mockResolvedValue(report);
});
afterEach(cleanup);

it.each(["owner", "admin"])("opens from its link for the workspace %s, in the viewer's time zone", async (who) => {
  role.current = who;
  renderWithI18n(withQueries(<Page initialSearch="tab=members" />));
  expect(await screen.findByRole("tab", { name: en.tab, selected: true })).toBeInTheDocument();
  expect(await screen.findByText(en.note)).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith("/api/dashboard/member-activity?days=30&tz=Asia%2FShanghai");
});

it("is reached from the tab list", async () => {
  renderWithI18n(withQueries(<Page initialSearch="" />));
  await userEvent.click(await screen.findByRole("tab", { name: en.tab }));
  expect(await screen.findByText(en.note)).toBeInTheDocument();
});

it.each(["member", "guest"])("is hidden from a %s, whose link opens Usage and asks for nothing", async (who) => {
  role.current = who;
  const client = withQueries(<Page initialSearch="tab=members" />);
  renderWithI18n(client);
  await waitFor(() => expect(client.props.client.getQueryData(["workspaces", "ws-1", "members"])).toBeDefined());
  expect(screen.queryByRole("tab", { name: en.tab })).toBeNull();
  expect(screen.getByRole("tab", { name: "Usage", selected: true })).toBeInTheDocument();
  expect(request).not.toHaveBeenCalled();
});

it("states what every figure counts beside the figure", async () => {
  renderWithI18n(withQueries(<MemberActivityTab wsId="ws-1" timezone="UTC" />));
  expect(await screen.findByText("Out of 2 members.", { exact: false })).toBeInTheDocument();
  for (const [measure, copy] of Object.entries(en.measures)) {
    expect(tile(measure).getByText(copy.name)).toBeVisible();
    expect(tile(measure).getByText(copy.definition, { exact: false })).toBeVisible();
  }
  expect(tile("messages_sent").getByText("1,204")).toBeVisible();
  expect(tile("group_channel_messages").getByText("5")).toBeVisible();
  // Read and found nothing: a real zero.
  expect(tile("issues_created").getByText("0")).toBeVisible();
  expect(screen.queryByText(en.unavailable)).toBeNull();
  expect(screen.getByText(en.table.never)).toBeVisible();
});

it("names a measure the server could not read as unavailable, never as zero", async () => {
  request.mockResolvedValue({
    totals: { ...report.totals, active_members: null, comments: null },
    daily: report.daily.map((day) => ({ ...day, active_members: null })),
    members: report.members.map((row) => ({ ...row, last_active_on: null, comments: null })),
  });
  renderWithI18n(withQueries(<MemberActivityTab wsId="ws-1" timezone="UTC" />));
  await screen.findByText(en.trend.title);
  for (const measure of ["active_members", "comments"]) {
    expect(tile(measure).getByText(en.unavailable)).toBeVisible();
    expect(tile(measure).queryByText("0")).toBeNull();
  }
  expect(tile("messages_sent").getByText("1,204")).toBeVisible();
  const ana = screen.getByText("Ana").closest("tr")!;
  // The last active day and the comments of a row; the other counts stand.
  expect(within(ana).getAllByText(en.unavailable)).toHaveLength(2);
  expect(within(ana).getAllByText("0")).toHaveLength(3);
  expect(screen.queryByText(en.table.never)).toBeNull();
});

it("changes the period and sorts the table by a count", async () => {
  renderWithI18n(withQueries(<MemberActivityTab wsId="ws-1" timezone="UTC" />));
  await screen.findByText("Ana");
  const names = () => screen.getAllByText(/^(Ana|Bea)$/).map((node) => node.textContent);
  expect(names()).toEqual(["Ana", "Bea"]);
  await userEvent.click(screen.getByRole("button", { name: en.measures.comments.name }));
  expect(names()).toEqual(["Bea", "Ana"]);
  await userEvent.click(screen.getByRole("button", { name: "90 days" }));
  await waitFor(() => expect(request).toHaveBeenLastCalledWith("/api/dashboard/member-activity?days=90&tz=UTC"));
});

it("offers a retry when the report cannot be loaded", async () => {
  request.mockRejectedValueOnce(new Error("down"));
  renderWithI18n(withQueries(<MemberActivityTab wsId="ws-1" timezone="UTC" />));
  await userEvent.click(await screen.findByRole("button", { name: en.retry }));
  expect(await screen.findByText("Ana")).toBeInTheDocument();
});
