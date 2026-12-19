import type { ChatMessage } from "@multica/core/types";
import { COLLAB_COPY } from "./copy";
import { stripAnalysisPackages } from "./mika-analysis";

/**
 * Small, pure helpers for the workbench's Mika chat surface. The session is a
 * real platform chat session with the workspace's Mika agent; these helpers
 * only decide storage keys and how a persisted message is shown.
 */

export type MikaChatRole = "user" | "assistant";

/** One row the chat renders; `analysis` blocks are shown as the package card. */
export interface MikaChatItem {
  id: string;
  role: MikaChatRole;
  text: string;
  /** `HH:mm` trimmed from the server timestamp, or null when absent. */
  at: string | null;
}

export interface CollabStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The browser's localStorage when there is one; null in SSR and tests with no storage. */
export function defaultStorage(): CollabStorage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readStoredValue(storage: CollabStorage | null, key: string): string | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(key);
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

export function writeStoredValue(storage: CollabStorage | null, key: string, value: string | null): void {
  if (!storage) return;
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // Storage is a convenience: a full or blocked store must not break the page.
  }
}

/** Where this requirement's Mika chat session id is kept between visits. */
export function mikaSessionStorageKey(wsId: string, issueId: string): string {
  return `multica.collab.mika.session.${wsId}.${issueId}`;
}

/** Where the confirmed analysis fingerprint is kept, so a reload keeps the confirmation. */
export function analysisConfirmStorageKey(wsId: string, issueId: string): string {
  return `multica.collab.mika.confirmed.${wsId}.${issueId}`;
}

/** The title given to a requirement's Mika chat session. */
export function mikaSessionTitle(issue: { identifier: string; title: string }): string {
  return `${COLLAB_COPY.mika.sessionTitle} · ${issue.identifier} ${issue.title}`.trim();
}

function clockOf(createdAt: string | null | undefined): string | null {
  if (!createdAt || createdAt.length < 16) return null;
  const clock = createdAt.slice(11, 16);
  return /^\d{2}:\d{2}$/.test(clock) ? clock : null;
}

/** Whether a persisted chat row is the kind a person should read in this conversation. */
export function isVisibleMikaMessage(message: Pick<ChatMessage, "role" | "message_kind">): boolean {
  if (message.role !== "user" && message.role !== "assistant") return false;
  return message.message_kind !== "onboarding_kickoff" && message.message_kind !== "wakeup";
}

/** Maps one platform chat message to the row the panel renders. */
export function toMikaChatItem(message: ChatMessage): MikaChatItem | null {
  if (!isVisibleMikaMessage(message)) return null;
  const content = message.content ?? "";
  const text = message.role === "assistant" ? stripAnalysisPackages(content) : content.trim();
  if (!text && message.message_kind !== "no_response") {
    // An empty assistant turn still exists, but without a package there is
    // nothing a person can read; keep a placeholder only when the server
    // explicitly reported a no-response turn.
    if (!content.trim()) return null;
  }
  return {
    id: message.id,
    role: message.role,
    text,
    at: clockOf(message.created_at),
  };
}

/** The visible conversation rows, oldest first. */
export function mikaChatItems(messages: readonly ChatMessage[]): MikaChatItem[] {
  const items: MikaChatItem[] = [];
  for (const message of messages) {
    const item = toMikaChatItem(message);
    if (item) items.push(item);
  }
  return items;
}

/** The empty-state text for a workspace whose Mika cannot be used. */
export function mikaUnavailableReason(input: {
  hasMika: boolean;
  archived?: boolean;
}): string | null {
  if (!input.hasMika) return COLLAB_COPY.mika.missing;
  if (input.archived) return COLLAB_COPY.mika.archived;
  return null;
}
