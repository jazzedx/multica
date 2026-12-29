import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configStore } from "@multica/core/config";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { I18nProvider } from "@multica/core/i18n/react";
import { RESOURCES } from "../locales";
import { FeatureMapDialog, filterFeatureEntries } from "./feature-map-dialog";
import { FeatureMapRow } from "./feature-map-row";
import type { ResolvedFeatureEntry } from "./use-feature-entries";

const state = vi.hoisted(() => ({ role: "member" as string, push: vi.fn(), openCreateIssue: vi.fn() }));

vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ userId: "u1", role: state.role, member: null, isLoading: false }),
  useIsGuest: () => state.role === "guest",
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useWorkspacePaths: () => actual.paths.workspace("acme"),
    useCurrentWorkspace: () => ({ id: "ws-1", slug: "acme", name: "Acme" }),
  };
});
vi.mock("@multica/core/issues/stores", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/issues/stores")>()),
  openCreateIssueWithPreference: state.openCreateIssue,
}));
vi.mock("../common/use-composio-available", () => ({ useComposioAvailable: () => true }));
vi.mock("../navigation/context", () => {
  const adapter = () => ({ push: state.push, pathname: "/acme/issues", getShareableUrl: (path: string) => path });
  return { useNavigation: adapter, useOptionalNavigation: adapter };
});

function renderDialog(locale: "en" | "zh-Hans" = "en") {
  const onOpenChange = vi.fn();
  const onNavigate = vi.fn();
  const result = render(
    <I18nProvider locale={locale} resources={{ [locale]: RESOURCES[locale] }}>
      <FeatureMapDialog open onOpenChange={onOpenChange} onNavigate={onNavigate} />
    </I18nProvider>,
  );
  return { onOpenChange, onNavigate, dialog: screen.getByTestId("feature-map-dialog"), ...result };
}

const filter = () => screen.getByRole("textbox", { name: "Filter features" });
const rowNames = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-feature-id]")).map((row) => row.dataset.featureId);
const advance = (ms = 150) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
const typeQuery = (value: string) => {
  fireEvent.change(filter(), { target: { value } });
  advance(150);
};
const navSpace = (id: string) => document.querySelector<HTMLElement>(`[data-nav-space="${id}"]`)!;
const navMain = (id: string) =>
  document.querySelector<HTMLElement>(`[data-nav-space="${id}"] [data-nav-main]`)!;
const navAll = () => document.querySelector<HTMLElement>("[data-nav-all]")!;
const flyout = (id: string) => document.querySelector<HTMLElement>(`#nav-flyout-${id}`)!;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  state.role = "member";
  state.push.mockReset();
  state.openCreateIssue.mockReset();
  configStore.getState().setFeatureFlags({});
  configStore.getState().setConfigStatus("idle");
});

describe("filterFeatureEntries", () => {
  const entry = (over: Partial<ResolvedFeatureEntry>) =>
    ({
      id: "docs",
      name: "Docs",
      purpose: "Write things down.",
      keywords: ["knowledge"],
      sectionLabel: "Pages",
      spaceLabel: "Library",
      ...over,
    }) as ResolvedFeatureEntry;
  it("matches name, purpose and keywords, case-insensitively", () => {
    const list = [entry({})];
    expect(filterFeatureEntries(list, "DOC")).toHaveLength(1);
    expect(filterFeatureEntries(list, "things")).toHaveLength(1);
    expect(filterFeatureEntries(list, "know")).toHaveLength(1);
    expect(filterFeatureEntries(list, "nothing")).toHaveLength(0);
    expect(filterFeatureEntries(list, "  ")).toHaveLength(1);
  });
  it("matches the section and space headings the dialog shows", () => {
    const list = [entry({})];
    expect(filterFeatureEntries(list, "pages")).toHaveLength(1);
    expect(filterFeatureEntries(list, "LIBRARY")).toHaveLength(1);
  });
});

