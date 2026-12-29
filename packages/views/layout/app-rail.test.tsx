import type { ReactNode } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE, useAppearanceStore } from "@multica/core/appearance";
import { useRailOrderStore } from "@multica/core/navigation";
import {
  DEFAULT_SIDEBAR_INBOX_SETTINGS,
  useSidebarTreeStore,
} from "@multica/core/issues/stores/sidebar-tree-store";
import { createShortcutSequence, createShortcutChord, useShortcutStore } from "@multica/core/shortcuts";
import { SidebarProvider, useSidebar } from "@multica/ui/components/ui/sidebar";
import { TOOLTIP_OPEN_DELAY, TooltipProvider } from "@multica/ui/components/ui/tooltip";
import { renderWithI18n } from "../test/i18n";
import { AppRail } from "./app-rail";
import { AppShellProvider, useAppShell } from "./app-shell-context";
import type { InboxItem } from "@multica/core/types";

const state = vi.hoisted(() => ({
  pathname: "/acme/issues",
  search: "",
  guest: false,
  inboxItems: undefined as InboxItem[] | undefined,
  appForeground: true,
  inboxUnread: 0,
  chatSessions: [] as { id: string; unread_count?: number }[],
  chat: { activeSessionId: null as string | null, isOpen: false },
  offlineRuns: null as { count: number } | null,
  desktop: false,
  markAllInboxRead: vi.fn(),
  markAllChatsRead: vi.fn(),
  feedbackEnabled: false,
  feedbackSummary: { needs_verify_for_reporter: 0, pending_for_admin: 0, can_manage: false },
}));

vi.mock("@multica/core/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/config")>()),
  useFeatureEnabled: (key: string) => key === "experience_feedback_v1" && state.feedbackEnabled,
}));
vi.mock("@multica/core/experience-feedback/queries", () => ({
  experienceFeedbackSummaryOptions: (wsId: string) => ({
    queryKey: ["experience-feedback", wsId, "summary"],
    queryFn: async () => state.feedbackSummary,
  }),
  useExperienceFeedbackPolling: () => {},
}));

vi.mock("@multica/core/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@multica/core/permissions")>()),
  useCurrentMember: () => ({ role: state.guest ? "guest" : "member", isLoading: false }),
}));
vi.mock("../navigation", () => ({
  AppLink: ({
    children,
    href,
    newTabTitle: _newTabTitle,
    ...props
  }: { children: ReactNode; href: string; newTabTitle?: string } & React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
  useNavigation: () => ({
    pathname: state.pathname,
    searchParams: new URLSearchParams(state.search),
    push: vi.fn(),
    openInNewTab: state.desktop ? vi.fn() : undefined,
    getShareableUrl: (href: string) => href,
  }),
  useIntentNavigate: () => vi.fn(),
}));
vi.mock("@multica/core/inbox/mutations", () => ({
  useMarkAllInboxRead: () => ({ mutate: state.markAllInboxRead }),
}));
vi.mock("@multica/core/chat/mutations", () => ({
  useMarkAllChatSessionsRead: () => ({ mutate: state.markAllChatsRead }),
}));
vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useCurrentWorkspace: () => ({ id: "ws-1", name: "Acme", slug: "acme" }),
    useWorkspacePaths: () => actual.paths.workspace("acme"),
  };
});
vi.mock("@multica/core/inbox/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/inbox/queries")>();
  return {
    deduplicateInboxItems: actual.deduplicateInboxItems,
    inboxListOptions: actual.inboxListOptions,
    useInboxUnreadCount: () => state.inboxUnread,
  };
});
vi.mock("@multica/core/inbox/use-snooze-wake", () => ({ useInboxSnoozeWake: () => {} }));
vi.mock("@multica/core/chat/queries", () => ({
  chatSessionsOptions: (wsId: string) => ({
    queryKey: ["chat", wsId, "sessions"],
    queryFn: async () => state.chatSessions,
  }),
}));
// Callable-store shape (selectorFn + getState) per the repo testing rules.
vi.mock("@multica/core/chat", () => ({
  useChatStore: Object.assign(
    (selector: (s: typeof state.chat) => unknown) => selector(state.chat),
    { getState: () => state.chat },
  ),
}));
vi.mock("../common/use-app-foreground", () => ({
  useAppForeground: () => state.appForeground,
}));
vi.mock("./panels/team-status", () => ({
  useOwnOfflineRunsAlert: () => state.offlineRuns,
}));
vi.mock("./rail-workspaces", () => ({ RailWorkspaces: () => null }));
vi.mock("./help-launcher", () => ({ HelpLauncher: () => null }));
vi.mock("./account-menu", () => ({ AccountMenu: () => null }));
vi.mock("../runtimes/components/runtime-quota-popover", () => ({
  RuntimeQuotaStatus: ({ wsId }: { wsId: string }) => (
    <button type="button" data-testid="rail-runtime-quota" data-ws-id={wsId}>
      Quota
    </button>
  ),
}));
vi.mock("../platform/local-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/local-directory")>()),
  isDesktopShell: () => state.desktop,
}));

