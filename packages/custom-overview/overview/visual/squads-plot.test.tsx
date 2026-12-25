// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@multica/core/i18n/react";
import { NavigationProvider, type NavigationAdapter } from "@multica/views/navigation";
import { boardGraphSchema } from "../../graph-data";
import { indexGraph } from "./activity-series";
import { SquadGrid } from "./squad-grid";
import { taskMatrix, seatRise, seatRow, seatsFor, squadCalendar } from "./squad-series";
import { SquadsPlot } from "./squads-plot";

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

const at = (day: string) => Date.parse(day + "T12:00:00Z");
const graph = boardGraphSchema.parse({
  asOf: at("2026-03-10"),
  actors: [
    { id: "a1", name: "Builder", kind: "agent" },
    { id: "a2", name: "Reviewer", kind: "agent" },
    { id: "sq-1", name: "First team", kind: "squad" },
  ],
  teams: [{ id: "sq-1", leader: "a1", seats: ["a1", "a2"] }],
  tasks: [
    { id: "t1", identifier: "ACME-1", title: "Ship it", status: "todo", statusCategory: "started" },
    { id: "t2", identifier: "ACME-2", title: "Check it", status: "done", statusCategory: "done" },
  ],
  projects: [],
  events: [
    { at: at("2026-03-08"), kind: "run", issue: "t1", to: "a1", squad: "sq-1" },
    { at: at("2026-03-09"), kind: "run", issue: "t2", to: "a2", squad: "sq-1" },
  ],
});

