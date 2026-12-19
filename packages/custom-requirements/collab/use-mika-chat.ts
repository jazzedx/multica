"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@multica/core/api";
import { upsertChatMessageToCaches } from "@multica/core/chat/message-cache";
import { chatKeys, pendingChatTaskOptions } from "@multica/core/chat/queries";
import type { ChatMessage } from "@multica/core/types";
import { COLLAB_COPY } from "./copy";
import {
  defaultStorage,
  mikaChatItems,
  mikaSessionStorageKey,
  mikaSessionTitle,
  mikaUnavailableReason,
  readStoredValue,
  writeStoredValue,
  type CollabStorage,
  type MikaChatItem,
} from "./mika-chat";
import { buildAnalysisRequest, latestAnalysis, type AnalysisFinding } from "./mika-analysis";

/**
 * Drives one requirement's Mika chat through the platform's real chat session
 * API: `POST /api/chat/sessions` with the workspace's Mika agent,
 * `GET/POST /api/chat/sessions/:id/messages`, and the global realtime channel
 * that writes `chat:message` / `chat:done` into the same query caches.
 *
 * No reply is produced or patched on the client. Until a session exists the
 * page shows its empty state; when Mika is missing or archived it says so and
 * offers no composer.
 */

export interface MikaAgentRef {
  id: string;
  archived?: boolean;
}

export interface MikaChatContext {
  identifier: string;
  title: string;
  description: string | null;
  projectId: string | null;
  /** Real workflow stage titles, sent with the analysis request as context. */
  stages: readonly { title: string }[];
}

export interface MikaChatModel {
  availability: "loading" | "ready" | "unavailable";
  unavailableReason: string | null;
  items: readonly MikaChatItem[];
  analysis: AnalysisFinding | null;
  historyLoading: boolean;
  historyError: string | null;
  pending: boolean;
  sending: boolean;
  sendError: string | null;
  onSend: (text: string) => void;
  onAnalyze: () => void;
}

export interface UseMikaChatInput {
  wsId: string;
  issueId: string;
  /** The workspace's Mika agent as read from the real agent list; null when absent. */
  agent: MikaAgentRef | null;
  agentsLoaded: boolean;
  context: MikaChatContext;
  storage?: CollabStorage | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : null;
}