function CollapseButton() {
  const { setOpen } = useSidebar();
  return (
    <button type="button" onClick={() => setOpen(false)}>
      collapse
    </button>
  );
}

function renderRail(children?: ReactNode, rail: ReactNode = <AppRail />) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["chat", "ws-1", "sessions"], state.chatSessions);
  if (state.inboxItems) client.setQueryData(["inbox", "ws-1", "list"], state.inboxItems);
  const tree = () => (
    <QueryClientProvider client={client}>
      <TooltipProvider delay={TOOLTIP_OPEN_DELAY}>
        <SidebarProvider>
          <AppShellProvider>
            {rail}
            <CollapseButton />
            {children}
          </AppShellProvider>
        </SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const result = renderWithI18n(tree());
  const visit = (pathname: string, search = "") => {
    state.pathname = pathname;
    state.search = search;
    result.rerender(tree());
  };
  return { ...result, client, visit };
}

const link = (href: string) => document.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
const countBadge = (href: string) => link(href)?.querySelector("number-flow-react") ?? null;

beforeEach(() => {
  state.pathname = "/acme/issues";
  state.search = "";
  state.guest = false;
  state.inboxItems = undefined;
  state.appForeground = true;
  state.inboxUnread = 0;
  state.chatSessions = [];
  state.chat = { activeSessionId: null, isOpen: false };
  state.offlineRuns = null;
  state.desktop = false;
  state.markAllInboxRead.mockReset();
  state.markAllChatsRead.mockReset();
  state.feedbackEnabled = false;
  state.feedbackSummary = { needs_verify_for_reporter: 0, pending_for_admin: 0, can_manage: false };
  useRailOrderStore.setState({ order: null });
  useSidebarTreeStore.setState({ inboxSettings: DEFAULT_SIDEBAR_INBOX_SETTINGS });
  useAppearanceStore.setState({ ...DEFAULT_APPEARANCE });
  useShortcutStore.getState().resetAll();
});

const railOrder = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-rail-item]"), (item) => item.dataset.railItem);

