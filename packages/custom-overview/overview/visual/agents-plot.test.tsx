// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import type { BoardGraph } from "../../graph-data";
import { indexGraph } from "./activity-series";
import { AgentsPlot } from "./agents-plot";

vi.mock("@multica/core/hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/hooks")>()),
  useWorkspaceId: () => "ws-1",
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
  ],
  teams: [],
  tasks: [
    { id: "t1", identifier: "ACME-1", title: "Ship it", status: "todo", statusCategory: "started" },
    { id: "t2", identifier: "ACME-2", title: "Check it", status: "done", statusCategory: "done" },
  ],
  events: [
    { at: now - 5 * DAY, kind: "created", issue: "t1", from: "m1" },
    { at: now - 4 * DAY, kind: "assigned", issue: "t1", from: "m1", to: "a1" },
    { at: now - 3 * DAY, kind: "run", issue: "t1", to: "a1" },
    { at: now - 2 * DAY, kind: "delegated", issue: "t2", from: "a1", to: "a2" },
    { at: now - DAY, kind: "changed", issue: "t2", from: "a2", status: "done" },
    // The one pair that does not touch the hub (Builder).
    { at: now - DAY / 2, kind: "mentioned", issue: "t2", from: "m1", to: "a2" },
  ],
  projects: [],
  workspaces: [],
};

beforeAll(() => {
  // jsdom has no layout; give measured boxes a desktop size so the dial renders.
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

afterEach(cleanup);

function renderPlot() {
  const adapter: NavigationAdapter = {
    push: vi.fn(),
    replace: vi.fn(),
    replaceSearch: vi.fn(),
    back: vi.fn(),
    pathname: "/acme/overview",
    searchParams: new URLSearchParams(),
    hash: "",
    getShareableUrl: (path) => path,
  };
  return render(
    <I18nProvider locale="en" resources={resources}>
      <NavigationProvider value={adapter}>
        <AgentsPlot
          index={indexGraph(graph)}
          events={graph.events}
          tasks={graph.tasks}
          today={new Date(now).toISOString().slice(0, 10)}
          timeZone="UTC"
          resetKey="k"
        />
      </NavigationProvider>
    </I18nProvider>,
  );
}

const aside = () => document.querySelector<HTMLElement>(".viz-aside")!;
const feedCount = () => aside().querySelector(".viz-events .viz-note")?.textContent;

it("names nodes by kind, name and the tasks they took part in", () => {
  renderPlot();
  const builder = screen.getByRole("button", { name: "Agent · Builder · 2 participated" });
  expect(builder.getAttribute("title")).toBe("Agent · Builder · 2 participated");
  expect(screen.getByRole("button", { name: "Member · Owner · 2 participated" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Agent · Reviewer · 1 participated" })).toBeTruthy();
  // The number on each node is its distinct task count.
  expect(builder.querySelector("b")?.textContent).toBe("2");
});

it("leads with task counts and counts each lens in tasks", () => {
  renderPlot();
  const view = screen.getByRole("group", { name: "View" });
  const lenses = within(view)
    .getAllByRole("button")
    .map((button) => button.textContent);
  expect(lenses).toEqual(["All 2", "Assignments 1", "Agent handoffs 1"]);
  const stats = document.querySelector(".viz-lens-stats");
  expect(stats?.textContent).toContain("Tasks2");
  expect(stats?.textContent).toContain("Completed tasks1");
  expect(stats?.textContent).toContain("Participants3");
});

it("traces a hovered or focused node on the chart without changing the side panel", () => {
  renderPlot();
  const reviewer = screen.getByRole("button", { name: /· Reviewer ·/ });
  const before = aside().innerHTML;
  expect(feedCount()).toBe("6");
  fireEvent.pointerOver(reviewer);
  expect(reviewer.hasAttribute("data-active")).toBe(true);
  expect(aside().innerHTML).toBe(before);
  fireEvent.pointerOut(reviewer);
  expect(reviewer.hasAttribute("data-active")).toBe(false);
  act(() => reviewer.focus());
  expect(reviewer.hasAttribute("data-active")).toBe(true);
  expect(aside().querySelector(".viz-profile")).toBeNull();
  expect(feedCount()).toBe("6");
});

it("moves the side panel to a node only on click", () => {
  renderPlot();
  const reviewer = screen.getByRole("button", { name: /· Reviewer ·/ });
  fireEvent.click(reviewer);
  expect(reviewer.getAttribute("aria-pressed")).toBe("true");
  const profile = aside().querySelector(".viz-profile");
  expect(profile?.textContent).toContain("Reviewer");
  expect(profile?.textContent).toContain("0 owned · 1 participated · 2 collaborators · Runs 1");
  expect(feedCount()).toBe("3");
  // Hovering another node while one is pinned leaves the panel on the pin.
  const owner = screen.getByRole("button", { name: /· Owner ·/ });
  fireEvent.pointerOver(owner);
  expect(aside().querySelector(".viz-profile")?.textContent).toContain("Reviewer");
  expect(feedCount()).toBe("3");
});

it("draws the hub's wires with arrowheads and fades the others by default", () => {
  renderPlot();
  const wires = Array.from(document.querySelectorAll<SVGGElement>(".viz-wire"));
  expect(wires.length).toBe(3);
  const opacities = wires.map((w) => Number(w.style.opacity));
  // Builder is the hub: its handoff to Reviewer and the assignment from Owner
  // keep their strength and carry arrowheads; Owner's mention of Reviewer fades
  // and is painted first, under them.
  expect(opacities).toEqual([0.14, 0.5, 0.5]);
  expect(wires.map((w) => !!w.querySelector("path[marker-end]"))).toEqual([false, true, true]);
  // Tracing Reviewer brings the faint wire up and dims the one it is not on.
  fireEvent.pointerOver(screen.getByRole("button", { name: /· Reviewer ·/ }));
  const traced = Array.from(document.querySelectorAll<SVGGElement>(".viz-wire")).map((w) =>
    Number(w.style.opacity),
  );
  expect(traced).toEqual([0.055, 0.82, 0.82]);
});

it("has no event replay bar", () => {
  renderPlot();
  expect(document.querySelector(".viz-playback")).toBeNull();
  expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Next step" })).toBeNull();
});
