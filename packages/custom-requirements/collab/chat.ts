/**
 * The workbench conversation's own comment format, and how the page reads it
 * back out of the issue's comment thread.
 *
 * A message is stored as an ordinary comment on the requirement issue, with
 * the platform's note prefix so that chatting never starts an agent run, and a
 * marker that says which side of the conversation it is. Both sides are
 * posted by the signed-in member, so the author alone cannot tell a question
 * from an answer — the marker does.
 *
 * The server reads the same markers (`server/internal/custom/workbench`), so
 * what the page shows and what the assistant sees can never disagree.
 */

/** Who said a message. */
export type ChatRole = "user" | "assistant";

/** The platform's prefix for a comment that must never trigger an agent run. */
const NOTE = "/note";

/**
 * The longest message the assistant endpoint accepts, counted in code points
 * — the same unit the server counts (`utf8.RuneCountInString`), so a message
 * the page lets through is never refused there.
 */
export const MESSAGE_RUNE_LIMIT = 4000;

/** How many code points a message holds; a surrogate pair counts once. */
export function runeCount(text: string): number {
  return [...text].length;
}

/** Whether the endpoint would refuse this message for its length. */
export function messageTooLong(text: string): boolean {
  return runeCount(text) > MESSAGE_RUNE_LIMIT;
}

/** The marker a workbench-chat comment carries; its `role` attribute is the side. */
const CHAT_MARKER = /<!--\s*(?:workbench:chat|analysis:session)\s+([^>]*?)\s*-->/;

/** Every machine marker the workbench writes; none of them is part of what a person wrote. */
const MACHINE_MARKERS =
  /<!--\s*(?:workbench:chat|analysis:session|analysis:decision|analysis:split-suggestions|collab:step|collab:accept|pipeline:gate|pipeline:artifact|collab:return|collab:return-resolved|collab:dispatch)\b[^>]*?-->/g;

/** One whole HTML comment: the shape every marker reader looks for. */
const HTML_COMMENT = /<!--[\s\S]*?-->/g;

const ROLE = /role=([^\s]+)/;

/**
 * Text the model wrote, with every HTML comment taken out. The flow's state is
 * read back from comments — by this page and by the server — so a marker quoted
 * in an answer must never survive into a comment: it would be read as a gate
 * decision, an acceptance or a step entry. An opener without a closer is spaced
 * out for the same reason.
 */
export function withoutMarkerComments(text: string): string {
  return text.replace(HTML_COMMENT, "").replace(/<!--/g, "< !--");
}

/**
 * The comment that carries one side of the conversation: the platform's note
 * prefix, the role marker, then the sentence itself. An answer is the model's
 * words, so its markers are neutralised before the comment is written.
 */
export function chatComment(role: ChatRole, text: string): string {
  const body = role === "assistant" ? withoutMarkerComments(text) : text;
  return `${NOTE} <!-- workbench:chat role=${role} -->\n${body}`;
}

/** The side a comment declares; null when it is not part of the conversation. */
export function chatRoleOf(content: string): ChatRole | null {
  const marker = CHAT_MARKER.exec(content);
  if (!marker) return null;
  const role = ROLE.exec(marker[1] ?? "")?.[1];
  return role === "user" || role === "assistant" ? role : null;
}

/** What a person wrote: the machine markers and the note prefix taken off. */
export function chatTextOf(content: string): string {
  return content
    .replace(MACHINE_MARKERS, "")
    .trim()
    .replace(/^\/note(?=\s|$)/i, "")
    .trim();
}
