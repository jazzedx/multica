// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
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
}));

vi.mock("@multica/core/workspace/queries", () => ({
  memberListOptions: () => ({
    queryKey: ["members", "ws-1"],
    queryFn: async () => [],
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
    }),
    enabled,
  }),
}));

const mockTranscript = vi.hoisted(() => vi.fn());
vi.mock("@multica/core/api", () => ({
  api: { getAdminChatTranscript: mockTranscript },
}));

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
          content: "Open Billing, then choose Export.",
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
    expect(await screen.findByText("Open Billing, then choose Export.")).toBeTruthy();
  });
});
