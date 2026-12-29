// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { Agent, ChatMessage, ChatSession } from "@multica/core/types";

const captured = vi.hoisted(() => ({
  input: null as Record<string, unknown> | null,
}));

vi.mock("@multica/views/chat/components/use-chat-controller", () => ({
  useChatController: () => ({}),
}));

vi.mock("@multica/views/chat/components/chat-thread-list", () => ({
  ChatThreadList: () => null,
}));

vi.mock("@multica/views/chat/components/chat-message-list", () => ({
  ChatMessageList: () => null,
  ChatMessageSkeleton: () => null,
}));

vi.mock("@multica/views/chat/components/chat-input", () => ({
  ChatInput: (props: Record<string, unknown>) => {
    captured.input = props;
    return <div data-chat-input />;
  },
}));

vi.mock("@multica/views/chat/components/chat-session-header", () => ({
  ChatSessionHeader: () => null,
}));

vi.mock("@multica/views/chat/components/chat-wakeups", () => ({
  ChatWakeupStrip: () => null,
  useChatWakeups: () => [],
}));

vi.mock("@multica/views/chat/components/chat-empty-state", () => ({
  EmptyState: () => null,
}));

vi.mock("@multica/views/chat/components/new-chat-button", () => ({
  NewChatButton: () => null,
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

import { ChatSurface, type ChatSurfaceProps } from "./chat-surface";

const handleStop = vi.fn();
const onStopOverride = vi.fn();

function makeController(overrides: Record<string, unknown> = {}) {
  const session = {
    id: "sess-1",
    workspace_id: "ws-1",
    agent_id: "agent-1",
    creator_id: "user-1",
    title: "对话",
    status: "active",
  } as ChatSession;
  return {
    activeSessionId: "sess-1",
    activeAgent: { id: "agent-1", name: "Mika" } as Agent,
    currentSession: session,
    messages: [{ id: "m1", role: "user", content: "你好" }] as ChatMessage[],
    hasMessages: true,
    conversation: {
      sendScrollNonce: 0,
      displayQueuedTasks: [],
      editingQueuedTaskId: null,
      isRestoringQueuedEdit: false,
    },
    showSkeleton: false,
    firstItemIndex: 0,
    hasOlderMessages: false,
    isFetchingOlderMessages: false,
    fetchOlderMessages: vi.fn(),
    pendingTaskId: null,
    pendingTask: null,
    sessions: [session],
    availableAgents: [{ id: "agent-1", name: "Mika" } as Agent],
    noAgent: false,
    isAgentArchived: false,
    isAgentAccessRevoked: false,
    isAgentRuntimeBound: true,
    availability: "online",
    activeProjectId: null,
    projects: [],
    projectContextUnsupported: false,
    isProjectUpdating: false,
    focusInputRequest: null,
    uploadEnabled: false,
    restoreDraftRequest: null,
    conversationStarterRequest: null,
    draftInsertRequest: null,
    handleSend: vi.fn(),
    handleProjectChange: vi.fn(),
    handleStop,
    handleSendQueuedTaskNow: vi.fn(),
    handleEditQueuedTask: vi.fn(),
    handleRemoveQueuedTask: vi.fn(),
    handleClearQueuedTasks: vi.fn(),
    handleConversationStarterApplied: vi.fn(),
    handleDraftInsertApplied: vi.fn(),
    handleRestoreDraftApplied: vi.fn(),
    advanceSelectionAfterArchive: vi.fn(),
    archiveSession: vi.fn(),
    insertIntoDraft: vi.fn(),
    sendConversationStarter: vi.fn(),
    ...overrides,
  } as unknown as NonNullable<ChatSurfaceProps["controller"]>;
}

function renderSurface(props: Partial<ChatSurfaceProps>) {
  const controller = props.controller ?? makeController();
  render(<ChatSurface controller={controller} {...props} />);
  return controller;
}

beforeEach(() => {
  captured.input = null;
  handleStop.mockReset();
  onStopOverride.mockReset();
});

describe("ChatSurface running capability with a send override", () => {
  it("does not advertise queue/steer capability while the overridden send runs", () => {
    renderSurface({
      sendOverride: vi.fn(async () => true),
      sendPending: true,
      onStopOverride,
      controller: makeController({
        pendingTaskId: "task-1",
        pendingTask: { supports_queue: true, can_supplement: true, queued_tasks: [] },
      }),
    });

    expect(captured.input).not.toBeNull();
    expect(captured.input).toMatchObject({
      isRunning: true,
      allowSubmitWhileRunning: false,
      canSteerWhileRunning: undefined,
    });
    (captured.input?.onStop as () => void)();
    expect(onStopOverride).toHaveBeenCalledTimes(1);
    expect(handleStop).not.toHaveBeenCalled();
  });

  it("keeps pending-task queue/steer capability for the shared chat transport", () => {
    const controller = renderSurface({
      controller: makeController({
        pendingTaskId: "task-1",
        pendingTask: { supports_queue: true, can_supplement: true, queued_tasks: [] },
      }),
    });

    expect(captured.input).toMatchObject({
      isRunning: true,
      allowSubmitWhileRunning: true,
      canSteerWhileRunning: true,
    });
    (captured.input?.onStop as () => void)();
    expect(handleStop).toHaveBeenCalledTimes(1);
    expect(onStopOverride).not.toHaveBeenCalled();
    expect(controller).toBeTruthy();
  });
});

afterEach(() => {
  cleanup();
});
