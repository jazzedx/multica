import type { TaskRow, TaskStanding } from "../boards-model";
import type { useBoardsT } from "../i18n";
import { formatWaitSpan, waitMsSince } from "./task-board-format";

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