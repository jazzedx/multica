import type { TaskRow, TaskStanding } from "../boards-model";
import type { useBoardsT } from "../i18n";
import { formatWaitSpan, waitMsSince } from "./task-board-format";

export type TaskCardRelayDisplay = {
  show: boolean;
  primary: string;
  secondary: string | null;
  sub: { text: string; late?: boolean } | null;
};

/** Column-aware relay lines for task cards (avoid repeating lane titles and wait spans). */
export function taskCardRelayDisplay(
  t: ReturnType<typeof useBoardsT>["t"],
  row: TaskRow | null,
  standing: TaskStanding,
  columnId: string,
  nowIso: string,
): TaskCardRelayDisplay {
  const none = { show: false, primary: "", secondary: null, sub: null };

  if (columnId === "confirm" && standing === "review") {
    if (!row?.lastActivity) {
      return { show: true, primary: t(($) => $.task.columns.confirm), secondary: null, sub: null };
    }
    const wait = formatWaitSpan(waitMsSince(row.lastActivity, nowIso));
    return {
      show: true,
      primary: t(($) => $.task.relay.sub_wait, { span: wait }),
      secondary: null,
      sub: null,
    };
  }

  if (columnId === "inbox" && standing === "backlog") {
    return none;
  }

  const full = formatTaskRelay(t, row, standing, nowIso);
  const split = full.indexOf(" · ");
  const primary = split < 0 ? full : full.slice(0, split);
  const secondary = split < 0 ? null : full.slice(split + 3);

  let sub: TaskCardRelayDisplay["sub"] = null;
  if (row?.lastActivity && standing === "queued") {
    const wait = formatWaitSpan(waitMsSince(row.lastActivity, nowIso));
    sub = { text: t(($) => $.task.relay.sub_wait, { span: wait }) };
  }

  return { show: true, primary, secondary, sub };
}

/** Single-line relay for compact human-lane rows. */
export function taskLaneRelayText(
  t: ReturnType<typeof useBoardsT>["t"],
  row: TaskRow | null,
  standing: TaskStanding,
  columnId: string,
  nowIso: string,
): string {
  if (columnId === "confirm" && standing === "review" && row?.lastActivity) {
    const wait = formatWaitSpan(waitMsSince(row.lastActivity, nowIso));
    return t(($) => $.task.relay.sub_wait, { span: wait });
  }
  if (columnId === "inbox" && standing === "backlog") {
    return "";
  }
  return formatTaskRelay(t, row, standing, nowIso);
}

export function formatTaskRelay(
  t: ReturnType<typeof useBoardsT>["t"],
  row: TaskRow | null,
  standing: TaskStanding,
  nowIso: string,
): string {
  if (!row) return t(($) => $.task.relay.backlog);
  if (standing === "attention") {
    return t(($) => $.task.relay.attention, { count: row.attention });
  }
  if (standing === "review") {
    const wait = formatWaitSpan(waitMsSince(row.lastActivity, nowIso));
    return t(($) => $.task.relay.review, { span: wait });
  }
  if (standing === "running") {
    return t(($) => $.task.relay.running, { count: row.running });
  }
  if (standing === "queued") {
    return t(($) => $.task.relay.queued, { count: row.queued });
  }
  if (standing === "idle") return t(($) => $.task.relay.idle);
  return t(($) => $.task.relay.backlog);
}

export function taskStandingTone(standing: TaskStanding): string {
  if (standing === "running") return "text-brand";
  if (standing === "review") return "text-warning";
  if (standing === "attention") return "text-destructive";
  if (standing === "queued") return "text-info";
  return "text-muted-foreground";
}