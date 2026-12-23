import { requestWorkbenchEndpoint } from "../workbench-async";

/**
 * The requirement workbench assistant endpoint's client side: one API method
 * and the validation of what comes back.
 *
 * The endpoint fixes the prompt and the model server-side, so the client only
 * says which requirement it is asking about, which step the reader has
 * selected and the question itself. Everything else — the requirement body,
 * uploaded material names, the main chain, the selected step's blocks, recent
 * comments and the conversation history — is read by the server.
 */

const ENDPOINT = "/api/workbench/assistant";

const UNUSABLE_REASON = "助手返回的内容无法识别";

export type AssistantReply =
  | { available: true; reply: string }
  | { available: false; reason: string };

/**
 * Validates one response. An unavailable answer carries its reason; a response
 * that carries no usable answer at all reads as unavailable, so the chat falls
 * back to the comment thread instead of rendering an empty bubble.
 */
export function parseAssistantReply(data: unknown): AssistantReply {
  if (typeof data !== "object" || data === null) {
    return { available: false, reason: UNUSABLE_REASON };
  }
  const record = data as Record<string, unknown>;
  if (record.available !== true) {
    const reason = typeof record.reason === "string" ? record.reason.trim() : "";
    return { available: false, reason: reason || UNUSABLE_REASON };
  }
  const reply = typeof record.reply === "string" ? record.reply.trim() : "";
  if (reply === "") return { available: false, reason: UNUSABLE_REASON };
  return { available: true, reply };
}

/**
 * Asks the workbench assistant one question about a requirement issue.
 *
 * A non-2xx answer rejects with the API client's `ApiError`, so a 403 from a
 * caller who is not a member of the workspace stays distinguishable from an
 * assistant that is merely unavailable.
 */
export async function askWorkbenchAssistant(input: {
  issueId: string;
  /** The step the reader has selected; null when nothing is selected. */
  stageId: string | null;
  message: string;
  /** The selected agent; omitted when the reader has not picked one. */
  agentId?: string | null;
  signal?: AbortSignal;
}): Promise<AssistantReply> {
  const agentId = typeof input.agentId === "string" ? input.agentId.trim() : "";
  const raw = await requestWorkbenchEndpoint(
    ENDPOINT,
    {
      method: "POST",
      body: JSON.stringify({
        issueId: input.issueId,
        stageId: input.stageId ?? "",
        message: input.message,
        ...(agentId ? { agentId } : {}),
      }),
    },
    { signal: input.signal },
  );
  return parseAssistantReply(raw);
}
