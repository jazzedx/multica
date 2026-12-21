import { shiftCalendarDay } from "../../resources/activity-time";
import type { CollaborationRun } from "@multica/core/collaboration";
import type { CollaborationIndex, TaskRow, TaskStanding } from "../boards-model";
import { buildTaskRows, runFlowState } from "../boards-model";
import { columnIdForStatus } from "./columns";
import { formatWaitSpan } from "./task-board-format";
import { formatTaskRelay } from "./task-relay-text";
import type { useBoardsT } from "../i18n";

export type StatsGroup = "req" | "squad" | "iter" | "requester";

export type DeliveryDayBucket = {
  date: string;
  completed: number;
  failed: number;
};

export type DurationSegments = {
  agentMs: number;
  humanMs: number;
  runtimeMs: number;
  queueMs: number;
};

export type StatsDurationRow = {
  id: string;
  identifier: string;
  name: string;
  segments: DurationSegments;
  elapsedMs: number;
  workPct: number;
  returns: number;
  statusLabel: string;
  columnId: string;
  issueId: string;
  standing: TaskStanding;
  groupFooter?: string;
};

const dayKey = (iso: string) => {
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const time = (iso: string) => new Date(iso).getTime();

function runMillis(run: CollaborationRun, nowIso: string): number {
  if (!run.started_at) return 0;
  const end = run.completed_at ?? (runFlowState(run.status) === "running" ? nowIso : run.started_at);
  const span = time(end) - time(run.started_at);
  return Number.isFinite(span) && span > 0 ? span : 0;
}

export function segmentsForRow(
  row: TaskRow,
  nowIso: string,
  index?: Pick<import("../boards-model").CollaborationIndex, "issueDurationsById"> | null,
): DurationSegments {
  const fromServer = index?.issueDurationsById.get(row.issue.id);
  if (fromServer) return fromServer;

  let agentMs = 0;
  let runtimeMs = 0;
  let queueMs = 0;
  for (const run of row.runs) {
    if (run.is_leader_task) continue;
    agentMs += runMillis(run, nowIso);
    if (run.created_at && run.started_at) {
      runtimeMs += Math.max(0, time(run.started_at) - time(run.created_at));
    } else if (runFlowState(run.status) === "queued" && run.created_at) {
      queueMs += Math.max(0, time(nowIso) - time(run.created_at));
    }
  }
  return { agentMs, humanMs: 0, runtimeMs, queueMs };
}

export function buildDeliveryTrendBuckets(
  index: CollaborationIndex,
  days = 7,
  rows?: readonly TaskRow[],
  date: (instant: number) => string = (instant) => dayKey(new Date(instant).toISOString()),
): DeliveryDayBucket[] {
  const until = Date.parse(index.snapshot.generated_at);
  const end = date(until);
  // window_hours 0 is the whole history: every bucket in the requested range
  // is drawn, and runs from any day count.
  const allTime = index.snapshot.window_hours === 0;
  const start = allTime ? -Infinity : until - index.snapshot.window_hours * 3_600_000;
  const first = allTime ? "" : date(start);
  const buckets: DeliveryDayBucket[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = shiftCalendarDay(end, -i);
    if (!first || day >= first) buckets.push({ date: day, completed: 0, failed: 0 });
  }
  const byDate = new Map(buckets.map((b) => [b.date, b]));
  const runs = rows ? rows.flatMap((row) => row.runs) : index.snapshot.runs;
  for (const run of runs) {
    if (run.is_leader_task || run.restricted || !run.completed_at) continue;
    const when = Date.parse(run.completed_at);
    if (!Number.isFinite(when) || when < start || when > until) continue;
    const bucket = byDate.get(date(when));
    if (!bucket) continue;
    if (run.status === "failed") bucket.failed += 1;
    else if (run.status === "completed" || run.status === "succeeded") bucket.completed += 1;
  }
  return buckets;
}

function rowToDuration(
  t: ReturnType<typeof useBoardsT>["t"],
  row: TaskRow,
  nowIso: string,
  name: string,
  index: CollaborationIndex,
): StatsDurationRow {
  const segments = segmentsForRow(row, nowIso, index);
  const elapsedMs =
    segments.agentMs + segments.humanMs + segments.runtimeMs + segments.queueMs;
  const workPct = elapsedMs > 0 ? Math.round((segments.agentMs / elapsedMs) * 100) : 0;
  const standing = row.standing;
  return {
    id: row.id,
    identifier: row.issue.identifier,
    name,
    segments,
    elapsedMs,
    workPct,
    returns: row.failedRuns,
    statusLabel: formatTaskRelay(t, row, standing, nowIso),
    columnId: columnIdForStatus(row.issue.status),
    issueId: row.issue.id,
    standing,
  };
}

function groupKeyFor(row: TaskRow, group: StatsGroup): string {
  if (group === "requester") return row.issue.requester_id ?? "—";
  if (group === "squad" || group === "iter") return "—";
  return row.id;
}

export function buildStatsDurationRows(
  t: ReturnType<typeof useBoardsT>["t"],
  index: CollaborationIndex,
  group: StatsGroup,
  nowIso: string,
  memberDisplayName?: (userId: string) => string | undefined,
  taskRows?: TaskRow[],
): StatsDurationRow[] {
  const rows = taskRows ?? buildTaskRows(index);
  if (group === "req") {
    return rows.map((row) =>
      rowToDuration(t, row, nowIso, row.issue.title || row.issue.identifier, index),
    );
  }

  const buckets = new Map<string, TaskRow[]>();
  for (const row of rows) {
    const key = groupKeyFor(row, group);
    const list = buckets.get(key) ?? [];
    list.push(row);
    buckets.set(key, list);
  }

  const out: StatsDurationRow[] = [];
  for (const [key, members] of buckets) {
    const segments: DurationSegments = { agentMs: 0, humanMs: 0, runtimeMs: 0, queueMs: 0 };
    let returns = 0;
    for (const row of members) {
      const s = segmentsForRow(row, nowIso, index);
      segments.agentMs += s.agentMs;
      segments.humanMs += s.humanMs;
      segments.runtimeMs += s.runtimeMs;
      segments.queueMs += s.queueMs;
      returns += row.failedRuns;
    }
    const totalMs =
      segments.agentMs + segments.humanMs + segments.runtimeMs + segments.queueMs;
    const elapsedMs = members.length > 0 ? totalMs / members.length : 0;
    const avgSegments: DurationSegments = {
      agentMs: members.length ? segments.agentMs / members.length : 0,
      humanMs: members.length ? segments.humanMs / members.length : 0,
      runtimeMs: members.length ? segments.runtimeMs / members.length : 0,
      queueMs: members.length ? segments.queueMs / members.length : 0,
    };
    const workPct =
      totalMs > 0 ? Math.round((segments.agentMs / totalMs) * 100) : 0;
    const worst = members
      .slice()
      .sort(
        (a, b) =>
          segmentsForRow(a, nowIso, index).agentMs /
            Math.max(1, sumSegments(segmentsForRow(a, nowIso, index))) -
          segmentsForRow(b, nowIso, index).agentMs /
            Math.max(1, sumSegments(segmentsForRow(b, nowIso, index))),
      )[0]!;
    const displayName =
      key === "—"
        ? t(($) => $.task.stats.unassigned_group)
        : (memberDisplayName?.(key) ?? key);
    out.push({
      id: key,
      identifier: "",
      name: displayName,
      segments: avgSegments,
      elapsedMs,
      workPct,
      returns,
      statusLabel: formatTaskRelay(t, worst, worst.standing, nowIso),
      columnId: columnIdForStatus(worst.issue.status),
      issueId: worst.issue.id,
      standing: worst.standing,
      groupFooter: t(($) => $.task.stats.group_footer, {
        count: members.length,
        span: formatWaitSpan(
          Math.max(0, ...members.map((m) => sumSegments(segmentsForRow(m, nowIso, index)))),
        ),
      }),
    });
  }
  return out.sort((a, b) => b.elapsedMs - a.elapsedMs);
}

function sumSegments(s: DurationSegments) {
  return s.agentMs + s.humanMs + s.runtimeMs + s.queueMs;
}
