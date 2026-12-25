// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import type { BoardGraph } from "../../graph-data";
import { CollaborationBoard } from "../collaboration-board";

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

const localeDir = join(dirname(fileURLToPath(import.meta.url)), "../../../views/locales/en");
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

// Nine tasks with recent runs and one that only has a 40-day-old record.
const many: BoardGraph = {
  ...graph,
  tasks: [
    { id: "t0", identifier: "ACME-0", title: "Old one", status: "todo" },
    ...Array.from({ length: 9 }, (_, i) => ({
      id: "r" + i,
      identifier: "ACME-" + (i + 10),
      title: "Recent " + i,
      status: "todo",
    })),
  ],
  events: [
    { at: now - 40 * DAY, kind: "created", issue: "t0", from: "m1" },
    ...Array.from({ length: 9 }, (_, i) => ({
      at: now - DAY + i * 60_000,
      kind: "run" as const,
      issue: "r" + i,
      to: "a1",
    })),
  ],
  projects: [],
};
let served: BoardGraph;
let fetchMock: ReturnType<typeof vi.fn>;
let replaceSearch: ReturnType<typeof vi.fn<(params: URLSearchParams) => void>>;

beforeAll(() => {
  // jsdom has no layout; give measured boxes a desktop size so the tracks
  // render.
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

describe("Tasks board", () => {
  it("lights up the chart on hover and changes the side panel only on click", async () => {
    renderBoard("tasks");
    const frame = await frameOf("tasks");
    const aside = frame.querySelector("aside")!;
    const row = await within(frame).findByRole("button", { name: "ACME-1 · Ship it" });
    const panel = () => aside.innerHTML;
    const before = panel();
    expect(within(aside).queryByRole("button", { name: "Expand task" })).toBeNull();

    fireEvent.pointerOver(row);
    fireEvent.focus(row);
    expect(row.hasAttribute("data-active")).toBe(true);
    expect(panel()).toBe(before);

    fireEvent.click(row);
    expect(row.getAttribute("aria-pressed")).toBe("true");
    expect(within(aside).getByRole("button", { name: "Expand task" })).toBeTruthy();
    // The list is scoped to the pinned task, so its rows do not repeat the task link.
    const feed = aside.querySelector(".viz-feed")!;
    expect(feed.querySelectorAll("li").length).toBe(3);
    expect(within(feed as HTMLElement).queryByRole("link")).toBeNull();

    // Clicking the other row moves the panel to it.
    const other = within(frame).getByRole("button", { name: "ACME-2 · Check it" });
    fireEvent.click(other);
    expect(row.getAttribute("aria-pressed")).toBe("false");
    expect(aside.querySelector(".viz-feed")!.querySelectorAll("li").length).toBe(2);
  });

  it("keeps the row pager with the zoom controls under the rows", async () => {
    renderBoard("tasks");
    const frame = await frameOf("tasks");
    const footer = frame.querySelector(".viz-pan-tools")!;
    expect(within(footer as HTMLElement).getByTitle("Reset zoom").textContent).toBe("1×");
    expect(frame.querySelector(".viz-lens-strip .viz-pager")).toBeNull();
    expect(frame.querySelector(".viz-lens-strip .viz-timeline-key")).not.toBeNull();
  });

  it("opens another range on its first row page", async () => {
    served = many;
    renderBoard("tasks");
    const frame = await frameOf("tasks");
    // The footer remounts with the timeline, so look it up each time.
    const pager = () => frame.querySelector<HTMLElement>(".viz-pan-tools .viz-pager");
    await waitFor(() => expect(pager()?.textContent).toContain("1 / 2"));
    fireEvent.click(within(pager()!).getByTitle("Next page"));
    expect(pager()?.textContent).toContain("2 / 2");
    const range = within(frame).getByRole("group", { name: "Window" });
    fireEvent.click(within(range).getByRole("button", { name: "30d" }));
    // Still two pages of tasks, but the new list starts at its first page.
    expect(pager()?.textContent).toContain("1 / 2");
    // Going back does not bring the old page back either: the reset is kept.
    fireEvent.click(within(range).getByRole("button", { name: "All" }));
    expect(pager()?.textContent).toContain("1 / 2");
  });

  it("drops an expanded task that leaves the range instead of reopening it later", async () => {
    served = many;
    renderBoard("tasks");
    const frame = await frameOf("tasks");
    fireEvent.change(within(frame).getByRole("textbox", { name: "Search ID or title" }), {
      target: { value: "Old" },
    });
    fireEvent.click(await within(frame).findByRole("button", { name: "ACME-0 · Old one" }));
    fireEvent.click(within(frame).getByRole("button", { name: "Expand task" }));
    expect(within(frame).getByRole("button", { name: "Back to timeline" })).toBeTruthy();
    const range = within(frame).getByRole("group", { name: "Window" });
    fireEvent.click(within(range).getByRole("button", { name: "7d" }));
    expect(within(frame).queryByRole("button", { name: "Back to timeline" })).toBeNull();
    fireEvent.click(within(range).getByRole("button", { name: "All" }));
    // The task is back in the data, but nobody asked to expand it again.
    expect(within(frame).queryByRole("button", { name: "Back to timeline" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Search ID or title" })).toBeTruthy();
  });
});
