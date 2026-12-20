import { ApiError } from "@multica/core/api";

/**
 * Toast text for a failed feedback write. A 409 means the feedback moved
 * under the user (someone else changed it, or its state no longer allows the
 * action), which deserves its own message; everything else gets the
 * action's generic failure text. Classified by HTTP status, never by the
 * server's message text.
 */
export function feedbackWriteErrorMessage(
  err: unknown,
  messages: { fallback: string; conflict: string },
): string {
  return err instanceof ApiError && err.status === 409 ? messages.conflict : messages.fallback;
}

/** Mirrors the server's cap on attachment_ids when creating a feedback. */
export const FEEDBACK_MAX_CREATE_ATTACHMENTS = 50;