describe("AppRail global actions", () => {
  it("carries New issue and search", () => {
    renderRail();
    expect(screen.getByRole("button", { name: /^new issue$/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search..." })).toBeTruthy();
  });
});

describe("AppRail order", () => {
  it("lists the spaces in the default order", () => {
    renderRail();
    expect(railOrder()).toEqual([
      "work",
      "boards",
      "docs",
      "team",
      "chat",
      "autopilots",
      "cockpit",
    ]);
  });

  it("follows the saved order", () => {
    const order = ["chat", "work", "boards", "docs", "team", "autopilots"] as const;
    useRailOrderStore.getState().setOrder(order);
    renderRail();
    expect(railOrder()).toEqual([
      "chat",
      "work",
      "boards",
      "docs",
      "team",
      "autopilots",
      "cockpit",
    ]);
  });

  // dnd-kit stops the release's click at the document without cancelling
  // it, so the link would navigate natively even though React never sees it.
  it("does not open the space released at the end of a drag", async () => {
    renderRail();
    const chat = link("/acme/chat")!;
    const pointer = { isPrimary: true, button: 0, clientX: 30, clientY: 300 };
    fireEvent.pointerDown(chat, pointer);
    fireEvent.pointerMove(document, { ...pointer, clientY: 310 });
    fireEvent.pointerUp(document, { ...pointer, clientY: 310 });

    expect(fireEvent.click(chat)).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(fireEvent.click(chat)).toBe(true);
  });
});

describe("AppRail spaces", () => {
  it("links each space and marks the current route's space", () => {
    state.pathname = "/acme/projects/p-1";
    renderRail();

    for (const href of [
      "/acme/issues",
      "/acme/overview",
      "/acme/agents",
      "/acme/chat",
      "/acme/autopilots",
      "/acme/cockpit",
    ]) {
      expect(link(href)).not.toBeNull();
    }
    // The requirement management ledger has no separate rail entry.
    expect(link("/acme/cockpit/requirements")).toBeNull();
    expect(document.querySelector('a[data-space="requirements"]')).toBeNull();
    // Code activity and servers are Boards rows, not spaces.
    expect(link("/acme/repositories")).toBeNull();
    expect(link("/acme/servers")).toBeNull();
    // Projects belong to the work space, which links to Issues.
    expect(link("/acme/issues")).toHaveAttribute("aria-current", "page");
    expect(link("/acme/agents")).not.toHaveAttribute("aria-current");
  });

  it.each(["/acme/overview", "/acme/boards", "/acme/repositories/r-1", "/acme/servers"])("highlights the same space on %s", (path) => {
    state.pathname = path;
    renderRail();
    expect(document.querySelector('a[data-space="boards"]')).toHaveAttribute("aria-current", "page");
  });

  it("lights Cockpit on the cockpit route", () => {
    state.pathname = "/acme/cockpit";
    renderRail();
    expect(link("/acme/cockpit")).toHaveAttribute("aria-current", "page");
    expect(link("/acme/issues")).not.toHaveAttribute("aria-current");
  });

  it("lights Cockpit on the requirement management route with no Requirements rail entry", () => {
    state.pathname = "/acme/cockpit/requirements";
    renderRail();
    expect(link("/acme/cockpit")).toHaveAttribute("aria-current", "page");
    expect(link("/acme/cockpit")?.textContent).toContain("FDE 工作台");
    expect(link("/acme/issues")).not.toHaveAttribute("aria-current");
    expect(document.querySelector('a[data-space="requirements"]')).toBeNull();
  });

  it("keeps Cockpit lit on the three workbenches", () => {
    state.pathname = "/acme/cockpit/research";
    renderRail();
    expect(link("/acme/cockpit")).toHaveAttribute("aria-current", "page");
    expect(document.querySelector('a[data-space="requirements"]')).toBeNull();
  });

  it("lights Boards on the overview route", () => {
    state.pathname = "/acme/overview";
    renderRail();
    expect(link("/acme/overview")).toHaveAttribute("aria-current", "page");
  });

  it("hides Boards in the desktop shell", () => {
    state.desktop = true;
    renderRail();
    expect(railOrder()).toEqual([
      "work",
      "docs",
      "team",
      "chat",
      "autopilots",
      "cockpit",
    ]);
    expect(link("/acme/overview")).toBeNull();
  });

  it("has no Inbox space: the full Inbox lights Work", () => {
    state.pathname = "/acme/inbox";
    renderRail();
    expect(document.querySelector('a[data-space="inbox"]')).toBeNull();
    expect(document.querySelector('a[data-space="work"]')).toHaveAttribute("aria-current", "page");
  });

  it("marks Settings in the footer while on a settings route and clears it when leaving", () => {
    state.pathname = "/acme/settings";
    const { visit } = renderRail();
    const settingsLink = screen.getByRole("link", { name: "Settings" });
    expect(settingsLink).toHaveAttribute("aria-current", "page");
    expect(settingsLink.matches('[data-slot="app-rail"] [aria-current="page"]')).toBe(true);
    expect(settingsLink.querySelector("svg.icon.icon-settings .icon-body")).not.toBeNull();
    expect(settingsLink.querySelector("svg.icon.icon-settings circle.icon-cut")).not.toBeNull();

    visit("/acme/issues");
    expect(settingsLink).not.toHaveAttribute("aria-current");
    expect(settingsLink.matches('[data-slot="app-rail"] [aria-current="page"]')).toBe(false);
  });

  it("lands Team on agents and keeps it lit across the team pages", () => {
    state.pathname = "/acme/runtimes";
    renderRail();
    expect(link("/acme/agents")).toHaveAttribute("aria-current", "page");
  });
});

describe("AppRail feedback entry", () => {
  const footer = () => document.querySelector<HTMLElement>("[data-slot=app-rail-footer]")!;

  it("stays out of the rail while the feature is off", () => {
    renderRail();
    expect(link("/acme/feedback")).toBeNull();
  });

  it("sits in the footer above Settings, apart from the spaces", () => {
    state.feedbackEnabled = true;
    renderRail();
    const feedback = within(footer()).getByRole("link", { name: "Feedback hub" });
    expect(feedback).toHaveAttribute("href", "/acme/feedback");
    expect(railOrder()).not.toContain("feedback");
    expect(within(footer()).getAllByRole("link")).toEqual([
      feedback,
      within(footer()).getByRole("link", { name: "Settings" }),
    ]);
  });

  it("keeps the footer out of the scrolling part and paints no fill of its own", () => {
    state.feedbackEnabled = true;
    renderRail();
    const scroller = document.querySelector<HTMLElement>("[data-slot=app-rail-scroll]")!;
    expect(scroller).toHaveClass("overflow-y-auto");
    expect(scroller).toContainElement(link("/acme/issues"));
    expect(scroller).not.toContainElement(footer());
    expect(footer()).toHaveClass("shrink-0");
    expect(footer().className).not.toMatch(/\b(bg-|sticky)/);
    expect(document.querySelector("[data-slot=app-rail]")).not.toHaveClass("overflow-y-auto");
  });

  it("keeps the workspace tile's overhanging unread dot inside the scroll area", () => {
    renderRail();
    // The dot sits 2px above the tile plus a 2px ring; the scroll container's
    // top padding keeps overflow-y-auto from clipping it while the tile stays
    // on the same centre line (rail inset + scroll padding unchanged).
    const scroller = document.querySelector<HTMLElement>("[data-slot=app-rail-scroll]")!;
    expect(scroller).toHaveClass("pt-1");
    expect(document.querySelector("[data-slot=app-rail]")).toHaveClass("pt-3");
  });

  it("lights on the hub route only", () => {
    state.feedbackEnabled = true;
    state.pathname = "/acme/feedback";
    const { visit } = renderRail();
    expect(link("/acme/feedback")).toHaveAttribute("aria-current", "page");
    // A path that merely contains the word is not the hub.
    visit("/acme/docs/feedback-notes");
    expect(link("/acme/feedback")).not.toHaveAttribute("aria-current");
  });

  it("shows the rail's count badge for feedback waiting on the viewer", async () => {
    state.feedbackEnabled = true;
    state.feedbackSummary = { needs_verify_for_reporter: 2, pending_for_admin: 3, can_manage: true };
    renderRail();
    // Away from the hub the entry opens the queue its badge counts.
    const queue = "/acme/feedback?view=pending_admin";
    await waitFor(() => expect(countBadge(queue)).not.toBeNull());
    // The count is announced with the name, as on the space links.
    const count = countBadge(queue)!.getAttribute("aria-label");
    expect(count).toMatch(/^\d+$/);
    const named = within(footer()).getByRole("link", { name: new RegExp(`^Feedback hub\\s*${count}$`) });
    expect(named).toHaveAttribute("href", queue);
  });

  it("links to the plain hub when nothing waits on the viewer", async () => {
    state.feedbackEnabled = true;
    state.feedbackSummary = { needs_verify_for_reporter: 0, pending_for_admin: 0, can_manage: true };
    renderRail();
    await waitFor(() => expect(link("/acme/feedback")).not.toBeNull());
    expect(countBadge("/acme/feedback")).toBeNull();
  });
});

describe("AppRail label disclosure", () => {
  const tooltip = () => document.querySelector("[data-slot=tooltip-content]");

  async function hover(element: HTMLElement) {
    await act(async () => {
      fireEvent.pointerEnter(element, { pointerType: "mouse" });
      fireEvent.mouseEnter(element);
      fireEvent.pointerMove(element, { pointerType: "mouse" });
      fireEvent.mouseMove(element);
    });
  }

  async function unhover(element: HTMLElement) {
    await act(async () => {
      fireEvent.pointerLeave(element, { pointerType: "mouse" });
      fireEvent.mouseLeave(element);
    });
  }

  // jsdom does not lay out the rail: model a label too long for the item.
  function clipLabel(el: HTMLElement) {
    el.style.overflowX = "hidden";
    Object.defineProperties(el, {
      scrollWidth: { configurable: true, value: 90 },
      clientWidth: { configurable: true, value: 44 },
    });
  }

  it("renders icon-only space links with rail-item radius, instant hover tooltips, and bound shortcuts", async () => {
    vi.useFakeTimers();
    try {
      renderRail(null, <AppRail showLabels={false} />);
      const chat = link("/acme/chat")!;
      const work = link("/acme/issues")!;
      const autopilots = link("/acme/autopilots")!;

      // Icon-only links keep the public `--rail-item-radius` token utility and sr-only labels.
      expect(chat.className).toContain("rounded-rail-item");
      expect(within(chat).getByText("Chat")).toHaveClass("sr-only");
      expect(chat).toHaveAccessibleName("Chat");

      // First hover opens immediately (delay={0}) with the default G C shortcut for Chat.
      await hover(chat);
      await act(async () => {
        vi.advanceTimersByTime(0);
      });
      expect(tooltip()).toHaveTextContent("Chat");
      expect(tooltip()?.querySelector('[data-slot="shortcut-keycaps"]')).not.toBeNull();
      expect(tooltip()).toHaveTextContent(/G.*C/);

      // Unbound spaces show their full name without keycaps.
      await unhover(chat);
      await hover(work);
      await act(async () => {
        vi.advanceTimersByTime(0);
      });
      expect(tooltip()).toHaveTextContent("Work");
      expect(tooltip()?.querySelector('[data-slot="shortcut-keycaps"]')).toBeNull();

      await unhover(work);
      await hover(autopilots);
      await act(async () => {
        vi.advanceTimersByTime(0);
      });
      expect(tooltip()).toHaveTextContent("Autopilots");
      expect(tooltip()?.querySelector('[data-slot="shortcut-keycaps"]')).toBeNull();

      // Reusing the shortcut store: binding goAutopilots shows its keycaps immediately.
      act(() => {
        useShortcutStore.getState().setShortcut("goAutopilots", createShortcutSequence("G", createShortcutChord("U")));
      });
      expect(tooltip()?.querySelector('[data-slot="shortcut-keycaps"]')).not.toBeNull();
      expect(tooltip()).toHaveTextContent(/G.*U/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves unread counts in the accessible name of icon-only space links", () => {
    state.inboxUnread = 4;
    state.chatSessions = [
      { id: "a", unread_count: 5 },
      { id: "b", unread_count: 2 },
    ];
    const { unmount } = renderRail();
    const iconWorkName = link("/acme/issues")!.textContent;
    const iconChatName = link("/acme/chat")!.textContent;
    expect(link("/acme/issues")).toHaveAccessibleName(/Work.*4/);
    expect(link("/acme/chat")).toHaveAccessibleName(/Chat.*7/);
    unmount();

    renderRail(null, <AppRail showLabels />);
    expect(link("/acme/issues")!.textContent).toBe(iconWorkName);
    expect(link("/acme/chat")!.textContent).toBe(iconChatName);
    expect(link("/acme/issues")).toHaveAccessibleName(/Work.*4/);
    expect(link("/acme/chat")).toHaveAccessibleName(/Chat.*7/);
  });

  it("keeps visible labels on touch/compact sheets, keeps standard tooltip delay, and only shows tooltips when truncated", async () => {
    vi.useFakeTimers();
    try {
      renderRail(null, <AppRail showLabels />);
      const chat = link("/acme/chat")!;
      const autopilots = link("/acme/autopilots")!;
      expect(within(chat).getByText("Chat")).not.toHaveClass("sr-only");
      expect(chat.className).toContain("rounded-rail-item");

      // Abbreviated labeled tile ("Auto" -> "Autopilots") does not open instantaneously on first hover.
      await hover(autopilots);
      await act(async () => {
        vi.advanceTimersByTime(0);
      });
      expect(tooltip()).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY);
      });
      expect(tooltip()).toHaveTextContent("Autopilots");
      expect(tooltip()?.querySelector('[data-slot="shortcut-keycaps"]')).toBeNull();
      await unhover(autopilots);

      // Full-name labeled tile stays quiet until truncated.
      await act(async () => chat.focus());
      expect(tooltip()).toBeNull();

      clipLabel(within(chat).getByText("Chat"));
      await act(async () => chat.blur());
      await act(async () => chat.focus());
      expect(tooltip()).toHaveTextContent("Chat");
    } finally {
      vi.useRealTimers();
    }
  });
});

function inboxItem(issueId: string, archived = false): InboxItem {
  return {
    id: `inbox-${issueId}`, workspace_id: "ws-1", recipient_type: "member",
    recipient_id: "member-1", actor_type: "agent", actor_id: "agent-1",
    type: "new_comment", severity: "info", issue_id: issueId,
    title: "Issue title", body: null, issue_status: "done", issue_priority: "none",
    read: true, archived, created_at: "2026-11-01T08:00:00Z", details: null,
  };
}

// Read by space: an href query string trips the attribute-selector lookup.
const workHref = () => document.querySelector('a[data-space="work"]')?.getAttribute("href");

describe("AppRail inbox return", () => {
  it("returns Work to the notification last opened while it is still in the inbox", () => {
    state.inboxItems = [inboxItem("issue-x")];
    const { visit } = renderRail();
    visit("/acme/inbox", "issue=issue-x");
    visit("/acme/agents");
    expect(workHref()).toBe("/acme/inbox?issue=issue-x");
  });

  // Regression: the inbox page replaces an unknown ?issue= with the issue
  // itself, so a remembered selection that was archived since turned the
  // rail item into a flash back to the issue on every click.
  it("drops a remembered notification that has left the inbox", async () => {
    state.inboxItems = [inboxItem("issue-x")];
    const { client, visit } = renderRail();
    visit("/acme/inbox", "issue=issue-x");
    visit("/acme/agents");
    act(() => {
      client.setQueryData(["inbox", "ws-1", "list"], [inboxItem("issue-x", true), inboxItem("issue-y")]);
    });
    await waitFor(() => expect(workHref()).toBe("/acme/inbox"));
  });

  it("leaves the selection to the inbox page when its list is not cached", () => {
    const { visit } = renderRail();
    visit("/acme/inbox", "issue=issue-x");
    visit("/acme/agents");
    expect(workHref()).toBe("/acme/inbox?issue=issue-x");
  });

  it("keeps an archived-view selection, which resolves against its own list", () => {
    state.inboxItems = [];
    const { visit } = renderRail();
    visit("/acme/inbox", "view=archived&issue=issue-x");
    visit("/acme/agents");
    expect(workHref()).toBe("/acme/inbox?view=archived&issue=issue-x");
  });

  it("leaves other Work pages alone", () => {
    state.inboxItems = [];
    const { visit } = renderRail();
    visit("/acme/issues", "issue=issue-x");
    visit("/acme/agents");
    expect(workHref()).toBe("/acme/issues?issue=issue-x");
  });
});

describe("AppRail badges", () => {
  it("counts inbox unread on Work with an animated counter that respects reduced motion", () => {
    state.inboxUnread = 4;
    renderRail();
    const badge = () => countBadge("/acme/issues") as (HTMLElement & { animated?: boolean }) | null;
    expect(badge()).toHaveAttribute("aria-label", "4");
    expect(badge()?.animated).toBe(true);

    act(() => useAppearanceStore.getState().set({ reduceMotion: true }));
    expect(badge()?.animated).toBe(false);
  });

  it("leaves Work unbadged when the Inbox settings turn the badge off", () => {
    state.inboxUnread = 4;
    useSidebarTreeStore.setState({ inboxSettings: { ...DEFAULT_SIDEBAR_INBOX_SETTINGS, railBadge: false } });
    renderRail();
    expect(countBadge("/acme/issues")).toBeNull();
  });

  it("shows no attention dot when nothing needs a look", () => {
    renderRail();
    expect(link("/acme/agents")?.querySelector(".bg-warning")).toBeNull();
  });

  it("flags Team when runs wait on the viewer's offline machine", () => {
    state.offlineRuns = { count: 1 };
    renderRail();
    expect(link("/acme/agents")?.querySelector(".bg-warning")).not.toBeNull();
  });
});

describe("AppRail chat badge", () => {
  const chatBadge = () => countBadge("/acme/chat");

  it("sums unread messages across sessions", () => {
    state.chatSessions = [
      { id: "a", unread_count: 3 },
      { id: "b", unread_count: 2 },
      { id: "c", unread_count: 0 },
    ];
    renderRail();
    expect(chatBadge()).toHaveAttribute("aria-label", "5");
  });

  it("shows nothing when every session is read", () => {
    state.chatSessions = [{ id: "a", unread_count: 0 }, { id: "b" }];
    renderRail();
    expect(chatBadge()).toBeNull();
  });

  // The thread list zeroes the open session's row; the aggregate must
  // follow, or a reply landing there flashes a count with no matching row.
  it("excludes the session being read on the chat route", () => {
    state.chatSessions = [{ id: "a", unread_count: 2 }, { id: "b", unread_count: 3 }];
    state.pathname = "/acme/chat";
    state.chat = { activeSessionId: "a", isOpen: false };
    renderRail();
    expect(chatBadge()).toHaveAttribute("aria-label", "3");
  });

  it("excludes the session open in the floating window off-route", () => {
    state.chatSessions = [{ id: "a", unread_count: 2 }, { id: "b", unread_count: 3 }];
    state.chat = { activeSessionId: "a", isOpen: true };
    renderRail();
    expect(chatBadge()).toHaveAttribute("aria-label", "3");
  });

  it("still counts a remembered selection no chat surface is showing", () => {
    state.chatSessions = [{ id: "a", unread_count: 2 }, { id: "b", unread_count: 3 }];
    state.chat = { activeSessionId: "a", isOpen: false };
    renderRail();
    expect(chatBadge()).toHaveAttribute("aria-label", "5");
  });

  // Backgrounded, auto mark-read is suppressed (MUL-4485): the reply stays
  // unread and must badge, or the notification is eaten while away.
  it("counts the open session while the app is backgrounded", () => {
    state.chatSessions = [{ id: "a", unread_count: 2 }, { id: "b", unread_count: 3 }];
    state.pathname = "/acme/chat";
    state.chat = { activeSessionId: "a", isOpen: true };
    state.appForeground = false;
    renderRail();
    expect(chatBadge()).toHaveAttribute("aria-label", "5");
  });
});

describe("AppRail space menu", () => {
  const openMenu = async (href: string) => {
    fireEvent.contextMenu(link(href)!, { clientX: 30, clientY: 300 });
    return screen.findByRole("menu");
  };
  const markAllRead = (menu: HTMLElement) => within(menu).queryByRole("menuitem", { name: "Mark all as read" });

  beforeEach(() => {
    state.desktop = true;
  });

  it("marks every unread chat read from Chat", async () => {
    state.chatSessions = [
      { id: "a", unread_count: 3 },
      { id: "b", unread_count: 0 },
      { id: "c", unread_count: 22 },
    ];
    renderRail();
    fireEvent.click(markAllRead(await openMenu("/acme/chat"))!);
    expect(state.markAllChatsRead).toHaveBeenCalledWith(["a", "c"], expect.anything());
    expect(state.markAllInboxRead).not.toHaveBeenCalled();
  });

  it("offers no Mark all as read on Chat when every chat is read", async () => {
    state.chatSessions = [{ id: "a", unread_count: 0 }];
    renderRail();
    expect(markAllRead(await openMenu("/acme/chat"))).toBeNull();
  });

  it("marks the inbox read from Work", async () => {
    state.inboxUnread = 4;
    state.chatSessions = [{ id: "a", unread_count: 3 }];
    renderRail();
    fireEvent.click(markAllRead(await openMenu("/acme/issues"))!);
    expect(state.markAllInboxRead).toHaveBeenCalledTimes(1);
    expect(state.markAllChatsRead).not.toHaveBeenCalled();
  });
});

describe("AppRail panel peek", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function hover(href: string) {
    fireEvent.pointerEnter(link(href)!, { pointerType: "mouse" });
  }

  it("asks the shell to preview any space only while the nav is collapsed", () => {
    vi.useFakeTimers();
    let peek: string | null = null;
    renderRail(<PeekReader onPeek={(next) => (peek = next)} />);

    hover("/acme/agents");
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(peek).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "collapse" }));
    hover("/acme/agents");
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(peek).toBe("team");

    // Chat keeps its list in its page but still previews.
    hover("/acme/chat");
    expect(peek).toBe("chat");
  });
});

