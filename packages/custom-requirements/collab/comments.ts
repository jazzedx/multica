import type { TimelineEntry } from "@multica/core/types";
import { COLLAB_COPY } from "./copy";
import type { ChatMessage } from "./panels";

const MARKER_COMMENT = /<!--[\s\S]*?-->/g;
/** The platform's own note prefix: state records and gate markers are not review comments. */
const NOTE_PREFIX = /^\/note(?:\s|$)/;

/**
 * The collaboration comments a person reads: issue comments without machine
 * markers, skipping `/note` records the workbench and dispatch adapter post
 * for gates, step transitions and uploads. `comments` is the raw timeline, so
 * markers are still read from the same read.
 */
export function chatMessages(timeline: readonly TimelineEntry[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (const entry of timeline) {
    if (entry.type !== "comment") continue;
    const raw = entry.content ?? "";
    if (NOTE_PREFIX.test(raw.trim())) continue;
    const text = raw.replace(MARKER_COMMENT, "").trim();
    if (!text) continue;
    messages.push({
      id: entry.id,
      author:
        entry.actor_name ?? (entry.actor_type === "agent" ? COLLAB_COPY.network.agent : COLLAB_COPY.inputs.unknown),
      at: entry.created_at.slice(11, 16),
      text,
    });
  }
  return messages.slice(-30);
}
