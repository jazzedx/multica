"use client";

import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { useChatStore } from "@multica/core/chat";
import { chatKeys } from "@multica/core/chat/queries";
import type { Project } from "@multica/core/types";
import type { ChatController } from "../../pipeline-console/chat-surface";
import { requestWorkbenchEndpoint } from "../../workbench-async";
import { parseAnalysisAssistantReply, type AnalysisAssistantSuggestion } from "./analysis-model";
import {
  buildScenarioAssistantRequest,
  conversationTitleFromMessage,
  parseScenarioAssistantReply,
  writeSessionDocsScenario,
  type DocsScenarioId,
} from "./scenario-model";

export interface ScenarioChatInput {
  wsId: string;
  project: Project;
  /** Shared workspace-chat controller the docs shell renders with. */
  controller: ChatController;
  scenarioId: DocsScenarioId;
  requirementId?: string | null;
  /** Underlying issue UUID the assistant request needs alongside the display id. */
  requirementIssueId?: string | null;
  /** Agent the scenario stores (used when a new shared chat session is created). */
  scenarioAgentId: string | null;
  /** Concrete agent UUID to create a new session with (default agent fallback). */
  newSessionAgentId: string | null;
  agentAvailable: boolean;
  references: readonly string[];
  /** One-shot context refs carried by the first send (e.g. confirmed requirements). */
  deliverableContextRefs?: readonly string[];
}

export interface ScenarioChatSuggestions {
  /** Structured suggestions of the latest available scenario reply. */
  suggestions: AnalysisAssistantSuggestion;
  /** Requirement (issue UUID) the reply was produced for. */
  requirementIssueId: string | null;
}

export interface ScenarioChatState {
  sending: boolean;
  /** Last unavailable reason from the assistant, cleared on the next send. */
  unavailableReason: string | null;
  /** Latest structured suggestions (e.g. `splitSuggestions`) of the scenario. */
  suggestions: ScenarioChatSuggestions | null;
  send: (content: string) => Promise<boolean>;
  stop: () => void;
}

/**
 * VTX-339 scenario send over the shared chat session chain: the docs chat
 * shell keeps using the workspace chat session (shared rail, shared
 * transcript) and each message is routed through the existing
 * `/api/workbench/assistant` scenario capability, linked to that session via
 * `chatSessionId` so the server writes both turns into the shared transcript.
 */
export function useScenarioChat(input: ScenarioChatInput): ScenarioChatState {
  const { wsId, project, controller, scenarioId, requirementIssueId, requirementId } = input;
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<ScenarioChatSuggestions | null>(null);
  const sendingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const referencesRef = useRef<readonly string[]>(input.references);
  referencesRef.current = input.references;
  const deliverableContextRefsRef = useRef<readonly string[]>(
    input.deliverableContextRefs ?? [],
  );
  deliverableContextRefsRef.current = input.deliverableContextRefs ?? [];

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const send = useCallback(
    async (raw: string): Promise<boolean> => {
      const content = raw.trim();
      if (!content || sendingRef.current) return false;

      // An open shared session keeps its bound agent: the request omits
      // agentId and the server derives the session's agent, so a stale or
      // not-yet-loaded picker state can never disagree with the session. A
      // brand new chat uses the scenario's stored agent (or the default).
      const existingSessionId = controller.activeSessionId;
      const sessionAgentId = existingSessionId
        ? controller.activeAgent?.id ?? null
        : input.scenarioAgentId ?? input.newSessionAgentId;
      if (!sessionAgentId) {
        setUnavailableReason(
          existingSessionId
            ? "当前会话的智能体不可用，请新开会话后重试"
            : "没有可用的智能体，无法发送",
        );
        return false;
      }
      if (!existingSessionId && !input.agentAvailable) {
        setUnavailableReason("当前智能体不可用，请更换或切回 Mika 后重试");
        return false;
      }

      sendingRef.current = true;
      setSending(true);
      setUnavailableReason(null);
      const abortController = new AbortController();
      abortRef.current = abortController;

      let usedSessionId = existingSessionId;
      try {
        let sessionId = existingSessionId;
        if (!sessionId) {
          const created = await api.createChatSession(
            {
              agent_id: sessionAgentId,
              project_id: project.id,
              title: conversationTitleFromMessage(content),
            },
            { workspaceId: wsId },
          );
          sessionId = created.id;
          usedSessionId = sessionId;
          useChatStore.getState().setActiveSession(sessionId);
          await queryClient.invalidateQueries({ queryKey: chatKeys.sessions(wsId) });
        }
        writeSessionDocsScenario(wsId, project.id, sessionId, scenarioId);

        const body = buildScenarioAssistantRequest({
          scenarioId,
          projectId: project.id,
          requirementId,
          issueId: requirementIssueId,
          message: content,
          // The server validates agentId against the session; only a brand new
          // session carries an explicit choice.
          agentId: existingSessionId ? null : sessionAgentId,
          chatSessionId: sessionId,
          contextRefs: [...referencesRef.current, ...deliverableContextRefsRef.current],
        });
        const rawReply = await requestWorkbenchEndpoint(
          "/api/workbench/assistant",
          { method: "POST", body: JSON.stringify(body) },
          {
            signal: abortController.signal,
            onPhase: (phase) => {
              // The server records the user turn as soon as the task is
              // enqueued; refresh the shared transcript so it shows while the
              // assistant is still working.
              if (phase === "pending" && usedSessionId) {
                void queryClient.invalidateQueries({
                  queryKey: chatKeys.messages(usedSessionId),
                });
              }
            },
          },
        );
        const reply = parseScenarioAssistantReply(rawReply);
        if (!reply.available) setUnavailableReason(reply.reason);
        const analysisReply = parseAnalysisAssistantReply(rawReply);
        if (analysisReply.available) {
          setSuggestions({
            suggestions: analysisReply.suggestions,
            requirementIssueId: requirementIssueId ?? null,
          });
        }
        return reply.available;
      } catch (error) {
        if (!(error instanceof Error && error.name === "AbortError")) {
          setUnavailableReason(
            error instanceof Error && error.message ? error.message : "助手请求失败，请稍后重试",
          );
        }
        return false;
      } finally {
        await Promise.all([
          ...(usedSessionId
            ? [
                queryClient.invalidateQueries({
                  queryKey: chatKeys.messagesPage(usedSessionId),
                }),
                queryClient.invalidateQueries({ queryKey: chatKeys.messages(usedSessionId) }),
              ]
            : []),
          queryClient.invalidateQueries({ queryKey: chatKeys.sessions(wsId) }),
        ]).catch(() => undefined);
        sendingRef.current = false;
        setSending(false);
        abortRef.current = null;
      }
    },
    [
      wsId,
      project.id,
      controller,
      scenarioId,
      requirementId,
      requirementIssueId,
      input.agentAvailable,
      input.scenarioAgentId,
      input.newSessionAgentId,
      queryClient,
    ],
  );

  return { sending, unavailableReason, suggestions, send, stop };
}