export function useMikaChat({
  wsId,
  issueId,
  agent,
  agentsLoaded,
  context,
  storage: providedStorage,
}: UseMikaChatInput): MikaChatModel {
  const qc = useQueryClient();
  const storageRef = useRef<CollabStorage | null>(providedStorage === undefined ? defaultStorage() : providedStorage);
  const storage = storageRef.current;
  const sessionKey = mikaSessionStorageKey(wsId, issueId);

  const [sessionId, setSessionId] = useState<string | null>(() => readStoredValue(storage, sessionKey));
  const [sessionChecked, setSessionChecked] = useState(!readStoredValue(storage, sessionKey));
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const sendingRef = useRef(false);
  const sessionPromiseRef = useRef<Promise<string> | null>(null);
  const freshSessionsRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const contextRef = useRef(context);
  contextRef.current = context;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A stored session is trusted only while the platform still returns it; a
  // deleted or inaccessible session is forgotten so the first send starts a
  // new one instead of posting into a 404.
  useEffect(() => {
    if (!sessionId) {
      setSessionChecked(true);
      return;
    }
    if (freshSessionsRef.current.has(sessionId)) {
      setSessionChecked(true);
      return;
    }
    let alive = true;
    setSessionChecked(false);
    api
      .getChatSession(sessionId)
      .then(() => {
        if (alive) setSessionChecked(true);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        const status = errorStatus(error);
        if (status === 404 || status === 400 || status === 403) {
          writeStoredValue(storage, sessionKey, null);
          sessionIdRef.current = null;
          setSessionId(null);
        }
        setSessionChecked(true);
      });
    return () => {
      alive = false;
    };
  }, [sessionId, sessionKey, storage]);

  const messagesQuery = useQuery({
    queryKey: chatKeys.messages(sessionId ?? ""),
    queryFn: () => api.listChatMessages(sessionId as string),
    enabled: Boolean(sessionId) && sessionChecked,
    staleTime: Infinity,
    retry: false,
  });

  const pendingQuery = useQuery({
    ...pendingChatTaskOptions(sessionId ?? ""),
    enabled: Boolean(sessionId) && sessionChecked,
    retry: false,
  });

  const ensureSession = useCallback(async (): Promise<string> => {
    if (sessionIdRef.current) return sessionIdRef.current;
    if (!agent) throw new Error(COLLAB_COPY.mika.unavailable);
    if (sessionPromiseRef.current) return sessionPromiseRef.current;
    const promise = (async () => {
      const session = await api.createChatSession({
        agent_id: agent.id,
        title: mikaSessionTitle(contextRef.current),
        project_id: contextRef.current.projectId,
      });
      freshSessionsRef.current.add(session.id);
      writeStoredValue(storage, sessionKey, session.id);
      sessionIdRef.current = session.id;
      setSessionId(session.id);
      setSessionChecked(true);
      return session.id;
    })().finally(() => {
      sessionPromiseRef.current = null;
    });
    sessionPromiseRef.current = promise;
    return promise;
  }, [agent, sessionKey, storage]);

  const send = useCallback(
    async (raw: string): Promise<boolean> => {
      const text = raw.trim();
      if (!text || sendingRef.current) return false;
      if (!agent) {
        setSendError(mikaUnavailableReason({ hasMika: false }));
        return false;
      }
      if (agent.archived) {
        setSendError(COLLAB_COPY.mika.archived);
        return false;
      }
      sendingRef.current = true;
      setSending(true);
      setSendError(null);

      let sessionIdForSend: string;
      try {
        sessionIdForSend = await ensureSession();
      } catch (error) {
        if (mountedRef.current) {
          setSendError(`${COLLAB_COPY.mika.sessionFailed}${COLLAB_COPY.separator}${errorMessage(error)}`);
          setSending(false);
        }
        sendingRef.current = false;
        return false;
      }

      try {
        const result = await api.sendChatMessage(sessionIdForSend, text);
        const sent: ChatMessage = {
          id: result.message_id,
          chat_session_id: sessionIdForSend,
          role: "user",
          content: text,
          task_id: result.message_task_id ?? result.task_id,
          created_at: result.message_created_at ?? result.created_at,
        };
        upsertChatMessageToCaches(qc, sessionIdForSend, sent, { seedIfMissing: true });
        // Seed the pending head from the accepted send so the waiting state
        // shows immediately; the refetch and chat:done carry the authoritative row.
        qc.setQueryData(chatKeys.pendingTask(sessionIdForSend), {
          task_id: result.task_id,
          status: result.queued ? "queued" : "running",
          created_at: result.created_at,
          message_id: result.message_id,
          content: text,
        });
        qc.invalidateQueries({ queryKey: chatKeys.messages(sessionIdForSend) });
        qc.invalidateQueries({ queryKey: chatKeys.pendingTask(sessionIdForSend) });
        qc.invalidateQueries({ queryKey: chatKeys.sessions(wsId) });
        return true;
      } catch (error) {
        if (mountedRef.current) {
          setSendError(`${COLLAB_COPY.mika.sendFailed}${COLLAB_COPY.separator}${errorMessage(error)}`);
        }
        return false;
      } finally {
        sendingRef.current = false;
        if (mountedRef.current) setSending(false);
      }
    },
    [agent, ensureSession, qc, wsId],
  );

  const onSend = useCallback(
    (text: string) => {
      void send(text);
    },
    [send],
  );

  const onAnalyze = useCallback(() => {
    const contextNow = contextRef.current;
    const prompt = buildAnalysisRequest({
      identifier: contextNow.identifier,
      title: contextNow.title,
      description: contextNow.description,
      stages: contextNow.stages,
    });
    void send(prompt);
  }, [send]);

  const rawMessages = useMemo(() => messagesQuery.data ?? [], [messagesQuery.data]);
  const items = useMemo(() => mikaChatItems(rawMessages), [rawMessages]);
  const analysis = useMemo(() => latestAnalysis(rawMessages), [rawMessages]);

  const unavailableReason = agent
    ? mikaUnavailableReason({ hasMika: true, archived: agent.archived })
    : agentsLoaded
      ? mikaUnavailableReason({ hasMika: false })
      : null;
  const availability: MikaChatModel["availability"] = agent && !agent.archived
    ? "ready"
    : agentsLoaded
      ? "unavailable"
      : "loading";

  const historyError = messagesQuery.error
    ? `${COLLAB_COPY.mika.loadFailed}${COLLAB_COPY.separator}${errorMessage(messagesQuery.error)}`
    : null;

  return {
    availability,
    unavailableReason,
    items,
    analysis,
    historyLoading: Boolean(sessionId) && (!sessionChecked || messagesQuery.isLoading),
    historyError,
    pending: Boolean(pendingQuery.data?.task_id),
    sending,
    sendError,
    onSend,
    onAnalyze,
  };
}
