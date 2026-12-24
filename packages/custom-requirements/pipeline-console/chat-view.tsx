"use client";

import { useEffect, useState } from "react";
import type { Agent, ChatSession } from "@multica/core/types";
import { ChatSessionHeader } from "@multica/views/chat/components/chat-session-header";
import { ChatThreadList } from "@multica/views/chat/components/chat-thread-list";
import { NewChatButton } from "@multica/views/chat/components/new-chat-button";
import { useChatController } from "@multica/views/chat/components/use-chat-controller";
import { CONSOLE_COPY } from "./copy";
import { ChatSurface } from "./chat-surface";

/**
 * Chat surface inside the pipeline console. Mirrors Multica's ChatPage
 * (thread list on the left, conversation on the right) while reusing the
 * shared chat controller and conversation components, so sessions, pending
 * tasks and realtime updates stay in sync with the workspace chat.
 */
export function ConsoleChatView() {
  const c = useChatController({ isActive: true });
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

  const header = c.currentSession ? (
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
        <ChatSurface
          controller={c}
          composingNew={composingNew}
          onRequestComposingNew={() => setComposingNew(true)}
          header={header}
          onArchiveSession={handleArchive}
        />
      </section>
    </div>
  );
}
