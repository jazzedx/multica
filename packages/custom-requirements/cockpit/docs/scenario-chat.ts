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
import { DOCS_COPY } from "./copy";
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
  /** 写入会话场景绑定后回调（用于刷新侧栏标注与当前绑定视图）。 */
  onScenarioBound?: () => void;
  /** 「其他」分类会话：发送前拦截，不建会话/不写绑定/不调助手。 */
  otherSession?: boolean;
}

export interface ScenarioChatSuggestions {
  /** Structured suggestions of the latest available scenario reply. */
  suggestions: AnalysisAssistantSuggestion;
  /** Requirement (issue UUID) the reply was produced for. */
  requirementIssueId: string | null;
}

export interface ScenarioChatLatestReply {
  scenarioId: DocsScenarioId;
  sessionId: string;
  text: string;
  /** 递增序号，标识最近一次成功回复。 */
  nonce: number;
}

export interface ScenarioChatAttempt {
  scenarioId: DocsScenarioId;
  content: string;
  /** 发送所属会话；建会话前失败为 null。 */
  sessionId: string | null;
}

export interface ScenarioChatState {
  sending: boolean;
  /** Last unavailable reason from the assistant, cleared on the next send. */
  unavailableReason: string | null;
  /** Latest structured suggestions (e.g. `splitSuggestions`) of the scenario. */
  suggestions: ScenarioChatSuggestions | null;
  /** Latest successful reply (for the short window before the transcript refetch settles). */
  latestReply: ScenarioChatLatestReply | null;
  /** Latest send attempt, kept across failures so the artifact panel can retry it. */
  lastAttempt: ScenarioChatAttempt | null;
  send: (content: string) => Promise<boolean>;
  /** Resend the latest failed attempt (or the given content) under the current scenario. */
  retry: (content?: string) => Promise<boolean>;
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
  const [latestReply, setLatestReply] = useState<ScenarioChatLatestReply | null>(null);
  const [lastAttempt, setLastAttempt] = useState<ScenarioChatAttempt | null>(null);
  const sendingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const latestReplyNonceRef = useRef(0);
  const lastAttemptRef = useRef<ScenarioChatAttempt | null>(null);
  const referencesRef = useRef<readonly string[]>(input.references);
  referencesRef.current = input.references;
  const deliverableContextRefsRef = useRef<readonly string[]>(
    input.deliverableContextRefs ?? [],
  );
  deliverableContextRefsRef.current = input.deliverableContextRefs ?? [];
  const onScenarioBoundRef = useRef(input.onScenarioBound);
  onScenarioBoundRef.current = input.onScenarioBound;

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const send = useCallback(
    async (raw: string): Promise<boolean> => {
      const content = raw.trim();
      if (!content || sendingRef.current) return false;
      if (input.otherSession) {
        setUnavailableReason(DOCS_COPY.otherSession.sendBlocked);
        return false;
      }

      // An open shared session keeps its bound agent: the request omits
      // agentId and the server derives the session's agent, so a stale or
      // not-yet-loaded picker state can never disagree with the session. A
      // brand new chat uses the scenario's stored agent (or the default).
      const existingSessionId = controller.activeSessionId;
      const attempt: ScenarioChatAttempt = {
        scenarioId,
        content,
        sessionId: existingSessionId,
      };
      lastAttemptRef.current = attempt;
      setLastAttempt(attempt);
      setUnavailableReason(null);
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
          const boundAttempt: ScenarioChatAttempt = {
            ...attempt,
            sessionId: usedSessionId,
          };
          lastAttemptRef.current = boundAttempt;
          setLastAttempt(boundAttempt);
          // Bind the scenario before activating the session so the shell never
          // renders the just-created session as 「其他」 for a frame.
          writeSessionDocsScenario(wsId, project.id, sessionId, scenarioId);
          onScenarioBoundRef.current?.();
          useChatStore.getState().setActiveSession(sessionId);
          await queryClient.invalidateQueries({ queryKey: chatKeys.sessions(wsId) });
        } else {
          writeSessionDocsScenario(wsId, project.id, sessionId, scenarioId);
          onScenarioBoundRef.current?.();
        }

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
        if (!reply.available) {
          setUnavailableReason(reply.reason);
        } else if (usedSessionId) {
          latestReplyNonceRef.current += 1;
          setLatestReply({
            scenarioId,
            sessionId: usedSessionId,
            text: reply.text,
            nonce: latestReplyNonceRef.current,
          });
        }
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
      input.otherSession,
      queryClient,
    ],
  );

  const retry = useCallback(
    (content?: string): Promise<boolean> => {
      const target = (content ?? lastAttemptRef.current?.content ?? "").trim();
      if (!target) return Promise.resolve(false);
      return send(target);
    },
    [send],
  );

  return {
    sending,
    unavailableReason,
    suggestions,
    latestReply,
    lastAttempt,
    send,
    retry,
    stop,
  };
}
