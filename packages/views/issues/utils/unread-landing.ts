import type { IssueUnread, TimelineEntry } from "@multica/core/types";
import { isDeletedComment } from "@multica/core/issues/comment-deletion";

/**
 * Where an unread issue opens (VTX-242): the first unread content the mark's
 * run left, not the last result it posted. Runs leave one or more comments
 * (source_task_id), sometimes in several threads; the earliest one is the
 * unread start. A run that left nothing to read opens on its own run block.
 * A manual mark (no run, no comment) has no unread content.
 */
export interface UnreadLanding {
  /** Comment or task id the timeline opens on. */
  targetId: string;
  /** True when the target is a comment (not a bare run block). */
  targetIsComment: boolean;
  /** Ids of the comments (or the run's task id) to keep highlighted. */
  highlightIds: ReadonlySet<string>;
  /** How many unread updates the divider announces. */
  count: number;
  /** Task id of the unread run, when the mark carries one. */
  taskId: string | null;
}

export function resolveUnreadLanding(
  timeline: readonly TimelineEntry[],
  unread: IssueUnread | null | undefined,
): UnreadLanding | null {
  if (!hasUnreadContent(unread)) return null;
  const taskId = unread.task_id ?? null;
  if (taskId) {
    const produced = timeline
      .filter((entry) => entry.type === "comment" && entry.source_task_id === taskId && !isDeletedComment(entry))
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    if (produced.length > 0) {
      const first = produced[0]!;
      return {
        targetId: first.id,
        targetIsComment: true,
        highlightIds: new Set(produced.map((entry) => entry.id)),
        count: produced.length,
        taskId,
      };
    }
    return {
      targetId: taskId,
      targetIsComment: false,
      highlightIds: new Set([taskId]),
      count: 1,
      taskId,
    };
  }
  if (unread.comment_id) {
    const found = timeline.find(
      (entry) => entry.id === unread.comment_id && entry.type === "comment" && !isDeletedComment(entry),
    );
    if (!found) return null;
    return {
      targetId: found.id,
      targetIsComment: true,
      highlightIds: new Set([found.id]),
      count: 1,
      taskId: null,
    };
  }
  return null;
}

/** Whether the mark names a run or comment to read; a manual mark does not. */
export function hasUnreadContent(unread: IssueUnread | null | undefined): unread is IssueUnread {
  return !!unread && unread.outcome !== "manual" && !!(unread.task_id || unread.comment_id);
}

/** A comment (or run) the page was asked to open at. */
export interface IssueLandingLink {
  /** Comment or task id. */
  id: string;
  /** Asked for on the page itself ("Show in comments" of a deliverable). */
  jump?: boolean;
  /** Already landed before this visit, so returning is not a fresh request. */
  revisited?: boolean;
  /** The loaded timeline has nothing under this id. */
  missing?: boolean;
}

export interface IssueLanding {
  source: "link" | "unread" | null;
  /** Null while an unread landing waits for the timeline. */
  targetId: string | null;
}

/**
 * What an issue opens at (VTX-242). A place the reader asked for wins over the
 * unread run. A link that only names the unread mark itself (its run, or the
 * run's last result) opens at the unread start instead; links to the run's
 * other comments are places of their own.
 */
export function chooseIssueLanding({
  mark,
  link,
  unread,
}: {
  /** The mark the issue had when it was opened. */
  mark: IssueUnread | null;
  link: IssueLandingLink | null;
  /** `resolveUnreadLanding`'s answer; undefined until the timeline has loaded. */
  unread: UnreadLanding | null | undefined;
}): IssueLanding {
  const linkLanding: IssueLanding = link ? { source: "link", targetId: link.id } : { source: null, targetId: null };
  if (link?.jump || !hasUnreadContent(mark)) return linkLanding;
  const namesMark = !!link && (link.id === mark.comment_id || link.id === mark.task_id);
  if (link && !namesMark && !link.revisited && !link.missing) return linkLanding;
  if (unread === undefined) return { source: "unread", targetId: null };
  return unread ? { source: "unread", targetId: unread.targetId } : linkLanding;
}

/** How long the unread highlight stays on before it clears itself. */
export const UNREAD_HIGHLIGHT_MS = 60_000;
/** The last stretch, where the badge and progress bar turn amber. */
export const UNREAD_HIGHLIGHT_WARN_MS = 10_000;

/** Remaining seconds shown on the countdown badge (whole seconds, rounded up). */
export function unreadCountdownSeconds(remainingMs: number): number {
  return Math.max(0, Math.ceil(remainingMs / 1000));
}
