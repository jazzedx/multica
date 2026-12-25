/**
 * Drop fenced code blocks and inline code spans before scanning for mentions.
 * Mirrors the server's mention parser, which ignores code samples that only
 * document the `mention://` syntax.
 */
function stripCode(markdown: string): string {
  return markdown
    .replace(/^ {0,3}(```+|~~~+)[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|$)/gm, " ")
    .replace(/`[^`\n]*`/g, " ");
}

// Same mention link shape the renderer accepts: [@Label](mention://type/id).
// The id is not restricted to UUID hex here — the filter should still work for
// mentions to non-UUID ids (and keeps rendering and filtering in agreement).
const MENTION_LINK_RE = /(?<!\\)\[@?([^\]]+)\]\(mention:\/\/(member|agent|squad|all)\/([^)]+)\)/g;

/**
 * Whether a comment body mentions the given member (or broadcasts to everyone
 * with `@all`, or names a squad the member belongs to). Same semantics as the
 * inbox "mentioned" notification, extended to squads for the "related to me"
 * timeline filter.
 */
export function contentMentionsUser(
  content: string | null | undefined,
  userId: string | null | undefined,
  involvedSquadIds?: ReadonlySet<string> | readonly string[],
): boolean {
  if (!content || !userId) return false;
  const squadIds = involvedSquadIds
    ? involvedSquadIds instanceof Set
      ? involvedSquadIds
      : new Set(involvedSquadIds)
    : null;
  const stripped = stripCode(content);
  for (const match of stripped.matchAll(MENTION_LINK_RE)) {
    const type = match[2];
    const id = match[3];
    if (!type || !id) continue;
    if (type === "member" && id === userId) return true;
    if (type === "all" && id === "all") return true;
    if (type === "squad" && !!squadIds && squadIds.has(id)) return true;
  }
  return false;
}
