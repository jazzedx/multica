"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Agent, ChatMessage, ChatPendingTask, Project } from "@multica/core/types";
import type { ChatController } from "../../pipeline-console/chat-surface";
import { requestWorkbenchEndpoint } from "../../workbench-async";
import {
  buildScenarioAssistantRequest,
  conversationTitleFromMessage,
  docsConversationsStorageKey,
  newDocsScenarioId,
  parseScenarioAssistantReply,
  readDocsConversations,
  writeDocsConversations,
  type DocsScenarioConversation,
  type DocsScenarioId,
  type DocsScenarioTurn,
} from "./scenario-model";

export interface ScenarioConversationInput {
  wsId: string;
  project: Project;
  requirementId?: string | null;
  /** Underlying issue UUID the assistant request needs alongside the display id. */
  requirementIssueId?: string | null;
  scenarioId: DocsScenarioId;
  agentId: string | null;
  agentName: string;
  agentAvailable: boolean;
  references: readonly string[];
}

export interface ScenarioConversationState {
  conversations: DocsScenarioConversation[];
  activeConversationId: string | null;
  turns: DocsScenarioTurn[];
  sending: boolean;
  draftInsertRequest: { id: number; content: string } | null;
  handleDraftInsertApplied: () => void;
  focusInputRequest: number;
  insertIntoDraft: (content: string) => void;
  openConversation: (id: string) => void;
  startNewConversation: () => void;
  updateActiveScenario: (scenarioId: DocsScenarioId) => void;
  updateActiveAgent: (agentId: string | null, agentName: string) => void;
  referenceConversationScenario: (conversationId: string, scenarioId: DocsScenarioId) => void;
  controller: ChatController;
}

/**
 * VTX-339 scenario conversation: the docs chat shell sends every message to
 * the existing `/api/workbench/assistant` capability the current scenario maps
 * to (`buildScenarioAssistantRequest`), carrying the scenario's stored agent
 * as an explicit `agentId`. Replies are kept as a local transcript per
 * workspace + project (+ requirement), bound to the scenario and agent that
 * produced them.
 */
