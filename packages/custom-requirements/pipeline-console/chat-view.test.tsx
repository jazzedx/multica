// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Agent, ChatMessage, ChatSession } from "@multica/core/types";
import { ConsoleChatView } from "./chat-view";
import { CONSOLE_COPY } from "./copy";

const controller = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@multica/views/chat/components/use-chat-controller", () => ({
  useChatController: () => controller.current,
}));

vi.mock("@multica/views/chat/components/chat-thread-list", () => ({
  ChatThreadList: ({
    sessions,
    onSelectSession,
    onArchive,
  }: {
    sessions: ChatSession[];
    onSelectSession: (session: ChatSession) => void;
    onArchive: (session: ChatSession) => void;
  }) => (
    <div>
      {sessions.map((session) => (
        <div key={session.id}>
          <button type="button" onClick={() => onSelectSession(session)}>
            {`select-${session.id}`}
          </button>
          <button type="button" onClick={() => onArchive(session)}>
            {`archive-${session.id}`}
          </button>
        </div>
      ))}
    </div>
  ),
}));

vi.mock("@multica/views/chat/components/chat-message-list", () => ({
  ChatMessageList: ({ messages }: { messages: ChatMessage[] }) => (
    <div>
      {messages.map((message) => (
        <span key={message.id}>{message.content}</span>
      ))}
    </div>
  ),
  ChatMessageSkeleton: () => <div>skeleton</div>,
}));

vi.mock("@multica/views/chat/components/chat-input", () => ({
  ChatInput: ({
    onSend,
    agentName,
    onProjectChange,
  }: {
    onSend: (content: string) => void;
    agentName?: string;
    onProjectChange?: (projectId: string | null) => void;
  }) => (
    <div>
      <span>{`input-agent-${agentName ?? ""}`}</span>
      <button type="button" onClick={() => onSend("ping")}>
        send-message
      </button>
      <button type="button" onClick={() => onProjectChange?.("proj-1")}>
        project-change
      </button>
      <button type="button" onClick={() => onProjectChange?.(null)}>
        project-clear
      </button>
    </div>
  ),
}));

vi.mock("@multica/views/chat/components/chat-session-header", () => ({
  ChatSessionHeader: ({
    session,
    onArchive,
  }: {
    session: ChatSession;
    onArchive?: (session: ChatSession) => void;
  }) => (
    <div>
      <span>{`header-${session.id}`}</span>
      <button type="button" onClick={() => onArchive?.(session)}>
        header-archive
      </button>
    </div>
  ),
}));

vi.mock("@multica/views/chat/components/chat-queue", () => ({
  ChatQueue: () => null,
}));

vi.mock("@multica/views/chat/components/chat-wakeups", () => ({
  ChatWakeupStrip: () => null,
  useChatWakeups: () => [],
}));

vi.mock("@multica/views/chat/components/chat-empty-state", () => ({
  EmptyState: () => <div>empty-state</div>,
}));

vi.mock("@multica/views/chat/components/new-chat-button", () => ({
  NewChatButton: ({ onStart }: { onStart: (agent: Agent | null) => void }) => (
    <button
      type="button"
      onClick={() => onStart({ id: "agent-1", name: "Mika" } as Agent)}
    >
      new-chat
    </button>
  ),
}));

vi.mock("@multica/views/chat/components/offline-banner", () => ({
  OfflineBanner: () => null,
}));
vi.mock("@multica/views/chat/components/no-agent-banner", () => ({
  NoAgentBanner: () => null,
}));
vi.mock("@multica/views/chat/components/archived-agent-banner", () => ({
  ArchivedAgentBanner: () => null,
}));
vi.mock("@multica/views/chat/components/agent-access-revoked-banner", () => ({
  AgentAccessRevokedBanner: () => null,
}));
vi.mock("@multica/views/chat/components/runtime-required-banner", () => ({
  RuntimeRequiredBanner: () => null,
}));

const SESSION: ChatSession = {
  id: "sess-1",
  workspace_id: "ws-1",
  agent_id: "agent-1",
  creator_id: "user-1",
  title: "对话一",
  status: "active",
  has_unread: false,
  created_at: "2026-12-22T00:00:00.000Z",
  updated_at: "2026-12-22T00:00:00.000Z",
};

const AGENT = { id: "agent-1", name: "Mika" } as unknown as Agent;

