"use client";

import type { ReactNode } from "react";
import { MessageSquare } from "@multica/ui/icons";
import type { Agent, ChatSession } from "@multica/core/types";
import { ChatInput } from "@multica/views/chat/components/chat-input";
import {
  ChatMessageList,
  ChatMessageSkeleton,
} from "@multica/views/chat/components/chat-message-list";
import { ChatSessionHeader } from "@multica/views/chat/components/chat-session-header";
import { ChatThreadList } from "@multica/views/chat/components/chat-thread-list";
import { ChatWakeupStrip, useChatWakeups } from "@multica/views/chat/components/chat-wakeups";
import { EmptyState as ChatEmptyState } from "@multica/views/chat/components/chat-empty-state";
import { NewChatButton } from "@multica/views/chat/components/new-chat-button";
import { AgentAccessRevokedBanner } from "@multica/views/chat/components/agent-access-revoked-banner";
import { ArchivedAgentBanner } from "@multica/views/chat/components/archived-agent-banner";
import { NoAgentBanner } from "@multica/views/chat/components/no-agent-banner";
import { OfflineBanner } from "@multica/views/chat/components/offline-banner";
import { RuntimeRequiredBanner } from "@multica/views/chat/components/runtime-required-banner";
import { useChatController } from "@multica/views/chat/components/use-chat-controller";
import { cn } from "@multica/ui/lib/utils";
import { CONSOLE_COPY } from "./copy";

export type ChatController = ReturnType<typeof useChatController>;

const CHAT_SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Wakeup queries address one server chat session by UUID. Any other id (an
 * optimistic/local placeholder, a blank string) would make the endpoint
 * answer 400, so it never reaches the wakeup query.
 */
export function chatWakeupSessionId(sessionId: string | null | undefined): string | null {
  return sessionId && CHAT_SESSION_UUID.test(sessionId) ? sessionId : null;
}

export interface ChatSurfaceProps {
  /** Shared controller. When omitted, the surface creates its own from the workspace chat store. */
  controller?: ChatController;
  /** Owner-controlled flag that a brand new (not yet persisted) chat is being composed. */
  composingNew?: boolean;
  /** Called when a project context switch should start composing a new chat. */
  onRequestComposingNew?: () => void;
  /** Render the shared session header above the conversation. */
  showSessionHeader?: boolean;
  /** Optional node rendered above the conversation (e.g. a page-level header). */
  header?: ReactNode;
  /** Replaces the shared empty state when the conversation has no messages. */
  emptyState?: ReactNode;
  /** Slot rendered above the composer (scenario switcher, source chips, …). */
  beforeInput?: ReactNode;
  /** Slot rendered right above the composer but inside the surface layout. */
  afterInput?: ReactNode;
  /** Rewrites outgoing text (used to attach referenced sources to the message). */
  transformContent?: (content: string) => string;
  /** Routes the composer's send through another transport while the transcript
   *  and session list stay on the shared controller (docs scenario sends). */
  sendOverride?: (content: string) => Promise<boolean>;
  /** Whether the overridden send is still in flight (drives the stop button). */
  sendPending?: boolean;
  /** Stops the overridden send; used while `sendPending` is true. */
  onStopOverride?: () => void;
  /** Hide the attachment uploader when the overridden transport does not carry attachments. */
  disableUpload?: boolean;
  /** Collapse the transcript (「只看产物 / 折叠对话」), keeping the composer. */
  collapsed?: boolean;
  collapsedLabel?: (count: number) => string;
  collapsedExpandLabel?: string;
  onExpandCollapsed?: () => void;
  /** Optional composer placeholder override for surfaces with scenario-specific copy. */
  placeholder?: string;
  /** Disable the shared project context picker (docs surface has its own context). */
  className?: string;
  /** Optional archive handler for the session header. */
  onArchiveSession?: (session: ChatSession) => void;
}

/**
 * Shared chat column used by the pipeline console and the docs workbench.
 * It assembles the shared chat controller, message list, status banners, queue
 * and composer so both surfaces behave identically and share workspace chat
 * sessions.
 */