describe("FeatureMapDialog", () => {
  it("puts focus in the filter on open", () => {
    renderDialog();
    expect(filter()).toHaveFocus();
  });

  it("groups entries by space, then section, in registry order", () => {
    const { dialog } = renderDialog();
    const spaces = Array.from(dialog.querySelectorAll<HTMLElement>("section[data-space]")).map(
      (node) => node.dataset.space,
    );
    expect(spaces).toEqual(["work", "boards", "docs", "team", "chat", "autopilots", "settings"]);
    const boards = dialog.querySelector<HTMLElement>('section[data-space="boards"]')!;
    expect(within(boards).getByRole("heading", { level: 3 })).toHaveTextContent("Boards");
    expect(within(boards).getAllByRole("heading", { level: 4 }).map((node) => node.textContent)).toEqual([
      "Platform",
      "Overview",
      "Delivery",
      "Collaboration",
      "Engineering & ops",
      "Usage",
    ]);
    // A single-section space shows no second heading.
    const docs = dialog.querySelector<HTMLElement>('section[data-space="docs"]')!;
    expect(within(docs).queryAllByRole("heading", { level: 4 })).toHaveLength(0);
    // Nor does a section whose only entry has the section's own name.
    const team = dialog.querySelector<HTMLElement>('section[data-space="team"]')!;
    const teamHeadings = within(team).getAllByRole("heading", { level: 4 }).map((node) => node.textContent);
    expect(teamHeadings).not.toContain("Agents");
    expect(teamHeadings.length).toBeGreaterThan(0);
    expect(team.querySelector('[data-section="team_agents"] [data-feature-id="team_agents"]')).not.toBeNull();
  });

  it("shows each entry's purpose and tags admin entries", () => {
    renderDialog();
    const usage = document.querySelector<HTMLElement>('[data-feature-id="boards_usage"]')!;
    expect(usage).toHaveTextContent("Usage & cost");
    expect(usage).toHaveTextContent("How many tokens agents used");
    expect(usage.querySelector('[data-slot="admin-tag"]')).toBeNull();
    const members = document.querySelector<HTMLElement>('[data-feature-id="settings_members"]')!;
    expect(members.querySelector('[data-slot="admin-tag"]')).toHaveTextContent("Admin");
  });

  it("applies role and flags: admin-only entries and the feedback hub", () => {
    renderDialog();
    expect(rowNames()).not.toContain("chat_history");
    expect(rowNames()).not.toContain("feedback");
  });

  it("shows admin-only entries to admins, and the feedback hub with its flag on", () => {
    state.role = "admin";
    configStore.getState().setFeatureFlags({ [EXPERIENCE_FEEDBACK_V1_FLAG]: true });
    renderDialog("zh-Hans");
    const history = document.querySelector<HTMLElement>('[data-feature-id="chat_history"]')!;
    expect(history.querySelector('[data-slot="admin-tag"]')).toHaveTextContent("管理员");
    expect(rowNames()).toContain("feedback");
  });

  it("debounces the filter by 150ms and hides the guide only once it applies", () => {
    renderDialog();
    fireEvent.change(filter(), { target: { value: "token usage" } });
    // Still the unfiltered list and the guide card.
    expect(rowNames().length).toBeGreaterThan(1);
    expect(screen.getByTestId("feature-map-first-use")).toBeInTheDocument();
    advance(149);
    expect(rowNames().length).toBeGreaterThan(1);
    advance(1);
    expect(rowNames()).toEqual(["boards_usage"]);
    expect(screen.queryByTestId("feature-map-first-use")).toBeNull();
  });

  it("filters by name, purpose and legacy name, and offers to clear when nothing matches", () => {
    renderDialog();
    typeQuery("token usage");
    expect(rowNames()).toEqual(["boards_usage"]);
    typeQuery("labels");
    expect(rowNames()).toContain("settings_taxonomy");
    typeQuery("sub-tasks");
    expect(rowNames()).toContain("boards_missions");
    typeQuery("zzzz");
    expect(rowNames()).toEqual([]);
    const empty = screen.getByTestId("feature-map-no-results");
    expect(empty).toHaveTextContent("No matching features");
    expect(empty).toHaveTextContent('Nothing matches "zzzz". Try a name, purpose, or old name.');
    fireEvent.click(within(empty).getByRole("button", { name: "Clear search" }));
    expect(filter()).toHaveValue("");
    expect(filter()).toHaveFocus();
    expect(rowNames().length).toBeGreaterThan(1);
    expect(screen.getByTestId("feature-map-first-use")).toBeInTheDocument();
  });

  it("shows and clears the search button immediately, without waiting for the debounce", () => {
    renderDialog();
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    fireEvent.change(filter(), { target: { value: "token" } });
    expect(screen.getByRole("button", { name: "Clear search" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(filter()).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    expect(rowNames().length).toBeGreaterThan(1);
  });

  it("shows a result count only while searching, and announces it to screen readers", () => {
    renderDialog();
    expect(screen.queryByText(/features found/)).toBeNull();
    typeQuery("token usage");
    expect(within(document.querySelector("#feature-map-list")!).getByText("1 features found")).toBeInTheDocument();
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe("1 features found");
  });

  it("navigates and closes when an entry is clicked", () => {
    const { onOpenChange, onNavigate } = renderDialog();
    act(() => fireEvent.click(document.querySelector('[data-feature-id="boards_usage"]')!));
    expect(state.push).toHaveBeenCalledWith("/acme/overview?board=usage");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    // The opener hears about it too, to dismiss its own surface.
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("does not report a navigation when closed with Escape", () => {
    const { onOpenChange, onNavigate } = renderDialog();
    fireEvent.keyDown(filter(), { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("moves through rows with the arrow keys and opens the first match with Enter", () => {
    const { onOpenChange } = renderDialog();
    typeQuery("token usage");
    fireEvent.keyDown(filter(), { key: "ArrowDown" });
    const usage = document.querySelector<HTMLElement>('[data-feature-id="boards_usage"]')!;
    expect(usage).toHaveFocus();
    fireEvent.keyDown(usage, { key: "ArrowUp" });
    expect(filter()).toHaveFocus();
    fireEvent.keyDown(filter(), { key: "Enter" });
    expect(state.push).toHaveBeenCalledWith("/acme/overview?board=usage");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("moves within the list with Home and End", () => {
    renderDialog();
    fireEvent.keyDown(filter(), { key: "ArrowDown" });
    const all = Array.from(document.querySelectorAll<HTMLElement>("[data-feature-id]"));
    expect(all[0]).toHaveFocus();
    fireEvent.keyDown(all[0]!, { key: "End" });
    expect(all[all.length - 1]).toHaveFocus();
    fireEvent.keyDown(all[all.length - 1]!, { key: "Home" });
    expect(all[0]).toHaveFocus();
  });

  it("flushes a pending filter when Enter or ArrowDown is pressed", () => {
    renderDialog();
    fireEvent.change(filter(), { target: { value: "token usage" } });
    fireEvent.keyDown(filter(), { key: "ArrowDown" });
    expect(document.querySelector('[data-feature-id="boards_usage"]')).toHaveFocus();
    fireEvent.keyDown(filter(), { key: "Enter" });
    expect(state.push).toHaveBeenCalledWith("/acme/overview?board=usage");
  });

  it("does not open anything on Enter with an empty filter", () => {
    renderDialog();
    fireEvent.keyDown(filter(), { key: "Enter" });
    expect(state.push).not.toHaveBeenCalled();
  });

  it("ignores Enter and ArrowDown while an IME composition is active", () => {
    renderDialog();
    const input = filter();
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "token usage" } });
    advance(300);
    expect(rowNames().length).toBeGreaterThan(1);
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(state.push).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    advance(150);
    expect(rowNames()).toEqual(["boards_usage"]);
  });

  it("links the three first-use steps to their screens from a card outside the list", () => {
    const { onOpenChange, onNavigate } = renderDialog();
    const strip = screen.getByTestId("feature-map-first-use");
    expect(document.querySelector("#feature-map-list")?.contains(strip)).toBe(false);
    const steps = within(strip).getAllByRole("listitem");
    expect(steps.map((step) => step.textContent)).toEqual([
      expect.stringContaining("Connect a machine"),
      expect.stringContaining("Create an agent"),
      expect.stringContaining("Assign an issue to it"),
    ]);
    act(() => fireEvent.click(within(steps[0]!).getByRole("link")));
    expect(state.push).toHaveBeenLastCalledWith("/acme/runtimes");
    act(() => fireEvent.click(within(steps[1]!).getByRole("link")));
    expect(state.push).toHaveBeenLastCalledWith("/acme/agents/new");
    act(() => fireEvent.click(within(steps[2]!).getByRole("button")));
    expect(state.openCreateIssue).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledTimes(3);
    expect(onNavigate).toHaveBeenCalledTimes(3);
  });

  it("collapses and expands the guide card, keeping the state across categories and search", () => {
    renderDialog();
    const toggle = () =>
      screen.getByTestId("feature-map-first-use").querySelector<HTMLButtonElement>(
        'button[aria-controls="fm-guide-steps"]',
      )!;
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(toggle()).toHaveTextContent("Collapse");
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveTextContent("Expand");
    expect(within(screen.getByTestId("feature-map-first-use")).queryAllByRole("listitem")).toHaveLength(0);
    // Survives a category change.
    fireEvent.click(navMain("boards"));
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    // Survives a search round trip.
    typeQuery("token");
    expect(screen.queryByTestId("feature-map-first-use")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(within(screen.getByTestId("feature-map-first-use")).getAllByRole("listitem")).toHaveLength(3);
  });

  it("gives guests their own entries and no first-use strip", () => {
    state.role = "guest";
    renderDialog();
    expect(screen.queryByTestId("feature-map-first-use")).toBeNull();
    expect(rowNames()).toContain("work_my_issues");
    // The sections the dashboard guard lets a guest open, and nothing else.
    expect(rowNames()).toContain("work_issues");
    expect(rowNames()).not.toContain("work_views");
    expect(rowNames()).not.toContain("boards_overview");
  });
});

describe("FeatureMapDialog categories", () => {
  it("lists All and the eight spaces without any counts", () => {
    renderDialog();
    const nav = screen.getByRole("navigation", { name: "Feature categories" });
    const labels = within(nav)
      .getAllByRole("button")
      .map((button) => button.textContent ?? "");
    expect(labels[0]).toBe("All");
    expect(labels).toHaveLength(9);
    for (const label of labels) expect(label).not.toMatch(/\d/);
    // Group headings and the footer carry no counts either.
    for (const heading of screen.getAllByRole("heading")) {
      expect(heading.textContent).not.toMatch(/\d/);
    }
    expect(screen.getByRole("contentinfo")).not.toHaveTextContent(/\d/);
  });

  it("filters to one space when a category is clicked and pins its section flyout", () => {
    renderDialog();
    const boards = navSpace("boards");
    expect(within(boards).getByRole("button", { name: /Boards/ })).toHaveAttribute("aria-expanded", "false");
    expect(flyout("boards")).toHaveAttribute("hidden");
    fireEvent.click(navMain("boards"));
    expect(navMain("boards")).toHaveAttribute("aria-current", "true");
    expect(navMain("boards")).toHaveAttribute("aria-expanded", "true");
    expect(flyout("boards")).not.toHaveAttribute("hidden");
    expect(flyout("boards")).toHaveAttribute("role", "group");
    expect(flyout("boards")).toHaveAccessibleName("Boards sections");
    const spaces = Array.from(document.querySelectorAll<HTMLElement>("section[data-space]")).map(
      (node) => node.dataset.space,
    );
    expect(spaces).toEqual(["boards"]);
    // Pinned: leaving the row does not close it.
    fireEvent.mouseLeave(boards);
    advance(300);
    expect(flyout("boards")).not.toHaveAttribute("hidden");
    // Clicking outside closes it.
    fireEvent.pointerDown(document.body);
    expect(flyout("boards")).toHaveAttribute("hidden");
    expect(navMain("boards")).toHaveAttribute("aria-expanded", "false");
  });

  it("selects a section from the flyout and shows the section beside the parent name", () => {
    renderDialog();
    fireEvent.click(navMain("boards"));
    const delivery = flyout("boards").querySelector<HTMLElement>('[data-nav-section="boards_delivery"]')!;
    fireEvent.click(delivery);
    expect(flyout("boards")).toHaveAttribute("hidden");
    expect(navMain("boards")).toHaveAttribute("aria-current", "true");
    expect(navMain("boards")).toHaveTextContent("· Delivery");
    expect(navMain("boards")).toHaveFocus();
    const sections = Array.from(document.querySelectorAll<HTMLElement>("[data-section]")).map(
      (node) => node.dataset.section,
    );
    expect(new Set(sections)).toEqual(new Set(["boards_delivery"]));
    expect(
      within(document.querySelector("#feature-map-list")!).getByRole("heading", { level: 3 }),
    ).toHaveTextContent("Boards");
  });

  it("opens the flyout on hover and closes it 160ms after leaving", () => {
    renderDialog();
    fireEvent.mouseEnter(navSpace("boards"));
    expect(flyout("boards")).not.toHaveAttribute("hidden");
    expect(navMain("boards")).toHaveAttribute("aria-expanded", "true");
    fireEvent.mouseLeave(navSpace("boards"));
    advance(159);
    expect(flyout("boards")).not.toHaveAttribute("hidden");
    advance(1);
    expect(flyout("boards")).toHaveAttribute("hidden");
  });

  it("keeps a single flyout open when hovering another space", () => {
    renderDialog();
    fireEvent.mouseEnter(navSpace("boards"));
    expect(flyout("boards")).not.toHaveAttribute("hidden");
    fireEvent.mouseEnter(navSpace("team"));
    expect(flyout("boards")).toHaveAttribute("hidden");
    expect(flyout("team")).not.toHaveAttribute("hidden");
  });

  it("supports the keyboard inside the flyout", () => {
    const { onOpenChange } = renderDialog();
    const main = navMain("boards");
    main.focus();
    fireEvent.keyDown(main, { key: "ArrowRight" });
    expect(flyout("boards")).not.toHaveAttribute("hidden");
    const items = Array.from(flyout("boards").querySelectorAll<HTMLElement>("[data-nav-section]"));
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(items[1]!, { key: "End" });
    expect(items[items.length - 1]).toHaveFocus();
    fireEvent.keyDown(items[items.length - 1]!, { key: "Home" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0]!, { key: "ArrowLeft" });
    expect(flyout("boards")).toHaveAttribute("hidden");
    expect(main).toHaveFocus();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("closes a pinned flyout with Escape before closing the dialog", () => {
    const { onOpenChange } = renderDialog();
    fireEvent.click(navMain("boards"));
    expect(flyout("boards")).not.toHaveAttribute("hidden");
    fireEvent.keyDown(filter(), { key: "Escape" });
    expect(flyout("boards")).toHaveAttribute("hidden");
    expect(navMain("boards")).toHaveFocus();
    expect(onOpenChange).not.toHaveBeenCalled();
    // The next Escape closes the dialog itself.
    fireEvent.keyDown(filter(), { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
  });

  it("flips the flyout upward when it would cross the content area's bottom", () => {
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.id === "nav-flyout-settings") {
        return { bottom: 900, top: 700, height: 200, left: 0, right: 100, width: 100, x: 0, y: 700, toJSON: () => ({}) } as DOMRect;
      }
      if (this.dataset.testid === "feature-map-content") {
        return { bottom: 800, top: 100, height: 700, left: 0, right: 600, width: 600, x: 0, y: 100, toJSON: () => ({}) } as DOMRect;
      }
      return original.call(this);
    };
    try {
      renderDialog();
      fireEvent.click(navMain("settings"));
      expect(flyout("settings")).toHaveAttribute("data-placement", "up");
      expect(flyout("settings").querySelectorAll("[data-nav-section]")).toHaveLength(5);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });

  it("shows the empty-category state for a space with no visible entries and returns to all", () => {
    renderDialog();
    fireEvent.click(navMain("feedback"));
    const empty = screen.getByTestId("feature-map-empty-category");
    expect(empty).toHaveTextContent("No features in this category");
    expect(empty).toHaveTextContent("There are no pages to open in this category yet.");
    // The guide card stays visible in the empty-category state.
    expect(screen.getByTestId("feature-map-first-use")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View all features" }));
    expect(navMain("feedback")).not.toHaveAttribute("aria-current");
    expect(navAll()).toHaveAttribute("aria-current", "true");
    expect(rowNames().length).toBeGreaterThan(1);
  });

  it("resets to All when a global search starts, and clears the query when a category is chosen", () => {
    renderDialog();
    fireEvent.click(navMain("boards"));
    expect(navMain("boards")).toHaveAttribute("aria-current", "true");
    typeQuery("token usage");
    expect(navAll()).toHaveAttribute("aria-current", "true");
    expect(navMain("boards")).not.toHaveAttribute("aria-current");
    expect(rowNames()).toEqual(["boards_usage"]);
    fireEvent.click(navMain("team"));
    expect(filter()).toHaveValue("");
    expect(rowNames().every((id) => id?.startsWith("team_"))).toBe(true);
  });
});

describe("FeatureMapDialog narrow tabs", () => {
  it("renders space-level tabs without counts and selects on click and arrow keys", () => {
    renderDialog();
    const tablist = screen.getByRole("tablist", { name: "Feature categories" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs).toHaveLength(9);
    expect(tabs[0]).toHaveTextContent("All");
    for (const tab of tabs) {
      expect(tab).not.toHaveTextContent(/\d/);
      expect(tab.className).toContain("h-8");
    }
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.click(within(tablist).getByRole("tab", { name: "Boards" }));
    expect(within(tablist).getByRole("tab", { name: "Boards" })).toHaveAttribute("aria-selected", "true");
    expect(rowNames().every((id) => id?.startsWith("boards_"))).toBe(true);
    const docs = within(tablist).getByRole("tab", { name: "Docs" });
    fireEvent.keyDown(within(tablist).getByRole("tab", { name: "Boards" }), { key: "ArrowRight" });
    expect(docs).toHaveAttribute("aria-selected", "true");
    expect(docs).toHaveFocus();
    fireEvent.keyDown(docs, { key: "Home" });
    expect(within(tablist).getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("FeatureMapDialog loading, error and unavailable states", () => {
  it("shows a loading state while the config loads, keeping the guide visible", () => {
    configStore.getState().setConfigStatus("loading");
    renderDialog();
    expect(screen.getByTestId("feature-map-loading")).toHaveTextContent("Loading...");
    expect(screen.getByTestId("feature-map-first-use")).toBeInTheDocument();
    expect(filter()).toBeInTheDocument();
  });

  it("shows a load error with retry, and retries from Enter in the search box", () => {
    configStore.getState().setConfigStatus("error");
    const online = vi.fn();
    window.addEventListener("online", online);
    try {
      renderDialog();
      const errorState = screen.getByTestId("feature-map-error");
      expect(errorState).toHaveTextContent("Couldn't load the feature map");
      expect(errorState).toHaveTextContent(
        "The feature catalog couldn't be read. Check your connection and try again.",
      );
      expect(screen.getByTestId("feature-map-first-use")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(online).toHaveBeenCalledTimes(1);
      expect(configStore.getState().configStatus).toBe("loading");
      expect(screen.getByTestId("feature-map-loading")).toBeInTheDocument();
      // Loading completes: the list comes back and focus returns to the filter.
      act(() => configStore.getState().setConfigStatus("ready"));
      expect(rowNames().length).toBeGreaterThan(1);
      expect(filter()).toHaveFocus();

      act(() => configStore.getState().setConfigStatus("error"));
      fireEvent.keyDown(filter(), { key: "Enter" });
      expect(online).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("online", online);
    }
  });

  it("renders an unavailable entry as a focusable disabled button that explains why", () => {
    const entry = {
      id: "docs",
      name: "Docs",
      purpose: "Write things down.",
      keywords: [],
      href: "/acme/docs",
      sectionLabel: "Docs",
      spaceLabel: "Docs",
      adminTag: false,
      icon: () => null,
      unavailableReason: "You need a paid plan",
    } as unknown as ResolvedFeatureEntry;
    const onNavigate = vi.fn();
    const onUnavailable = vi.fn();
    render(
      <I18nProvider locale="en" resources={{ en: RESOURCES.en }}>
        <FeatureMapRow
          entry={entry}
          tabIndex={0}
          onNavigate={onNavigate}
          onFocus={() => {}}
          onUnavailable={onUnavailable}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("link")).toBeNull();
    const row = screen.getByRole("button");
    expect(row).toHaveAttribute("aria-disabled", "true");
    const describedBy = row.getAttribute("aria-describedby")!;
    expect(document.getElementById(describedBy)).toHaveTextContent("You need a paid plan");
    fireEvent.click(row);
    expect(onUnavailable).toHaveBeenCalledWith(entry, "You need a paid plan");
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onUnavailable).toHaveBeenCalledTimes(2);
  });
});

describe("FeatureMapDialog focus return", () => {
  it("returns focus to the trigger when closed with Escape", async () => {
    vi.useRealTimers();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <I18nProvider locale="en" resources={{ en: RESOURCES.en }}>
          <button type="button" onClick={() => setOpen(true)}>
            Open feature map
          </button>
          <FeatureMapDialog open={open} onOpenChange={setOpen} />
        </I18nProvider>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Open feature map" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(filter()).toHaveFocus();
    fireEvent.keyDown(filter(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("feature-map-dialog")).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