describe("AppRail footerSlot", () => {
  it("renders footerSlot and RuntimeQuotaStatus before settings in the bottom utility stack", () => {
    renderRail(null, <AppRail footerSlot={<button type="button" data-testid="rail-footer-slot">Update</button>} />);
    const slot = screen.getByTestId("rail-footer-slot");
    const quota = screen.getByTestId("rail-runtime-quota");
    const settings = screen.getByRole("link", { name: "Settings" });
    expect(slot.parentElement).toBe(settings.parentElement);
    expect(quota.parentElement).toBe(settings.parentElement);
    expect(slot.compareDocumentPosition(quota) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(quota.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("hides RuntimeQuotaStatus for workspace guests", () => {
    state.guest = true;
    renderRail();
    expect(screen.queryByTestId("rail-runtime-quota")).toBeNull();
  });
});

function PeekReader({ onPeek }: { onPeek: (space: string | null) => void }) {
  onPeek(useAppShell()?.peekSpace ?? null);
  return null;
}

describe("AppRail resize handle", () => {
  const handle = () => document.querySelector<HTMLElement>("[data-slot=rail-resize-handle]");
  const rail = () => document.querySelector<HTMLElement>("[data-slot=app-rail]")!;

  function setViewport(viewport: number) {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: viewport,
      writable: true,
    });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
  }

  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-rail-resizing");
    setViewport(1440);
  });

  afterEach(() => {
    setViewport(1024);
  });

  it("exposes the rail width as a keyboard-focusable separator", async () => {
    renderRail();
    await waitFor(() => expect(handle()).not.toBeNull());
    const el = handle()!;
    expect(el).toHaveAttribute("role", "separator");
    expect(el).toHaveAttribute("aria-orientation", "vertical");
    expect(el).toHaveAttribute("aria-valuemin", "56");
    expect(el).toHaveAttribute("aria-valuemax", "96");
    expect(el).toHaveAttribute("aria-valuenow", "72");
    expect(el).toHaveAttribute("tabindex", "0");
    await waitFor(() => expect(rail().style.getPropertyValue("--rail-width")).toBe("72px"));
  });

  it("steps by 4px with the arrow keys, jumps with Home and End, and saves each change", async () => {
    renderRail();
    await waitFor(() => expect(handle()).not.toBeNull());

    fireEvent.keyDown(handle()!, { key: "ArrowRight" });
    await waitFor(() => expect(handle()!).toHaveAttribute("aria-valuenow", "76"));
    expect(window.localStorage.getItem("app_rail_width")).toBe("76");

    fireEvent.keyDown(handle()!, { key: "ArrowLeft" });
    await waitFor(() => expect(handle()!).toHaveAttribute("aria-valuenow", "72"));

    fireEvent.keyDown(handle()!, { key: "End" });
    await waitFor(() => expect(handle()!).toHaveAttribute("aria-valuenow", "96"));

    fireEvent.keyDown(handle()!, { key: "Home" });
    await waitFor(() => expect(handle()!).toHaveAttribute("aria-valuenow", "56"));
    expect(window.localStorage.getItem("app_rail_width")).toBe("56");
  });

  it("stays at the minimum when stepping left from the compact width", async () => {
    window.localStorage.setItem("app_rail_width", "56");
    renderRail();
    await waitFor(() => expect(handle()!).toHaveAttribute("aria-valuenow", "56"));
    fireEvent.keyDown(handle()!, { key: "ArrowLeft" });
    await waitFor(() => expect(handle()!).toHaveAttribute("aria-valuenow", "56"));
  });

  it("previews the width while dragging and saves it only on release", async () => {
    renderRail();
    await waitFor(() => expect(handle()).not.toBeNull());

    fireEvent.pointerDown(handle()!, {
      button: 0,
      clientX: 100,
      isPrimary: true,
      pointerId: 3,
    });
    expect(document.documentElement).toHaveAttribute("data-rail-resizing", "true");

    fireEvent.pointerMove(document, { buttons: 1, clientX: 116, pointerId: 3 });
    await waitFor(() => expect(rail().style.getPropertyValue("--rail-width")).toBe("88px"));
    expect(window.localStorage.getItem("app_rail_width")).toBeNull();

    fireEvent.pointerUp(document, { pointerId: 3 });
    await waitFor(() => expect(window.localStorage.getItem("app_rail_width")).toBe("88"));
    expect(document.documentElement).not.toHaveAttribute("data-rail-resizing");
    expect(handle()!).toHaveAttribute("aria-valuenow", "88");
  });

  it("restores the viewport default on double-click and clears the saved width", async () => {
    window.localStorage.setItem("app_rail_width", "88");
    renderRail();
    await waitFor(() => expect(handle()!).toHaveAttribute("aria-valuenow", "88"));

    fireEvent.doubleClick(handle()!);
    await waitFor(() => expect(handle()!).toHaveAttribute("aria-valuenow", "72"));
    expect(window.localStorage.getItem("app_rail_width")).toBeNull();
  });

  it("hides the handle where the viewport fixes the rail at 56px", async () => {
    setViewport(1023);
    renderRail();
    await waitFor(() => expect(handle()).toBeNull());
    expect(rail().style.getPropertyValue("--rail-width")).toBe("56px");
  });

  it("keeps the rail at 56px without a handle in the compact nav sheet", async () => {
    renderRail(null, <AppRail resizable={false} />);
    await waitFor(() => expect(rail().style.getPropertyValue("--rail-width")).toBe("56px"));
    expect(handle()).toBeNull();
  });

  it("draws no line at rest and spans the seam 4px on each side", async () => {
    renderRail();
    await waitFor(() => expect(handle()).not.toBeNull());
    const el = handle()!;
    // No hover or drag line: only the keyboard focus line remains.
    expect(el.className).not.toContain("hover:after");
    expect(el.className).not.toContain("after:bg-ring/");
    expect(el.className).toContain("focus-visible:after:bg-ring");
    // 8px wide, offset 4px past the rail edge so the seam is centred.
    expect(el.className).toContain("w-2");
    expect(el.className).toContain("-right-1");
    // The nav must not clip the half that reaches into the canvas.
    expect(rail().className).not.toContain("overflow-hidden");
  });

  it("drops the preview and keeps the saved width when a drag is cancelled", async () => {
    renderRail();
    await waitFor(() => expect(handle()).not.toBeNull());

    fireEvent.pointerDown(handle()!, {
      button: 0,
      clientX: 100,
      isPrimary: true,
      pointerId: 5,
    });
    fireEvent.pointerMove(document, { buttons: 1, clientX: 116, pointerId: 5 });
    await waitFor(() => expect(rail().style.getPropertyValue("--rail-width")).toBe("88px"));

    fireEvent.pointerCancel(document, { pointerId: 5 });
    await waitFor(() => expect(rail().style.getPropertyValue("--rail-width")).toBe("72px"));
    expect(window.localStorage.getItem("app_rail_width")).toBeNull();
    expect(document.documentElement).not.toHaveAttribute("data-rail-resizing");
  });

  it("offers the three width presets from the rail's right-click menu", async () => {
    renderRail();
    await waitFor(() => expect(handle()).not.toBeNull());

    fireEvent.contextMenu(rail(), { clientX: 20, clientY: 200 });
    const wide = await screen.findByRole("menuitemradio", { name: "Wide" });
    expect(screen.getByRole("menuitemradio", { name: "Compact" })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "Standard" })).toBeTruthy();
    expect(wide).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(wide);
    await waitFor(() => expect(rail().style.getPropertyValue("--rail-width")).toBe("96px"));
    expect(window.localStorage.getItem("app_rail_width")).toBe("96");

    fireEvent.contextMenu(rail(), { clientX: 20, clientY: 200 });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Compact" }));
    await waitFor(() => expect(rail().style.getPropertyValue("--rail-width")).toBe("56px"));
    expect(window.localStorage.getItem("app_rail_width")).toBe("56");
  });

  it("disables a preset the viewport cannot fit and restores the default from the menu", async () => {
    window.localStorage.setItem("app_rail_width", "96");
    setViewport(1100);
    renderRail();
    await waitFor(() => expect(rail().style.getPropertyValue("--rail-width")).toBe("72px"));

    fireEvent.contextMenu(rail(), { clientX: 20, clientY: 200 });
    expect(await screen.findByRole("menuitemradio", { name: "Wide" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("menuitem", { name: /Restore default width/ }));
    await waitFor(() => expect(window.localStorage.getItem("app_rail_width")).toBeNull());
    expect(rail().style.getPropertyValue("--rail-width")).toBe("56px");
  });

  it("leaves the rail's own space links to their menu", async () => {
    renderRail();
    await waitFor(() => expect(handle()).not.toBeNull());
    fireEvent.contextMenu(link("/acme/issues")!, { clientX: 20, clientY: 200 });
    expect(screen.queryByRole("menuitemradio", { name: "Wide" })).toBeNull();
  });

  it("grows the labelled items with the rail but keeps their icon and active state", async () => {
    renderRail();
    await waitFor(() => expect(rail().style.getPropertyValue("--rail-width")).toBe("72px"));
    const cockpit = document.querySelector<HTMLAnchorElement>('a[data-space="cockpit"]')!;
    expect(cockpit).toHaveAttribute("href", "/acme/cockpit");
    expect(cockpit.className).toContain("w-[calc(var(--rail-width)-8px)]");
    expect(cockpit.querySelector("svg")).toHaveClass("size-5");
  });
});
