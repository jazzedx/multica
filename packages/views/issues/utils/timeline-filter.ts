import type { TimelineEntry } from "@multica/core/types";
import { contentMentionsUser } from "./mention-filter";

/**
 * Timeline type filter. `activity` keeps the existing compact activity stream;
 * the others partition the unified timeline by who produced the row.
 */
export type TimelineFilter = "all" | "comments" | "agent" | "system" | "activity";

/** Minimal shape of a timeline row that this module classifies. */
export type FilterableTimelineItem =
  | { kind: "comment" | "resolved-bar"; id: string; entry: TimelineEntry }
  | { kind: "run"; id: string; entry?: TimelineEntry }
  | { kind: "activity-group"; id: string; events: readonly unknown[] };

/** Platform-generated rows: activity events, quiet runs, and system comments. */
export function isSystemTimelineItem(item: FilterableTimelineItem): boolean {
  if (item.kind === "activity-group") return true;
  const entry = item.entry;
  if (!entry) return false;
  return entry.actor_type === "system" || entry.comment_type === "system";
}

/** Agent-authored reports: agent comments and agent run cards. */
export function isAgentReportItem(item: FilterableTimelineItem): boolean {
  if (isSystemTimelineItem(item)) return false;
  if (item.kind === "run") return true;
  if (item.kind === "comment" || item.kind === "resolved-bar") {
    return item.entry.actor_type === "agent";
  }
  return false;
}

/** Human comments (including replies hosted under a thread root). */
export function isHumanCommentItem(item: FilterableTimelineItem): boolean {
  if (item.kind !== "comment" && item.kind !== "resolved-bar") return false;
  return !isSystemTimelineItem(item) && !isAgentReportItem(item);
}

/** Whether a comment or any reply in its thread mentions the given user. */
export function itemMentionsUser(
  item: FilterableTimelineItem,
  replies: ReadonlyMap<string, readonly TimelineEntry[]>,
  userId: string | null | undefined,
  involvedSquadIds?: ReadonlySet<string> | readonly string[],
): boolean {
  if (!userId) return false;
  if (item.kind === "activity-group") return false;
  if (item.kind === "run") {
    return contentMentionsUser(item.entry?.content, userId, involvedSquadIds);
  }
  if (contentMentionsUser(item.entry.content, userId, involvedSquadIds)) return true;
  return (replies.get(item.id) ?? []).some((reply) =>
    contentMentionsUser(reply.content, userId, involvedSquadIds),
  );
}

/** Keep only the rows a type filter is meant to show. */
export function filterTimelineByType<T extends FilterableTimelineItem>(
  items: readonly T[],
  filter: Exclude<TimelineFilter, "all" | "activity">,
): T[] {
  if (filter === "comments") return items.filter(isHumanCommentItem);
  if (filter === "agent") return items.filter(isAgentReportItem);
  return items.filter(isSystemTimelineItem);
}
