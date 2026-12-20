import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configStore } from "@multica/core/config";
import { EXPERIENCE_FEEDBACK_V1_FLAG } from "@multica/core/feature-flags";
import { I18nProvider } from "@multica/core/i18n/react";
import { RESOURCES } from "../locales";
import { FeatureMapDialog, filterFeatureEntries } from "./feature-map-dialog";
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
  render(
    <I18nProvider locale={locale} resources={{ [locale]: RESOURCES[locale] }}>
      <FeatureMapDialog open onOpenChange={onOpenChange} onNavigate={onNavigate} />
    </I18nProvider>,
  );
  return { onOpenChange, onNavigate, dialog: screen.getByTestId("feature-map-dialog") };
}

const filter = () => screen.getByRole("textbox", { name: "Filter features" });
const rowNames = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-feature-id]")).map((row) => row.dataset.featureId);

afterEach(() => {
  state.role = "member";
  state.push.mockReset();
  state.openCreateIssue.mockReset();
  configStore.getState().setFeatureFlags({});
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

  it("filters by name, purpose and legacy name, and says when nothing matches", () => {
    renderDialog();
    fireEvent.change(filter(), { target: { value: "token usage" } });
    expect(rowNames()).toEqual(["boards_usage"]);
    fireEvent.change(filter(), { target: { value: "labels" } });
    expect(rowNames()).toContain("settings_labels");
    fireEvent.change(filter(), { target: { value: "sub-tasks" } });
    expect(rowNames()).toContain("boards_missions");
    // The first-use strip steps aside while filtering.
    expect(screen.queryByTestId("feature-map-first-use")).toBeNull();
    fireEvent.change(filter(), { target: { value: "zzzz" } });
    expect(rowNames()).toEqual([]);
    expect(screen.getByText('No feature matches "zzzz".')).toBeInTheDocument();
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
    fireEvent.change(filter(), { target: { value: "token usage" } });
    fireEvent.keyDown(filter(), { key: "ArrowDown" });
    const usage = document.querySelector<HTMLElement>('[data-feature-id="boards_usage"]')!;
    expect(usage).toHaveFocus();
    fireEvent.keyDown(usage, { key: "ArrowUp" });
    expect(filter()).toHaveFocus();
    fireEvent.keyDown(filter(), { key: "Enter" });
    expect(state.push).toHaveBeenCalledWith("/acme/overview?board=usage");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("does not open anything on Enter with an empty filter", () => {
    renderDialog();
    fireEvent.keyDown(filter(), { key: "Enter" });
    expect(state.push).not.toHaveBeenCalled();
  });

  it("links the three first-use steps to their screens", () => {
    const { onOpenChange, onNavigate } = renderDialog();
    const strip = screen.getByTestId("feature-map-first-use");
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
