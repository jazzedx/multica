import { api } from "@multica/core/api";
import type { TimelineEntry } from "@multica/core/types";

export const ADOPTED_NOTE_HEADING = "## 采纳的批注";

const MARKER_COMMENT = /<!--[\s\S]*?-->/g;
const NOTE_PREFIX = /^\/note\s*/;

/**
 * Appends an adopted comment under the managed `采纳的批注` section of a
 * Markdown target (requirement issue description or PRD doc). Re-applying the
 * same comment is a no-op so the action is safe to retry.
 */
export function appendAdoptedNote(markdown: string, content: string): string {
  const note = content.replace(/\r\n/g, "\n").trim();
  if (!note) return markdown;
  const entry = note
    .split("\n")
    .map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`))
    .join("\n");
  const base = markdown.replace(/\r\n/g, "\n").trimEnd();
  if (base.includes(entry)) return markdown;

  const lines = base.split("\n");
  const headingIndex = lines.findIndex((line) => line.trim() === ADOPTED_NOTE_HEADING);
  if (headingIndex === -1) {
    return `${base ? `${base}\n\n` : ""}${ADOPTED_NOTE_HEADING}\n\n${entry}`;
  }
  let end = lines.length;
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    if (/^#{1,2}\s/.test(lines[index] ?? "")) {
      end = index;
      break;
    }
  }
  while (end > headingIndex + 1 && !(lines[end - 1] ?? "").trim()) end -= 1;
  const before = lines.slice(0, end).join("\n");
  const after = lines.slice(end).join("\n").trim();
  return after ? `${before}\n${entry}\n\n${after}` : `${before}\n${entry}`;
}

export interface AdoptIssueTarget {
  getIssue(id: string): Promise<{ description: string | null }>;
  updateIssue(
    id: string,
    data: { description: string; description_base: string },
  ): Promise<unknown>;
}

const DEFAULT_ISSUE_TARGET: AdoptIssueTarget = {
  getIssue: (id) => api.getIssue(id),
  updateIssue: (id, data) => api.updateIssue(id, data),
};

export interface AdoptDocTarget {
  getDoc(id: string): Promise<{ content: string; revision: number }>;
  updateDoc(
    id: string,
    data: { baseRevision: number; content: string; message: string },
  ): Promise<unknown>;
}

const DEFAULT_DOC_TARGET: AdoptDocTarget = {
  getDoc: (id) => api.getDoc(id),
  updateDoc: (id, data) => api.updateDoc(id, data),
};

/** Writes one comment into the requirement issue's description. */
export async function adoptCommentToIssue(
  issueId: string,
  content: string,
  target: AdoptIssueTarget = DEFAULT_ISSUE_TARGET,
): Promise<"updated" | "unchanged"> {
  const issue = await target.getIssue(issueId);
  const current = issue.description ?? "";
  const next = appendAdoptedNote(current, content);
  if (next === current) return "unchanged";
  await target.updateIssue(issueId, {
    description: next,
    description_base: current,
  });
  return "updated";
}

/** Writes one comment into the linked PRD document. */
export async function adoptCommentToPrd(
  docId: string,
  content: string,
  target: AdoptDocTarget = DEFAULT_DOC_TARGET,
): Promise<"updated" | "unchanged"> {
  const doc = await target.getDoc(docId);
  const next = appendAdoptedNote(doc.content, content);
  if (next === doc.content) return "unchanged";
  await target.updateDoc(docId, {
    baseRevision: doc.revision,
    content: next,
    message: "采纳需求批注",
  });
  return "updated";
}

export interface VisibleRequirementComment {
  id: string;
  actorType: string;
  authorName?: string;
  createdAt: string;
  content: string;
}

/** Human-readable issue comments from the timeline, with machine markers removed. */
export function visibleRequirementComments(
  timeline: readonly TimelineEntry[] | undefined,
): VisibleRequirementComment[] {
  const comments: VisibleRequirementComment[] = [];
  for (const entry of timeline ?? []) {
    if (entry.type !== "comment") continue;
    const content = (entry.content ?? "")
      .replace(MARKER_COMMENT, "")
      .trim()
      .replace(NOTE_PREFIX, "")
      .trim();
    if (!content) continue;
    comments.push({
      id: entry.id,
      actorType: entry.actor_type,
      ...(entry.actor_name ? { authorName: entry.actor_name } : {}),
      createdAt: entry.created_at,
      content,
    });
  }
  return comments.slice(-30);
}
