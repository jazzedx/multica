// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@multica/core/i18n/react";
import enCommon from "../locales/en/common.json";
import enChat from "../locales/en/chat.json";
import { NavigationProvider, type NavigationAdapter } from "../navigation";

const TEST_RESOURCES = { en: { common: enCommon, chat: enChat } };

const mockRole = vi.hoisted(() => ({ current: "owner" as "owner" | "member" }));

vi.mock("@multica/core/permissions", () => ({
  useCurrentMember: () => ({
    userId: "user-1",
    role: mockRole.current,
    member: null,
    isLoading: false,
  }),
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

vi.mock("@multica/core/chat/queries", () => ({
  ADMIN_CHAT_TRANSCRIPT_PAGE: 200,
  chatKeys: {
    adminTranscript: (_wsId: string, sessionId: string, cursor: string) => [
      "chat",
      "admin-transcript",
      sessionId,
      cursor,
    ],
  },
  adminChatSessionsOptions: (
    _wsId: string,
    _filters: unknown,
    enabled: boolean,
  ) => ({
    queryKey: ["chat", "admin-sessions", JSON.stringify(_filters)],
    queryFn: async () => ({
      sessions: [SESSION],
      total: 1,
      limit: 50,
      offset: 0,
      // The dropdown facet: Rina owns the one conversation in this filter.
      user_counts: [{ user_id: "user-2", count: 1 }],
    }),
    enabled,
  }),
}));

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
  beforeEach(() => {
    mockRole.current = "owner";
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