export function useScenarioConversation(input: ScenarioConversationInput): ScenarioConversationState {
  const {
    wsId,
    project,
    requirementId,
    requirementIssueId,
    scenarioId,
    agentId,
    agentName,
    agentAvailable,
  } = input;
  const storageKey = useMemo(
    () => docsConversationsStorageKey(wsId, project.id, requirementId),
    [wsId, project.id, requirementId],
  );

  const [conversations, setConversations] = useState<DocsScenarioConversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [pendingSince, setPendingSince] = useState<string | null>(null);
  const [draftInsertRequest, setDraftInsertRequest] = useState<{ id: number; content: string } | null>(
    null,
  );
  const [focusInputRequest, setFocusInputRequest] = useState(0);

  const conversationsRef = useRef<DocsScenarioConversation[]>([]);
  const activeIdRef = useRef<string | null>(null);
  const sendingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const referencesRef = useRef<readonly string[]>(input.references);
  referencesRef.current = input.references;
  const draftSeqRef = useRef(0);

  const persist = useCallback(
    (next: DocsScenarioConversation[]) => {
      conversationsRef.current = next;
      setConversations(next);
      writeDocsConversations(storageKey, next);
    },
    [storageKey],
  );

  useEffect(() => {
    const stored = readDocsConversations(storageKey);
    conversationsRef.current = stored;
    activeIdRef.current = null;
    setConversations(stored);
    setActiveConversationId(null);
    setSending(false);
    sendingRef.current = false;
    abortRef.current?.abort();
    abortRef.current = null;
    setPendingSince(null);
  }, [storageKey]);

  const requestFocus = useCallback(() => setFocusInputRequest((n) => n + 1), []);

  const openConversation = useCallback(
    (id: string) => {
      activeIdRef.current = id;
      setActiveConversationId(id);
      requestFocus();
    },
    [requestFocus],
  );

  const startNewConversation = useCallback(() => {
    activeIdRef.current = null;
    setActiveConversationId(null);
    requestFocus();
  }, [requestFocus]);

  const patchConversation = useCallback(
    (conversationId: string, patch: Partial<DocsScenarioConversation>) => {
      const current = conversationsRef.current;
      if (!current.some((conversation) => conversation.id === conversationId)) return;
      persist(
        current.map((conversation) =>
          conversation.id === conversationId ? { ...conversation, ...patch } : conversation,
        ),
      );
    },
    [persist],
  );

  const updateActiveScenario = useCallback(
    (nextScenarioId: DocsScenarioId) => {
      const id = activeIdRef.current;
      if (id) patchConversation(id, { scenarioId: nextScenarioId });
    },
    [patchConversation],
  );

  const referenceConversationScenario = useCallback(
    (conversationId: string, nextScenarioId: DocsScenarioId) => {
      patchConversation(conversationId, { scenarioId: nextScenarioId });
    },
    [patchConversation],
  );

  const updateActiveAgent = useCallback(
    (nextAgentId: string | null, nextAgentName: string) => {
      const id = activeIdRef.current;
      if (id) patchConversation(id, { agentId: nextAgentId, agentName: nextAgentName });
    },
    [patchConversation],
  );

  const insertIntoDraft = useCallback((content: string) => {
    draftSeqRef.current += 1;
    setDraftInsertRequest({ id: draftSeqRef.current, content });
  }, []);

  const handleDraftInsertApplied = useCallback(() => setDraftInsertRequest(null), []);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const send = useCallback(
    async (raw: string): Promise<boolean> => {
      const content = raw.trim();
      if (!content || sendingRef.current) return false;
      const now = new Date().toISOString();
      const body = buildScenarioAssistantRequest({
        scenarioId,
        projectId: project.id,
        requirementId,
        issueId: requirementIssueId,
        message: content,
        agentId,
        contextRefs: referencesRef.current,
      });

      const current = conversationsRef.current;
      const existing = activeIdRef.current
        ? current.find((conversation) => conversation.id === activeIdRef.current) ?? null
        : null;
      const userTurn: DocsScenarioTurn = {
        id: newDocsScenarioId("turn"),
        role: "user",
        content,
        createdAt: now,
        scenarioId,
        agentId,
        agentName,
      };
      let base: DocsScenarioConversation;
      let next: DocsScenarioConversation[];
      if (existing) {
        base = {
          ...existing,
          scenarioId,
          agentId,
          agentName,
          title: existing.title || conversationTitleFromMessage(content),
          turns: [...existing.turns, userTurn],
          updatedAt: now,
        };
        next = current.map((conversation) =>
          conversation.id === base.id ? base : conversation,
        );
      } else {
        base = {
          id: newDocsScenarioId("conversation"),
          scenarioId,
          agentId,
          agentName,
          title: conversationTitleFromMessage(content),
          turns: [userTurn],
          createdAt: now,
          updatedAt: now,
        };
        next = [base, ...current];
      }
      persist(next);
      activeIdRef.current = base.id;
      setActiveConversationId(base.id);

      sendingRef.current = true;
      setSending(true);
      setPendingSince(now);
      const abort = new AbortController();
      abortRef.current = abort;

      let assistantTurn: DocsScenarioTurn;
      try {
        const rawReply = await requestWorkbenchEndpoint(
          "/api/workbench/assistant",
          { method: "POST", body: JSON.stringify(body) },
          { signal: abort.signal },
        );
        const reply = parseScenarioAssistantReply(rawReply);
        assistantTurn = {
          id: newDocsScenarioId("turn"),
          role: "assistant",
          content: reply.available ? reply.text : "",
          ...(reply.available ? {} : { error: reply.reason }),
          createdAt: new Date().toISOString(),
          scenarioId,
          agentId,
          agentName,
        };
      } catch (error) {
        const aborted = error instanceof Error && error.name === "AbortError";
        const reason = aborted
          ? "已停止生成"
          : error instanceof Error && error.message
            ? error.message
            : String(error);
        assistantTurn = {
          id: newDocsScenarioId("turn"),
          role: "assistant",
          content: "",
          error: reason,
          createdAt: new Date().toISOString(),
          scenarioId,
          agentId,
          agentName,
        };
      } finally {
        sendingRef.current = false;
        setSending(false);
        setPendingSince(null);
        if (abortRef.current === abort) abortRef.current = null;
      }

      const latest = conversationsRef.current;
      const target = latest.find((conversation) => conversation.id === base.id);
      if (target) {
        persist(
          latest.map((conversation) =>
            conversation.id === base.id
              ? {
                  ...conversation,
                  turns: [...conversation.turns, assistantTurn],
                  updatedAt: assistantTurn.createdAt,
                }
              : conversation,
          ),
        );
      }
      return true;
    },
    [agentId, agentName, persist, project.id, requirementId, requirementIssueId, scenarioId],
  );

  const activeConversation = useMemo(
    () =>
      activeConversationId
        ? conversations.find((conversation) => conversation.id === activeConversationId) ?? null
        : null,
    [activeConversationId, conversations],
  );
  const turns = useMemo(() => activeConversation?.turns ?? [], [activeConversation]);

  const agent = useMemo(
    () => ({ id: agentId ?? "mika", name: agentName }) as unknown as Agent,
    [agentId, agentName],
  );

  const messages = useMemo<ChatMessage[]>(
    () =>
      turns.map((turn) => ({
        id: turn.id,
        chat_session_id: activeConversationId ?? "",
        role: turn.role,
        content: turn.error ? (turn.content ? `${turn.content}\n\n${turn.error}` : turn.error) : turn.content,
        task_id: null,
        created_at: turn.createdAt,
      })),
    [activeConversationId, turns],
  );

  const pendingTask = useMemo<ChatPendingTask | null>(
    () =>
      sending
        ? {
            task_id: "docs-scenario-pending",
            status: "running",
            created_at: pendingSince ?? new Date().toISOString(),
          }
        : null,
    [pendingSince, sending],
  );

  const controller = useMemo(() => {
    const fake: Record<string, unknown> = {
      wsId,
      user: undefined,
      agents: [],
      availableAgents: agentAvailable ? [agent] : [],
      agentsSettled: true,
      sessions: [],
      projects: [project],
      activeSessionId: activeConversationId,
      selectedAgentId: agentId,
      activeProjectId: project.id,
      projectContextUnsupported: false,
      isProjectUpdating: false,
      currentSession: null,
      isSessionArchived: false,
      isAgentArchived: false,
      isAgentAccessRevoked: false,
      isAgentRuntimeBound: agentAvailable,
      activeAgent: agent,
      slashSkills: [],
      noAgent: false,
      availability: undefined,
      messages,
      pendingTask,
      pendingTaskLoading: false,
      pendingTaskId: pendingTask?.task_id ?? null,
      showSkeleton: false,
      hasMessages: messages.length > 0,
      firstItemIndex: 0,
      hasOlderMessages: false,
      isFetchingOlderMessages: false,
      fetchOlderMessages: async () => {},
      restoreDraftRequest: null,
      handleRestoreDraftApplied: () => {},
      focusInputRequest,
      conversationStarterRequest: null,
      handleConversationStarterApplied: () => {},
      sendConversationStarter: () => {},
      draftInsertRequest,
      handleDraftInsertApplied,
      insertIntoDraft,
      handleSend: send,
      handleStop: stop,
      handleSendQueuedTaskNow: () => {},
      handleEditQueuedTask: () => {},
      handleRemoveQueuedTask: () => {},
      handleClearQueuedTasks: () => {},
      uploadEnabled: false,
      handleNewChat: startNewConversation,
      handleStartNewChat: startNewConversation,
      handleSelectAgent: () => {},
      handleSelectSession: () => {},
      handleProjectChange: () => {},
      advanceSelectionAfterArchive: () => ({ moved: false, targetSessionId: null, direction: null }),
      archiveSession: () => {},
      setActiveSession: () => {},
      setSelectedAgentId: () => {},
    };
    return fake as unknown as ChatController;
  }, [
    activeConversationId,
    agent,
    agentAvailable,
    agentId,
    draftInsertRequest,
    focusInputRequest,
    handleDraftInsertApplied,
    insertIntoDraft,
    messages,
    pendingTask,
    project,
    send,
    startNewConversation,
    stop,
    wsId,
  ]);

  return {
    conversations,
    activeConversationId,
    turns,
    sending,
    draftInsertRequest,
    handleDraftInsertApplied,
    focusInputRequest,
    insertIntoDraft,
    openConversation,
    startNewConversation,
    updateActiveScenario,
    updateActiveAgent,
    referenceConversationScenario,
    controller,
  };
}
