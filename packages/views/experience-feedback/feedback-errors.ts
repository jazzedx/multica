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

/** Mirrors the server's cap on images attached to one feedback comment. */
export const FEEDBACK_COMMENT_MAX_IMAGES = 9;
/** Mirrors the server's per-image size cap for a feedback comment. */
export const FEEDBACK_COMMENT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const FEEDBACK_COMMENT_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
]);
const FEEDBACK_COMMENT_IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "avif",
]);

/** Whether a picked, pasted or dropped file is an image a comment accepts. */
export function isFeedbackCommentImage(file: { type: string; name: string }): boolean {
  const type = file.type.toLowerCase().split(";", 1)[0]?.trim() ?? "";
  if (type) return FEEDBACK_COMMENT_IMAGE_TYPES.has(type);
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  return FEEDBACK_COMMENT_IMAGE_EXTENSIONS.has(ext);
}