function baseState() {
  return {
    user: { id: "user-1" },
    agents: [AGENT],
    availableAgents: [AGENT],
    sessions: [] as ChatSession[],
    projects: [],
    activeSessionId: null as string | null,
    activeProjectId: null as string | null,
    currentSession: null as ChatSession | null,
    isSessionArchived: false,
    isAgentArchived: false,
    isAgentAccessRevoked: false,
    isAgentRuntimeBound: true,
    activeAgent: AGENT as Agent | null,
    noAgent: false,
    availability: "online" as const,
    messages: [] as ChatMessage[],
    pendingTask: null,
    pendingTaskId: null,
    showSkeleton: false,
    hasMessages: false,
    firstItemIndex: 0,
    hasOlderMessages: false,
    isFetchingOlderMessages: false,
    fetchOlderMessages: vi.fn(),
    restoreDraftRequest: null,
    handleRestoreDraftApplied: vi.fn(),
    focusInputRequest: 0,
    conversationStarterRequest: null,
    handleConversationStarterApplied: vi.fn(),
    sendConversationStarter: vi.fn(),
    draftInsertRequest: null,
    handleDraftInsertApplied: vi.fn(),
    insertIntoDraft: vi.fn(),
    handleSend: vi.fn(() => Promise.resolve(true)),
    handleStop: vi.fn(),
    handleSendQueuedTaskNow: vi.fn(),
    handleEditQueuedTask: vi.fn(),
    handleRemoveQueuedTask: vi.fn(),
    handleClearQueuedTasks: vi.fn(),
    uploadEnabled: true,
    handleNewChat: vi.fn(),
    handleStartNewChat: vi.fn(),
    handleSelectAgent: vi.fn(),
    handleSelectSession: vi.fn(),
    handleProjectChange: vi.fn(),
    advanceSelectionAfterArchive: vi.fn(() => ({ moved: false })),
    archiveSession: vi.fn(),
    setActiveSession: vi.fn(),
    setSelectedAgentId: vi.fn(),
    projectContextUnsupported: false,
    isProjectUpdating: false,
  };
}

let state = baseState();

beforeEach(() => {
  cleanup();
  state = baseState();
  controller.current = state;
});

describe("ConsoleChatView", () => {
  it("lists sessions and selects one", () => {
    state.sessions = [SESSION];
    render(<ConsoleChatView />);
    fireEvent.click(screen.getByRole("button", { name: "select-sess-1" }));
    expect(state.handleSelectSession).toHaveBeenCalledWith(SESSION);
  });

  it("opens a new-chat composer by default when an agent is available", () => {
    render(<ConsoleChatView />);
    expect(screen.getByText("input-agent-Mika")).toBeTruthy();
    expect(screen.queryByText(CONSOLE_COPY.chatSelectPrompt)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "send-message" }));
    expect(state.handleSend).toHaveBeenCalledWith("ping");
  });

  it("starts a new chat with the picked agent", () => {
    render(<ConsoleChatView />);
    fireEvent.click(screen.getByRole("button", { name: "new-chat" }));
    expect(state.handleStartNewChat).toHaveBeenCalledWith(AGENT);
    expect(screen.getByText("input-agent-Mika")).toBeTruthy();
  });

  it("falls back to the select prompt while no agent is available yet", () => {
    state.agents = [];
    state.availableAgents = [];
    state.activeAgent = null;
    render(<ConsoleChatView />);
    expect(screen.getByText(CONSOLE_COPY.chatSelectPrompt)).toBeTruthy();
  });

  it("renders the active conversation and archives it through the controller", () => {
    state.activeSessionId = SESSION.id;
    state.currentSession = SESSION;
    state.messages = [
      {
        id: "message-1",
        chat_session_id: SESSION.id,
        role: "assistant",
        content: "你好",
        task_id: null,
        created_at: "2026-12-22T00:00:01.000Z",
      },
    ];
    state.hasMessages = true;
    render(<ConsoleChatView />);
    expect(screen.getByText("header-sess-1")).toBeTruthy();
    expect(screen.getByText("你好")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "header-archive" }));
    expect(state.advanceSelectionAfterArchive).toHaveBeenCalledWith(SESSION);
    expect(state.archiveSession).toHaveBeenCalledWith(SESSION.id);
  });

  it("starts composing a new chat when the project context switches with no agent available", () => {
    state.activeSessionId = SESSION.id;
    state.currentSession = SESSION;
    state.availableAgents = [];
    state.activeAgent = null;
    state.handleProjectChange = vi.fn(() => {
      state.activeSessionId = null;
      state.currentSession = null;
    });
    render(<ConsoleChatView />);
    expect(screen.getByText("header-sess-1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "project-change" }));
    expect(state.handleProjectChange).toHaveBeenCalledWith("proj-1");
    expect(screen.queryByText(CONSOLE_COPY.chatSelectPrompt)).toBeNull();
    expect(screen.getByRole("button", { name: "project-change" })).toBeTruthy();
  });

  it("explains the prerequisite when the workspace has no agent", () => {
    state.noAgent = true;
    state.agents = [];
    state.availableAgents = [];
    state.activeAgent = null;
    render(<ConsoleChatView />);
    expect(screen.getByText(CONSOLE_COPY.chatNoAgentTitle)).toBeTruthy();
  });
});
