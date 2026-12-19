// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../locales/en/common.json";
import enChat from "../locales/en/chat.json";
import enFeatureMap from "../locales/en/feature-map.json";
import { NavigationProvider, type NavigationAdapter } from "../navigation";

const TEST_RESOURCES = {
  en: { common: enCommon, chat: enChat, "feature-map": enFeatureMap },
};

const mockRole = vi.hoisted(() => ({
  current: "owner" as "owner" | "admin" | "member" | null,
}));
// Scenario knobs for the sessions query: the server refusing, and a record
// whose owner has no member row any more.
const mockSessions = vi.hoisted(() => ({
  status: 200,
  departedOwner: false,
  // The filters of the most recent sessions request.
  lastFilters: null as null | Record<string, unknown>,
  // Offsets requested so far, and an optional page size for paging tests.
  offsets: [] as number[],
  pageSize: null as number | null,
}));

vi.mock("@multica/core/permissions", () => ({
  useCurrentMember: () => ({
    userId: "user-1",
    role: mockRole.current,
    member: null,
    isLoading: false,
  }),
  // The page ranks owner above admin; unknown roles stay "unknown".
  isWorkspaceOversightRole: (role: string | null) =>
    role === "owner" || role === "admin",
}));

// jsdom has no layout engine for the split pane, and the point of these tests
// is content, not geometry — render the panels as plain boxes.
vi.mock("@multica/ui/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ResizablePanel: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ResizableHandle: () => <div data-testid="resize-handle" />,
}));
vi.mock("react-resizable-panels", () => ({
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: vi.fn() }),
}));

// The row avatar pulls the actor directory and workspace paths; the layout test
// only cares that a row shows the owner's name, so a stub keeps it isolated.
vi.mock("../common/actor-avatar", () => ({
  ActorAvatar: ({ name }: { name?: string }) => (
    <span data-testid="actor-avatar">{name}</span>
  ),
}));

vi.mock("@multica/core/hooks", () => ({
  useWorkspaceId: () => "ws-1",
}));

vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ chat: () => "/acme/chat" }),
  // RichContent's attachment provider resolves download links from the slug.
  useWorkspaceSlug: () => "acme",
}));

vi.mock("@multica/core/workspace/queries", () => ({
  memberListOptions: () => ({
    queryKey: ["members", "ws-1"],
    queryFn: async () => [
      // Rina owns the one conversation the fixture lists.
      { user_id: "user-2", name: "Rina", email: "rina@example.com" },
    ],
  }),
}));

const SESSION = {
  id: "session-1",
  workspace_id: "ws-1",
  agent_id: "agent-1",
  agent_name: "Atlas",
  creator_id: "user-2",
  creator_name: "Rina",
  creator_email: "rina@example.com",
  project_id: null,
  title: "Billing invoice export",
  status: "active" as const,
  message_count: 2,
  last_message: null,
  last_activity_at: "2026-01-02T03:04:05Z",
  created_at: "2026-01-02T03:00:00Z",
  updated_at: "2026-01-02T03:04:05Z",
};

// A conversation whose owner has since left the workspace: the record exists,
// the member row does not.
const DEPARTED_SESSION = {
  ...SESSION,
  id: "session-9",
  creator_id: "user-9",
  creator_name: "Former Colleague",
  creator_email: "former@example.com",
  title: "Handover notes",
};

