// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import type { BoardGraph } from "../graph-data";
import { CollaborationBoard } from "./collaboration-board";

vi.mock("@multica/core/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/hooks")>()),
  useWorkspaceId: () => "ws-1",
}));
vi.mock("@multica/core/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/auth")>();
  const state = { user: { id: "viewer-1", timezone: "UTC" } };
  return {
    ...actual,
    useAuthStore: (select: (s: typeof state) => unknown) => select(state),
  };
});
// The graph request reads the session token from the API client singleton.
vi.mock("@multica/core/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/api")>()),
  api: { getToken: () => null },
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return { ...actual, useWorkspacePaths: () => actual.paths.workspace("acme") };
});
vi.mock("@multica/views/issues/utils/status-label", () => ({
  useStatusLabel: () => (status: string) => status,
}));

const localeDir = join(dirname(fileURLToPath(import.meta.url)), "../../views/locales/en");
const resources = {
  en: Object.fromEntries(
    readdirSync(localeDir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(join(localeDir, name), "utf8"))]),
  ),
};

const DAY = 86_400_000;
const now = Date.now();
const graph: BoardGraph = {
  asOf: now,
  actors: [
    { id: "a1", name: "Builder", kind: "agent", archived: false },
    { id: "a2", name: "Reviewer", kind: "agent", archived: false },
    { id: "m1", name: "Owner", kind: "member", archived: false },
    { id: "sq-1", name: "First team", kind: "squad", archived: false },
    { id: "sq-2", name: "Inspection team", kind: "squad", archived: false },
  ],
  teams: [
    { id: "sq-1", leader: "a1", seats: ["a1"] },
    { id: "sq-2", leader: "a2", seats: ["a2"] },
  ],
  tasks: [
    { id: "t1", identifier: "ACME-1", title: "Ship it", status: "todo", project: "p1" },
    { id: "t2", identifier: "ACME-2", title: "Check it", status: "done" },
  ],
  events: [
    { at: now - 60 * DAY, kind: "created", issue: "t1", from: "m1" },
    { at: now - 50 * DAY, kind: "assigned", issue: "t1", from: "m1", to: "a1" },
    { at: now - 2 * DAY, kind: "run", issue: "t1", to: "a1", squad: "sq-1" },
    { at: now - DAY, kind: "delegated", issue: "t2", from: "a1", to: "a2", squad: "sq-2" },
    { at: now - DAY / 2, kind: "changed", issue: "t2", from: "a2", status: "done" },
  ],
  projects: [{ id: "p1", name: "Launch" }],
  workspaces: [],
};

let served: BoardGraph;
let fetchMock: ReturnType<typeof vi.fn>;
let replaceSearch: ReturnType<typeof vi.fn<(params: URLSearchParams) => void>>;