export function ChatSurface({
  controller,
  composingNew = false,
  onRequestComposingNew,
  showSessionHeader = false,
  header,
  emptyState,
  beforeInput,
  afterInput,
  transformContent,
  sendOverride,
  sendPending = false,
  onStopOverride,
  disableUpload = false,
  collapsed = false,
  collapsedLabel,
  collapsedExpandLabel,
  onExpandCollapsed,
  placeholder,
  className,
  onArchiveSession,
}: ChatSurfaceProps) {
  const own = useChatController({ isActive: controller === undefined });
  const c = controller ?? own;
  const wakeups = useChatWakeups(chatWakeupSessionId(c.activeSessionId));

  const handleSend: typeof c.handleSend = (content, ...rest) => {
    const next = transformContent ? transformContent(content) : content;
    if (sendOverride) return sendOverride(next);
    return c.handleSend(next, ...rest);
  };

  const changeProjectContext = (projectId: string | null) => {
    if (projectId === c.activeProjectId) return;
    c.handleProjectChange(projectId);
    if (!c.currentSession || projectId !== null) onRequestComposingNew?.();
  };

  // An overridden send is its own transport with no queue/steer capability:
  // never advertise the shared session's queue bits while it is running.
  const overrideRunning = !!sendOverride && sendPending;
  const runActive = !!c.pendingTaskId || sendPending;
  const allowQueue = !sendOverride && c.pendingTask?.supports_queue === true;
  const steerCapability = sendOverride ? undefined : c.pendingTask?.can_supplement;
  const hasActiveWakeup =
    !!c.activeSessionId && wakeups.some((w) => w.status === "active");
  const canComposeNew = !c.noAgent && c.availableAgents.length > 0;
  const hasTarget = !!c.activeSessionId || composingNew || canComposeNew;
  const noAgentPage = c.noAgent && c.sessions.length === 0;

  const statusBanner = c.isAgentAccessRevoked ? (
    <AgentAccessRevokedBanner agentName={c.activeAgent?.name} />
  ) : c.noAgent ? (
    <NoAgentBanner />
  ) : c.isAgentArchived ? (
    <ArchivedAgentBanner agentName={c.activeAgent?.name} />
  ) : !c.isAgentRuntimeBound && c.activeAgent ? (
    <RuntimeRequiredBanner agentId={c.activeAgent.id} agentName={c.activeAgent.name} />
  ) : c.availability === "offline" || c.availability === "unstable" ? (
    <OfflineBanner agentName={c.activeAgent?.name} availability={c.availability} />
  ) : null;

  const sessionHeader =
    header ??
    (showSessionHeader ? (
      c.currentSession ? (
        <ChatSessionHeader
          session={c.currentSession}
          agent={c.activeAgent}
          onArchive={(session) => {
            if (onArchiveSession) onArchiveSession(session);
            else {
              if (session.id === c.activeSessionId) c.advanceSelectionAfterArchive(session);
              c.archiveSession(session.id);
            }
          }}
        />
      ) : (
        <div className="flex h-12 shrink-0 items-center border-b border-border px-4">
          <span className="truncate text-body font-medium text-muted-foreground">
            {CONSOLE_COPY.chatNewTitle}
          </span>
        </div>
      )
    ) : null);

  const transcript =
    collapsed && c.hasMessages ? (
      <div
        data-chat-collapsed
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 py-8 text-center"
      >
        <p data-chat-collapsed-text className="max-w-sm text-body text-muted-foreground">
          {collapsedLabel
            ? collapsedLabel(c.messages.length)
            : `已折叠 ${c.messages.length} 条对话，按产物排列。`}
        </p>
        {onExpandCollapsed ? (
          <button
            type="button"
            data-expand-chat
            onClick={onExpandCollapsed}
            className="rounded-md border px-2.5 py-1 text-label text-foreground hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
          >
            {collapsedExpandLabel ?? "展开对话"}
          </button>
        ) : null}
      </div>
    ) : c.showSkeleton ? (
      <ChatMessageSkeleton />
    ) : c.hasMessages ? (
      <ChatMessageList
        key={c.activeSessionId}
        revealKey={c.activeSessionId}
        messages={c.messages}
        sendScrollNonce={c.conversation.sendScrollNonce}
        queue={{
          tasks: c.conversation.displayQueuedTasks,
          wakeups,
          headStatus: c.pendingTask?.status,
          editingTaskId: c.conversation.editingQueuedTaskId,
          restoring: c.conversation.isRestoringQueuedEdit,
          sendNowDisabled: c.isAgentAccessRevoked,
          onSendNow: c.handleSendQueuedTaskNow,
          onEdit: c.handleEditQueuedTask,
          onUpdate: c.handleUpdateQueuedTask,
          onMove: c.handleMoveQueuedTask,
          onRemove: c.handleRemoveQueuedTask,
          onClear: c.handleClearQueuedTasks,
        }}
        pendingTask={c.pendingTask}
        availability={c.availability}
        hasOlderMessages={c.hasOlderMessages}
        isFetchingOlderMessages={c.isFetchingOlderMessages}
        onLoadOlderMessages={() => void c.fetchOlderMessages()}
        onQuickAction={(action) => handleSend(action.prompt)}
        onEditQuickAction={(action) => c.insertIntoDraft(action.prompt)}
        quickActionsDisabled={
          !!c.pendingTaskId ||
          c.isSessionArchived ||
          c.isAgentArchived ||
          c.isAgentAccessRevoked ||
          !c.isAgentRuntimeBound ||
          c.noAgent
        }
        wakeups={wakeups}
      />
    ) : (
      (emptyState ?? (
        <ChatEmptyState
          agent={c.activeAgent}
          hasSessions={c.sessions.length > 0}
          onPickPrompt={c.sendConversationStarter}
        />
      ))
    );

  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", className)}>
      {sessionHeader}
      {hasTarget ? (
        <>
          {transcript}
          {statusBanner}
          {hasActiveWakeup ? (
            <ChatWakeupStrip sessionId={c.activeSessionId} wakeups={wakeups} />
          ) : null}
          {beforeInput}
          <ChatInput
            onSend={handleSend}
            restoreDraftRequest={c.restoreDraftRequest}
            conversationStarterRequest={c.conversationStarterRequest}
            onConversationStarterApplied={c.handleConversationStarterApplied}
            draftInsertRequest={c.draftInsertRequest}
            onDraftInsertApplied={c.handleDraftInsertApplied}
            onRestoreDraftApplied={c.handleRestoreDraftApplied}
            uploadEnabled={c.uploadEnabled && !disableUpload && !c.isAgentAccessRevoked}
            onStop={overrideRunning && onStopOverride ? onStopOverride : c.handleStop}
            isRunning={runActive}
            allowSubmitWhileRunning={allowQueue}
            canSteerWhileRunning={steerCapability}
            disabled={
              c.isSessionArchived ||
              c.isAgentArchived ||
              c.isAgentAccessRevoked ||
              !c.isAgentRuntimeBound
            }
            noAgent={c.noAgent}
            agentArchived={c.isAgentArchived}
            agentAccessRevoked={c.isAgentAccessRevoked}
            agentRuntimeRequired={!c.isAgentRuntimeBound}
            agentName={c.activeAgent?.name}
            placeholderOverride={placeholder}
            projects={c.projects}
            projectId={c.activeProjectId}
            projectContextUnsupported={c.projectContextUnsupported}
            onProjectChange={changeProjectContext}
            isProjectUpdating={c.isProjectUpdating}
            focusRequest={c.focusInputRequest}
          />
          {afterInput}
        </>
      ) : noAgentPage ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
          <MessageSquare className="size-8 text-muted-foreground" aria-hidden="true" />
          <p className="text-body font-medium">{CONSOLE_COPY.chatNoAgentTitle}</p>
          <p className="max-w-sm text-caption text-muted-foreground">
            {CONSOLE_COPY.chatNoAgentHint}
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">
          <MessageSquare className="size-10 text-muted-foreground/60" aria-hidden="true" />
          <p className="max-w-sm text-body">{CONSOLE_COPY.chatSelectPrompt}</p>
        </div>
      )}
    </div>
  );
}

