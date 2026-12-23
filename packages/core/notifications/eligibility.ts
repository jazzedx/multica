import type { InboxItem } from "../types";
import type { InAppNoticeKind } from "./in-app-notice-store";

/**
 * Decides whether an inbox item should surface as an in-app notice while the
 * app is in the foreground, and which kind it is. `null` means the existing
 * unread markers are enough — routine progress, intermediate hand-offs, and
 * everything the user already read or archived.
 */
export function inAppNoticeKind(item: InboxItem): InAppNoticeKind | null {
  if (item.read || item.archived) return null;
  if (!item.issue_id) return null;
  switch (item.type) {
    case "new_comment":
      if (item.actor_type !== "agent") return null;
      if (item.details?.squad_handoff === "true") return null;
      return "agent_reply";
    case "mentioned":
      return "mentioned";
    case "task_failed":
      if (item.details?.squad_handoff === "true") return null;
      return "task_failed";
    case "agent_question":
      return "agent_question";
    default:
      return null;
  }
}
