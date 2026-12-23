"use client";

import { useEffect, useState } from "react";
import { MessageSquare } from "@multica/ui/icons";
import type { Agent, ChatSession } from "@multica/core/types";
import { ChatInput } from "@multica/views/chat/components/chat-input";
import {
  ChatMessageList,
  ChatMessageSkeleton,
} from "@multica/views/chat/components/chat-message-list";
import { ChatQueue } from "@multica/views/chat/components/chat-queue";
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
import { CONSOLE_COPY } from "./copy";

/**
 * Chat surface inside the pipeline console. Mirrors Multica's ChatPage
 * (thread list on the left, conversation on the right) while reusing the
 * shared chat controller and conversation components, so sessions, pending
 * tasks and realtime updates stay in sync with the workspace chat.
 */
export function ConsoleChatView() {
  const c = useChatController({ isActive: true });
  const wakeups = useChatWakeups(c.activeSessionId);
  const [composingNew, setComposingNew] = useState(false);

  useEffect(() => {
    if (c.activeSessionId) setComposingNew(false);
  }, [c.activeSessionId]);

  const startNewChat = (agent: Agent | null) => {
    if (agent) c.handleStartNewChat(agent);
    else c.handleNewChat();
    setComposingNew(true);
  };

  const handleSelect = (session: ChatSession) => {
    c.handleSelectSession(session);
    setComposingNew(false);
  };

  const handleArchive = (session: ChatSession) => {
    if (session.id === c.activeSessionId) {
      c.advanceSelectionAfterArchive(session);
    }
    c.archiveSession(session.id);
  };

  const changeProjectContext = (projectId: string | null) => {
    if (projectId === c.activeProjectId) return;
    c.handleProjectChange(projectId);
    if (!c.currentSession || projectId !== null) setComposingNew(true);
  };

  const queuedTasks = c.pendingTask?.queued_tasks ?? [];
  const hasActiveWakeup =
    !!c.activeSessionId && wakeups.some((w) => w.status === "active");
  // Land directly in the new-chat composer when an agent is available, rather
  // than an empty select prompt. The session is still created lazily on the
  // first send, so opening the menu never mutates shared session state.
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

  const conversation = (
    <div className="flex min-h-0 flex-1 flex-col">
      {c.showSkeleton ? (
        <ChatMessageSkeleton />
      ) : c.hasMessages ? (
        <ChatMessageList
          key={c.activeSessionId}
          revealKey={c.activeSessionId}
          messages={c.messages}
          pendingTask={c.pendingTask}
          availability={c.availability}
          firstItemIndex={c.firstItemIndex}
          hasOlderMessages={c.hasOlderMessages}
          isFetchingOlderMessages={c.isFetchingOlderMessages}
          onLoadOlderMessages={() => void c.fetchOlderMessages()}
          onQuickAction={(action) => c.handleSend(action.prompt)}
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
        <ChatEmptyState
          agent={c.activeAgent}
          hasSessions={c.sessions.length > 0}
          onPickPrompt={c.sendConversationStarter}
        />
      )}

      {statusBanner}

      {hasActiveWakeup ? (
        <ChatWakeupStrip sessionId={c.activeSessionId} wakeups={wakeups} />
      ) : null}

      <ChatQueue
        tasks={queuedTasks}
        wakeups={wakeups}
        headStatus={c.pendingTask?.status}
        onSendNow={c.handleSendQueuedTaskNow}
        sendNowDisabled={c.isAgentAccessRevoked}
        onEdit={c.handleEditQueuedTask}
        onRemove={c.handleRemoveQueuedTask}
        onClear={c.handleClearQueuedTasks}
      />

      <ChatInput
        onSend={c.handleSend}
        restoreDraftRequest={c.restoreDraftRequest}
        conversationStarterRequest={c.conversationStarterRequest}
        onConversationStarterApplied={c.handleConversationStarterApplied}
        draftInsertRequest={c.draftInsertRequest}
        onDraftInsertApplied={c.handleDraftInsertApplied}
        onRestoreDraftApplied={c.handleRestoreDraftApplied}
        uploadEnabled={c.uploadEnabled && !c.isAgentAccessRevoked}
        onStop={c.handleStop}
        isRunning={!!c.pendingTaskId}
        allowSubmitWhileRunning={c.pendingTask?.supports_queue === true}
        canSteerWhileRunning={c.pendingTask?.can_supplement}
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
        projects={c.projects}
        projectId={c.activeProjectId}
        projectContextUnsupported={c.projectContextUnsupported}
        onProjectChange={changeProjectContext}
        isProjectUpdating={c.isProjectUpdating}
        focusRequest={c.focusInputRequest}
      />
    </div>
  );

  return (
    <div className="flex h-full min-h-0 min-w-0 bg-background text-foreground">
      <aside className="flex w-[264px] shrink-0 flex-col border-r border-border bg-muted/30">
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border pl-4 pr-2.5">
          <h1 className="truncate text-title-sm font-semibold">{CONSOLE_COPY.navChat}</h1>
          <NewChatButton
            agents={c.availableAgents}
            userId={c.user?.id}
            onStart={startNewChat}
            side="bottom"
          />
        </div>
        <div className="min-h-0 flex-1 px-2 py-1">
          <ChatThreadList
            sessions={c.sessions}
            agents={c.agents}
            activeSessionId={c.activeSessionId}
            onSelectSession={handleSelect}
            onArchive={handleArchive}
          />
        </div>
      </aside>

      <section className="@container flex min-h-0 min-w-0 flex-1 flex-col">
        {c.currentSession ? (
          <ChatSessionHeader
            session={c.currentSession}
            agent={c.activeAgent}
            onArchive={handleArchive}
          />
        ) : (
          <div className="flex h-12 shrink-0 items-center border-b border-border px-4">
            <span className="truncate text-body font-medium text-muted-foreground">
              {CONSOLE_COPY.chatNewTitle}
            </span>
          </div>
        )}

        {hasTarget ? (
          conversation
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
      </section>
    </div>
  );
}