/**
 * Recent-conversation rail for surfaces that embed the shared chat (docs
 * workbench sidebar). It drives the same workspace chat store as the workspace
 * chat page and the pipeline console, so sessions stay in sync.
 */
export function ChatSessionsRail({
  renderSessionMeta,
}: {
  /** 可选：会话行附加标记（如所属场景徽标），透传给共享列表。 */
  renderSessionMeta?: (session: ChatSession) => ReactNode;
} = {}) {
  const c = useChatController({ isActive: false });
  const startNewChat = (agent: Agent | null) => {
    if (agent) c.handleStartNewChat(agent);
    else c.handleNewChat();
  };

  const handleSelect = (session: ChatSession) => {
    c.handleSelectSession(session);
  };

  const handleArchive = (session: ChatSession) => {
    if (session.id === c.activeSessionId) c.advanceSelectionAfterArchive(session);
    c.archiveSession(session.id);
  };

  return (
    <div data-chat-sessions-rail className="grid min-w-0 gap-1">
      <div className="flex min-w-0 items-center justify-between gap-2 px-1">
        <span className="text-caption font-medium text-muted-foreground">
          {CONSOLE_COPY.navChat}
        </span>
        <div data-new-conversation className="inline-flex">
          <NewChatButton
            agents={c.availableAgents}
            userId={c.user?.id}
            onStart={startNewChat}
            side="bottom"
          />
        </div>
      </div>
      <div className="min-h-0 px-1">
        <ChatThreadList
          sessions={c.sessions}
          agents={c.agents}
          activeSessionId={c.activeSessionId}
          onSelectSession={handleSelect}
          onArchive={handleArchive}
          renderRowMeta={renderSessionMeta}
        />
      </div>
    </div>
  );
}
