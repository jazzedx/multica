import type { Issue } from "@multica/core/types";
import {
  buildTaskRows,
  type CollaborationIndex,
  type TaskRow,
  type TaskStanding,
} from "../boards-model";
import type { TaskBoardFilter } from "../board-views";
import { columnIdForStatus } from "./columns";
import { waitMsSince } from "./task-board-format";

export const DELIVERED_COLUMN_ID = "delivered";

export type BuildTaskBoardEntriesOpts = {
  /** List tab includes completed tasks; main panel does not. */
  includeDelivered?: boolean;
};

function isTerminalIssueStatus(issue: Issue): boolean {
  return (
    issue.status_category === "done" ||
    issue.status_category === "closed" ||
    issue.status === "cancelled" ||
    issue.status === "canceled"
  );
}

export type TaskBoardEntry = {
  issueId: string;
  identifier: string;
  title: string;
  status: string;
  columnId: string;
  row: TaskRow | null;
};

const STANDING_RANK: Record<TaskStanding, number> = {
  attention: 0,
  review: 1,
  running: 2,
  queued: 3,
  idle: 4,
  backlog: 5,
  done: 6,
};

export function rowMatchesFilter(
  row: TaskRow | null,
  filter: TaskBoardFilter,
  status?: string,
): boolean {
  if (filter === "all") return true;
  if (filter === "confirm") {
    return row?.standing === "review" || status === "in_review";
  }
  if (filter === "failed") {
    return row?.standing === "attention";
  }
  if (filter === "blocked") {
    return status === "blocked";
  }
  if (row) {
    if (filter === "running") return row.standing === "running";
    if (filter === "queued") return row.standing === "queued";
  }
  return false;
}

/** Merge collaboration rows with the workspace issue list for column placement. */
export function buildTaskBoardEntries(
  index: CollaborationIndex | null,
  issues: Issue[],
  filter: TaskBoardFilter,
  opts?: BuildTaskBoardEntriesOpts,
): TaskBoardEntry[] {
  const includeDelivered = opts?.includeDelivered === true;
  const rows = index ? buildTaskRows(index) : [];
  const rowByIssue = new Map(rows.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const out: TaskBoardEntry[] = [];

  for (const row of rows) {
    const issue = row.issue;
    if (!rowMatchesFilter(row, filter, issue.status)) continue;
    seen.add(issue.id);
    out.push({
      issueId: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      status: issue.status,
      columnId: columnIdForStatus(issue.status),
      row,
    });
  }

  for (const issue of issues) {
    if (seen.has(issue.id)) continue;
    const terminal = isTerminalIssueStatus(issue);
    if (terminal && !includeDelivered) continue;
    const row = rowByIssue.get(issue.id) ?? null;
    if (!rowMatchesFilter(row, filter, issue.status)) continue;
    out.push({
      issueId: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      status: issue.status,
      columnId: terminal ? DELIVERED_COLUMN_ID : columnIdForStatus(issue.status),
      row,
    });
  }

  return out;
}

export function sortEntriesInColumn(a: TaskBoardEntry, b: TaskBoardEntry): number {
  const ra = a.row ? STANDING_RANK[a.row.standing] : STANDING_RANK.backlog;
  const rb = b.row ? STANDING_RANK[b.row.standing] : STANDING_RANK.backlog;
  if (ra !== rb) return ra - rb;
  const ta = a.row?.lastActivity ?? "";
  const tb = b.row?.lastActivity ?? "";
  if (ta && tb) return new Date(ta).getTime() - new Date(tb).getTime();
  return a.identifier.localeCompare(b.identifier);
}

export const COLUMN_CARD_PREVIEW = 2;
/** Expanded column list scroll cap (matches collab-board prototype folded rail). */
export const COLUMN_CARD_SCROLL_MAX_PX = 440;
export const PINNED_LANE_PREVIEW = 5;

/** Oldest wait in a human lane for header hints (confirm: review; inbox: backlog). */
export function longestLaneWaitMs(
  entries: TaskBoardEntry[],
  laneId: "inbox" | "confirm",
  nowIso: string,
): number | null {
  let longest: number | null = null;
  for (const entry of entries) {
    const row = entry.row;
    if (!row?.lastActivity) continue;
    const standing = row.standing;
    if (laneId === "confirm" && standing !== "review") continue;
    if (laneId === "inbox" && standing !== "backlog") continue;
    const wait = waitMsSince(row.lastActivity, nowIso);
    longest = longest == null ? wait : Math.max(longest, wait);
  }
  return longest;
}

export type TaskTriageCounts = {
  confirm: number;
  failed: number;
  blocked: number;
  running: number;
  queued: number;
};

export type TaskTriageWaitHints = {
  longestConfirmMs: number | null;
  longestQueuedMs: number | null;
  maxFailedRuns: number | null;
};

/** Workspace rollup for the mine strip (snapshot tasks only; not「需要我处理」counts). */
export function computeWorkspaceMineSummary(
  index: CollaborationIndex,
  nowIso: string,
): Pick<TaskTriageCounts, "confirm" | "failed" | "blocked"> & { longestConfirmMs: number | null } {
  let confirm = 0;
  let failed = 0;
  let blocked = 0;
  let longestConfirmMs: number | null = null;

  for (const row of buildTaskRows(index)) {
    if (row.issue.status_category === "done" || row.standing === "done") continue;
    if (row.standing === "review") {
      confirm += 1;
      if (row.lastActivity) {
        const wait = waitMsSince(row.lastActivity, nowIso);
        longestConfirmMs = longestConfirmMs == null ? wait : Math.max(longestConfirmMs, wait);
      }
    } else if (row.standing === "attention") {
      failed += 1;
    } else if (row.issue.status === "blocked") {
      blocked += 1;
    }
  }

  return { confirm, failed, blocked, longestConfirmMs };
}

export function computeTriageCounts(
  index: CollaborationIndex | null,
  issues: Issue[],
): TaskTriageCounts {
  const counts = { confirm: 0, failed: 0, blocked: 0, running: 0, queued: 0 };
  if (index) {
    const rollup = computeWorkspaceMineSummary(index, index.snapshot.generated_at);
    counts.confirm = rollup.confirm;
    counts.failed = rollup.failed;
    counts.blocked = rollup.blocked;
  }
  for (const entry of buildTaskBoardEntries(index, issues, "all")) {
    const standing = entry.row?.standing;
    if (standing === "running") counts.running += 1;
    else if (standing === "queued") counts.queued += 1;
  }
  return counts;
}

export function computeTriageWaitHints(
  index: CollaborationIndex | null,
  issues: Issue[],
  nowIso: string,
): TaskTriageWaitHints {
  let longestConfirmMs: number | null = null;
  let longestQueuedMs: number | null = null;
  let maxFailedRuns: number | null = null;

  for (const entry of buildTaskBoardEntries(index, issues, "all")) {
    const row = entry.row;
    if (!row?.lastActivity) continue;
    const wait = waitMsSince(row.lastActivity, nowIso);
    if (row.standing === "review") {
      longestConfirmMs = longestConfirmMs == null ? wait : Math.max(longestConfirmMs, wait);
    }
    if (row.standing === "queued") {
      longestQueuedMs = longestQueuedMs == null ? wait : Math.max(longestQueuedMs, wait);
    }
    if (row.standing === "attention" && row.failedRuns > 0) {
      maxFailedRuns = maxFailedRuns == null ? row.failedRuns : Math.max(maxFailedRuns, row.failedRuns);
    }
  }

  return { longestConfirmMs, longestQueuedMs, maxFailedRuns };
}