vi.mock("@multica/core/chat/queries", async (importOriginal) => {
  // The real infinite options decide paging (offset = rows loaded until the
  // first page's total); only the fetch is replaced by the fixture.
  const actual = await importOriginal<typeof import("@multica/core/chat/queries")>();
  return {
    // The real transcript options page through the mocked api below.
    adminChatTranscriptInfiniteOptions: actual.adminChatTranscriptInfiniteOptions,
    adminChatSessionsInfiniteOptions: (
      wsId: string,
      filters: Record<string, unknown>,
      enabled: boolean,
    ) => ({
      ...actual.adminChatSessionsInfiniteOptions(wsId, filters, enabled),
      queryKey: [
        "chat",
        "admin-sessions",
        JSON.stringify(filters),
        mockSessions.status,
        mockSessions.departedOwner,
      ],
      queryFn: async ({ pageParam }: { pageParam: number }) => {
        mockSessions.lastFilters = filters;
        mockSessions.offsets.push(pageParam);
        if (mockSessions.status !== 200) {
          throw Object.assign(new Error("forbidden"), {
            status: mockSessions.status,
          });
        }
        const all = mockSessions.departedOwner
          ? [SESSION, DEPARTED_SESSION]
          : [SESSION];
        // A page size below the fixture lets one test page through it.
        const pageSize = mockSessions.pageSize ?? all.length;
        const sessions = all.slice(pageParam, pageParam + pageSize);
        return {
          sessions,
          total: all.length,
          limit: pageSize,
          offset: pageParam,
          // The dropdown facet: Rina owns the one conversation in this filter.
          user_counts: [
            { user_id: "user-2", count: 1 },
            ...(mockSessions.departedOwner
              ? [{ user_id: "user-9", count: 1 }]
              : []),
          ],
        };
      },
    }),
  };
});

const mockTranscript = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/api", () => ({
  api: { getAdminChatTranscript: mockTranscript },
}));

const copyTextMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@multica/ui/lib/clipboard", () => ({ copyText: copyTextMock }));

import { ChatHistoryPage } from "./chat-history-page";

