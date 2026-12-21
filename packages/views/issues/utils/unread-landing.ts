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
  if (!unread || unread.outcome === "manual") return null;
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

/** How long the unread highlight stays on before it clears itself. */
export const UNREAD_HIGHLIGHT_MS = 60_000;
/** The last stretch, where the badge and progress bar turn amber. */
export const UNREAD_HIGHLIGHT_WARN_MS = 10_000;

/** Remaining seconds shown on the countdown badge (whole seconds, rounded up). */
export function unreadCountdownSeconds(remainingMs: number): number {
  return Math.max(0, Math.ceil(remainingMs / 1000));
}
