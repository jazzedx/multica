import { artifactHeaderTitle } from "./docs-artifact-panel-model";
import {
  conversationTitleFromMessage,
  findDocsScenario,
  type DocsScenarioId,
} from "./scenario-model";

/**
 * Pure derivation for scenario artifacts of the docs workbench chat shell.
 * PRD / split scenarios keep their stage-doc artifacts; spec / research /
 * meeting render the latest usable assistant reply of the bound shared chat
 * session as a session-level document (no gates, no PRD fallback).
 */

export type ScenarioTranscriptMessage = {
  id?: string;
  role: "user" | "assistant";
  content: string;
  failure_reason?: string | null;
  message_kind?: string | null;
};

export type ScenarioArtifactKind =
  | "requirement-prd"
  | "requirement-split"
  | "session-document";

export function scenarioArtifactKind(scenarioId: DocsScenarioId): ScenarioArtifactKind {
  if (scenarioId === "prd") return "requirement-prd";
  if (scenarioId === "split") return "requirement-split";
  return "session-document";
}

/**
 * Slice the messages that belong to the current scenario: keep everything
 * after the binding's anchor message; fall back to the full loaded window
 * when the anchor is not present (paged out).
 */
export function visibleScenarioMessages(
  messages: readonly ScenarioTranscriptMessage[],
  sinceMessageId: string | null | undefined,
): readonly ScenarioTranscriptMessage[] {
  if (!sinceMessageId) return messages;
  const anchor = messages.findIndex((message) => message.id === sinceMessageId);
  if (anchor < 0) return messages;
  return messages.slice(anchor + 1);
}

export type ScenarioReplyState =
  | { kind: "ready"; content: string; messageId: string | null }
  | { kind: "failed"; reason: string | null; messageId: string | null }
  | { kind: "empty" };

const SKIPPED_MESSAGE_KINDS = new Set([
  "no_response",
  "onboarding_kickoff",
  "onboarding_opening",
  "wakeup",
]);

/** Scans backwards for the latest usable assistant reply of the scenario. */
export function latestScenarioReplyState(
  messages: readonly ScenarioTranscriptMessage[],
): ScenarioReplyState {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "assistant") continue;
    const messageId = message.id ?? null;
    const failure = message.failure_reason?.trim();
    if (failure) return { kind: "failed", reason: failure, messageId };
    if (message.message_kind && SKIPPED_MESSAGE_KINDS.has(message.message_kind)) continue;
    const content = message.content.trim();
    if (!content) continue;
    return { kind: "ready", content, messageId };
  }
  return { kind: "empty" };
}

export function firstUserMessage(
  messages: readonly ScenarioTranscriptMessage[],
): string | null {
  for (const message of messages) {
    if (message.role !== "user") continue;
    const content = message.content.trim();
    if (content) return content;
  }
  return null;
}

export function lastUserMessage(
  messages: readonly ScenarioTranscriptMessage[],
): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "user") continue;
    const content = message.content.trim();
    if (content) return content;
  }
  return null;
}

export function scenarioArtifactTopic(input: {
  sessionTitle?: string | null;
  messages: readonly ScenarioTranscriptMessage[];
}): string | null {
  const title = input.sessionTitle?.trim();
  if (title) return title;
  const first = firstUserMessage(input.messages);
  if (!first) return null;
  const topic = conversationTitleFromMessage(first);
  return topic || null;
}

export function scenarioArtifactTitle(input: {
  scenarioId: DocsScenarioId;
  requirementTitle?: string | null;
  sessionTitle?: string | null;
  messages?: readonly ScenarioTranscriptMessage[];
}): string {
  const scenario = findDocsScenario(input.scenarioId);
  if (input.scenarioId === "prd" || input.scenarioId === "split") {
    return artifactHeaderTitle(scenario.artifactName, input.requirementTitle ?? "");
  }
  const topic = scenarioArtifactTopic({
    sessionTitle: input.sessionTitle,
    messages: input.messages ?? [],
  });
  return topic ? `${scenario.artifactName} · ${topic}` : scenario.artifactName;
}

export interface ScenarioDocumentArtifact {
  scenarioId: DocsScenarioId;
  artifactName: string;
  topic: string | null;
  title: string;
  reply: ScenarioReplyState;
}

/**
 * Transcript state wins once loaded; before the transcript refetch catches up,
 * a matching latest reply of the same scenario + session fills the gap.
 */
export function resolveScenarioDocumentReply(input: {
  scenarioId: DocsScenarioId;
  activeSessionId: string | null;
  messages: readonly ScenarioTranscriptMessage[];
  latestReply: { scenarioId: DocsScenarioId; sessionId: string; text: string } | null;
}): ScenarioReplyState {
  const transcript = latestScenarioReplyState(input.messages);
  if (transcript.kind !== "empty") return transcript;
  const latest = input.latestReply;
  if (
    latest &&
    latest.scenarioId === input.scenarioId &&
    latest.sessionId &&
    latest.sessionId === input.activeSessionId
  ) {
    const content = latest.text.trim();
    if (content) return { kind: "ready", content, messageId: null };
  }
  return { kind: "empty" };
}

export function buildScenarioDocumentArtifact(input: {
  scenarioId: DocsScenarioId;
  messages: readonly ScenarioTranscriptMessage[];
  sessionTitle?: string | null;
  latestReply?: { scenarioId: DocsScenarioId; sessionId: string; text: string } | null;
  activeSessionId?: string | null;
}): ScenarioDocumentArtifact {
  const scenario = findDocsScenario(input.scenarioId);
  const sessionTitle = input.sessionTitle ?? null;
  const topic = scenarioArtifactTopic({ sessionTitle, messages: input.messages });
  const title = scenarioArtifactTitle({
    scenarioId: input.scenarioId,
    sessionTitle,
    messages: input.messages,
  });
  const reply = resolveScenarioDocumentReply({
    scenarioId: input.scenarioId,
    activeSessionId: input.activeSessionId ?? null,
    messages: input.messages,
    latestReply: input.latestReply ?? null,
  });
  return {
    scenarioId: input.scenarioId,
    artifactName: scenario.artifactName,
    topic,
    title,
    reply,
  };
}

/**
 * Retry content: the latest send attempt of the same scenario + session wins,
 * then the latest user message in the scenario's visible transcript.
 */
export function scenarioRetryContent(input: {
  scenarioId: DocsScenarioId;
  activeSessionId: string | null;
  lastAttempt: { scenarioId: DocsScenarioId; content: string; sessionId: string | null } | null;
  messages: readonly ScenarioTranscriptMessage[];
}): string | null {
  const attempt = input.lastAttempt;
  if (
    attempt &&
    attempt.scenarioId === input.scenarioId &&
    (attempt.sessionId ?? null) === (input.activeSessionId ?? null)
  ) {
    const content = attempt.content.trim();
    if (content) return content;
  }
  const last = lastUserMessage(input.messages);
  return last ? last.trim() || null : null;
}