function renderPage() {
  const navigation: NavigationAdapter = {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    pathname: "/acme/chat/history",
    searchParams: new URLSearchParams(""),
    hash: "",
    getShareableUrl: (path) => path,
  };
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider locale="en" resources={TEST_RESOURCES}>
        <NavigationProvider value={navigation}>
          <ChatHistoryPage />
        </NavigationProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("ChatHistoryPage", () => {
  // Auto-cleanup is not registered for this suite; without it each page render
  // stacks on the previous test's DOM and queries match twice.
  afterEach(cleanup);

  beforeEach(() => {
    mockRole.current = "owner";
    mockSessions.status = 200;
    mockSessions.departedOwner = false;
    mockSessions.lastFilters = null;
    mockSessions.offsets = [];
    mockSessions.pageSize = null;
    mockTranscript.mockReset();
    mockTranscript.mockResolvedValue({
      session: SESSION,
      messages: [
        {
          id: "message-1",
          chat_session_id: SESSION.id,
          role: "user",
          content: "How does the invoice export work?",
          task_id: null,
          created_at: "2026-01-02T03:00:00Z",
        },
        {
          id: "message-2",
          chat_session_id: SESSION.id,
          role: "assistant",
          // Markdown on purpose: the admin reader renders it the way the chat
          // surface does instead of dumping the raw source.
          content: "Open **Billing**, then choose Export.\n\n1. Pick a month\n2. Download",
          task_id: null,
          created_at: "2026-01-02T03:01:00Z",
        },
      ],
      total: 2,
      has_more: false,
    });
  });

  it("titles the page as every member's chats and says who can read it", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Member chats" })).toBeTruthy();
    const intro = document.querySelector('[data-slot="page-intro"]');
    expect(intro?.textContent).toBe(
      `${enFeatureMap.entries.chat_history.purpose} Only workspace owners and admins can open this page.`,
    );
  });

  it("keeps the intro for a member who is turned away", () => {
    mockRole.current = "member";
    renderPage();
    expect(document.querySelector('[data-slot="page-intro"]')?.textContent).toContain(
      "Only workspace owners and admins can open this page.",
    );
  });

  it("refuses a plain member with an explanation instead of other chats", () => {
    mockRole.current = "member";
    renderPage();
    expect(screen.getByText(enChat.history.admin_only_title)).toBeTruthy();
    expect(screen.queryByText("Billing invoice export")).toBeNull();
  });

  it("lists another member's conversation and shows its transcript", async () => {
    renderPage();
    // The row names whose chat it is, so oversight never loses attribution.
    expect((await screen.findAllByText("Billing invoice export")).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Rina/).length).toBeGreaterThan(0);
    expect(await screen.findByText("How does the invoice export work?")).toBeTruthy();
    expect(await screen.findByText(/Open/)).toBeTruthy();
  });

  it("renders message markdown instead of the raw source", async () => {
    renderPage();
    const bold = await screen.findByText("Billing");
    expect(bold.tagName).toBe("STRONG");
    // The list stays a list; the raw `1. Pick a month` line never shows.
    expect(screen.queryByText(/^\d\. Pick a month/)).toBeNull();
    expect(screen.getByText("Pick a month").tagName).toBe("LI");
  });

  it("offers a copy button on every message that copies the original text", async () => {
    renderPage();
    const buttons = await screen.findAllByRole("button", { name: "Copy" });
    // One per message, in the transcript.
    expect(buttons.length).toBe(2);

    fireEvent.click(buttons[1]!);
    expect(await copyTextMock.mock.results[0]?.value).toBe(true);
    expect(copyTextMock).toHaveBeenLastCalledWith(
      "Open **Billing**, then choose Export.\n\n1. Pick a month\n2. Download",
    );
  });

  // The workspace owner outranks an admin (VTX-94): whoever owns the
  // workspace opens the surface its admins can open.
  it("lets a workspace owner read every member's chats", async () => {
    mockRole.current = "owner";
    renderPage();
    // The row and the transcript header both name the chat.
    expect((await screen.findAllByText("Billing invoice export")).length).toBeGreaterThan(0);
    expect(screen.queryByText(enChat.history.admin_only_title)).toBeNull();
  });

  // The member list is a hint, not the gate: an unresolved role (a slow member
  // payload, a workspace whose member list omits the caller) still reaches the
  // API and renders what it returns instead of a denial card.
  it("still opens when the caller's role has not resolved", async () => {
    mockRole.current = null;
    renderPage();
    expect((await screen.findAllByText("Billing invoice export")).length).toBeGreaterThan(0);
    expect(screen.queryByText(enChat.history.admin_only_title)).toBeNull();
  });

  // And the reverse: a role that looks fine never overrides the server's 403.
  it("defers to the server when it refuses with 403", async () => {
    mockSessions.status = 403;
    renderPage();
    expect(await screen.findByText(enChat.history.admin_only_title)).toBeTruthy();
  });

  // Past the first page the list keeps going: "load more" asks for the next
  // offset and appends, so no match beyond the first page is unreachable.
  it("loads more conversations past the first page", async () => {
    mockSessions.departedOwner = true;
    mockSessions.pageSize = 1;
    renderPage();
    expect((await screen.findAllByText("Billing invoice export")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Handover notes")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: enChat.history.load_more }));
    expect(await screen.findByText("Handover notes")).toBeTruthy();
    expect(mockSessions.offsets).toEqual([0, 1]);
    // Everything is loaded now, so the button goes away.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: enChat.history.load_more })).toBeNull(),
    );
  });

  // A server failure is not an empty workspace: the list says it failed and
  // offers a retry instead of "no conversations".
  it("shows a load error with retry when the list request fails", async () => {
    mockSessions.status = 500;
    renderPage();
    expect(await screen.findByText(enChat.history.load_failed)).toBeTruthy();
    expect(screen.queryByText(enChat.history.empty)).toBeNull();
    expect(screen.queryByText(enChat.history.admin_only_title)).toBeNull();

    mockSessions.status = 200;
    fireEvent.click(screen.getByRole("button", { name: enChat.history.retry }));
    expect((await screen.findAllByText("Billing invoice export")).length).toBeGreaterThan(0);
  });

  it("shows a load error instead of 'no messages' when the transcript fails", async () => {
    mockTranscript.mockReset();
    mockTranscript.mockRejectedValue(new Error("boom"));
    renderPage();
    expect(await screen.findByText(enChat.history.load_failed)).toBeTruthy();
    expect(screen.queryByText(enChat.history.no_messages)).toBeNull();
  });

  // A conversation owner with no member row (someone who left) must still be
  // selectable, or their records are unreachable from the filter.
  it("offers a filter option for an owner the member list no longer carries", async () => {
    const user = userEvent.setup();
    mockSessions.departedOwner = true;
    renderPage();
    const trigger = await screen.findByRole("combobox", { name: enChat.history.user_filter });
    await user.click(trigger);
    expect(await screen.findByRole("option", { name: /Former Colleague/ })).toBeTruthy();
  });

  // The list/detail split is the user's to drag, like the chat surface.
  it("splits the list and the transcript with a draggable handle", async () => {
    renderPage();
    expect(await screen.findByTestId("resize-handle")).toBeTruthy();
  });

  // The transcript pages with the server's full-precision cursor: a message's
  // created_at is whole seconds, and paging from it would skip older rows
  // that share the boundary row's second.
  it("loads earlier messages with the server's next_cursor", async () => {
    const firstPage = await mockTranscript.getMockImplementation()?.();
    mockTranscript.mockReset();
    mockTranscript
      .mockResolvedValueOnce({
        ...firstPage,
        has_more: true,
        next_cursor: { created_at: "2026-01-02T03:00:00.123456789Z", id: "message-1" },
      })
      .mockResolvedValueOnce({
        session: SESSION,
        messages: [
          {
            id: "message-0",
            chat_session_id: SESSION.id,
            role: "user",
            content: "An earlier question",
            task_id: null,
            created_at: "2026-01-02T03:00:00Z",
          },
        ],
        total: 3,
        has_more: false,
      });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: enChat.history.load_earlier }));
    expect(await screen.findByText("An earlier question")).toBeTruthy();
    expect(mockTranscript).toHaveBeenLastCalledWith(
      SESSION.id,
      {
        beforeCreatedAt: "2026-01-02T03:00:00.123456789Z",
        beforeId: "message-1",
        limit: 200,
      },
      { workspaceId: "ws-1" },
    );
  });

  // Without a cursor (an older server) the page cannot page safely, so it
  // offers no "load earlier" instead of guessing from created_at.
  it("does not offer load earlier when the server sends no cursor", async () => {
    const firstPage = await mockTranscript.getMockImplementation()?.();
    mockTranscript.mockResolvedValue({ ...firstPage, has_more: true });
    renderPage();
    expect(await screen.findByText("How does the invoice export work?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: enChat.history.load_earlier })).toBeNull();
  });

  // The date inputs are the reader's local days: the request carries local
  // midnight to local end-of-day as instants, not bare dates the server would
  // read as UTC days.
  it("sends the date range as local-day instants", async () => {
    const { container } = renderPage();
    await screen.findAllByText("Billing invoice export");
    fireEvent.change(container.querySelector("#chat-history-from")!, {
      target: { value: "2026-01-02" },
    });
    fireEvent.change(container.querySelector("#chat-history-to")!, {
      target: { value: "2026-01-03" },
    });
    const expectedFrom = new Date(2026, 0, 2).toISOString();
    const expectedTo = new Date(new Date(2026, 0, 4).getTime() - 1).toISOString();
    await waitFor(() =>
      expect(mockSessions.lastFilters).toMatchObject({ from: expectedFrom, to: expectedTo }),
    );
  });

  it("shows each user option's conversation count", async () => {
    const user = userEvent.setup();
    renderPage();
    const trigger = await screen.findByRole("combobox", { name: enChat.history.user_filter });
    await user.click(trigger);
    // Rina owns the one conversation the active filters match.
    const option = await screen.findByRole("option", { name: /Rina/ });
    expect(option.textContent).toContain("1");
  });
});