beforeAll(() => {
  // jsdom has no layout; give measured boxes a desktop size so the squad
  // picker shows more than one card.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

beforeEach(() => {
  served = graph;
  fetchMock = vi.fn(async () =>
    new Response(JSON.stringify(served), { status: 200, headers: { "content-type": "application/json" } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  replaceSearch = vi.fn<(params: URLSearchParams) => void>();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderBoard(view: "agents" | "squads" | "tasks", search = "") {
  const adapter: NavigationAdapter = {
    push: vi.fn(),
    replace: vi.fn(),
    replaceSearch,
    back: vi.fn(),
    pathname: "/acme/overview",
    searchParams: new URLSearchParams(search),
    hash: "",
    getShareableUrl: (path) => path,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (node: ReactNode) => (
    <I18nProvider locale="en" resources={resources}>
      <QueryClientProvider client={client}>
        <NavigationProvider value={adapter}>{node}</NavigationProvider>
      </QueryClientProvider>
    </I18nProvider>
  );
  return render(wrap(<CollaborationBoard view={view} src="/boards/x?ws=ws-1" />));
}

const frameOf = async (view: string) => {
  await waitFor(() => expect(document.querySelector(`[data-viz="${view}"]`)).not.toBeNull());
  return document.querySelector<HTMLElement>(`[data-viz="${view}"]`)!;
};

/** The value of a plain stat in the lens strip. */
const stat = (frame: HTMLElement, label: string) =>
  [...frame.querySelectorAll(".viz-lens-stats > div")]
    .find((row) => row.querySelector("dt")?.textContent === label)
    ?.querySelector("dd")?.textContent;

describe("CollaborationBoard shell", () => {
  it("keeps project, range and refresh inside the frame and has no replay toggle", async () => {
    renderBoard("agents");
    // The loading card is announced as a status.
    expect(screen.getByRole("status").textContent).toBe("Loading workspace overview");
    const frame = await frameOf("agents");
    expect(frame.hasAttribute("data-fill")).toBe(true);
    const scoped = within(frame);
    expect(scoped.getByRole("combobox", { name: "By project" })).toBeTruthy();
    expect(scoped.getByRole("group", { name: "Window" })).toBeTruthy();
    expect(scoped.getByRole("button", { name: /^Refresh · as of / })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Detailed replay" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Interactive map" })).toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("keeps the refresh control focusable while it fetches and ignores clicks meanwhile", async () => {
    renderBoard("agents");
    const frame = await frameOf("agents");
    const refresh = within(frame).getByRole("button", { name: /^Refresh · as of / });
    let finish = () => {};
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = () =>
            resolve(new Response(JSON.stringify(graph), { status: 200, headers: { "content-type": "application/json" } }));
        }),
    );
    act(() => refresh.focus());
    await act(async () => {
      fireEvent.click(refresh);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(refresh.getAttribute("aria-disabled")).toBe("true"));
    expect(refresh.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(refresh);
    await act(async () => {
      fireEvent.click(refresh);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => finish());
    await waitFor(() => expect(refresh.hasAttribute("aria-disabled")).toBe(false));
  });

  it("names the refresh control with the full stamp and the visible clock for an older snapshot", async () => {
    served = { ...graph, asOf: Date.parse("2026-03-04T14:05:00Z") };
    renderBoard("agents");
    const frame = await frameOf("agents");
    const refresh = within(frame).getByRole("button", { name: /^Refresh · as of / });
    const visible = refresh.textContent!.trim();
    expect(visible).toBe("3/4, 14:05");
    const name = refresh.getAttribute("aria-label")!;
    expect(name).toContain("Mar 4, 2026");
    expect(name).toContain(visible);
  });

  it("does not remount the frame when the range or project changes, and applies them", async () => {
    renderBoard("tasks");
    const frame = await frameOf("tasks");
    const lenses = within(frame).getByRole("group", { name: "View" });
    const lens = (name: RegExp) => within(lenses).getByRole("button", { name });
    const search = within(frame).getByRole("textbox", { name: "Search ID or title" });
    // State that lives in the frame: a query and a lens.
    fireEvent.change(search, { target: { value: "ACME" } });
    fireEvent.click(lens(/Status change/));
    expect(lens(/^All/).textContent).toContain("5");

    const range = within(frame).getByRole("group", { name: "Window" });
    const week = within(range).getByRole("button", { name: "7d" });
    act(() => week.focus());
    fireEvent.click(week);
    expect(week.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(week);
    // The range applies: the 50- and 60-day-old records drop out.
    expect(lens(/^All/).textContent).toContain("3");
    // ...and the state survives.
    expect(lens(/Status change/).getAttribute("aria-pressed")).toBe("true");
    expect(within(frame).getByRole("textbox", { name: "Search ID or title" })).toBe(search);
    expect((search as HTMLInputElement).value).toBe("ACME");

    fireEvent.click(within(frame).getByRole("combobox", { name: "By project" }));
    const launch = await screen.findByRole("option", { name: "Launch" });
    fireEvent.mouseMove(launch);
    fireEvent.click(launch);
    // Only ACME-1 is in the project, with one record in the last 7 days.
    await waitFor(() => expect(lens(/^All/).textContent).toContain("1"));
    expect(lens(/Status change/).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[data-viz="tasks"]')).toBe(frame);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows lens counts and moves aria-pressed between lenses", async () => {
    renderBoard("agents");
    const frame = await frameOf("agents");
    const lenses = within(frame).getByRole("group", { name: "View" });
    const all = within(lenses).getByRole("button", { name: /All/ });
    const assigned = within(lenses).getByRole("button", { name: /Assignments/ });
    const handoffs = within(lenses).getByRole("button", { name: /Agent handoffs/ });
    expect(all.textContent).toContain("5");
    expect(assigned.textContent).toContain("1");
    expect(handoffs.textContent).toContain("1");
    expect(all.getAttribute("aria-pressed")).toBe("true");
    // Links count actor pairs over the lens stream: Owner–Builder and Builder–Reviewer.
    await waitFor(() => expect(stat(frame, "Links")).toBe("2"));
    fireEvent.click(handoffs);
    expect(handoffs.getAttribute("aria-pressed")).toBe("true");
    expect(all.getAttribute("aria-pressed")).toBe("false");
    // The lens counts do not follow the lens.
    expect(all.textContent).toContain("5");
    await waitFor(() => expect(stat(frame, "Links")).toBe("1"));
  });

  it("names the tasks lens for runs and handoffs and counts by lens", async () => {
    renderBoard("tasks");
    const frame = await frameOf("tasks");
    const lenses = within(frame).getByRole("group", { name: "View" });
    expect(within(lenses).getByRole("button", { name: /Runs & handoffs/ }).textContent).toContain("2");
    expect(within(lenses).getByRole("button", { name: /Status change/ }).textContent).toContain("1");
  });

  it("shows the unavailable message for an unknown ?squad= and no other squad", async () => {
    renderBoard("squads", "board=squads&squad=missing");
    expect(
      await screen.findByText("This squad is unavailable or you do not have access."),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("This squad is unavailable");
    expect(document.querySelector('[data-viz="squads"]')).toBeNull();
    expect(screen.queryByText("First team")).toBeNull();
    // The way out drops ?squad= and shows the board with the default squad.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "View all squads" }));
    });
    expect(replaceSearch).toHaveBeenCalledTimes(1);
    const params = replaceSearch.mock.calls[0]![0];
    expect(params.has("squad")).toBe(false);
    expect(params.get("board")).toBe("squads");
    const frame = await frameOf("squads");
    const picker = within(frame).getByRole("group", { name: "Squads" });
    expect(within(picker).getByRole("button", { name: "First team" }).getAttribute("aria-pressed")).toBe("true");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says the linked squad is unavailable when the graph comes back empty", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    renderBoard("squads", "board=squads&squad=gone");
    expect(await screen.findByText("This squad is unavailable or you do not have access.")).toBeTruthy();
    expect(screen.queryByText("No activity to show in this view yet.")).toBeNull();
    expect(screen.getByRole("button", { name: "View all squads" })).toBeTruthy();
  });

  it("writes the picked squad to the URL without refetching", async () => {
    renderBoard("squads", "board=squads&squad=sq-2");
    const frame = await frameOf("squads");
    const picker = within(frame).getByRole("group", { name: "Squads" });
    expect(within(picker).getByRole("button", { name: "Inspection team" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      fireEvent.click(within(picker).getByRole("button", { name: "First team" }));
    });
    expect(replaceSearch).toHaveBeenCalledTimes(1);
    const params = replaceSearch.mock.calls[0]![0];
    expect(params.get("squad")).toBe("sq-1");
    expect(params.get("board")).toBe("squads");
    // Give a refetch, which React Query would start asynchronously, the time
    // to happen: the graph is still the one fetched on load, without the squad.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).not.toContain("squad");
    expect(document.querySelector('[data-viz="squads"]')).toBe(frame);
    expect(within(picker).getByRole("button", { name: "First team" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("applies each board's emptiness rule to the shared graph", async () => {
    served = { ...graph, tasks: [], events: [] };
    renderBoard("tasks");
    expect(await screen.findByText("No activity to show in this view yet.")).toBeTruthy();
    cleanup();
    renderBoard("agents");
    await frameOf("agents");
    expect(screen.queryByText("No activity to show in this view yet.")).toBeNull();
  });
});