beforeAll(() => {
  // jsdom has no layout: give measured boxes a wide desktop size.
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

const navigation: NavigationAdapter = {
  push: () => {},
  replace: () => {},
  back: () => {},
  pathname: "/acme/overview",
  searchParams: new URLSearchParams(),
  hash: "",
  getShareableUrl: (path) => path,
};

function plot(props: Partial<ComponentProps<typeof SquadsPlot>> = {}) {
  return (
    <I18nProvider locale="en" resources={resources}>
      <NavigationProvider value={navigation}>
        <SquadsPlot
          index={indexGraph(graph)}
          events={graph.events}
          tasks={graph.tasks}
          today="2026-03-10"
          startDate="2026-03-04"
          timeZone="UTC"
          focusedSquad="sq-1"
          onSquadChange={() => {}}
          resetKey="all"
          {...props}
        />
      </NavigationProvider>
    </I18nProvider>
  );
}
const renderPlot = () => render(plot());

// Squad A leads on runs, squad B on handoffs.
const rivals = boardGraphSchema.parse({
  asOf: at("2026-03-10"),
  actors: [
    { id: "a1", name: "Builder", kind: "agent" },
    { id: "a2", name: "Reviewer", kind: "agent" },
    { id: "sq-a", name: "Alpha", kind: "squad" },
    { id: "sq-b", name: "Bravo", kind: "squad" },
  ],
  teams: [
    { id: "sq-a", seats: ["a1"] },
    { id: "sq-b", seats: ["a2"] },
  ],
  tasks: [{ id: "t1", identifier: "ACME-1", title: "Ship it", status: "todo" }],
  projects: [],
  events: [
    { at: at("2026-02-01"), kind: "run", issue: "t1", to: "a1", squad: "sq-a" },
    { at: at("2026-02-02"), kind: "run", issue: "t1", to: "a1", squad: "sq-a" },
    { at: at("2026-03-08"), kind: "run", issue: "t1", to: "a1", squad: "sq-a" },
    { at: at("2026-03-09"), kind: "delegated", issue: "t1", from: "a1", to: "a2", squad: "sq-b" },
  ],
});

describe("SquadsPlot", () => {
  it("highlights the chart on hover and focus but changes the side panel only on a click", () => {
    renderPlot();
    const aside = document.querySelector<HTMLElement>(".viz-aside")!;
    const panel = () => ({
      records: within(aside).getByRole("button", { name: /^Activity · / }).textContent,
      tasks: within(aside).getByRole("button", { name: /^Tasks · / }).textContent,
      profile: aside.querySelector(".viz-profile")?.textContent ?? null,
      rows: aside.querySelectorAll(".viz-feed li").length,
    });
    const before = panel();
    expect(before).toEqual({ records: "Activity · 2", tasks: "Tasks · 2", profile: null, rows: 2 });

    const bar = screen.getByRole("button", { name: "Builder · 2026-03-08 · 1 participated" });
    const caption = document.querySelector(".viz-grid-caption")!;
    fireEvent.pointerEnter(bar);
    expect(caption.textContent).toContain("Builder");
    expect(panel()).toEqual(before);
    fireEvent.pointerLeave(bar);
    act(() => bar.focus());
    expect(caption.textContent).toContain("Builder");
    expect(panel()).toEqual(before);
    // The seat label behaves the same way.
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Reviewer" }));
    expect(panel()).toEqual(before);

    fireEvent.click(bar);
    expect(bar.getAttribute("aria-pressed")).toBe("true");
    const after = panel();
    expect(after.records).toBe("Activity · 1");
    expect(after.tasks).toBe("Tasks · 1");
    expect(after.profile).toContain("Builder");
    expect(after.rows).toBe(1);
  });

  it("draws aligned flat bars with a peak note and no gradient legend", () => {
    renderPlot();
    const bars = [...document.querySelectorAll<SVGRectElement>(".viz-bar-fill")];
    expect(bars).toHaveLength(2);
    expect(document.querySelector(".viz-grid-scale")).toBeNull();
    expect(document.querySelector(".viz-grid-legend")?.textContent).toContain("Peak 1");
    // Seven one-day columns share one x scale: each bar is centred on its
    // date's column, whatever its row (114px labels, 18px right padding).
    const column = (1200 - 114 - 18) / 7;
    const centre = (bar: SVGRectElement) => Number(bar.getAttribute("x")) + Number(bar.getAttribute("width")) / 2;
    expect(centre(bars[0]!)).toBeCloseTo(114 + 4.5 * column);
    expect(centre(bars[1]!)).toBeCloseTo(114 + 5.5 * column);
    const ticks = [...document.querySelectorAll(".viz-bar-tick")].map((tick) => tick.textContent);
    expect(ticks).toContain("3/8");
    // The whole chart is one tab stop.
    expect(document.querySelectorAll('.viz-bar[tabindex="0"]')).toHaveLength(1);
  });

  it("shows task stats and no replay or lens switch", () => {
    renderPlot();
    const stats = document.querySelector(".viz-lens-stats");
    expect(stats?.textContent).toBe("Tasks2Completed tasks1Members2");
    expect(document.querySelector(".viz-lens-tabs")).toBeNull();
    expect(document.querySelector(".viz-playback")).toBeNull();
    expect(screen.getByRole("button", { name: "Builder" }).getAttribute("title")).toBe(
      "Builder · Leader · 1 participated",
    );
  });

  it("keeps the shown squad when the range re-ranks the picker", () => {
    const index = indexGraph(rivals);
    const scene = { index, events: rivals.events, tasks: rivals.tasks, focusedSquad: undefined };
    const view = render(plot(scene));
    const picker = screen.getByRole("group", { name: "Squads" });
    const pressed = () =>
      within(picker)
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-pressed") === "true")
        .map((b) => b.getAttribute("aria-label"));
    expect(pressed()).toEqual(["Alpha"]);
    // A narrower range where Bravo leads on tasks: the board still shows Alpha.
    view.rerender(
      plot({ ...scene, events: rivals.events.filter((e) => e.at >= at("2026-03-09")), resetKey: "7" }),
    );
    expect(within(picker).getAllByRole("button")[0]!.getAttribute("aria-label")).toBe("Bravo");
    expect(pressed()).toEqual(["Alpha"]);
    expect(document.querySelector(".viz-grid-title h3")?.textContent).toBe("Alpha");
  });

  it("puts the record pager on the tab row and no second title above the list", () => {
    const busy = boardGraphSchema.parse({
      ...graph,
      events: Array.from({ length: 13 }, (_, i) => ({
        at: at("2026-03-09") + i * 60_000,
        kind: "run",
        issue: "t1",
        to: "a1",
        squad: "sq-1",
      })),
    });
    render(plot({ index: indexGraph(busy), events: busy.events }));
    const aside = document.querySelector<HTMLElement>(".viz-aside")!;
    const tabs = aside.querySelector<HTMLElement>(".viz-aside-tabs")!;
    expect(within(tabs).getByRole("button", { name: "Activity · 13" })).toBeTruthy();
    expect(tabs.querySelector(".viz-pager")?.textContent).toContain("1 / 2");
    expect(aside.querySelector(".viz-events h3")).toBeNull();
    expect(aside.querySelectorAll(".viz-feed li")).toHaveLength(12);
    fireEvent.click(within(tabs.querySelector<HTMLElement>(".viz-pager")!).getByTitle("Next page"));
    expect(aside.querySelectorAll(".viz-feed li")).toHaveLength(1);
    // One task: the tasks tab has no pager to show.
    fireEvent.click(within(tabs).getByRole("button", { name: "Tasks · 1" }));
    expect(tabs.querySelector(".viz-pager")).toBeNull();
  });

  it("draws every page of executors at the bar height of a full page", () => {
    const index = indexGraph(graph);
    const seats = seatsFor(index, graph.teams[0]!, graph.events);
    const grid = squadCalendar(graph.events, "UTC", "2026-03-04", "2026-03-10", 7);
    const matrix = taskMatrix(graph.events, grid);
    const surface = (rows?: number) => {
      const view = render(
        <I18nProvider locale="en" resources={resources}>
          <SquadGrid
            width={1200}
            height={800}
            rows={rows}
            seats={seats.slice(0, 1)}
            periods={grid.periods}
            matrix={matrix}
            active={null}
            pinned={null}
            choose={() => {}}
            hover={() => {}}
            metric="Tasks"
          />
        </I18nProvider>,
      );
      const height = view.container.querySelector<HTMLElement>(".viz-surface-grid")!.style.height;
      view.unmount();
      return height;
    };
    // A last page with one executor out of pages of eleven keeps the scale of
    // the full pages instead of growing its single row to the cap.
    const full = seatRise(800, 11, false);
    expect(surface(11)).toBe(`${full + seatRow.extra + seatRow.axis}px`);
    expect(surface()).toBe(`${seatRow.maxRise + seatRow.extra + seatRow.axis}px`);
  });
});
