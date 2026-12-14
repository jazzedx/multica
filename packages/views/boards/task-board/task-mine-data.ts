// @vitest-environment node

import type { InboxItem, Issue } from "@multica/core/types";
import { isInboxItemSnoozed } from "@multica/core/inbox/snooze";
import type { CollaborationIndex } from "../boards-model";
import { buildTaskBoardEntries, type TaskBoardEntry } from "./task-board-data";
import { columnIdForStatus } from "./columns";

export type MineKind = "confirm" | "mention" | "failed";

export type MineRow = {
  entry: TaskBoardEntry;
  kind: MineKind;
  mention?: InboxItem;
};

function isMineConfirm(
  entry: TaskBoardEntry,
  userId: string | undefined,
  index: CollaborationIndex,
): boolean {
  const requester = index.requesterByIssue.get(entry.issueId);
  const mine = userId != null && requester === userId;
  if (!mine) return false;
  const row = entry.row;
  return row?.standing === "review" || entry.status === "in_review";
}

function isMineFailed(
  entry: TaskBoardEntry,
  userId: string | undefined,
  index: CollaborationIndex,
): boolean {
  const requester = index.requesterByIssue.get(entry.issueId);
  const mine = userId != null && requester === userId;
  if (!mine) return false;
  const row = entry.row;
  return row?.standing === "attention" || entry.status === "blocked";
}

/** Newest unread `mentioned` inbox row per issue (active inbox only). */
export function unreadIssueMentions(
  items: readonly InboxItem[],
  now = Date.now(),
): Map<string, InboxItem> {
  const map = new Map<string, InboxItem>();
  for (const item of items) {
    if (item.type !== "mentioned") continue;
    if (item.read || item.archived) continue;
    if (!item.issue_id) continue;
    if (isInboxItemSnoozed(item, now)) continue;
    const prev = map.get(item.issue_id);
    if (!prev || new Date(item.created_at).getTime() > new Date(prev.created_at).getTime()) {
      map.set(item.issue_id, item);
    }
  }
  return map;
}

function entryFromIssue(issue: Issue, index: CollaborationIndex | null): TaskBoardEntry {
  const row = index ? buildTaskBoardEntries(index, [issue], "all")[0]?.row ?? null : null;
  return {
    issueId: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    status: issue.status,
    columnId: columnIdForStatus(issue.status),
    row,
  };
}

function entryFromInbox(item: InboxItem): TaskBoardEntry {
  const status = item.issue_status ?? "backlog";
  return {
    issueId: item.issue_id!,
    identifier: item.issue_identifier?.trim() || item.issue_id!,
    title: item.title,
    status,
    columnId: columnIdForStatus(status),
    row: null,
  };
}

export function mineKindForEntry(
  entry: TaskBoardEntry,
  userId: string | undefined,
  index: CollaborationIndex,
  mentions: ReadonlyMap<string, InboxItem>,
): MineKind | null {
  if (isMineConfirm(entry, userId, index)) return "confirm";
  if (mentions.has(entry.issueId)) return "mention";
  if (isMineFailed(entry, userId, index)) return "failed";
  return null;
}

/** One task, one category: confirm → mention → failed (matches task-board prototype). */
export function buildMineRows(
  index: CollaborationIndex,
  issues: Issue[],
  inboxItems: readonly InboxItem[],
  userId: string | undefined,
  now = Date.now(),
): MineRow[] {
  const mentions = unreadIssueMentions(inboxItems, now);
  const boardEntries = buildTaskBoardEntries(index, issues, "all");
  const byIssue = new Map(boardEntries.map((e) => [e.issueId, e]));
  for (const [issueId] of mentions) {
    if (byIssue.has(issueId)) continue;
    const issue = issues.find((i) => i.id === issueId);
    byIssue.set(issueId, issue ? entryFromIssue(issue, index) : entryFromInbox(mentions.get(issueId)!));
  }

  const rows: MineRow[] = [];
  for (const entry of byIssue.values()) {
    const kind = mineKindForEntry(entry, userId, index, mentions);
    if (!kind) continue;
    rows.push({
      entry,
      kind,
      mention: kind === "mention" ? mentions.get(entry.issueId) : undefined,
    });
  }
  return rows;
}